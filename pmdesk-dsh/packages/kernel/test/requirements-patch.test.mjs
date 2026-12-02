/**
 * Field-level requirement editing: title/description PATCH, optimistic
 * concurrency on every field-level write, and the role gate.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { api, store, seedUser } from './helpers.mjs'

const call = (method, pathname, body = {}, role = 'pm') => api.handleApi({ method, pathname, body, role })

async function freshRequirement(title = '字段编辑需求') {
  await call('GET', '/health')
  const created = await call('POST', '/projects/P-DEMO/requirements', { title })
  return created.body.requirement
}

test('PATCH updates title and description and audits the change', async () => {
  const req = await freshRequirement('标题初稿')
  const res = await call('PATCH', `/requirements/${req.id}`, { title: '标题定稿', description: '客户资料批量导入' })
  assert.equal(res.status, 200)
  assert.equal(res.body.requirement.title, '标题定稿')
  const row = store.get('SELECT title, description FROM requirements WHERE id = ?', req.id)
  assert.equal(row.title, '标题定稿')
  assert.equal(row.description, '客户资料批量导入')
  const audit = store.get("SELECT * FROM audits WHERE object_id = ? AND action = 'requirement.edit'", req.id)
  assert.ok(audit)
})

test('PATCH refuses a stale baseUpdatedAt with the latest value', async () => {
  const req = await freshRequirement('并发需求')
  const stale = '2000-01-01T00:00:00.000Z'
  const res = await call('PATCH', `/requirements/${req.id}`, { title: '覆盖别人', baseUpdatedAt: stale })
  assert.equal(res.status, 409)
  assert.equal(res.body.code, 'REQUIREMENT_CONFLICT')
  assert.ok(res.body.details.updatedAt)
  const row = store.get('SELECT title FROM requirements WHERE id = ?', req.id)
  assert.equal(row.title, '并发需求')
})

test('PATCH validates the title and rejects empty patches', async () => {
  const req = await freshRequirement('空标题校验')
  const blank = await call('PATCH', `/requirements/${req.id}`, { title: '   ' })
  assert.equal(blank.status, 400)
  assert.equal(blank.body.code, 'REQUIREMENT_TITLE_REQUIRED')
  const empty = await call('PATCH', `/requirements/${req.id}`, {})
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'REQUIREMENT_PATCH_EMPTY')
})

test('read-only roles cannot patch a requirement', async () => {
  const req = await freshRequirement('只读校验')
  const res = await call('PATCH', `/requirements/${req.id}`, { title: '越权修改' }, 'developer')
  assert.equal(res.status, 403)
  const row = store.get('SELECT title FROM requirements WHERE id = ?', req.id)
  assert.equal(row.title, '只读校验')
})

test('submit-info and roles reject a stale baseUpdatedAt', async () => {
  const req = await freshRequirement('提交方并发')
  const stale = '2000-01-01T00:00:00.000Z'
  const submit = await call('POST', `/requirements/${req.id}/submit-info`, { name: '张三', baseUpdatedAt: stale })
  assert.equal(submit.status, 409)
  assert.equal(submit.body.code, 'REQUIREMENT_CONFLICT')
  const roles = await call('POST', `/requirements/${req.id}/roles`, { roles: { pm: null }, baseUpdatedAt: stale })
  assert.equal(roles.status, 409)
})

test('submit-info records the submitter as a stakeholder', async () => {
  const req = await freshRequirement('提交方同步')
  const current = store.get('SELECT updated_at FROM requirements WHERE id = ?', req.id)
  const res = await call('POST', `/requirements/${req.id}/submit-info`, {
    name: '李四', enterprise: '示例集团', department: '运营部', baseUpdatedAt: current.updated_at,
  })
  assert.equal(res.status, 200)
  assert.ok(res.body.submit.stakeholderId)
  const stakeholder = store.get('SELECT * FROM stakeholders WHERE id = ?', res.body.submit.stakeholderId)
  assert.equal(stakeholder.name, '李四')
})

test('milestones accept a dated field and reject an out-of-order one', async () => {
  const req = await freshRequirement('里程碑校验')
  const current = store.get('SELECT updated_at FROM requirements WHERE id = ?', req.id)
  const ok = await call('PATCH', `/requirements/${req.id}/milestones`, { reviewedAt: '2026-12-01', baseUpdatedAt: current.updated_at })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.milestones.reviewedAt, '2026-12-01')
  const latest = store.get('SELECT updated_at FROM requirements WHERE id = ?', req.id)
  const bad = await call('PATCH', `/requirements/${req.id}/milestones`, { submittedAt: '2026-11-01', baseUpdatedAt: latest.updated_at })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'MILESTONE_INVALID')
})

test('dossier exposes analysis versions for the history list', async () => {
  const req = await freshRequirement('版本历史')
  store.run(
    `INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at)
     VALUES (?,?,?,?,?,?,?)`,
    store.uid('RQV-'), req.id, 1, JSON.stringify({ description: 'v1' }), '初稿', 'U-PM', store.now(),
  )
  const res = await call('GET', `/requirements/${req.id}/dossier`)
  assert.equal(res.status, 200)
  assert.equal(res.body.analysisVersions.length, 1)
  assert.equal(res.body.analysisVersions[0].version, 1)
  assert.equal(res.body.analysisVersions[0].note, '初稿')
})

test('seedUser keeps a pm around for stakeholder lookups', () => {
  const user = seedUser({ id: 'U-EXTRA', name: '外部顾问' })
  assert.equal(user.role, 'pm')
})
