import test from 'node:test'
import assert from 'node:assert/strict'
import { store, views, api, identity, seedProject, seedRequirement, addMember, seedUser, eventsOf } from './helpers.mjs'

const pm = { id: 'U-PM', role: 'pm', name: '林产品' }
const reviewer = { id: 'U-RV', role: 'reviewer', name: '周评审' }
const guest = { id: 'U-GS', role: 'guest', name: '访客' }

function project(extra = {}) {
  const created = seedProject(extra)
  addMember(created.id, 'U-PM', 'pm')
  return created
}

test('overview counts states and computes the completion rate without discarded rows', () => {
  const p = project()
  seedRequirement(p, { status: '需求调研中' })
  seedRequirement(p, { status: '全国推广中' })
  seedRequirement(p, { status: '已关闭' })
  seedRequirement(p, { status: '已丢弃' })
  const data = views.overview(p.id)
  assert.equal(data.total, 4)
  assert.equal(data.participating, 3)
  assert.equal(data.completion, 66.7)
  assert.equal(data.counts['需求调研中'], 1)
  assert.equal(data.cards.length, 17)
  assert.equal(data.cards.at(-1).stage, 'exception')
})

test('overview reports stalled requirements older than a week', () => {
  const p = project()
  const old = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString()
  seedRequirement(p, { status: '需求分析中', stall_since: old })
  seedRequirement(p, { status: '需求分析中' })
  const data = views.overview(p.id)
  assert.equal(data.stalled, 1)
  assert.equal(data.stalledItems.length, 1)
})

test('pool filters by keyword and priority, sorts by score and clamps the page size', () => {
  const p = project()
  const low = seedRequirement(p, { title: '报表导出优化' })
  const high = seedRequirement(p, { title: '客户档案批量导入' })
  store.run('UPDATE requirements SET priority_json=? WHERE id=?', JSON.stringify({ grade: 'P0', score: 82 }), high.id)
  store.run('UPDATE requirements SET priority_json=? WHERE id=?', JSON.stringify({ grade: 'P3', score: 20 }), low.id)
  const all = views.pool(p.id, { limit: 500 })
  assert.equal(all.total, 2)
  assert.equal(all.requirements[0].id, high.id)
  assert.equal(all.requirements[0].priorityGrade, 'P0')
  const filtered = views.pool(p.id, { priority: 'P3' })
  assert.equal(filtered.total, 1)
  assert.equal(filtered.requirements[0].id, low.id)
  const paged = views.pool(p.id, { limit: 1, offset: 1 })
  assert.equal(paged.requirements.length, 1)
  assert.equal(paged.limit, 1)
  const clamped = views.pool(p.id, { limit: 999 })
  assert.equal(clamped.limit, 100)
})

test('tracking groups by stage and builds per-role todos', () => {
  const p = project()
  seedRequirement(p, { status: '需求调研中' })
  seedRequirement(p, { status: '需求评审中' })
  seedRequirement(p, { status: '开发中' })
  const data = views.tracking(p.id)
  assert.equal(data.buckets.length, 17)
  assert.equal(data.buckets.find((bucket) => bucket.name === '开发中').items.length, 1)
  assert.equal(data.todos.pm.length, 1)
  assert.equal(data.todos.reviewer.length, 1)
  assert.equal(data.todos.developer.length, 1)
})

test('knowledge aggregates prototypes, specs and flowcharts with requirement codes', () => {
  const p = project()
  const req = seedRequirement(p, { status: '需求分析中' })
  store.run("UPDATE requirements SET code='REQ-DEMO-0001' WHERE id=?", req.id)
  store.run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'PT-1', req.id, 1, '[]', 'draft', 1, 'U-PM', store.now(),
  )
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'SPEC-1', req.id, 1, '# doc', '<html></html>', 1, 1, 'draft', 'U-PM', store.now(),
  )
  store.run(
    'INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, source_json, html, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'FC-1', req.id, 1, 'mermaid', '{}', '<html></html>', store.now(), store.now(),
  )
  const data = views.knowledge(p.id)
  assert.deepEqual(data.counts, { prototype: 1, spec: 1, flowchart: 1 })
  assert.equal(data.items.length, 3)
  assert.ok(data.items.every((item) => item.code === 'REQ-DEMO-0001'))
})

