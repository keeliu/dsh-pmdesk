/**
 * Project memory documents: index rows, confirmed files, stale detection and
 * the skill gate on the proposal that writes them.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, api, proposals, repo, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-MEM', name: '记忆产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

function loadSkill(projectId, slug) {
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    'EV-MEM-' + Math.random().toString(36).slice(2), projectId, null, 'skill-loaded', `加载技能 ${slug}`,
    JSON.stringify({ slug, version: '1.4.0', pack: 'test@1.4.0' }), new Date().toISOString(),
  )
}

function propose(kind, content, extra = {}, source = 'agent') {
  return repo.createProposal({
    action: 'generate_memory_doc',
    payload: { projectId: project.id, kind, content, basis: ['R-DEMO'], ...extra },
    summary: '整理项目记忆',
    actorId: pm.id,
    source,
  })
}

function apply(row) {
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

const PROFILE_V1 = '# 项目画像\n\n- 系统范围：CRM、ERP\n- 通知渠道：站内消息\n'

test('memory starts empty and the page cannot write without a skill', async () => {
  const list = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory`, role: 'pm' })
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.memory.map((item) => item.status), ['missing', 'missing', 'missing', 'missing', 'missing'])

  assert.throws(
    () => propose('profile', PROFILE_V1, {}, 'page'),
    (error) => error.code === 'SKILL_REQUIRED',
  )
  assert.throws(
    () => propose('profile', PROFILE_V1),
    (error) => error.code === 'SKILL_NOT_LOADED',
  )

  loadSkill(project.id, 'prd-profile')
  const row = propose('profile', PROFILE_V1)
  assert.equal(row.status, 'pending')
})

test('confirming a memory proposal writes the file and indexes the version', async () => {
  loadSkill(project.id, 'prd-profile')
  const applied = apply(propose('profile', PROFILE_V1))
  assert.equal(applied.result.version, 1)
  assert.equal(applied.result.unchanged, false)
  assert.equal(applied.result.relPath, '项目画像/项目画像.md')
  const ws = workspace.projectWorkspaceRoot(project.id)
  assert.ok(fs.existsSync(path.join(ws, '项目画像', '项目画像.md')), 'file lands in the workspace')

  const read = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory/profile`, role: 'pm' })
  assert.equal(read.status, 200)
  assert.equal(read.body.status, 'active')
  assert.match(read.body.content, /通知渠道/)

  const same = apply(propose('profile', PROFILE_V1))
  assert.equal(same.result.unchanged, true)
  assert.equal(same.result.version, 1)
  assert.equal(store.all('SELECT * FROM project_memory_docs WHERE project_id = ? AND kind = ?', project.id, 'profile').length, 1)

  const v2 = apply(propose('profile', PROFILE_V1 + '- 新增：支持批量导入\n'))
  assert.equal(v2.result.version, 2)
  const rows = store.all('SELECT status FROM project_memory_docs WHERE project_id = ? AND kind = ? ORDER BY version', project.id, 'profile')
  assert.deepEqual(rows.map((row) => row.status), ['superseded', 'active'])
})

test('baseline and design-spec write their own folders and the gate follows the kind', async () => {
  assert.throws(
    () => propose('baseline', '# 产品基线\n\n- 客户管理：录入、导入\n'),
    (error) => error.code === 'SKILL_NOT_LOADED',
  )
  loadSkill(project.id, 'pmdesk-baseline')
  const baseline = apply(propose('baseline', '# 产品基线\n\n- 客户管理：录入、导入\n'))
  assert.match(baseline.result.relPath, /^产品基线\/产品基线-\d{4}-\d{2}-\d{2}\.md$/)

  assert.throws(
    () => propose('design-spec', '# 设计规范\n\n- 主色 #2b6cff\n'),
    (error) => error.code === 'SKILL_NOT_LOADED',
  )
  loadSkill(project.id, 'prd-design-spec')
  const design = apply(propose('design-spec', '# 设计规范\n\n- 主色 #2b6cff\n'))
  assert.equal(design.result.relPath, '设计规范/设计规范.md')

  const list = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory`, role: 'pm' })
  const status = Object.fromEntries(list.body.memory.map((item) => [item.kind, item.status]))
  assert.equal(status.profile, 'active')
  assert.equal(status.baseline, 'active')
  assert.equal(status['design-spec'], 'active')
})

test('application memory falls back to the project doc and writes into the app folder', async () => {
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${project.id}/applications`, role: 'pm',
    body: { name: '客户App', type: 'ios', description: '移动端客户管理' },
  })
  assert.equal(created.status, 201)
  const app = created.body.application

  const fallback = await api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/memory`, role: 'pm',
    query: { applicationId: app.id },
  })
  assert.equal(fallback.status, 200)
  assert.deepEqual(fallback.body.memory.map((item) => item.kind), ['baseline', 'design-spec'])
  assert.ok(fallback.body.memory.every((item) => item.fallback && item.resolvedFrom === 'project'))

  assert.throws(
    () => apply(propose('profile', '# 不应写入\n', { applicationId: app.id })),
    (error) => error.code === 'MEMORY_KIND_NOT_APPLICATION',
  )

  const scoped = apply(propose('baseline', '# 客户App 基线\n\n- 登录、客户查询\n', { applicationId: app.id }))
  assert.match(scoped.result.relPath, new RegExp(`^应用管理/${app.code}/产品基线/产品基线-\\d{4}-\\d{2}-\\d{2}\\.md$`))

  const after = await api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/memory`, role: 'pm',
    query: { applicationId: app.id },
  })
  const baselineDoc = after.body.memory.find((item) => item.kind === 'baseline')
  assert.equal(baselineDoc.resolvedFrom, 'application')
  assert.equal(baselineDoc.fallback, false)
  const designDoc = after.body.memory.find((item) => item.kind === 'design-spec')
  assert.equal(designDoc.resolvedFrom, 'project')
  assert.equal(designDoc.fallback, true)

  const preview = await api.handleApi({
    method: 'GET', pathname: '/previews/memory', role: 'pm',
    query: { projectId: project.id, kind: 'baseline', applicationId: app.id },
  })
  assert.equal(preview.status, 200)
  assert.match(String(preview.body), /客户App 基线/)
})

test('a newer analysis marks the baseline stale and refresh returns the prompt', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, created_at) VALUES (?,?,?,?,?)',
    'RV-MEM', req.id, 1, JSON.stringify({ description: 'x', functions: [{ name: '导入客户' }] }),
    new Date(Date.now() + 1000).toISOString(),
  )
  const list = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory`, role: 'pm' })
  const baseline = list.body.memory.find((item) => item.kind === 'baseline')
  assert.equal(baseline.status, 'stale')

  const refresh = await api.handleApi({ method: 'POST', pathname: `/projects/${project.id}/memory/refresh`, role: 'pm' })
  assert.equal(refresh.status, 200)
  assert.ok(refresh.body.stale.includes('baseline'))
  assert.match(refresh.body.prompt, /generate_memory_doc/)
})

test('the memory preview renders the confirmed markdown', async () => {
  const page = await api.handleApi({
    method: 'GET', pathname: '/previews/memory', role: 'pm',
    query: { projectId: project.id, kind: 'profile' },
  })
  assert.equal(page.status, 200)
  assert.match(String(page.body), /项目画像/)
})

test('manual revision rewrites the doc with a backup, bumps the version and guards conflicts', async () => {
  const read = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory/profile`, role: 'pm' })
  assert.equal(read.status, 200)
  assert.match(read.body.content, /项目画像/)
  const baseHash = read.body.doc.contentHash
  assert.ok(baseHash, 'read exposes the content hash for optimistic locking')

  const next = `${read.body.content.trim()}\n- 人工修订：支持批量导入\n`
  const revised = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/profile`, role: 'pm',
    body: { content: next, baseHash },
  })
  assert.equal(revised.status, 200)
  assert.equal(revised.body.unchanged, false)
  assert.ok(revised.body.version > read.body.doc.version)
  assert.equal(revised.body.relPath, read.body.doc.relPath)
  assert.ok(revised.body.backup, 'revision keeps a history backup')
  const ws = workspace.projectWorkspaceRoot(project.id)
  assert.ok(fs.existsSync(path.join(ws, revised.body.relPath)))
  assert.match(fs.readFileSync(path.join(ws, revised.body.relPath), 'utf8'), /人工修订/)
  assert.ok(fs.existsSync(path.join(ws, revised.body.backup)), 'backup file lands next to the doc')

  const after = await api.handleApi({ method: 'GET', pathname: `/projects/${project.id}/memory/profile`, role: 'pm' })
  assert.equal(after.body.doc.version, revised.body.version)
  assert.match(after.body.content, /人工修订/)
  assert.ok(after.body.doc.contentHash)

  // same content again is a no-op
  const same = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/profile`, role: 'pm',
    body: { content: next, baseHash: after.body.doc.contentHash },
  })
  assert.equal(same.status, 200)
  assert.equal(same.body.unchanged, true)
  assert.equal(same.body.version, revised.body.version)

  // a stale base hash is rejected without touching the doc
  const conflict = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/profile`, role: 'pm',
    body: { content: `${next}\n- 并发修改\n`, baseHash },
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, 'MEMORY_CONFLICT')

  // empty bodies and unknown kinds are rejected, guests cannot revise
  const empty = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/profile`, role: 'pm',
    body: { content: '   ', baseHash: after.body.doc.contentHash },
  })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'MEMORY_EMPTY')
  const unknown = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/refresh`, role: 'pm',
    body: { content: 'x', baseHash: '' },
  })
  assert.equal(unknown.status, 200, 'refresh keeps its own route')
  const guest = await api.handleApi({
    method: 'POST', pathname: `/projects/${project.id}/memory/profile`, role: 'guest',
    body: { content: next, baseHash: after.body.doc.contentHash },
  })
  assert.equal(guest.status, 403)
})
