import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { store, views, api, identity, docs, deliverables, seedProject, seedRequirement, addMember, seedUser, eventsOf } from './helpers.mjs'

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

test('requirement rows expose pool columns and filter by involved app', () => {
  const p = project()
  seedUser({ id: 'U-PM2', name: '钱产品' })
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'APPX-POOL', p.id, 'APP-0001', '发票中心', 'application', '', 'x', 'active', store.now(), store.now(),
  )
  const target = seedRequirement(p, {
    title: '发票开具',
    involved_apps_json: JSON.stringify([{ name: '发票中心' }, { name: '外部税局', kind: 'external' }]),
  })
  store.run('UPDATE requirements SET roles_json = ? WHERE id = ?', JSON.stringify({ pm: 'U-PM2' }), target.id)
  store.run('UPDATE requirements SET milestones_json = ? WHERE id = ?', JSON.stringify({ plan: { submittedAt: '2020-01-01' } }), target.id)
  seedRequirement(p, { title: '其它需求' })
  store.run("INSERT INTO suggestions (id, review_id, requirement_id, seq, title, status, created_at) VALUES ('S-POOL-1','RV-1',?,1,'建议一','待处理',?)", target.id, store.now())
  store.run("INSERT INTO suggestions (id, review_id, requirement_id, seq, title, status, created_at) VALUES ('S-POOL-2','RV-1',?,2,'建议二','已闭环',?)", target.id, store.now())

  const all = views.requirementRows(p.id)
  const row = all.requirements.find((item) => item.id === target.id)
  assert.equal(row.productManager, '钱产品')
  assert.deepEqual(row.involvedApps.map((item) => item.name), ['发票中心', '外部税局'])
  assert.equal(row.involvedApps[0].external, false)
  assert.equal(row.involvedApps[1].external, true)
  assert.equal(row.openSuggestions, 1)
  assert.equal(row.milestone.state, 'overdue')
  assert.equal(row.milestone.label, '开发完成逾期')
  assert.ok(row.updatedAt)
  assert.equal(all.apps.length, 1)

  const filtered = views.requirementRows(p.id, { app: '发票中心' })
  assert.equal(filtered.total, 1)
  assert.equal(filtered.requirements[0].id, target.id)
  assert.equal(views.requirementRows(p.id, { app: '未登记应用' }).total, 0)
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
  assert.deepEqual(updated.systemScope.applications, ['CRM'])
  assert.deepEqual(updated.systemScope.platforms, [])
  assert.equal(updated.synced.length, 1)
  assert.equal(updated.synced[0].name, 'CRM')
  const apps = store.all('SELECT name, type FROM applications WHERE project_id = ?', p.id)
  // The profile scope only names applications; type / description stay for
  // settings → 应用管理 to fill in later.
  assert.deepEqual(apps.map((item) => [item.name, item.type]), [['CRM', '']])
  const again = views.updateProjectProfile(p.id, { systemScope: { applications: ['CRM', '发票中心'] } }, pm)
  assert.equal(again.synced.length, 1)
  assert.equal(again.synced[0].name, '发票中心')
  const audits = store.all("SELECT * FROM audits WHERE object_type = 'project' AND object_id = ?", p.id)
  assert.equal(audits.length, 2)
  assert.ok(audits.every((row) => row.action === 'project.profile.update'))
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

test('overview adds totals, the active iteration, risks, events and a summary', () => {
  const p = project()
  const today = new Date()
  const iso = (offset) => {
    const date = new Date(today.getTime() + offset * 24 * 3600 * 1000)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-OV', p.id, 'S1', '', iso(-2), iso(6), 10, 'active', store.now(),
  )
  const late = seedRequirement(p, { title: '逾期里程碑', status: '开发中', milestones_json: JSON.stringify({ plan: { submittedAt: '2020-01-01' } }) })
  store.run('UPDATE requirements SET iteration_id = ? WHERE id = ?', 'IT-OV', late.id)
  const data = views.overview(p.id)
  assert.equal(data.totals.total, 1)
  assert.equal(data.activeIteration.name, 'S1')
  assert.equal(data.activeIteration.requirementCount, 1)
  assert.ok(data.activeIteration.usedDays >= 1 && data.activeIteration.usedDays <= data.activeIteration.totalDays)
  assert.ok(data.risks.some((item) => item.type === 'milestone' && item.level === 'mid'))
  assert.ok(data.summary.lines.length >= 3)
  assert.ok(Array.isArray(data.recentEvents))
})

test('deliverables expose the seven categories and include uploaded documents', () => {
  const p = project()
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', store.dataRoot + '/projects/' + p.id, p.id)
  const uploaded = docs.saveProjectDoc(p.id, {
    section: 'functions', name: '功能清单.md', contentBase64: Buffer.from('# 功能清单\n- 导入').toString('base64'),
  })
  assert.equal(uploaded.section, 'functions')
  const design = docs.saveProjectDoc(p.id, {
    section: 'design', name: '设计规范.md', contentBase64: Buffer.from('# 设计规范').toString('base64'),
  })
  assert.ok(design.relPath.includes('设计规范'))

  const all = deliverables.listDeliverables(p.id, { category: 'all', limit: 50 })
  assert.deepEqual(Object.keys(all.counts), ['all', 'flowchart', 'prototype', 'spec', 'feature-list', 'manual', 'other'])
  assert.equal(all.counts.all, 2)
  assert.equal(all.counts['feature-list'], 1)
  assert.equal(all.counts.other, 1)

  const functions = deliverables.listDeliverables(p.id, { category: 'feature-list', limit: 50 })
  assert.equal(functions.total, 1)
  // Switching tabs must not zero the other tabs' counters.
  assert.equal(functions.counts.all, 2)
  assert.equal(functions.counts['feature-list'], 1)
  assert.equal(functions.counts.other, 1)
  assert.equal(functions.items[0].kindLabel, '功能清单')
  assert.equal(functions.items[0].doc.previewable, true)
  assert.equal(functions.items[0].requirementId, null)

  const manual = deliverables.listDeliverables(p.id, { category: 'manual', limit: 50 })
  assert.equal(manual.total, 0)

  const badExt = () => docs.saveProjectDoc(p.id, { section: 'functions', name: '程序.exe', contentBase64: Buffer.from('x').toString('base64') })
  assert.throws(badExt, /不支持的文件类型/)
  const reuploaded = docs.saveProjectDoc(p.id, { section: 'functions', name: '功能清单.md', contentBase64: Buffer.from('# v2').toString('base64') })
  assert.ok(reuploaded.backup && reuploaded.backup.includes('.history'))
})

test('design docs accept raster images but not SVG, and images stay preview-only', async () => {
  const p = project()
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', store.dataRoot + '/projects/' + p.id, p.id)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const saved = docs.saveProjectDoc(p.id, { section: 'design', name: '界面标注.png', contentBase64: png.toString('base64') })
  assert.ok(saved.relPath.endsWith('界面标注.png'))

  const svg = () => docs.saveProjectDoc(p.id, { section: 'design', name: '图标.svg', contentBase64: Buffer.from('<svg/>').toString('base64') })
  assert.throws(svg, /不支持的文件类型/)

  const listed = docs.listProjectDocs(p.id)
  const image = listed.sections.design.items.find((item) => item.name === '界面标注.png')
  assert.equal(image.previewable, true)
  assert.equal(image.readable, false)

  const response = await api.handleApi({
    method: 'GET',
    pathname: '/previews/doc',
    query: { projectId: p.id, path: saved.relPath },
    role: 'pm',
  })
  assert.equal(response.status, 200)
  assert.match(response.raw, /^image\/png/)
  assert.equal(Buffer.compare(Buffer.from(response.body), png), 0)
})

test('previews/doc resolves the application scope from the path when applicationId is absent', async () => {
  const p = project()
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', store.dataRoot + '/projects/' + p.id, p.id)
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${p.id}/applications`, role: 'pm',
    body: { name: '收银应用', type: 'android' },
  })
  const app = created.body.application
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>收银操作</w:t></w:r></w:p></w:body></w:document>`
  const body = Buffer.from(zipSync({ 'word/document.xml': strToU8(xml) }, { level: 0 }))
  const saved = docs.saveProjectDoc(p.id, {
    applicationId: app.id, section: 'manual', name: '前台收银操作手册.docx',
    contentBase64: body.toString('base64'),
  })
  assert.equal(saved.relPath, `应用管理/${app.code}/操作手册/前台收银操作手册.docx`)

  const inferred = await api.handleApi({
    method: 'GET',
    pathname: '/previews/doc',
    query: { projectId: p.id, path: saved.relPath },
    role: 'pm',
  })
  assert.equal(inferred.status, 200, inferred.body && inferred.body.error)
  assert.match(inferred.raw, /^text\/html/)
  assert.match(Buffer.from(inferred.body).toString('utf8'), /收银操作/)

  const explicit = await api.handleApi({
    method: 'GET',
    pathname: '/previews/doc',
    query: { projectId: p.id, path: saved.relPath, applicationId: app.id },
    role: 'pm',
  })
  assert.equal(explicit.status, 200)

  const unknownCode = await api.handleApi({
    method: 'GET',
    pathname: '/previews/doc',
    query: { projectId: p.id, path: '应用管理/APP-NOPE/操作手册/前台收银操作手册.docx' },
    role: 'pm',
  })
  assert.equal(unknownCode.status, 400)
  assert.equal(unknownCode.body.code, 'PREVIEW_PATH_INVALID')
})

test('version report lists bundles and a restart flag through the route', async () => {
  const response = await api.handleApi({ method: 'GET', pathname: '/version', role: 'pm' })
  assert.equal(response.status, 200)
  assert.ok(Array.isArray(response.body.bundles))
  const kernel = response.body.bundles.find((item) => item.name === 'pmdesk-kernel')
  assert.ok(kernel && kernel.version)
  assert.equal(typeof response.body.pendingRestart, 'boolean')
  assert.ok(response.body.node)
})

test('project profile reads legacy scope keys and normalizes them', () => {
  const p = project()
  store.run(
    "UPDATE projects SET system_scope_json = ?, enterprise_scope_json = ? WHERE id = ?",
    JSON.stringify({ enterprise: '统一门户', apps: ['CRM', 'OA'] }),
    JSON.stringify({ departments: ['销售管理部'] }),
    p.id,
  )
  const profile = views.projectProfile(p.id)
  assert.deepEqual(profile.systemScope.platforms, ['统一门户'])
  assert.deepEqual(profile.systemScope.applications, ['CRM', 'OA'])
  assert.deepEqual(profile.enterpriseScope.provinceCompanies, ['销售管理部'])
  assert.equal(profile.type, 'product')
})

test('project profile edits the type and conventions but refuses an unknown type', () => {
  const p = project()
  const updated = views.updateProjectProfile(p.id, {
    type: 'platform',
    conventions: { branch: 'feature/*', definitionOfDone: '评审通过' },
  }, pm)
  assert.equal(updated.type, 'platform')
  assert.equal(updated.conventions.branch, 'feature/*')
  assert.throws(() => views.updateProjectProfile(p.id, { type: 'nonsense' }, pm), /项目类型不合法/)
})