test('project profile update is audited and keeps untouched fields', () => {
  const p = project()
  const before = views.projectProfile(p.id)
  assert.equal(before.background, '')
  const updated = views.updateProjectProfile(p.id, { background: '公司级客户管理', systemScope: { applications: ['CRM'] } }, pm)
  assert.equal(updated.background, '公司级客户管理')
  assert.deepEqual(updated.systemScope, { applications: ['CRM'] })
  const audits = store.all("SELECT * FROM audits WHERE object_type = 'project' AND object_id = ?", p.id)
  assert.equal(audits.length, 1)
  assert.equal(audits[0].action, 'project.profile.update')
})

test('requirement profile fills leads, which unblocks the later stage gates', () => {
  const p = project()
  const req = seedRequirement(p, { status: '待开发' })
  const profile = views.updateRequirementProfile(req.id, { leads: { tech: '王技术' }, description: '客户资料导入' }, pm)
  assert.equal(profile.leads.tech, '王技术')
  assert.equal(profile.description, '客户资料导入')
  const issues = views.gateIssues(store.get('SELECT * FROM requirements WHERE id = ?', req.id), '开发中')
  assert.deepEqual(issues, [])
})

test('guest cannot update a requirement profile', () => {
  const p = project()
  const req = seedRequirement(p, { status: '需求调研中' })
  assert.throws(() => views.updateRequirementProfile(req.id, { description: 'x' }, guest), /当前角色无权执行/)
})

test('priority scoring stores the model, respects a manual override and records the event', () => {
  const p = project()
  const req = seedRequirement(p, { status: '需求调研中', title: '结算失败导致资金流程无法闭环' })
  const data = views.computePriorityFor(req.id, { values: { closure: 'block', breadth: 'all', business: 'high' } }, pm)
  assert.equal(data.model, 'priority-100-v1')
  assert.equal(data.priority.grade, 'P0')
  assert.equal(data.priority.floor, true)
  assert.equal(data.dimensions.length, 7)
  const manual = views.computePriorityFor(req.id, { values: { closure: 'enhance', breadth: 'role', business: 'low' }, grade: 'P2', reason: '本期资源有限' }, pm)
  assert.equal(manual.priority.grade, 'P2')
  assert.equal(manual.priority.manual, true)
  assert.equal(manual.priority.reason, '本期资源有限')
  const types = eventsOf(req.id).map((event) => event.type)
  assert.equal(types.filter((type) => type === 'priority').length, 2)
})

test('review conclusion requires zero open suggestions for a pass', () => {
  const p = project()
  const req = seedRequirement(p, { status: '需求评审中' })
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'SPEC-RV', req.id, 1, '# doc', '<html></html>', 1, 1, 'published', 'U-PM', store.now(),
  )
  store.run(
    'INSERT INTO reviews (id, requirement_id, spec_id, round, reviewers_json, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'RV-1', req.id, 'SPEC-RV', 1, '["U-RV"]', 'open', 'U-PM', store.now(),
  )
  store.run(
    'INSERT INTO suggestions (id, review_id, requirement_id, seq, title, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'SG-1', 'RV-1', req.id, 1, '补充异常态', '待处理', 'U-RV', store.now(),
  )
  assert.throws(() => views.reviewConclude('RV-1', { conclusion: '通过' }, reviewer), /仍有 1 条建议未闭环/)
  store.run("UPDATE suggestions SET status='已消除' WHERE id='SG-1'")
  const done = views.reviewConclude('RV-1', { conclusion: '通过', summary: '符合预期' }, reviewer)
  assert.equal(done.conclusion, '通过')
  assert.throws(() => views.reviewConclude('RV-1', { conclusion: '通过' }, reviewer), /评审已结束/)
})

test('major change cannot be applied directly and medium change needs a reviewer', () => {
  const p = project()
  const req = seedRequirement(p, { status: '需求评审中' })
  store.run(
    'INSERT INTO changes (id, requirement_id, seq, reason, content, grade, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'CHG-1', req.id, 1, '改验收', '涉及验收口径', '重大', 'open', 'U-PM', store.now(),
  )
  assert.throws(() => views.changeHandle('CHG-1', { handling: 'applied' }, pm), /重大变更不能直接应用/)
  const review = views.changeHandle('CHG-1', { handling: 'review' }, pm)
  assert.equal(review.status, 'review')
  assert.throws(() => views.changeHandle('CHG-1', { handling: 'applied' }, pm), /变更已处理/)
})

