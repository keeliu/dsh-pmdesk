/**
 * Memory confirmation hub: audit pagination, memory proposal listing with
 * batch decide, doc-product association and creation-time directories.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, api, docs, identity, repo, seedProject, seedUser, store, workspace } from './helpers.mjs'

const projectsService = await import('../src/server/services/projects.mjs')
const applicationsService = await import('../src/server/services/applications.mjs')
const knowledge = await import('../src/server/services/knowledge.mjs')

const pm = seedUser({ id: 'U-MC-PM', name: '记忆确认员', role: 'pm' })
const project = seedProject()
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const actor = identity.resolveActor('pm')

function loadSkill(slug) {
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    'EV-MC-' + Math.random().toString(36).slice(2), project.id, null, 'skill-loaded', `加载技能 ${slug}`,
    JSON.stringify({ slug, version: '1.4.0', pack: 'test@1.4.0' }), new Date().toISOString(),
  )
}

function propose(kind, content, extra = {}) {
  return repo.createProposal({
    action: 'generate_memory_doc',
    payload: { projectId: project.id, kind, content, basis: [], ...extra },
    summary: `整理${kind}`,
    actorId: actor.id,
    source: 'agent',
  })
}

// --- 1. audit pagination ------------------------------------------------------

test('audits paginate with total and offset and combine with the action filter', async () => {
  for (let i = 0; i < 12; i += 1) {
    store.run(
      'INSERT INTO audits (id, project_id, action, created_at) VALUES (?,?,?,?)',
      `AU-MC-${i}`, project.id, i < 5 ? 'project.update' : 'project.archive',
      new Date(1700000000000 + i).toISOString(),
    )
  }
  const page1 = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/audits`, role: 'pm', query: { limit: '5', offset: '0' } })
  assert.equal(page1.status, 200)
  assert.equal(page1.body.total, 12)
  assert.equal(page1.body.audits.length, 5)
  assert.equal(page1.body.limit, 5)
  assert.equal(page1.body.offset, 0)

  const page3 = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/audits`, role: 'pm', query: { limit: '5', offset: '10' } })
  assert.equal(page3.body.audits.length, 2)

  const filtered = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/audits`, role: 'pm', query: { action: 'project.archive', limit: '50' } })
  assert.equal(filtered.body.total, 7)
  assert.ok(filtered.body.audits.every((row) => row.action === 'project.archive'))

  const firstIsNewest = page1.body.audits[0].createdAt >= page1.body.audits[4].createdAt
  assert.ok(firstIsNewest)
})

// --- 2. memory proposal listing ----------------------------------------------

test('memory proposals list per project scope with counts and kind filter', async () => {
  loadSkill('prd-profile')
  loadSkill('pmdesk-baseline')
  propose('profile', '# 项目画像\n\n- 渠道：站内\n')
  propose('baseline', '# 产品基线\n\n- 客户管理\n')

  const list = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory/proposals`, role: 'pm' })
  assert.equal(list.status, 200)
  assert.equal(list.body.total, 2)
  assert.equal(list.body.pending, 2)
  assert.ok(list.body.items.some((item) => item.kind === 'profile' && item.content.includes('站内')))
  assert.ok(list.body.items.every((item) => item.source === 'agent'))

  const kind = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory/proposals`, role: 'pm', query: { kind: 'baseline' } })
  assert.equal(kind.body.total, 1)
  assert.equal(kind.body.items[0].kind, 'baseline')
})

test('application-scoped proposals are separated from project scope', async () => {
  loadSkill('pmdesk-baseline')
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${project.id}/applications`, role: 'pm',
    body: { name: '记忆产品A', type: 'pc-web' },
  })
  const app = created.body.application
  propose('baseline', '# 产品A 基线\n\n- 登录\n', { applicationId: app.id })

  const projectScope = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory/proposals`, role: 'pm' })
  assert.ok(projectScope.body.items.every((item) => !item.applicationId))

  const appScope = await api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/memory/proposals`, role: 'pm',
    query: { applicationId: app.id },
  })
  assert.equal(appScope.body.total, 1)
  assert.equal(appScope.body.items[0].applicationId, app.id)
})

// --- 3. batch decide ----------------------------------------------------------

test('batch adopt writes the MD file and batch reject marks discarded', async () => {
  loadSkill('prd-profile')
  const good = propose('profile', '# 项目画像\n\n- 通知渠道：站内消息\n')
  const bad = propose('profile', '# 不要的画像\n\n- x\n')
  store.run(
    `INSERT INTO proposals (id, requirement_id, action, payload_json, diff_json, status, created_by, created_at, project_id)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    'PROP-MC-X', null, 'generate_memory_doc',
    JSON.stringify({ projectId: 'P-OTHER', kind: 'profile', content: 'x' }), '{}',
    'pending', actor.id, new Date().toISOString(), 'P-OTHER',
  )

  const adopt = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/proposals/decide`, role: 'pm',
    body: { ids: [good.id, bad.id, 'PROP-MC-X'], decision: 'apply' },
  })
  assert.equal(adopt.status, 200)
  assert.equal(adopt.body.applied, 2)
  const byId = Object.fromEntries(adopt.body.results.map((row) => [row.id, row]))
  assert.equal(byId[good.id].status, 'applied')
  assert.equal(byId[bad.id].status, 'applied')
  assert.equal(byId['PROP-MC-X'].ok, false)

  const file = path.join(workspace.projectWorkspaceRoot(project.id), '项目画像', '项目画像.md')
  assert.ok(fs.existsSync(file), 'adopted memory lands in the workspace')

  const pending = propose('profile', '# 另一个\n\n- y\n')
  const reject = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/proposals/decide`, role: 'pm',
    body: { ids: [pending.id], decision: 'discard' },
  })
  assert.equal(reject.body.discarded, 1)
  const row = store.get('SELECT status FROM proposals WHERE id = ?', pending.id)
  assert.equal(row.status, 'discarded')

  const again = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/proposals/decide`, role: 'pm',
    body: { ids: [pending.id], decision: 'apply' },
  })
  assert.equal(again.body.results[0].ok, false)

  const all = await api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/memory/proposals`, role: 'pm',
    query: { status: 'all', kind: 'profile' },
  })
  assert.ok(all.body.items.some((item) => item.status === 'discarded'))
  assert.ok(all.body.items.some((item) => item.status === 'applied'))
})

// --- 4. doc-product association -----------------------------------------------

test('uploads and links record product association and the snapshot carries it', async () => {
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${project.id}/applications`, role: 'pm',
    body: { name: '关联产品B', type: 'android' },
  })
  const app = created.body.application

  const upload = docs.saveProjectDoc(project.id, {
    section: 'functions', name: '功能清单B.md',
    contentBase64: Buffer.from('# 清单').toString('base64'), productIds: [app.id],
  })
  assert.deepEqual(upload.productIds, [app.id])

  const get = await api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/doc-products`, role: 'pm',
    query: { relPath: upload.relPath },
  })
  assert.deepEqual(get.body.products.map((item) => item.id), [app.id])
  assert.equal(get.body.products[0].name, '关联产品B')

  const cleared = await api.handleApi({
    method: 'PUT', pathname: `/projects/${project.id}/doc-products`, role: 'pm',
    body: { relPath: upload.relPath, productIds: [] },
  })
  assert.equal(cleared.body.products.length, 0)

  const replaced = await api.handleApi({
    method: 'PUT', pathname: `/projects/${project.id}/doc-products`, role: 'pm',
    body: { relPath: upload.relPath, productIds: [app.id] },
  })
  assert.deepEqual(replaced.body.products.map((item) => item.id), [app.id])

  const snapshot = knowledge.knowledgeSnapshot(project.id)
  const item = snapshot.uploads.find((entry) => entry.relPath === upload.relPath)
  assert.deepEqual(item.productIds, [app.id])
  assert.deepEqual(item.productNames, ['关联产品B'])

  const scoped = docs.saveProjectDoc(project.id, {
    section: 'manual', applicationId: app.id, name: '手册B.md',
    contentBase64: Buffer.from('# 手册').toString('base64'),
  })
  assert.deepEqual(scoped.productIds, [app.id])

  const link = docs.registerDocLink(project.id, { url: 'https://design.example.com/b', productIds: [app.id] })
  assert.deepEqual(link.productIds, [app.id])

  const junk = docs.saveProjectDoc(project.id, {
    section: 'spec', name: '规格B.md',
    contentBase64: Buffer.from('# 规格').toString('base64'), productIds: ['APP-NOPE'],
  })
  assert.deepEqual(junk.productIds, [])
})

// --- 5. creation-time directories ---------------------------------------------

test('project and application creation build the full directory set', () => {
  const created = projectsService.createProject({ name: '目录项目' }, pm)
  const ws = created.project.workspacePath
  for (const dir of ['requirements', '项目画像', '产品基线', '设计规范', '应用管理', '功能清单', '操作手册', '需求规格说明书']) {
    assert.ok(fs.existsSync(path.join(ws, dir)), `${dir} should exist in the project workspace`)
  }
  const app = applicationsService.createApplication(created.project.id, { name: '目录产品' }, pm)
  const root = app.application.workspacePath
  for (const dir of ['产品基线', '设计规范', '功能清单', '操作手册', '需求规格说明书']) {
    assert.ok(fs.existsSync(path.join(root, dir)), `${dir} should exist in the product folder`)
  }
})
