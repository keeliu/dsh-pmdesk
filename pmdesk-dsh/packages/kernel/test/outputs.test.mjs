import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, api, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'

const outputs = await import('../src/server/services/outputs.mjs')

const pm = seedUser({ id: 'U-PM', name: '林产品', role: 'pm' })
const project = seedProject({ code: 'WP', name: '输出物项目', scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')

const requirement = seedRequirement(project, { title: '客户资料导出' })
store.run('UPDATE requirements SET code = ? WHERE id = ?', 'REQ-WP-0001', requirement.id)

function seedVersions() {
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-T-1',
    requirement.id,
    1,
    JSON.stringify({
      description: '导出客户资料',
      flows: ['筛选', '导出'],
      functions: [{ name: '导出客户资料' }],
      rules: ['仅导出本部门数据'],
      integration: 'CRM 客户主数据',
      acceptance: '一次导出 1000 条',
    }),
    '首版',
    pm.id,
    store.now(),
  )
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'SPEC-T-1',
    requirement.id,
    1,
    '# 需求分析说明书\n',
    '<!doctype html><html><body><section class="req-chapter" id="overview">ok</section></body></html>',
    1,
    1,
    'published',
    pm.id,
    store.now(),
  )
  store.run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'PT-T-1',
    requirement.id,
    1,
    JSON.stringify([{ name: '列表页', functions: [{ name: '导出' }] }, { name: '结果页', functions: [{ name: '查看' }] }]),
    'confirmed',
    1,
    pm.id,
    store.now(),
  )
  store.run(
    'INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, source_json, html, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'FC-T-1',
    requirement.id,
    1,
    'workflow',
    '{}',
    '<!doctype html><html><body>flow</body></html>',
    store.now(),
    store.now(),
  )
}

seedVersions()

