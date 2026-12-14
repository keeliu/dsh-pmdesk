/**
 * Domain services: projects, iterations, iteration specs, skills and
 * deliverables. These cover the write paths added for the DSH workbench; the
 * HTTP surface stays covered by api.test.mjs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

process.env.PMDESK_SKIP_SEED = '1'

const { store, views } = await import('./helpers.mjs')
const { seedUser, seedRequirement } = await import('./helpers.mjs')
const projects = await import('../src/server/services/projects.mjs')
const iterations = await import('../src/server/services/iterations.mjs')
const iterationSpec = await import('../src/server/services/iteration-spec.mjs')
const deliverables = await import('../src/server/services/deliverables.mjs')
const skills = await import('../src/server/services/skills.mjs')
const zip = await import('../src/server/services/zip.mjs')
const frontmatter = await import('../src/server/services/frontmatter.mjs')
const repo = await import('../src/server/repo.mjs')

const { run, get, all, uid, now } = store
const user = seedUser()
const actor = { id: user.id, role: 'pm' }

let seq = 0
function projectFixture(name = '项目') {
  seq += 1
  return projects.createProject({ name: `${name}-${seq}`, description: '测试项目' }, actor).project
}

function iterationFixture(projectId, overrides = {}) {
  return iterations.createIteration(projectId, {
    name: overrides.name || `迭代-${seq}-${Math.random().toString(36).slice(2, 6)}`,
    goal: overrides.goal ?? '交付首个版本',
    startDate: overrides.startDate ?? '2026-11-01',
    endDate: overrides.endDate ?? '2026-11-14',
    capacityDays: overrides.capacityDays ?? 10,
  }, actor).iteration
}

function eligibleRequirement(project, overrides = {}) {
  const requirement = seedRequirement(project, { status: '待开发', ...overrides })
  run(
    'UPDATE requirements SET code = ?, owner_id = ?, priority_json = ? WHERE id = ?',
    overrides.code || 'REQ-TEST-001',
    overrides.owner_id || user.id,
    overrides.priority_json || JSON.stringify({ estimateDays: 3, grade: 'B', score: 80 }),
    requirement.id,
  )
  return get('SELECT * FROM requirements WHERE id = ?', requirement.id)
}

function publishPassingSpec(requirement) {
  const specId = uid('SPEC-')
  run(
    `INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    specId, requirement.id, 1, '# 说明书', '<!doctype html><html lang="zh-CN"><body></body></html>',
    1, 1, 'published', user.id, now(),
  )
  repo.saveSpecQuality({
    requirementId: requirement.id, specId, specVersion: 1, conclusion: 'pass',
    findings: [], checks: [], sources: ['kernel'], createdBy: user.id,
  })
  return specId
}

test('createProject allocates a PRJ code and records the member', () => {
  const result = projects.createProject({ name: '编号项目', description: '带编号' }, actor)
  assert.match(result.project.code, /^PRJ-\d{3}$/)
  assert.equal(result.project.status, 'active')
  assert.ok(get('SELECT * FROM project_members WHERE project_id = ? AND user_id = ?', result.project.id, user.id))
})

test('createProject rejects duplicate names', () => {
  const name = `重名项目-${seq}`
  projects.createProject({ name }, actor)
  assert.throws(() => projects.createProject({ name }, actor), { code: 'PROJECT_NAME_DUPLICATE' })
})

test('createProject rejects invalid custom codes', () => {
  assert.throws(
    () => projects.createProject({ name: `非法编号-${++seq}`, code: 'prj 01' }, actor),
    { code: 'PROJECT_CODE_INVALID' },
  )
})

test('createProject rejects duplicate custom codes', () => {
  const code = `CUSTOM${++seq}`
  projects.createProject({ name: `自定义-${seq}`, code }, actor)
  assert.throws(() => projects.createProject({ name: `自定义二-${++seq}`, code }, actor), { code: 'PROJECT_CODE_DUPLICATE' })
})

test('listProjects hides other projects from non-members but shows them to admins', () => {
  const mine = projectFixture('成员项目')
  const other = projects.createProject({ name: `他人项目-${++seq}` }, actor).project
  store.run('DELETE FROM project_members WHERE project_id = ?', other.id)
  const list = projects.listProjects(user)
  assert.ok(list.some((item) => item.id === mine.id))
  assert.ok(!list.some((item) => item.id === other.id))
  const adminList = projects.listProjects({ id: 'U-ADMIN', role: 'admin' })
  assert.ok(adminList.some((item) => item.id === other.id))
})

test('archive hides a project until restore and touch updates last_opened_at', () => {
  const project = projectFixture('归档项目')
  projects.archiveProject(project.id, actor)
  assert.ok(!projects.listProjects(user).some((item) => item.id === project.id))
  assert.ok(projects.listProjects(user, { includeArchived: true }).some((item) => item.id === project.id))
  projects.restoreProject(project.id, actor)
  projects.touchProject(project.id)
  assert.ok(get('SELECT last_opened_at FROM projects WHERE id = ?', project.id).last_opened_at)
})

test('updateProjectBasics renames free projects and rejects duplicates', () => {
  const first = projectFixture('重命名')
  const second = projectFixture('重命名二')
  assert.equal(projects.updateProjectBasics(second.id, { name: `改名-${++seq}` }, actor).name.startsWith('改名'), true)
  assert.throws(() => projects.updateProjectBasics(second.id, { name: first.name }, actor), { code: 'PROJECT_NAME_DUPLICATE' })
})

test('projectDetail reports members, iterations and bound skills', () => {
  const project = projectFixture('详情项目')
  iterationFixture(project.id)
  const detail = projects.projectDetail(project.id)
  assert.equal(detail.members.length, 1)
  assert.equal(detail.iterations.length, 1)
  assert.equal(typeof detail.skills.bound, 'number')
})

test('createIteration allocates per-project ITR codes', () => {
  const project = projectFixture('迭代编号')
  const first = iterationFixture(project.id, { name: '迭代一' })
  const second = iterationFixture(project.id, { name: '迭代二' })
  assert.equal(first.code, 'ITR-001')
  assert.equal(second.code, 'ITR-002')
  assert.equal(first.status, 'planning')
})

test('createIteration validates names, dates and capacity', () => {
  const project = projectFixture('迭代校验')
  assert.throws(() => iterations.createIteration(project.id, { name: '' }, actor), { code: 'ITERATION_NAME_REQUIRED' })
  assert.throws(
    () => iterations.createIteration(project.id, { name: `日期-${++seq}`, startDate: '2026-11-10', endDate: '2026-11-01' }, actor),
    { code: 'ITERATION_DATE_INVALID' },
  )
  assert.throws(
    () => iterations.createIteration(project.id, { name: `容量-${++seq}`, capacityDays: -1 }, actor),
    { code: 'ITERATION_CAPACITY_INVALID' },
  )
})

test('updateIteration edits planning iterations and locks released ones', () => {
  const project = projectFixture('迭代编辑')
  const iteration = iterationFixture(project.id)
  const updated = iterations.updateIteration(iteration.id, { goal: '新目标', capacityDays: 12 }, actor).iteration
  assert.equal(updated.goal, '新目标')
  assert.equal(updated.capacityDays, 12)
  run("UPDATE iterations SET status = 'released' WHERE id = ?", iteration.id)
  assert.throws(() => iterations.updateIteration(iteration.id, { goal: '锁定' }, actor), { code: 'ITERATION_LOCKED' })
})

test('candidates include unplanned requirements from 待需求分析 onwards', () => {
  const project = projectFixture('候选')
  const iteration = iterationFixture(project.id)
  seedRequirement(project, { status: '需求调研中', title: '待澄清需求' })
  const early = seedRequirement(project, { status: '待需求分析', title: '待分析需求' })
  const eligible = eligibleRequirement(project, { title: '可排期需求' })
  seedRequirement(project, { status: '已关闭', title: '已关闭需求' })
  const list = iterations.candidates(project.id, iteration.id)
  assert.deepEqual(list.map((item) => item.id).sort(), [early.id, eligible.id].sort())
})

test('assignRequirement refuses requirements still in clarification', () => {
  const project = projectFixture('分配拒绝')
  const iteration = iterationFixture(project.id)
  const early = seedRequirement(project, { status: '需求调研中' })
  assert.throws(() => iterations.assignRequirement(iteration.id, early.id, actor), { code: 'REQUIREMENT_NOT_READY' })
  const analyzing = seedRequirement(project, { status: '需求分析中' })
  const detail = iterations.assignRequirement(iteration.id, analyzing.id, actor)
  assert.equal(detail.requirements.length, 1)
})

test('assignRequirement and unassignRequirement move the requirement', () => {
  const project = projectFixture('分配')
  const iteration = iterationFixture(project.id)
  const requirement = eligibleRequirement(project)
  const detail = iterations.assignRequirement(iteration.id, requirement.id, actor)
  assert.equal(detail.requirements.length, 1)
  assert.equal(get('SELECT iteration_id FROM requirements WHERE id = ?', requirement.id).iteration_id, iteration.id)
  const cleared = iterations.unassignRequirement(iteration.id, requirement.id, actor)
  assert.equal(cleared.requirements.length, 0)
})

test('iterationDetail reports planned days and over-capacity plans', () => {
  const project = projectFixture('容量')
  const iteration = iterationFixture(project.id, { capacityDays: 2 })
  const requirement = eligibleRequirement(project, { priority_json: JSON.stringify({ estimateDays: 5 }) })
  iterations.assignRequirement(iteration.id, requirement.id, actor)
  const detail = iterations.iterationDetail(iteration.id)
  assert.equal(detail.plannedDays, 5)
  assert.equal(detail.remainingDays, 0)
  assert.equal(detail.overCapacity, true)
  assert.equal(detail.canRelease, false)
})

test('closeIteration only closes released iterations', () => {
  const project = projectFixture('关闭')
  const iteration = iterationFixture(project.id)
  assert.throws(() => iterations.closeIteration(iteration.id, actor), { code: 'ITERATION_NOT_RELEASED' })
  run("UPDATE iterations SET status = 'released' WHERE id = ?", iteration.id)
  const closed = iterations.closeIteration(iteration.id, actor).iteration
  assert.equal(closed.status, 'closed')
})

test('iterationStats groups requirements by status', () => {
  const project = projectFixture('统计')
  const iteration = iterationFixture(project.id)
  const first = eligibleRequirement(project, { code: 'REQ-STAT-1' })
  const second = eligibleRequirement(project, { code: 'REQ-STAT-2' })
  iterations.assignRequirement(iteration.id, first.id, actor)
  iterations.assignRequirement(iteration.id, second.id, actor)
  const stats = iterations.iterationStats(iteration.id)
  assert.deepEqual(stats.statusDistribution, [{ status: '待开发', count: 2 }])
})

test('generateIterationSpec records missing fields and increments versions', async () => {
  const project = projectFixture('说明书')
  const iteration = iterationFixture(project.id, { goal: '', startDate: '', endDate: '', capacityDays: 0 })
  const first = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  assert.equal(first.version, 1)
  assert.equal(first.status, 'draft')
  assert.ok(first.missing.length >= 4)
  const second = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  assert.equal(second.version, 2)
})

test('publishIterationSpec refuses incomplete drafts', async () => {
  const project = projectFixture('说明书发布')
  const iteration = iterationFixture(project.id, { goal: '', capacityDays: 0 })
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  assert.throws(() => iterationSpec.publishIterationSpec(spec.id, actor), { code: 'ITERATION_SPEC_INCOMPLETE' })
})

test('publishIterationSpec publishes a complete draft and renders HTML', async () => {
  const project = projectFixture('完整说明书')
  const iteration = iterationFixture(project.id, { capacityDays: 10 })
  const requirement = eligibleRequirement(project)
  publishPassingSpec(requirement)
  iterations.assignRequirement(iteration.id, requirement.id, actor)
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  assert.equal(spec.missing.length, 0)
  const published = iterationSpec.publishIterationSpec(spec.id, actor)
  assert.equal(published.status, 'published')
  assert.ok(published.publishedAt)
  const content = iterationSpec.iterationSpecContent(spec.id)
  assert.match(content.markdown, /迭代说明书/)
  assert.match(content.html, /<!doctype html>/)
  assert.ok(!content.html.includes('<script'))
})

test('publishIterationSpec refuses requirements whose spec quality has not passed', async () => {
  const project = projectFixture('质检闸门')
  const iteration = iterationFixture(project.id, { capacityDays: 10 })
  const requirement = eligibleRequirement(project)
  iterations.assignRequirement(iteration.id, requirement.id, actor)
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  const error = (() => { try { iterationSpec.publishIterationSpec(spec.id, actor) } catch (err) { return err } })()
  assert.ok(error)
  assert.equal(error.code, 'ITERATION_SPEC_INCOMPLETE')
  assert.ok((error.details.missing || []).some((item) => item.scope === 'quality'))
})

test('scope changes mark published iteration specs stale', async () => {
  const project = projectFixture('说明书失效')
  const iteration = iterationFixture(project.id, { capacityDays: 10 })
  const requirement = eligibleRequirement(project)
  publishPassingSpec(requirement)
  iterations.assignRequirement(iteration.id, requirement.id, actor)
  const spec = await iterationSpec.generateIterationSpec(iteration.id, actor, { freezeFormats: false })
  iterationSpec.publishIterationSpec(spec.id, actor)
  const extra = eligibleRequirement(project, { code: 'REQ-STALE-2' })
  iterations.assignRequirement(iteration.id, extra.id, actor)
  const row = get('SELECT stale, stale_reason FROM iteration_specs WHERE id = ?', spec.id)
  assert.equal(row.stale, 1)
  assert.match(row.stale_reason, /重新生成/)
})

test('importSkillPack imports the 14 seed skills and records history', () => {
  const zipPath = skills.seedZipPath()
  assert.ok(fs.existsSync(zipPath), `seed zip not found: ${zipPath}`)
  const result = skills.importSkillPack(fs.readFileSync(zipPath), { fileName: 'seed.zip', actor })
  assert.equal(result.skills.length, 14)
  const slugs = skills.listSkills().map((item) => item.slug)
  for (const slug of ['prd-pipeline', 'prd-analysis', 'prd-prototype', 'prd-quality', 'prd-assemble', 'page-annotator']) {
    assert.ok(slugs.includes(slug), `missing skill ${slug}`)
  }
  assert.equal(skills.skillImportHistory()[0].skillCount, 14)
})

test('saveProjectSkills binds stages and materializes whole skill directories', () => {
  const project = projectFixture('技能绑定')
  const result = skills.saveProjectSkills(project.id, [
    { slug: 'prd-analysis', stages: ['analysis'] },
    { slug: 'archify', stages: [] },
  ], actor)
  assert.equal(result.bindings.length, 2)
  const dir = skills.projectSkillDir(project.id, 'prd-analysis')
  assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')))
  assert.ok(!fs.existsSync(skills.projectSkillDir(project.id, 'archify')))
  assert.equal(result.materialize.materialized.includes('prd-analysis'), true)
})

test('rebinding a project removes materialized directories that are no longer bound', () => {
  const project = projectFixture('技能重绑')
  skills.saveProjectSkills(project.id, [{ slug: 'prd-analysis', stages: ['analysis'] }], actor)
  const result = skills.saveProjectSkills(project.id, [{ slug: 'prd-quality', stages: ['review'] }], actor)
  assert.ok(result.materialize.removed.includes('prd-analysis'))
  assert.ok(fs.existsSync(path.join(skills.projectSkillDir(project.id, 'prd-quality'), 'SKILL.md')))
  assert.ok(!fs.existsSync(skills.projectSkillDir(project.id, 'prd-analysis')))
})

test('saveProjectSkills rejects unknown skills and stages', () => {
  const project = projectFixture('技能校验')
  assert.throws(() => skills.saveProjectSkills(project.id, [{ slug: 'no-such-skill', stages: [] }], actor), { code: 'SKILL_NOT_FOUND' })
  assert.throws(
    () => skills.saveProjectSkills(project.id, [{ slug: 'prd-analysis', stages: ['bogus'] }], actor),
    { code: 'STAGE_INVALID' },
  )
})

test('toggleSkill flips the library enabled flag', () => {
  const skill = skills.listSkills().find((item) => item.slug === 'archify')
  const disabled = skills.toggleSkill(skill.id, { enabled: false }, actor)
  assert.equal(disabled.enabled, false)
  assert.equal(skills.toggleSkill(skill.id, { enabled: true }, actor).enabled, true)
})

test('sessionSkillFiles lists materialized skill metadata', () => {
  const project = projectFixture('会话技能')
  skills.saveProjectSkills(project.id, [{ slug: 'prd-analysis', stages: ['analysis'] }], actor)
  const files = skills.sessionSkillFiles(project.id)
  assert.equal(files.length, 1)
  assert.equal(files[0].slug, 'prd-analysis')
  assert.ok(files[0].name)
})

function withSeed(fn) {
  const previous = process.env.PMDESK_SKIP_SEED
  delete process.env.PMDESK_SKIP_SEED
  try {
    return fn()
  } finally {
    if (previous === undefined) delete process.env.PMDESK_SKIP_SEED
    else process.env.PMDESK_SKIP_SEED = previous
  }
}

test('seed pack version comparison and selection pick the highest zip', () => {
  assert.equal(skills.compareVersions('1.4.0', '1.3.1') > 0, true)
  assert.equal(skills.compareVersions('1.3.10', '1.3.9') > 0, true)
  assert.equal(skills.compareVersions('1.4.0', '1.4.0'), 0)
  assert.equal(skills.compareVersions('1.3.1', '1.4.0') < 0, true)
  const file = skills.seedZipPath()
  const match = /v(\d+(?:\.\d+)*)\.zip$/i.exec(path.basename(file))
  assert.ok(match, `unexpected seed file name: ${file}`)
  const info = skills.readSeedManifest(file)
  assert.equal(info.version, match[1])
  assert.equal(info.skillSlugs.length > 0, true)
})

test('readZip normalizes Windows directory entries from the seed pack', () => {
  const entries = zip.readZip(fs.readFileSync(skills.seedZipPath()))
  assert.ok(entries.some((entry) => entry.directory))
  for (const entry of entries) {
    assert.equal(entry.name.includes('\\'), false)
    assert.equal(entry.name.endsWith('/'), entry.directory)
  }
})

test('ensureSeedSkills upgrades stale rows and refreshes bound projects', () => {
  const project = projectFixture('种子升级')
  skills.saveProjectSkills(project.id, [{ slug: 'prd-analysis', stages: ['analysis'] }], actor)
  const info = skills.seedPackInfo()
  run("UPDATE skills SET version = '1.3.1' WHERE slug = 'prd-analysis' AND is_builtin = 0")
  const result = withSeed(() => skills.ensureSeedSkills())
  assert.equal(result.imported, true)
  assert.deepEqual(result.upgradedSlugs, ['prd-analysis'])
  const row = get("SELECT version, pack FROM skills WHERE slug = 'prd-analysis' AND is_builtin = 0")
  assert.equal(row.version, info.version)
  assert.equal(row.pack, info.name)
  assert.ok(result.materialize.projects.includes(project.id))
  const file = path.join(skills.projectSkillDir(project.id, 'prd-analysis'), 'SKILL.md')
  assert.ok(fs.readFileSync(file, 'utf8').length > 100)
})

test('a 1.4.0 library upgrades to 1.5.0 and binds page-annotator to bound projects', () => {
  const project = projectFixture('种子升级补绑')
  skills.saveProjectSkills(project.id, [{ slug: 'prd-analysis', stages: ['analysis'] }], actor)
  const info = skills.seedPackInfo()
  try {
    run("UPDATE skills SET version = '1.4.0' WHERE slug IN ('prd-assemble','prd-design-spec','prd-visuals','prd-prototype','prd-quality','prd-pipeline') AND is_builtin = 0")
    run("DELETE FROM skills WHERE slug = 'page-annotator' AND is_builtin = 0")
    const result = withSeed(() => skills.ensureSeedSkills())
    assert.equal(result.imported, true)
    assert.ok(result.upgradedSlugs.includes('page-annotator'), JSON.stringify(result.upgradedSlugs))
    assert.ok(result.upgradedSlugs.includes('prd-assemble'), JSON.stringify(result.upgradedSlugs))
    assert.ok(result.bound >= 1, JSON.stringify(result.bound))

    const ann = get("SELECT id, version FROM skills WHERE slug = 'page-annotator' AND is_builtin = 0")
    assert.ok(ann, 'page-annotator was not installed')
    assert.equal(ann.version, info.version)
    const binding = get('SELECT * FROM project_skills WHERE project_id = ? AND skill_id = ?', project.id, ann.id)
    assert.ok(binding, 'page-annotator was not bound to the existing project')
    assert.ok(JSON.parse(binding.stages_json).includes('review'))

    const upgraded = get("SELECT version FROM skills WHERE slug = 'prd-assemble' AND is_builtin = 0")
    assert.equal(upgraded.version, info.version)
  } finally {
    run("UPDATE skills SET version = ? WHERE slug IN ('prd-assemble','prd-design-spec','prd-visuals','prd-prototype','prd-quality','prd-pipeline') AND is_builtin = 0", info.version)
  }
})

test('ensureSeedSkills is idempotent once the library matches the seed', () => {
  const historyBefore = skills.skillImportHistory().length
  const result = withSeed(() => skills.ensureSeedSkills())
  assert.equal(result.imported, false)
  assert.equal(result.stale, false)
  assert.equal(result.count, 14)
  assert.equal(skills.skillImportHistory().length, historyBefore)
})

test('ensureSeedSkills keeps a manually installed higher version', () => {
  const info = skills.seedPackInfo()
  try {
    run("UPDATE skills SET pack = 'manual-pack', version = '9.9.9' WHERE slug = 'prd-visuals' AND is_builtin = 0")
    run("UPDATE skills SET version = '1.3.1' WHERE slug = 'prd-quality' AND is_builtin = 0")
    const result = withSeed(() => skills.ensureSeedSkills())
    assert.deepEqual(result.upgradedSlugs, ['prd-quality'])
    assert.ok(result.skipped.includes('prd-visuals'))
    const kept = get("SELECT pack, version FROM skills WHERE slug = 'prd-visuals' AND is_builtin = 0")
    assert.equal(kept.pack, 'manual-pack')
    assert.equal(kept.version, '9.9.9')
    assert.equal(get("SELECT version FROM skills WHERE slug = 'prd-quality' AND is_builtin = 0").version, info.version)
  } finally {
    run('UPDATE skills SET pack = ?, version = ? WHERE slug = ? AND is_builtin = 0', info.name, info.version, 'prd-visuals')
  }
})

test('manual import plus materializeBoundProjects refreshes project files', () => {
  const project = projectFixture('手工导入')
  skills.saveProjectSkills(project.id, [{ slug: 'prd-analysis', stages: ['analysis'] }], actor)
  const file = path.join(skills.projectSkillDir(project.id, 'prd-analysis'), 'SKILL.md')
  fs.writeFileSync(file, 'stale copy')
  const result = skills.importSkillPack(fs.readFileSync(skills.seedZipPath()), { fileName: 'seed.zip', actor })
  assert.equal(result.mode, 'install')
  assert.equal(result.skills.length, 14)
  const materialize = skills.materializeBoundProjects()
  assert.ok(materialize.projects.includes(project.id))
  assert.equal(materialize.failed.length, 0)
  assert.match(fs.readFileSync(file, 'utf8'), /name:/)
})

test('skillPackSummary compares the library with the seed manifest', () => {
  const info = skills.seedPackInfo()
  const summary = skills.skillPackSummary()
  assert.equal(summary.name, info.name)
  assert.equal(summary.version, info.version)
  assert.equal(summary.seedVersion, info.version)
  assert.equal(summary.stale, false)
  run("UPDATE skills SET version = '1.3.1' WHERE pack = ? AND is_builtin = 0", info.name)
  const stale = skills.skillPackSummary()
  assert.equal(stale.version, '1.3.1')
  assert.equal(stale.stale, true)
  run('UPDATE skills SET version = ? WHERE pack = ? AND is_builtin = 0', info.version, info.name)
  assert.equal(skills.skillPackSummary().stale, false)
})

test('readZip rejects truncated and corrupt archives', () => {
  assert.throws(() => zip.readZip(Buffer.from('short')), { code: 'ZIP_TRUNCATED' })
  assert.throws(() => zip.readZip(Buffer.alloc(64)), { code: 'ZIP_CORRUPT' })
})

test('safeRelativePath blocks traversal and absolute entries', () => {
  assert.equal(zip.safeRelativePath('skills/prd-analysis/SKILL.md'), 'skills/prd-analysis/SKILL.md')
  assert.equal(zip.safeRelativePath('../evil'), null)
  assert.equal(zip.safeRelativePath('/etc/passwd'), null)
  assert.equal(zip.safeRelativePath('C:/Windows/system32'), null)
  assert.equal(zip.safeRelativePath('a//b'), null)
})

test('parseSkillMarkdown reads frontmatter and body', () => {
  const parsed = frontmatter.parseSkillMarkdown('---\nname: demo\ndescription: 演示技能\n---\n正文内容\n')
  assert.equal(parsed.attributes.name, 'demo')
  assert.equal(parsed.attributes.description, '演示技能')
  assert.equal(parsed.hasFrontmatter, true)
  assert.match(parsed.content, /正文内容/)
})

test('listDeliverables exposes clarification records and details', () => {
  const project = projectFixture('澄清交付物')
  const requirement = seedRequirement(project, {
    status: '需求分析中',
    clarification_json: JSON.stringify({ business: '客户资料批量导入', boundary: '仅支持 Excel' }),
  })
  const list = deliverables.listDeliverables(project.id, { kind: 'clarification' })
  assert.equal(list.total, 1)
  const detail = deliverables.deliverableDetail(project.id, 'clarification', requirement.id)
  assert.equal(detail.preview.type, 'json')
  assert.equal(detail.preview.data.clarification.business, '客户资料批量导入')
})

test('analysis versions become analysis deliverables', () => {
  const project = projectFixture('分析交付物')
  const requirement = seedRequirement(project, { status: '需求分析中' })
  const id = uid('RV-')
  run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, created_at) VALUES (?,?,?,?,?)',
    id, requirement.id, 1, JSON.stringify({ business: '分析正文' }), now(),
  )
  const list = deliverables.listDeliverables(project.id, { kind: 'analysis' })
  assert.equal(list.total, 1)
  const detail = deliverables.deliverableDetail(project.id, 'analysis', id)
  assert.equal(detail.preview.data.business, '分析正文')
})

test('prototype deliverables summarise pages and components', () => {
  const project = projectFixture('原型交付物')
  const requirement = seedRequirement(project, { status: '原型评审中' })
  const id = uid('PT-')
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, created_at) VALUES (?,?,?,?,?,?)',
    id, requirement.id, 1, JSON.stringify([{ name: '首页', components: ['搜索', '列表'] }, { name: '详情', components: ['表单'] }]), 'draft', now(),
  )
  const detail = deliverables.deliverableDetail(project.id, 'prototype', id)
  assert.equal(detail.preview.type, 'pages')
  assert.equal(detail.preview.summary.pageCount, 2)
  assert.equal(detail.preview.pages[0].components, 2)
})

test('flowchart deliverables point at the sandboxed HTML view', () => {
  const project = projectFixture('流程图交付物')
  const requirement = seedRequirement(project, { status: '需求分析中' })
  const id = uid('FC-')
  run(
    'INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, html, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    id, requirement.id, 1, 'builtin', '<svg></svg>', now(), now(),
  )
  const detail = deliverables.deliverableDetail(project.id, 'flowchart', id)
  assert.equal(detail.preview.type, 'html')
  assert.equal(detail.preview.url, `/flowcharts/${id}/html`)
})

test('exportDeliverable writes a hashed file and download verifies it', () => {
  const project = projectFixture('导出交付物')
  const requirement = seedRequirement(project, {
    status: '需求分析中',
    clarification_json: JSON.stringify({ business: '导出测试' }),
  })
  const exported = deliverables.exportDeliverable(project.id, 'clarification', requirement.id, { format: 'json' }, actor)
  const file = exported.export
  assert.ok(fs.existsSync(file.filePath))
  assert.match(file.sha256, /^[a-f0-9]{64}$/)
  const download = deliverables.downloadExport(file.id, project.id)
  assert.equal(download.sha256, file.sha256)
  assert.match(download.body.toString('utf8'), /导出测试/)
})

test('deliverablesSummary counts each kind', () => {
  const project = projectFixture('交付物汇总')
  const requirement = seedRequirement(project, { status: '需求分析中', clarification_json: JSON.stringify({ a: 1 }) })
  const summary = deliverables.deliverablesSummary(project.id)
  assert.equal(summary.counts.clarification, 1)
  assert.equal(summary.total >= 1, true)
  assert.ok(summary.kinds.some((item) => item.kind === 'export'))
})

test('missing deliverables raise a 404', () => {
  const project = projectFixture('缺失交付物')
  assert.throws(
    () => deliverables.deliverableDetail(project.id, 'analysis', 'RV-missing'),
    { code: 'DELIVERABLE_NOT_FOUND' },
  )
})

test('releaseIteration refuses over-capacity plans', () => {
  const project = projectFixture('发布容量')
  const iteration = iterationFixture(project.id, { capacityDays: 1 })
  const requirement = eligibleRequirement(project, { priority_json: JSON.stringify({ estimateDays: 5 }) })
  iterations.assignRequirement(iteration.id, requirement.id, actor)
  assert.throws(() => views.releaseIteration(iteration.id, actor), { code: 'ITERATION_OVER_CAPACITY' })
})
