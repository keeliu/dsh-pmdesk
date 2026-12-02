/**
 * Iteration spec artifacts: one generation freezes Markdown, Word and HTML
 * (PDF is best-effort), registers one output row per format and records the
 * chosen skill in the snapshot. Exporting reads the frozen file back.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

process.env.PMDESK_SKIP_SEED = '1'

const { store, seedUser, seedRequirement } = await import('./helpers.mjs')
const projects = await import('../src/server/services/projects.mjs')
const iterations = await import('../src/server/services/iterations.mjs')
const iterationSpec = await import('../src/server/services/iteration-spec.mjs')
const specExport = await import('../src/server/services/spec-export.mjs')
const outputs = await import('../src/server/services/outputs.mjs')

const { run, get, all, uid, now } = store
const user = seedUser()
const actor = { id: user.id, role: 'pm' }

function fixture() {
  const project = projects.createProject({ name: `说明书格式-${Math.random().toString(36).slice(2, 7)}` }, actor).project
  const iteration = iterations.createIteration(project.id, {
    name: '迭代格式验证',
    goal: '产出四格式说明书',
    startDate: '2026-11-01',
    endDate: '2026-11-14',
    capacityDays: 10,
  }, actor).iteration
  const requirement = seedRequirement(project, { title: '批量导入客户资料', status: '待开发' })
  run(
    'UPDATE requirements SET code = ?, owner_id = ?, priority_json = ? WHERE id = ?',
    'REQ-FMT-001', user.id, JSON.stringify({ estimateDays: 3 }), requirement.id,
  )
  run(
    `INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, created_by, created_at)
     VALUES (?,?,?,?,?,?)`,
    uid('RQV-'), requirement.id, 1,
    JSON.stringify({
      description: '客户资料支持批量导入并去重',
      flows: ['上传文件', '校验字段', '确认入库'],
      functions: [{ name: '导入模板下载', acceptance: '模板字段齐全' }],
      rules: ['同一客户编码只保留一条'],
      integration: '对接客户主数据服务',
      acceptance: '导入 1000 条耗时小于 60 秒',
    }),
    user.id, now(),
  )
  iterations.assignRequirement(iteration.id, requirement.id, actor)
  return { project, iteration, requirement }
}

test('one generation freezes md/docx/html and registers one output per format', async () => {
  const { project, iteration } = fixture()
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { pdf: false })
  assert.equal(spec.mode, 'template')
  assert.equal(spec.skillSlug, 'builtin-iteration-template')
  assert.equal(spec.formats.md.ok, true)
  assert.equal(spec.formats.docx.ok, true)
  assert.equal(spec.formats.html.ok, true)
  assert.equal(spec.formats.pdf, undefined)

  const row = get('SELECT * FROM iteration_specs WHERE id = ?', spec.id)
  const snapshot = JSON.parse(row.source_json)
  assert.equal(snapshot.skillSelection, null)
  assert.match(row.markdown, /## 3\. 需求说明/)
  assert.match(row.markdown, /批量导入客户资料/)
  assert.match(row.markdown, /导入 1000 条耗时小于 60 秒/)
  assert.match(row.markdown, /\| REQ-FMT-001 \|/)

  const rows = all("SELECT * FROM output_files WHERE kind = 'iteration-spec' AND ref_id LIKE ?", `%${spec.id}%`)
  assert.equal(rows.length, 3)
  const kinds = rows.map((item) => path.extname(item.rel_path)).sort()
  assert.deepEqual(kinds, ['.docx', '.html', '.md'])
  for (const item of rows) assert.ok(fs.existsSync(item.abs_path), `${item.rel_path} missing on disk`)
  const root = outputs.projectWorkspace(project.id)
  for (const item of rows) assert.ok(item.abs_path.startsWith(root))
})

test('export prefers the frozen file recorded at generation time', async () => {
  const { iteration } = fixture()
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { pdf: false })
  const md = await specExport.exportIterationSpec(spec.id, 'md')
  const docx = await specExport.exportIterationSpec(spec.id, 'docx')
  const html = await specExport.exportIterationSpec(spec.id, 'html')
  assert.equal(md.body.subarray(0, 1).toString(), '#')
  assert.equal(docx.body.subarray(0, 2).toString(), 'PK')
  assert.match(html.body.toString(), /<!doctype html>/)
  assert.equal(md.body.length, spec.formats.md.bytes)
  assert.equal(docx.body.length, spec.formats.docx.bytes)
})

test('a bound spec skill replaces the builtin template and is recorded', async () => {
  const { project, iteration } = fixture()
  const stamp = now()
  run(
    `INSERT INTO skills (id, slug, name, version, description, prompt_template, enabled, created_at)
     VALUES (?,?,?,?,?,?,1,?)`,
    uid('SK-'), 'prd-assemble', 'PRD 组装', '2.1.0', '组装说明书', 'prompt body', stamp,
  )
  const skill = get("SELECT id FROM skills WHERE slug = 'prd-assemble'")
  const bindingId = uid('PSK-')
  run(
    `INSERT INTO project_skills (id, project_id, skill_id, source_type, stages_json, enabled, created_by, created_at)
     VALUES (?,?,?,?,?,1,?,?)`,
    bindingId, project.id, skill.id, 'project', '["spec"]', user.id, stamp,
  )
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  assert.equal(spec.mode, 'skill')
  assert.equal(spec.skillSlug, 'prd-assemble')
  assert.equal(spec.skillVersion, '2.1.0')
  const row = get('SELECT * FROM iteration_specs WHERE id = ?', spec.id)
  assert.match(row.html, /prd-assemble@2\.1\.0/)
  assert.equal(JSON.parse(row.source_json).skillSelection.slug, 'prd-assemble')
})
