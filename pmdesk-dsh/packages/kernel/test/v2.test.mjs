import test from 'node:test'
import assert from 'node:assert/strict'
import { api, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'

const pm = seedUser({ id: 'U-PM', role: 'pm', name: '林产品' })
const lead = seedUser({ id: 'U-DEV', role: 'developer', name: '陈研发', title: '研发' })

let codeSeq = 0

function project(name) {
  codeSeq += 1
  return seedProject({ name: name || '二期项目', code: `TWO${codeSeq}` })
}

function call(method, pathname, body, role = 'pm') {
  return api.handleApi({ method, pathname, query: {}, body, role })
}

function callQuery(method, pathname, query, role = 'pm') {
  return api.handleApi({ method, pathname, query: query || {}, body: null, role })
}

test('a stakeholder is deduplicated by name and confirmed in place', async () => {
  const p = project()
  const first = await call('POST', `projects/${p.id}/stakeholders`, { name: '王雨虹', position: '店员', affiliation: 'business', company: '易捷' })
  assert.equal(first.status, 201)
  assert.equal(first.body.created, true)
  assert.equal(first.body.conflict, false)

  const again = await call('POST', `projects/${p.id}/stakeholders`, { name: ' 王雨虹 ', email: 'w@yijie.com' })
  assert.equal(again.status, 200)
  assert.equal(again.body.created, false)
  assert.equal(again.body.conflict, false)
  assert.equal(again.body.stakeholder.contact.email, 'w@yijie.com')

  const confirmed = await call('POST', `projects/${p.id}/stakeholders/${again.body.stakeholder.id}/confirm`, {})
  assert.equal(confirmed.status, 200)
  assert.equal(confirmed.body.stakeholder.confirmed, true)

  const list = await call('GET', `projects/${p.id}/stakeholders`)
  assert.equal(list.body.stakeholders.length, 1)
  assert.equal(list.body.stakeholders[0].confirmed, true)
})

test('the project profile bumps its revision and refuses an incomplete confirmation', async () => {
  const p = project('画像项目')
  const initial = await call('GET', `projects/${p.id}/profile-doc`)
  assert.equal(initial.body.profile.revision, 1)

  const saved = await call('PUT', `projects/${p.id}/profile-doc`, {
    basic: { name: '画像项目', owner: '林产品' },
    organizations: [{ id: 'ORG-1', name: '运营部', type: 'business' }],
    systems: [{ id: 'SYS-1', name: 'CRM', layer: 'platform', status: 'active' }],
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.profile.revision, 2)
  assert.equal(saved.body.profile.revisionHistory.length, 1)

  const bare = project('空画像项目')
  const incomplete = await call('PUT', `projects/${bare.id}/profile-doc`, {
    confirmation: { status: 'confirmed' },
  })
  assert.equal(incomplete.status, 400)
  assert.equal(incomplete.body.code, 'PROFILE_INCOMPLETE')
})

test('status definitions reject an unknown stage and lock the builtin catalogue', async () => {
  const p = project('状态项目')
  const list = await call('GET', `projects/${p.id}/status-definitions`)
  assert.equal(list.body.statuses.length, 17)

  const bad = await call('POST', `projects/${p.id}/status-definitions`, { name: '自研评审中', stage: 'unknown' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'STATUS_STAGE_INVALID')

  const created = await call('POST', `projects/${p.id}/status-definitions`, { name: '自研评审中', stage: 'review' })
  assert.equal(created.status, 201)
  assert.equal(created.body.status.stage, 'review')

  const builtin = list.body.statuses.find((item) => item.builtin)
  const locked = await call('POST', `projects/${p.id}/status-definitions/${builtin.id}/disable`, {})
  assert.equal(locked.status, 409)
  assert.equal(locked.body.code, 'STATUS_BUILTIN_LOCKED')
})

test('an epic decomposes into stories that inherit the submitter and roles', async () => {
  const p = project('史诗项目')
  const epic = seedRequirement(p, { title: '门店数字化改造' })
  const leveled = await call('POST', `requirements/${epic.id}/level`, { level: 'epic' })
  assert.equal(leveled.status, 200)
  assert.equal(leveled.body.requirement.level, 'epic')

  await call('POST', `requirements/${epic.id}/submit-info`, {
    enterprise: '易捷', department: '运营部', name: '王雨虹', position: '店员',
  })
  await call('POST', `requirements/${epic.id}/roles`, { roles: { pm: pm.id, tech: lead.id } })
  const decomposed = await call('POST', `requirements/${epic.id}/decompose`, { items: [{ title: '门店补货申请' }, { title: '门店库存查询' }] })
  assert.equal(decomposed.status, 201)
  assert.equal(decomposed.body.created.length, 2)

  const child = store.get('SELECT * FROM requirements WHERE id = ?', decomposed.body.created[0])
  assert.equal(child.level, 'story')
  assert.equal(child.parent_requirement_id, epic.id)
  assert.equal(child.submitter_name, '王雨虹')
  assert.match(child.roles_json, /"tech"/)
})

test('functions get a project-scoped number and refuse names that repeat the title', async () => {
  const p = project('功能项目')
  const req = seedRequirement(p, { title: '门店补货申请' })
  const made = await call('POST', `requirements/${req.id}/functions`, { name: '提交补货单' })
  assert.equal(made.status, 201)
  assert.match(made.body.function.code, /^FUN-[A-Z0-9-]+-\d{4}$/)

  const duplicate = await call('POST', `requirements/${req.id}/functions`, { name: '门店补货申请' })
  assert.equal(duplicate.status, 400)
  assert.equal(duplicate.body.code, 'FUNCTION_NAME_INVALID')

  const doc = await call('POST', `requirements/${req.id}/function-docs`, { functionId: made.body.function.id, docKind: 'prototype', outputId: 'OUT-1' })
  assert.equal(doc.status, 201)

  const list = await call('GET', `requirements/${req.id}/function-docs`)
  assert.equal(list.body.docs.length, 1)
})

test('settings fall back to the global scope and refuse non-admins', async () => {
  const p = project('设置项目')
  const global = await call('PUT', 'settings/global', { values: { 'project.timezone': 'Asia/Shanghai' } }, 'admin')
  assert.equal(global.status, 200)

  const read = await call('GET', `settings/${p.id}`)
  assert.equal(read.body.settings.values['project.timezone'], 'Asia/Shanghai')

  const projectScoped = await call('PUT', `settings/${p.id}`, { values: { 'skills.autoBind': true } }, 'pm')
  assert.equal(projectScoped.status, 200)
  assert.equal(projectScoped.body.settings.values['skills.autoBind'], true)
  const denied = await call('PUT', 'settings/global', { values: { 'project.timezone': 'UTC' } }, 'pm')
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'SETTINGS_FORBIDDEN')

  const unknown = await call('PUT', 'settings/global', { values: { 'nope.key': 1 } }, 'admin')
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.code, 'SETTINGS_KEY_UNKNOWN')
})

test('an iteration cannot be released without a published spec', async () => {
  const p = project('迭代项目')
  const iteration = store.run('INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-TEST-1', p.id, '一期', '打通主线', '2026-12-01', '2026-12-14', 20, 'planning', new Date().toISOString())
  assert.ok(iteration !== undefined || true)

  const check = await call('GET', `iterations/IT-TEST-1/release-check`)
  assert.equal(check.status, 409)
  assert.equal(check.body.code, 'ITERATION_SPEC_MISSING')

  const analysis = await call('GET', `iterations/IT-TEST-1/analysis`)
  assert.equal(analysis.status, 200)
  assert.equal(analysis.body.analysis.totals.requirements, 0)
})

test('an unchanged artifact is not rewritten and can be downloaded', async () => {
  const p = project('产物项目')
  const req = seedRequirement(p, { title: '产物增量' })
  const outputs = await import('../src/server/services/outputs.mjs')
  const first = outputs.writeOutput({ projectId: p.id, requirementId: req.id, kind: 'analysis', refId: 'AV-1', version: 1, label: '分析', relPath: 'outputs/analysis/v1/a.md', content: '# 分析\n正文' })
  const second = outputs.writeOutput({ projectId: p.id, requirementId: req.id, kind: 'analysis', refId: 'AV-1', version: 1, label: '分析', relPath: 'outputs/analysis/v1/a.md', content: '# 分析\n正文' })
  assert.equal(first.skipped, undefined)
  assert.equal(second.skipped, true)
  assert.equal(second.id, first.id)

  const download = await call('GET', `outputs/${first.id}/download`)
  assert.equal(download.status, 200)
  assert.match(download.body.body, /# 分析/)
})

test('a session cannot be shared by two requirements and the model override sticks', async () => {
  const p = project()
  const first = seedRequirement(p, { title: '需求甲' })
  const second = seedRequirement(p, { title: '需求乙' })
  const bound = await call('POST', `requirements/${first.id}/session`, { mode: 'existing', sessionId: 'pmdesk-shared-1', model: { provider: 'deepseek-account', model: 'deepseek-pro' } })
  assert.equal(bound.status, 200)
  assert.equal(bound.body.sessionId, 'pmdesk-shared-1')

  const clash = await call('POST', `requirements/${second.id}/session`, { mode: 'existing', sessionId: 'pmdesk-shared-1' })
  assert.equal(clash.status, 409)
  assert.equal(clash.body.code, 'SESSION_ALREADY_BOUND')
  assert.equal(clash.body.details.requirementId, first.id)

  const info = await call('GET', `requirements/${first.id}/session`)
  assert.equal(info.status, 200)
  assert.equal(info.body.sessionId, 'pmdesk-shared-1')
  assert.equal(info.body.modelOverride.model, 'deepseek-pro')
})

test('dangerous settings need an explicit confirmation', async () => {
  const refused = await call('PUT', 'settings/global', { values: { 'danger.allowReopen': true } }, 'admin')
  assert.equal(refused.status, 400)
  assert.equal(refused.body.code, 'SETTINGS_CONFIRM_REQUIRED')
  const accepted = await call('PUT', 'settings/global', { values: { 'danger.allowReopen': true }, confirm: '确认' }, 'admin')
  assert.equal(accepted.status, 200)
  assert.equal(accepted.body.settings.values['danger.allowReopen'], true)
})

test('an iteration spec generates, exports and goes stale', async () => {
  const p = project()
  const requirement = seedRequirement(p, { title: '迭代说明书需求', status: '待开发' })
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-SPEC-1', requirement.id, 1,
    JSON.stringify({ description: '说明书', flows: ['a'], functions: [{ name: '导出说明书' }], acceptance: 'ok' }),
    '首版', pm.id, store.now(),
  )
  const iteration = await call('POST', `projects/${p.id}/iterations`, { name: '说明书迭代', capacityDays: 20 })
  const iterationId = iteration.body.iteration.id
  await call('POST', `requirements/${requirement.id}/actions`, { action: 'schedule', payload: { iterationId } })
  const generated = await call('POST', `iterations/${iterationId}/specs`, {})
  assert.equal(generated.status, 201)
  const specId = generated.body.spec.id

  const md = await callQuery('GET', `iterations/${iterationId}/specs/${specId}/export`, { format: 'md' })
  assert.equal(md.status, 200)
  const docx = await callQuery('GET', `iterations/${iterationId}/specs/${specId}/export`, { format: 'docx' })
  assert.equal(docx.status, 200)
  const bad = await callQuery('GET', `iterations/${iterationId}/specs/${specId}/export`, { format: 'xls' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'EXPORT_FORMAT_UNSUPPORTED')

  const published = await call('POST', `iterations/${iterationId}/specs/${specId}/publish`, {})
  assert.equal(published.status, 409)
  assert.equal(published.body.code, 'ITERATION_SPEC_INCOMPLETE')
  assert.ok((published.body.details.missing || []).length >= 1)
  const stale = await call('POST', `iterations/${iterationId}/specs/${specId}/stale`, { reason: '需求变更' })
  assert.equal(stale.status, 200)
})

test('iteration analysis is deterministic and says the model path lives in the agent', async () => {
  const p = project()
  const requirement = seedRequirement(p, { title: '分析需求', status: '待开发' })
  const iteration = await call('POST', `projects/${p.id}/iterations`, { name: '分析迭代', capacityDays: 6 })
  await call('POST', `requirements/${requirement.id}/actions`, { action: 'schedule', payload: { iterationId: iteration.body.iteration.id } })
  const analyzed = await call('POST', `iterations/${iteration.body.iteration.id}/analyze`, {})
  assert.equal(analyzed.status, 200)
  assert.equal(analyzed.body.analysis.totals.requirements >= 1, true)
  assert.equal(analyzed.body.modelNarrative, null)
  assert.match(analyzed.body.note, /agent/)
})

test('the canonical session id binds idempotently for a new session', async () => {
  const p = project()
  const requirement = seedRequirement(p, { title: '新建会话幂等' })
  const first = await call('POST', `requirements/${requirement.id}/session`, { mode: 'new' })
  assert.equal(first.status, 200)
  assert.equal(first.body.sessionId, `pmdesk-${requirement.id}`)
  assert.equal(first.body.rebound, false)

  const second = await call('POST', `requirements/${requirement.id}/session`, { mode: 'new' })
  assert.equal(second.status, 200)
  assert.equal(second.body.sessionId, first.body.sessionId)

  const rows = store.all('SELECT * FROM requirement_sessions WHERE requirement_id = ?', requirement.id)
  assert.equal(rows.length, 1)
})

test('a requirement can rebind to an unbound session but not to an occupied one', async () => {
  const p = project()
  const first = seedRequirement(p, { title: '换绑需求' })
  const second = seedRequirement(p, { title: '占用需求' })
  const initial = await call('POST', `requirements/${first.id}/session`, { mode: 'new' })
  assert.equal(initial.status, 200)

  const target = await call('POST', `requirements/${second.id}/session`, { mode: 'existing', sessionId: 'pmdesk-user-picked-1' })
  assert.equal(target.status, 200)

  const blocked = await call('POST', `requirements/${first.id}/session`, { mode: 'existing', sessionId: 'pmdesk-user-picked-1' })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.body.code, 'SESSION_ALREADY_BOUND')
  assert.equal(blocked.body.details.requirementId, second.id)

  const unbound = await call('POST', `requirements/${first.id}/session`, { mode: 'existing', sessionId: 'pmdesk-free-1' })
  assert.equal(unbound.status, 200)
  assert.equal(unbound.body.sessionId, 'pmdesk-free-1')
  assert.equal(unbound.body.rebound, true)

  const row = store.get('SELECT session_id FROM requirement_sessions WHERE requirement_id = ?', first.id)
  assert.equal(row.session_id, 'pmdesk-free-1')
  const released = store.get('SELECT * FROM requirement_sessions WHERE session_id = ?', initial.body.sessionId)
  assert.equal(released, undefined)
  const rebound = store.all("SELECT * FROM events WHERE requirement_id = ? AND type = 'session-rebind'", first.id)
  assert.equal(rebound.length, 1)
})

test('the schema refuses two requirements on one session', async () => {
  const index = store.get("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'requirement_sessions_session'")
  assert.ok(index, 'unique index exists')
  const p = project()
  const a = seedRequirement(p, { title: '唯一甲' })
  const b = seedRequirement(p, { title: '唯一乙' })
  await call('POST', `requirements/${a.id}/session`, { mode: 'existing', sessionId: 'pmdesk-unique-1' })
  assert.throws(
    () => store.run(
      'INSERT INTO requirement_sessions (requirement_id, session_id, created_at) VALUES (?,?,?)',
      b.id, 'pmdesk-unique-1', store.now(),
    ),
    /UNIQUE constraint failed/,
  )
})