test('sync writes Markdown, HTML spec, prototype pages and the flowchart into the workspace', () => {
  const files = outputs.syncRequirementOutputs(requirement.id)
  const kinds = files.map((item) => item.kind).sort()
  assert.deepEqual(kinds, ['analysis', 'flowchart', 'prototype', 'prototype', 'spec', 'spec-md'])

  const analysis = files.find((item) => item.kind === 'analysis')
  assert.equal(analysis.relPath, '04-analysis/REQ-WP-0001-需求分析-v1.md')
  const markdown = fs.readFileSync(analysis.absPath, 'utf8')
  assert.match(markdown, /^# REQ-WP-0001 客户资料导出/)
  assert.match(markdown, /## 功能清单/)
  assert.match(markdown, /## 验收口径/)

  const spec = files.find((item) => item.kind === 'spec')
  assert.ok(spec.absPath.endsWith('.html'))
  assert.match(fs.readFileSync(spec.absPath, 'utf8'), /class="req-chapter"/)

  const pages = files.filter((item) => item.kind === 'prototype').map((item) => item.relPath).sort()
  assert.deepEqual(pages, [
    '06-prototypes/pages/列表页.html',
    '06-prototypes/pages/结果页.html',
  ])

  const workspace = outputs.projectWorkspace(project.id)
  for (const item of files) {
    assert.ok(item.absPath.startsWith(workspace), item.absPath + ' escapes the workspace')
    assert.ok(fs.existsSync(item.absPath), item.absPath + ' was not written')
  }
})

test('sync is idempotent and rewriting a version keeps one row per path', () => {
  outputs.syncRequirementOutputs(requirement.id)
  const before = outputs.listOutputs(requirement.id)
  outputs.syncRequirementOutputs(requirement.id)
  const after = outputs.listOutputs(requirement.id)
  assert.equal(after.length, before.length)
  assert.deepEqual(after.map((item) => item.id).sort(), before.map((item) => item.id).sort())
})

test('project outputs join the requirement code and the bound session', async () => {
  store.run('INSERT INTO requirement_sessions (requirement_id, session_id, created_at, created_by) VALUES (?,?,?,?)',
    requirement.id, 'pmdesk-' + requirement.id, store.now(), pm.id)
  const files = await api.handleApi({ method: 'GET', pathname: 'projects/' + project.id + '/outputs', query: {}, body: null, role: 'pm' })
  assert.equal(files.status, 200)
  const rows = files.body.outputs
  assert.ok(rows.length >= 6)
  assert.equal(rows[0].code, 'REQ-WP-0001')
  assert.equal(rows[0].sessionId, 'pmdesk-' + requirement.id)
})

test('the requirement outputs route lists files and the sync route regenerates them', async () => {
  const listed = await api.handleApi({ method: 'GET', pathname: 'requirements/' + requirement.id + '/outputs', query: {}, body: null, role: 'pm' })
  assert.equal(listed.status, 200)
  assert.ok(listed.body.outputs.length >= 6)
  assert.equal(listed.body.sessionId, 'pmdesk-' + requirement.id)

  fs.rmSync(path.join(outputs.projectWorkspace(project.id), 'outputs'), { recursive: true, force: true })
  const synced = await api.handleApi({ method: 'POST', pathname: 'requirements/' + requirement.id + '/outputs/sync', query: {}, body: {}, role: 'pm' })
  assert.equal(synced.status, 200)
  assert.ok(synced.body.outputs.length >= 6)
  for (const item of synced.body.outputs) assert.ok(fs.existsSync(item.absPath))
})

test('detail and dossier expose the artifact list', async () => {
  const detail = await api.handleApi({ method: 'GET', pathname: 'requirements/' + requirement.id, query: {}, body: null, role: 'pm' })
  assert.equal(detail.status, 200)
  assert.ok(Array.isArray(detail.body.outputs))
  assert.ok(detail.body.outputs.length >= 6)

  const dossier = await api.handleApi({ method: 'GET', pathname: 'requirements/' + requirement.id + '/dossier', query: {}, body: null, role: 'pm' })
  assert.equal(dossier.status, 200)
  assert.ok(dossier.body.outputs.length >= 6)
})

test('an unknown requirement has nothing to sync', async () => {
  assert.deepEqual(outputs.syncRequirementOutputs('R-missing'), [])
  const missing = await api.handleApi({ method: 'GET', pathname: 'requirements/R-missing/outputs', query: {}, body: null, role: 'pm' })
  assert.equal(missing.status, 404)
})

function fileOf(kind) {
  return outputs.listOutputs(requirement.id).find((item) => item.kind === kind)
}

test('annotatable html artifacts get an .annotated.html sibling with the relPath pageId, others do not', () => {
  const workspace = outputs.projectWorkspace(project.id)
  const sibling = (relPath) => path.join(workspace, relPath.replace(/\.html?$/i, '.annotated.html'))
  const files = outputs.listOutputs(requirement.id)

  const spec = files.find((item) => item.kind === 'spec')
  assert.ok(fs.existsSync(sibling(spec.relPath)), 'spec annotated copy missing')
  assert.match(fs.readFileSync(sibling(spec.relPath), 'utf8'), /__ANNOT_RUNTIME__/)
  assert.match(fs.readFileSync(sibling(spec.relPath), 'utf8'), new RegExp(spec.relPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

  const flow = files.find((item) => item.kind === 'flowchart')
  assert.ok(fs.existsSync(sibling(flow.relPath)), 'flowchart annotated copy missing')

  const page = files.find((item) => item.kind === 'prototype')
  assert.ok(fs.existsSync(sibling(page.relPath)), 'prototype page annotated copy missing')

  const analysis = files.find((item) => item.kind === 'analysis')
  assert.match(analysis.relPath, /\.md$/)
  const md = files.find((item) => item.kind === 'spec-md')
  assert.match(md.relPath, /\.md$/)

  const annotatedCount = files.filter((item) => /\.html?$/i.test(item.relPath) && fs.existsSync(sibling(item.relPath))).length
  assert.equal(annotatedCount, 4, 'every html artifact (spec, flowchart, 2 prototype pages) must have exactly one annotated copy')
})

test('regenerating a synced artifact repairs a missing annotated copy without new rows', () => {
  const files = outputs.listOutputs(requirement.id)
  const spec = files.find((item) => item.kind === 'spec')
  const sibling = spec.absPath.replace(/\.html?$/i, '.annotated.html')
  fs.rmSync(sibling, { force: true })
  outputs.syncRequirementOutputs(requirement.id)
  assert.ok(fs.existsSync(sibling), 'annotated copy was not repaired on resync')
  const after = outputs.listOutputs(requirement.id)
  assert.equal(after.length, files.length)
})

test('the annotated preview route injects the layer and switches to the prototype CSP', async () => {
  const file = fileOf('spec')
  const plain = await api.handleApi({ method: 'GET', pathname: 'previews/output/' + file.id, query: {}, body: null, role: 'pm' })
  assert.equal(plain.status, 200)
  assert.ok(!/__ANNOT_RUNTIME__/.test(plain.body))
  const annotated = await api.handleApi({ method: 'GET', pathname: 'previews/output/' + file.id, query: { annotated: '1' }, body: null, role: 'pm' })
  assert.equal(annotated.status, 200)
  assert.match(annotated.body, /__ANNOT_RUNTIME__/)
  assert.match(annotated.headers['content-security-policy'], /script-src 'unsafe-inline'/)
  assert.match(annotated.body, new RegExp(file.relPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('the markdown artifact can be read back verbatim', async () => {
  const file = fileOf('analysis')
  const read = await api.handleApi({ method: 'GET', pathname: 'outputs/' + file.id, query: {}, body: null, role: 'pm' })
  assert.equal(read.status, 200)
  assert.equal(read.body.output.editable, true)
  assert.match(read.body.output.content, /^# REQ-WP-0001 客户资料导出/)
  assert.equal(read.body.output.relPath, file.relPath)
})

test('html artifacts are readable but not editable', async () => {
  const file = fileOf('spec')
  const read = await api.handleApi({ method: 'GET', pathname: 'outputs/' + file.id, query: {}, body: null, role: 'pm' })
  assert.equal(read.status, 200)
  assert.equal(read.body.output.editable, false)

  const write = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: '<html></html>' }, role: 'pm' })
  assert.equal(write.status, 400)
  assert.equal(write.body.code, 'OUTPUT_READONLY')
})

test('saving a markdown edit rewrites the file and records an event and an audit', async () => {
  const file = fileOf('analysis')
  const next = '# REQ-WP-0001 客户资料导出\n\n## 业务规则\n\n- 手工补充：仅导出本部门数据\n'
  const saved = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: next }, role: 'pm' })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.output.edited, true)

  assert.equal(fs.readFileSync(file.absPath, 'utf8'), next)
  const event = store.get("SELECT * FROM events WHERE type = 'output-edit' ORDER BY rowid DESC LIMIT 1")
  assert.ok(event)
  assert.equal(event.requirement_id, requirement.id)
  const audit = store.get("SELECT * FROM audits WHERE action = 'output.edit' ORDER BY rowid DESC LIMIT 1")
  assert.ok(audit)
  assert.equal(audit.object_id, file.id)
})

test('editing requires the pm or admin role', async () => {
  const file = fileOf('analysis')
  const denied = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: '# x' }, role: 'developer' })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'OUTPUT_FORBIDDEN')

  const admin = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: '# x' }, role: 'admin' })
  assert.equal(admin.status, 200)
  assert.equal(admin.body.output.edited, true)
})

