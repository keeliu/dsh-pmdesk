/**
 * Context pack builder: deterministic assembly, scene recipes, budget
 * trimming, stale partitioning and pack diffing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, api, proposals, repo, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-CTX', name: '上下文产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const contextPack = await import('../src/server/services/memory-context.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')

const ws = workspace.projectWorkspaceRoot(project.id)

function loadSkill(slug) {
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    'EV-CTX-' + Math.random().toString(36).slice(2), project.id, null, 'skill-loaded', `加载技能 ${slug}`,
    JSON.stringify({ slug, version: '1.4.0', pack: 'test@1.4.0' }), new Date().toISOString(),
  )
}

function writeMemory(kind, content) {
  loadSkill({ profile: 'prd-profile', baseline: 'pmdesk-baseline', 'design-spec': 'prd-design-spec' }[kind])
  const row = repo.createProposal({
    action: 'generate_memory_doc',
    payload: { projectId: project.id, kind, content },
    summary: '测试记忆',
    actorId: pm.id,
    source: 'agent',
  })
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

function seedApp(name = '客户App') {
  const app = store.get('SELECT * FROM applications WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', project.id)
  return app
}

function createApp() {
  const existing = store.get('SELECT * FROM applications WHERE id = ?', 'APP-CTX')
  if (existing) return existing
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'APP-CTX', project.id, 'CRM', '客户App', 'pc-web', '客户管理', ws, store.now(), store.now(),
  )
  return store.get('SELECT * FROM applications WHERE id = ?', 'APP-CTX')
}

function seedFeature(appId, overrides = {}) {
  const id = overrides.id || 'AFT-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO application_features (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, appId, overrides.module || '客户管理', overrides.name || '客户导入',
    overrides.description || '批量导入客户资料', overrides.status || 'implemented',
    overrides.sourceRef || '产品基线/产品基线-2026-12-18.md', overrides.factId || null,
    overrides.baselineVersion || 1, store.now(), store.now(),
  )
  return store.get('SELECT * FROM application_features WHERE id = ?', id)
}

function seedWikiPage(appId, overrides = {}) {
  const id = overrides.id || 'WIKI-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO wiki_pages (id, project_id, application_id, slug, title, page_type, module, status, version, summary, content_md, citations_json, source_hashes_json, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, appId, overrides.slug || ('page-' + id.toLowerCase()), overrides.title || '客户导入说明',
    overrides.pageType || 'module', overrides.module || '客户管理', overrides.status || 'published',
    overrides.version || 1, overrides.summary || '客户资料批量导入的操作说明', '# 客户导入\n\n批量导入。',
    '[]', '{}', store.now(),
  )
  return store.get('SELECT * FROM wiki_pages WHERE id = ?', id)
}

function seedConfirmedFact(overrides = {}) {
  const view = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: overrides.scope || 'project',
    applicationId: overrides.applicationId || null,
    iterationId: overrides.iterationId || null,
    kind: overrides.kind || 'decision',
    factType: overrides.factType || 'decided',
    statement: overrides.statement || '客户资料统一由 CRM 维护',
    subject: overrides.subject || null,
    predicate: overrides.predicate || null,
    source: 'source' in overrides ? overrides.source : { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md', quote: '客户资料统一由 CRM 维护' },
    confidence: overrides.confidence ?? 0.9,
  }])
  if (overrides.proposed) return view.items[0]
  const factId = view.items[0].id
  store.run(
    `UPDATE memory_facts SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?`,
    pm.id, store.now(), factId,
  )
  return store.get('SELECT * FROM memory_facts WHERE id = ?', factId)
}

test('empty project builds a deterministic minimal pack', () => {
  const pack = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.equal(pack.scene, 'analysis')
  assert.equal(pack.budget.soft, 8000)
  assert.equal(pack.budget.hard, 12000)
  assert.equal(pack.truncated, false)
  assert.match(pack.text, /只读参考上下文/)
  assert.match(pack.text, new RegExp(project.name))
  assert.ok(pack.packHash.length === 64)
  const again = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.equal(again.packHash, pack.packHash)
  assert.equal(again.text, pack.text)
  assert.equal(again.asOf, pack.asOf)
  assert.notEqual(again.generatedAt, undefined)
  assert.throws(() => contextPack.buildContextPack({ projectId: 'NOPE' }), (error) => error.code === 'PROJECT_NOT_FOUND')
})

test('memory docs appear in the pack with version, hash, status and headings', () => {
  writeMemory('profile', '# 项目画像\n\n- 系统范围：CRM\n## 干系人\n\n- 林产品\n')
  writeMemory('baseline', '# 产品基线\n\n- 客户管理：录入、导入\n')
  writeMemory('design-spec', '# 设计规范\n\n- 主色 #2b6cff\n')
  const pack = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  const profile = pack.project.profile
  assert.ok(profile, 'profile docRef present')
  assert.equal(profile.kind, 'profile')
  assert.equal(profile.version, 1)
  assert.equal(profile.status, 'active')
  assert.match(profile.hash, /^[0-9a-f]{64}$/)
  assert.ok(profile.headings.some((heading) => heading.title === '干系人'))
  assert.match(pack.text, /项目画像 v1/)
})

test('prototype scene carries design specs but not the feature index', () => {
  const app = createApp()
  seedFeature(app.id)
  const prototype = contextPack.buildContextPack({ projectId: project.id, scene: 'prototype', applicationIds: [app.id] })
  assert.ok(prototype.applications[0].designSpec && prototype.applications[0].designSpec.relPath, 'design spec referenced')
  assert.equal(prototype.applications[0].features.length, 0)
  assert.equal(prototype.applications[0].featureCount, 0)
  const analysis = contextPack.buildContextPack({ projectId: project.id, scene: 'analysis', applicationIds: [app.id] })
  assert.equal(analysis.applications[0].features.length, 1)
  assert.ok(analysis.applications[0].features[0].name === '客户导入')
})

test('facts are partitioned: confirmed+citable only, proposed counted', () => {
  const confirmed = seedConfirmedFact({ scope: 'product', applicationId: 'APP-CTX', kind: 'baseline', factType: 'implemented', statement: '客户导入已上线', source: { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md', evidence: 'baseline' } })
  seedConfirmedFact({ proposed: true, scope: 'project', kind: 'decision', factType: 'decided', statement: '待确认决策' })
  seedConfirmedFact({ scope: 'project', kind: 'preference', factType: 'assumption', statement: '假设：后续支持导出', source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-CTX-1', quote: '后续支持导出' }, confidence: 0.4 })
  const pack = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.equal(pack.pendingCount, 1)
  assert.ok(pack.facts.some((fact) => fact.id === confirmed.id))
  assert.ok(!pack.facts.some((fact) => fact.statement === '待确认决策'))
  assert.ok(!pack.facts.some((fact) => fact.statement.includes('假设')))
  const assumptionView = store.get('SELECT id FROM memory_facts WHERE statement LIKE ?', '假设：%')
  assert.ok(pack.facts.some((fact) => fact.id !== assumptionView.id))
})

test('stale facts and stale docs never become citable evidence', () => {
  const staleId = seedConfirmedFact({ scope: 'project', kind: 'decision', statement: '过期的决策内容' }).id
  store.run(`UPDATE memory_facts SET freshness = 'stale' WHERE id = ?`, staleId)
  const pack = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.ok(!pack.facts.some((fact) => fact.id === staleId))
  assert.ok(pack.staleFactIds.includes(staleId))
  assert.ok(pack.gaps.some((gap) => gap.includes(staleId)))
  assert.ok(!pack.text.includes('过期的决策内容'))
})

test('wiki pages are indexed with version and the hash changes on a new version', () => {
  const app = createApp()
  const page = seedWikiPage(app.id)
  const before = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.ok(before.wiki.some((item) => item.id === page.id))
  assert.match(before.text, /客户导入说明 v1/)
  store.run('UPDATE wiki_pages SET version = 2, updated_at = ? WHERE id = ?', store.now(), page.id)
  const after = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.notEqual(after.packHash, before.packHash)
  const diff = contextPack.diffContextPacks(before, after)
  assert.ok(diff.changed.pages.includes(`wiki:${page.id}@v2`))
})

test('input changes flip the pack hash: doc version, fact, feature, scene, budget', () => {
  const app = createApp()
  const feature = seedFeature(app.id, { name: '客户导出' })
  const base = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })

  writeMemory('profile', '# 项目画像\n\n- 系统范围：CRM、ERP\n')
  const docBump = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.notEqual(docBump.packHash, base.packHash)

  const fact = seedConfirmedFact({ scope: 'project', kind: 'preference', statement: '偏好：报表按月导出', source: { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md' } })
  const factBump = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.notEqual(factBump.packHash, docBump.packHash)
  const factDiff = contextPack.diffContextPacks(docBump, factBump)
  assert.ok(factDiff.added.facts.includes(`fact:${fact.id}`))

  store.run('UPDATE application_features SET description = ?, updated_at = ? WHERE id = ?', '按月份导出报表', store.now(), feature.id)
  const featureBump = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.notEqual(featureBump.packHash, factBump.packHash)

  const sceneBump = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'clarification' })
  assert.notEqual(sceneBump.packHash, featureBump.packHash)

  const budgetBump = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis', budget: { soft: 5000 } })
  assert.notEqual(budgetBump.packHash, featureBump.packHash)
  assert.equal(budgetBump.budget.soft, 5000)
})

test('budget trimming drops whole sections into omittedRefs with stable refs', () => {
  const app = createApp()
  for (let i = 0; i < 200; i += 1) {
    seedFeature(app.id, { name: `批量功能${i}`, description: 'x'.repeat(200), module: `模块${i % 5}` })
  }
  const pack = contextPack.buildContextPack({ projectId: project.id, scene: 'analysis', applicationIds: [app.id], budget: 4500 })
  assert.ok(pack.truncated)
  assert.ok(pack.omittedRefs.length > 0)
  assert.ok(pack.omittedRefs.every((item) => item.ref && item.reason && item.readTool))
  assert.ok(pack.omittedRefs.some((item) => item.ref.startsWith('feature:')))
  assert.match(pack.text, /已省略条目与读取入口/)
  // No mid-sentence cuts: the text ends with a complete line.
  assert.equal(pack.text.endsWith('\n'), true)
  // L0 index survives: app code + feature count present.
  assert.match(pack.text, /产品 CRM：功能 \d+ 条/)
  assert.match(pack.text, /其余 \d+ 条见结构化字段 omittedRefs/)
})

test('env budget override clamps into 4000-20000', () => {
  process.env.PMDESK_CONTEXT_BUDGET_CHARS = '3000'
  const clamped = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.equal(clamped.budget.soft, 4000)
  delete process.env.PMDESK_CONTEXT_BUDGET_CHARS
  const explicit = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis', budget: 1500 })
  assert.equal(explicit.budget.soft, 4000)
})

test('iteration scene assembles iteration facts and bound requirements carry them', () => {
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'IT-CTX', project.id, '12 月迭代', '上线客户导入', '2026-12-01', '2026-12-31', 'active', store.now(),
  )
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'IT-CTX-B', project.id, '1 月迭代', '上线对账模块', '2027-01-01', '2027-01-31', 'active', store.now(),
  )
  const requirement = seedRequirement(project, { title: '迭代内需求', status: '需求分析中', involved_apps_json: JSON.stringify(['CRM']) })
  store.run('UPDATE requirements SET iteration_id = ? WHERE id = ?', 'IT-CTX', requirement.id)
  const boundFact = seedConfirmedFact({
    kind: 'iteration', iterationId: 'IT-CTX', statement: '迭代目标：上线客户导入',
    source: { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md' },
  })
  const otherFact = seedConfirmedFact({
    kind: 'iteration', iterationId: 'IT-CTX-B', statement: '迭代目标：上线对账模块',
    source: { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md' },
  })
  const pack = contextPack.buildContextPack({ projectId: project.id, requirementId: requirement.id, stage: 'analysis', scene: 'analysis' })
  assert.ok(pack.iterations)
  assert.equal(pack.iterations.id, 'IT-CTX')
  assert.match(pack.text, /当前迭代/)
  assert.ok(pack.iterations.facts.some((fact) => fact.id === boundFact.id), 'bound iteration facts are assembled')
  assert.ok(!pack.iterations.facts.some((fact) => fact.id === otherFact.id), 'other iterations never leak in')
  assert.ok(!pack.text.includes('上线对账模块'))

  // iteration scene: same bound set, no cross-iteration mixing
  const scenePack = contextPack.buildContextPack({ projectId: project.id, requirementId: requirement.id, scene: 'iteration' })
  assert.equal(scenePack.iterations.id, 'IT-CTX')
  assert.ok(scenePack.iterations.facts.some((fact) => fact.id === boundFact.id))
  assert.ok(!scenePack.iterations.facts.some((fact) => fact.id === otherFact.id))

  // packHash tracks iteration memory updates
  const before = pack.packHash
  store.run('UPDATE memory_facts SET updated_at = ? WHERE id = ?', new Date(Date.now() + 60000).toISOString(), boundFact.id)
  const bumped = contextPack.buildContextPack({ projectId: project.id, requirementId: requirement.id, stage: 'analysis', scene: 'analysis' })
  assert.notEqual(bumped.packHash, before)

  const unbound = contextPack.buildContextPack({ projectId: project.id, mode: 'project', scene: 'analysis' })
  assert.equal(unbound.iterations, null)
  assert.ok(!unbound.text.includes('当前迭代'))
})

test('spec scene includes the latest analysis digest', () => {
  const requirement = seedRequirement(project, { title: '规格场景需求', status: '需求分析中' })
  store.run(
    `INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_at) VALUES (?,?,?,?,?,?)`,
    'RV-CTX', requirement.id, 2,
    JSON.stringify({ description: '批量导入客户资料', functions: [{ name: '客户导入' }, { name: '重复校验' }], applicationDesigns: [{ name: '客户App' }] }),
    '', store.now(),
  )
  const pack = contextPack.buildContextPack({ projectId: project.id, requirementId: requirement.id, scene: 'spec' })
  assert.ok(pack.analysis)
  assert.equal(pack.analysis.version, 2)
  assert.match(pack.text, /已确认分析版本 V2/)
  assert.match(pack.text, /客户导入/)
})