test('iteration release blocks over-capacity plans and closed requirements', () => {
  const p = project()
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-1', p.id, 'S1', '', '2026-11-01', '2026-11-30', 5, 'planning', store.now(),
  )
  const req = seedRequirement(p, { status: '待开发' })
  store.run('UPDATE requirements SET iteration_id=?, priority_json=? WHERE id=?', 'IT-1', JSON.stringify({ estimateDays: 8 }), req.id)
  const detail = views.iterationDetail('IT-1')
  assert.equal(detail.plannedDays, 8)
  assert.equal(detail.overCapacity, true)
  assert.throws(() => views.releaseIteration('IT-1', pm), /超出容量/)
  store.run('UPDATE requirements SET priority_json=? WHERE id=?', JSON.stringify({ estimateDays: 3 }), req.id)
  const released = views.releaseIteration('IT-1', pm)
  assert.equal(released.status, 'released')
  assert.throws(() => views.releaseIteration('IT-1', pm), /已发布/)
})

test('batch advance returns per-item results and rejects a cross-project id', () => {
  const p = project()
  const other = project()
  const a = seedRequirement(p, { status: '需求调研中' })
  const b = seedRequirement(p, { status: '需求调研中' })
  const foreign = seedRequirement(other, { status: '需求调研中' })
  const result = views.batchAdvance(p.id, { ids: [a.id, b.id], to: '已丢弃', note: '重复提交' }, pm)
  assert.equal(result.total, 2)
  assert.equal(result.failed, 2)
  assert.match(result.results[0].reason, /只能通过确认、丢弃或登记动作产生/)
  assert.throws(() => views.batchAdvance(p.id, { ids: [foreign.id], to: '已丢弃' }, pm), /需求不属于当前项目/)
})

test('intake splits numbered requests and flags similar titles', () => {
  const p = project()
  const text = '1. 客户档案批量导入\n2. 客户档案批量导入校验\n3. 报表导出增加部门维度'
  const result = views.intake(p.id, { text }, pm)
  assert.equal(result.count, 3)
  assert.equal(result.created[0].status, '需求调研中')
  assert.equal(store.get('SELECT code FROM requirements WHERE id = ?', result.created[0].id).code, null)
  assert.ok(result.duplicates.length >= 1)
  assert.throws(() => views.intake(p.id, { text: '   ' }, pm), /没有可登记的需求内容/)
})

test('spec html is served raw with a locked-down CSP', async () => {
  const p = project()
  const req = seedRequirement(p, { status: '需求分析中' })
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'SPEC-2', req.id, 1, '# doc', '<!doctype html><html><body>ok</body></html>', 1, 1, 'published', 'U-PM', store.now(),
  )
  const result = await api.handleApi({ method: 'GET', pathname: '/specs/SPEC-2/html', role: 'pm' })
  assert.equal(result.status, 200)
  assert.match(result.raw, /text\/html/)
  assert.match(result.body, /ok/)
  assert.match(result.headers['content-security-policy'], /default-src 'none'/)
})

test('views routes are reachable through the HTTP surface', async () => {
  const p = project()
  seedRequirement(p, { status: '需求调研中' })
  const overview = await api.handleApi({ method: 'GET', pathname: `/projects/${p.id}/overview`, role: 'pm' })
  assert.equal(overview.status, 200)
  assert.equal(overview.body.total, 1)
  const tracking = await api.handleApi({ method: 'GET', pathname: `/projects/${p.id}/tracking`, role: 'pm' })
  assert.equal(tracking.body.todos.pm.length, 1)
  const created = await api.handleApi({ method: 'POST', pathname: `/projects/${p.id}/iterations`, body: { name: 'S2', capacityDays: 10 }, role: 'pm' })
  assert.equal(created.status, 201)
  const planned = seedRequirement(p, { status: '待开发' })
  store.run('UPDATE requirements SET iteration_id = ? WHERE id = ?', created.body.iteration.id, planned.id)
  const detail = await api.handleApi({ method: 'GET', pathname: `/projects/${p.id}/iterations/${created.body.iteration.id}`, role: 'pm' })
  assert.equal(detail.body.iteration.name, 'S2')
  const released = await api.handleApi({ method: 'POST', pathname: `/projects/${p.id}/iterations/${created.body.iteration.id}/release`, role: 'pm' })
  assert.equal(released.body.status, 'released')
  const unknown = await api.handleApi({ method: 'GET', pathname: '/nope', role: 'pm' })
  assert.equal(unknown.status, 404)
})

test('bootstrap identity is idempotent and role normalisation stays stable', () => {
  identity.ensureBootstrap()
  identity.ensureBootstrap()
  const projects = store.all('SELECT * FROM projects')
  assert.ok(projects.length >= 1)
  assert.equal(identity.normalizeRole('评审人'), 'reviewer')
  assert.equal(identity.normalizeRole(undefined), 'pm')
  void seedUser
})
