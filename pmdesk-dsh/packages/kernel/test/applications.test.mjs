/**
 * Application management: registration, workspace folders, reference guards,
 * source registration and two-level baseline/design resolution.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
process.env.PMDESK_SKIP_SEED = '1'
const { api, store, seedRequirement } = await import('./helpers.mjs')
const applications = await import('../src/server/services/applications.mjs')
const projectDocs = await import('../src/server/services/project-docs.mjs')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })
const { run } = store

let projectSeq = 0
async function fixtureProject() {
  projectSeq += 1
  const created = await call('POST', '/projects', { name: `应用管理项目 ${projectSeq}`, code: `APPDEMO${projectSeq}` }, 'admin')
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.project.id
  const workspace = store.get('SELECT workspace_path FROM projects WHERE id = ?', id).workspace_path
  return { id, workspace }
}

async function fixtureApplication(project, overrides = {}) {
  const created = await call('POST', `/projects/${project.id}/applications`, { name: overrides.name || '订单中心', ...overrides })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.application
}

test('creating an application allocates an APP code and two folders', async () => {
  const project = await fixtureProject()
  const detail = await fixtureApplication(project)
  assert.match(detail.code, /^APP-\d{4}$/)
  assert.equal(detail.status, 'active')
  assert.ok(fs.existsSync(path.join(detail.workspacePath, '产品基线')))
  assert.ok(fs.existsSync(path.join(detail.workspacePath, '设计规范')))

  const duplicate = await call('POST', `/projects/${project.id}/applications`, { name: '订单中心' })
  assert.equal(duplicate.status, 409)
  assert.equal(duplicate.body.code, 'APPLICATION_NAME_TAKEN')
  assert.ok(!fs.existsSync(path.join(project.workspace, '应用管理', 'APP-0002')))

  const forbidden = await call('POST', `/projects/${project.id}/applications`, { name: '只读创建' }, 'viewer')
  assert.equal(forbidden.status, 403)
})

test('application type is limited to the agreed list and editable later', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project, { name: '移动端', type: 'ios', description: 'iOS 客户端' })
  assert.equal(app.type, 'ios')
  assert.equal(app.typeLabel, 'iOS')
  assert.equal(app.description, 'iOS 客户端')

  const bad = await call('POST', `/projects/${project.id}/applications`, { name: '手表端', type: 'watchos' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'APPLICATION_TYPE_INVALID')

  const patched = await call('PATCH', `/applications/${app.id}`, { type: 'miniprogram', description: '小程序入口' })
  assert.equal(patched.status, 200)
  assert.equal(patched.body.application.type, 'miniprogram')
  assert.equal(patched.body.application.typeLabel, '小程序')

  const cleared = await call('PATCH', `/applications/${app.id}`, { type: '' })
  assert.equal(cleared.body.application.type, '')
})

test('baseline drafts stay out of references until confirmed', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project)
  const baselineFile = path.join(project.workspace, '产品基线', '产品基线.md')
  fs.mkdirSync(path.dirname(baselineFile), { recursive: true })
  fs.writeFileSync(baselineFile, '# 全局基线\n')

  fs.writeFileSync(path.join(app.workspacePath, '产品基线', '产品基线.md'), '# 订单中心基线\n')

  const draft = await call('POST', `/applications/${app.id}/baselines`, {
    contentPath: `${applications.APPLICATIONS_DIR}/${app.code}/产品基线/产品基线.md`,
    features: [{ name: '创建订单', status: 'implemented' }],
  })
  assert.equal(draft.status, 201, JSON.stringify(draft.body))
  assert.equal(draft.body.baselines[0].status, 'draft')

  const beforeConfirm = projectDocs.resolveProjectDoc(project.id, app.id, 'baseline')
  assert.equal(beforeConfirm.scope, 'global')

  const pending = await call('POST', `/applications/${app.id}/baselines`, {
    contentPath: `${applications.APPLICATIONS_DIR}/${app.code}/产品基线/产品基线.md`,
    features: [{ name: '待办项', status: '待核实' }],
  })
  const pendingId = pending.body.baselines[0].id
  const blocked = await call('POST', `/applications/${app.id}/baselines/${pendingId}/confirm`)
  assert.equal(blocked.status, 400)
  assert.equal(blocked.body.code, 'BASELINE_UNVERIFIED_FEATURES')

  const baselineId = draft.body.baselines[0].id
  const confirmed = await call('POST', `/applications/${app.id}/baselines/${baselineId}/confirm`)
  assert.equal(confirmed.status, 200)
  const afterConfirm = projectDocs.resolveProjectDoc(project.id, app.id, 'baseline')
  assert.equal(afterConfirm.scope, 'application')
  assert.equal(afterConfirm.version, 1)
  assert.match(afterConfirm.content, /订单中心基线/)
})

test('design specs resolve per application and fall back to global', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project, { name: '结算中心' })

  const missing = projectDocs.resolveProjectDoc(project.id, app.id, 'design')
  assert.equal(missing.scope, 'missing')

  const globalDesign = path.join(project.workspace, '设计规范', '设计规范.md')
  fs.mkdirSync(path.dirname(globalDesign), { recursive: true })
  fs.writeFileSync(globalDesign, '# 全局设计\n')
  assert.equal(projectDocs.resolveProjectDoc(project.id, app.id, 'design').scope, 'global')

  fs.writeFileSync(path.join(app.workspacePath, '设计规范', '设计规范.md'), '# 结算中心设计\n')
  const hit = projectDocs.resolveProjectDoc(project.id, app.id, 'design')
  assert.equal(hit.scope, 'application')
  assert.match(hit.content, /结算中心设计/)
})

test('application sources are registered as drafts and confirmed one by one', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project, { name: '对账中心' })
  const added = await call('POST', `/applications/${app.id}/sources`, {
    kind: 'link', location: 'https://example.com/design', title: '公开设计规范',
  })
  assert.equal(added.status, 201)
  assert.equal(added.body.source.status, 'draft')
  const confirmed = await call('POST', `/applications/${app.id}/sources/${added.body.source.id}/confirm`)
  assert.equal(confirmed.status, 200)
  assert.equal(confirmed.body.source.status, 'confirmed')

  const badKind = await call('POST', `/applications/${app.id}/sources`, { kind: 'video', location: 'x' })
  assert.equal(badKind.status, 400)
  assert.equal(badKind.body.code, 'APPLICATION_SOURCE_KIND_INVALID')
})

test('applications referenced by open requirements cannot be disabled or deleted', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project, { name: '发票中心' })
  seedRequirement({ id: project.id }, { status: '需求分析中', involved_apps_json: JSON.stringify([{ name: '发票中心', kind: 'internal' }]) })

  const disabled = await call('PATCH', `/applications/${app.id}`, { status: 'disabled' })
  assert.equal(disabled.status, 409)
  assert.equal(disabled.body.code, 'APPLICATION_IN_USE')
  assert.equal(disabled.body.details.requirements.length, 1)

  const deleted = await call('DELETE', `/applications/${app.id}`)
  assert.equal(deleted.status, 409)

  run("UPDATE requirements SET status = '已关闭' WHERE project_id = ?", project.id)
  const ok = await call('DELETE', `/applications/${app.id}`)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.deleted, true)
})

test('requirement dossier records app hits and missing docs, and docs routes honour the app scope', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project, { name: '库存中心' })
  fs.writeFileSync(path.join(app.workspacePath, '设计规范', '设计规范.md'), '# 库存设计\n')
  const req = seedRequirement({ id: project.id }, { involved_apps_json: JSON.stringify([{ name: '库存中心' }]) })

  const dossier = await call('GET', `/requirements/${req.id}/dossier`)
  assert.equal(dossier.status, 200)
  const design = dossier.body.docSources.docs.find((item) => item.kind === 'design')
  assert.equal(design.scope, 'application')
  const baseline = dossier.body.docSources.docs.find((item) => item.kind === 'baseline')
  assert.equal(baseline.scope, 'missing')
  assert.ok(dossier.body.docSources.gaps.some((gap) => /产品基线/.test(gap)))

  const scoped = await call('GET', `/projects/${project.id}/docs`, {}, 'pm', { applicationId: app.id })
  assert.equal(scoped.status, 200)
  assert.equal(scoped.body.scope, 'application')
  assert.ok(scoped.body.sections.design.items.some((item) => item.name === '设计规范.md'))

  const content = await call('GET', `/projects/${project.id}/docs/content`, {}, 'pm', {
    applicationId: app.id, path: `应用管理/${app.code}/设计规范/设计规范.md`,
  })
  assert.equal(content.status, 200)
  assert.match(content.body.content, /库存设计/)

  const globalOnly = await call('GET', `/projects/${project.id}/docs/content`, {}, 'pm', {
    applicationId: app.id, path: '产品基线/产品基线.md',
  })
  assert.equal(globalOnly.status, 400)
  assert.equal(globalOnly.body.code, 'DOC_PATH_NOT_ALLOWED')
})