test('the edited flag survives a resync of the same version', async () => {
  const file = fileOf('analysis')
  outputs.syncRequirementOutputs(requirement.id)
  const after = outputs.listOutputs(requirement.id).find((item) => item.id === file.id)
  assert.equal(after.edited, true)
  const read = await api.handleApi({ method: 'GET', pathname: 'outputs/' + after.id, query: {}, body: null, role: 'pm' })
  assert.match(read.body.output.content, /^# REQ-WP-0001/)
})

test('oversized documents are refused', async () => {
  const file = fileOf('analysis')
  const huge = 'x'.repeat(513 * 1024)
  const refused = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: huge }, role: 'pm' })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.code, 'OUTPUT_TOO_LARGE')
})

test('a stale save is refused with 409 and leaves the file untouched', async () => {
  const project = seedProject({ name: '并发项目', code: 'RACE' + Math.floor(Math.random() * 900 + 100) })
  const requirement = seedRequirement(project, { title: '并发编辑需求' })
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-RACE-1', requirement.id, 1,
    JSON.stringify({ description: '并发', flows: ['a'], functions: [{ name: '导出并发' }], acceptance: 'ok' }),
    '首版', pm.id, store.now(),
  )
  await api.handleApi({ method: 'POST', pathname: 'requirements/' + requirement.id + '/outputs/sync', query: {}, body: {}, role: 'pm' })
  const list = await api.handleApi({ method: 'GET', pathname: 'requirements/' + requirement.id + '/outputs', query: {}, body: null, role: 'pm' })
  const file = (list.body.outputs || []).find((item) => item.kind === 'analysis')
  const first = await api.handleApi({ method: 'GET', pathname: 'outputs/' + file.id, query: {}, body: null, role: 'pm' })
  const base = first.body.output.updatedAt
  const saved = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: first.body.output.content + '\n- 甲\n', baseUpdatedAt: base }, role: 'pm' })
  assert.equal(saved.status, 200)
  const stale = await api.handleApi({ method: 'PUT', pathname: 'outputs/' + file.id, query: {}, body: { content: '# 覆盖别人\n', baseUpdatedAt: base }, role: 'pm' })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'OUTPUT_CONFLICT')
  assert.ok(stale.body.output.content.includes('- 甲'))
  const after = await api.handleApi({ method: 'GET', pathname: 'outputs/' + file.id, query: {}, body: null, role: 'pm' })
  assert.ok(after.body.output.content.includes('- 甲'))
  assert.ok(!after.body.output.content.includes('覆盖别人'))
})

test('repeating a sync keeps the same rows and contract directory', async () => {
  const project2 = seedProject({ name: '重复项目', code: 'RPT' + Math.floor(Math.random() * 900 + 100) })
  const requirement = seedRequirement(project2, { title: '重复同步需求' })
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-RPT-1', requirement.id, 1,
    JSON.stringify({ description: '重复', flows: ['b'], functions: [{ name: '重复同步' }], acceptance: 'ok' }),
    '首版', pm.id, store.now(),
  )
  const first = await api.handleApi({ method: 'POST', pathname: 'requirements/' + requirement.id + '/outputs/sync', query: {}, body: {}, role: 'pm' })
  const second = await api.handleApi({ method: 'POST', pathname: 'requirements/' + requirement.id + '/outputs/sync', query: {}, body: {}, role: 'pm' })
  assert.equal((first.body.outputs || []).length, (second.body.outputs || []).length)
  for (const row of second.body.outputs || []) {
    assert.match(row.relPath, /^(04-analysis|06-prototypes|07-deliverables|05-visuals)\//)
  }
})
