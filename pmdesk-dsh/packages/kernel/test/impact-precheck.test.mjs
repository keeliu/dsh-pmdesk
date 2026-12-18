/**
 * Impact precheck (requirement-analysis「影响预检查询落地」P1): candidate
 * generation with evidence refs, base-missing gaps, scope rejection,
 * read-only guarantee and shared口径 with the context pack.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, api, proposals, repo, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-IMP', name: '影响产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM', 'ERP'] } })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const impact = await import('../src/server/services/impact.mjs')
const contextPack = await import('../src/server/services/memory-context.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')

const wsRoot = workspace.projectWorkspaceRoot(project.id)

function createApp(id, code, name) {
  const existing = store.get('SELECT * FROM applications WHERE id = ?', id)
  if (existing) return existing
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, project.id, code, name, 'pc-web', '', wsRoot, store.now(), store.now(),
  )
  return store.get('SELECT * FROM applications WHERE id = ?', id)
}

function seedFeature(appId, { name, module = '客户管理', description = '' } = {}) {
  const id = 'AFT-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO application_features (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, appId, module, name, description, 'implemented',
    '产品基线/产品基线.md', null, 1, store.now(), store.now(),
  )
  return store.get('SELECT * FROM application_features WHERE id = ?', id)
}

function seedConfirmedFact(overrides = {}) {
  const view = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: overrides.scope || 'product',
    applicationId: overrides.applicationId || null,
    kind: overrides.kind || 'baseline',
    factType: overrides.factType || 'decided',
    statement: overrides.statement || '客户资料统一由 CRM 维护',
    subject: overrides.subject || null,
    object: overrides.object || null,
    source: overrides.source || { type: 'document', relPath: '产品基线/产品基线.md', quote: '客户资料统一由 CRM 维护' },
    confidence: overrides.confidence ?? 0.9,
  }])
  const factId = view.items[0].id
  store.run('UPDATE memory_facts SET status = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ?', 'confirmed', pm.id, store.now(), factId)
  return store.get('SELECT * FROM memory_facts WHERE id = ?', factId)
}

function seedWikiPage(appId, { title, summary, id } = {}) {
  const pageId = id || 'WIKI-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO wiki_pages (id, project_id, application_id, slug, title, page_type, module, status, version, summary, content_md, citations_json, source_hashes_json, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    pageId, project.id, appId, 'page-' + pageId.toLowerCase(), title, 'module', '客户管理', 'published',
    1, summary, '# 页面\n\n正文。', '[]', '{}', store.now(),
  )
  return store.get('SELECT * FROM wiki_pages WHERE id = ?', pageId)
}

function seedBaselineDoc(appId) {
  const relPath = `应用管理/${appId}/产品基线/产品基线.md`
  fs.mkdirSync(path.dirname(path.join(wsRoot, relPath)), { recursive: true })
  fs.writeFileSync(path.join(wsRoot, relPath), '# 产品基线\n\n## 模块\n\n- 客户导入\n', 'utf8')
  store.run(
    `INSERT INTO project_memory_docs (id, project_id, kind, application_id, rel_path, version, title, summary, status, content_hash, confirmed_at, confirmed_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'PMD-' + appId, project.id, 'baseline', appId, relPath, 1, '产品基线', '', 'active', 'b'.repeat(64), store.now(), pm.id, store.now(), store.now(),
  )
}

function tableCounts() {
  return ['memory_facts', 'application_features', 'requirement_versions', 'proposals', 'wiki_pages', 'project_memory_docs', 'knowledge_sources']
    .map((table) => [table, store.get(`SELECT COUNT(*) AS c FROM ${table}`)?.c || 0])
}

const crm = createApp('APP-IMP-CRM', 'CRM', '客户App')
const erp = createApp('APP-IMP-ERP', 'ERP', '订单App')

test('impact precheck groups features, facts, pages and evidence-backed candidates', () => {
  seedBaselineDoc(crm.id)
  const featureImport = seedFeature(crm.id, { name: '客户导入', description: '批量导入客户资料' })
  seedFeature(crm.id, { name: '客户查询' })
  const baselineFact = seedConfirmedFact({
    applicationId: crm.id, kind: 'baseline', statement: '客户资料统一由 CRM 维护', subject: 'CRM',
  })
  const integrationFact = seedConfirmedFact({
    applicationId: crm.id, kind: 'integration', statement: '客户数据对接 ERP 系统', subject: 'ERP系统',
  })
  seedWikiPage(crm.id, { title: '客户导入说明', summary: '客户资料批量导入的操作说明' })
  const requirement = seedRequirement(project, {
    title: '批量导入客户资料优化',
    involved_apps_json: JSON.stringify(['CRM']),
    source_json: JSON.stringify({ excerpt: '客户资料需要批量导入' }),
  })

  const result = impact.impactPrecheck(project.id, { requirementId: requirement.id })
  assert.equal(result.projectId, project.id)
  assert.equal(result.requirementId, requirement.id)
  assert.equal(result.mode, 'requirement')
  assert.deepEqual(result.gaps, [])

  const app = result.applications.find((item) => item.id === crm.id)
  assert.ok(app)
  assert.equal(app.baseline.status, 'active')
  assert.equal(app.features.length, 2)
  assert.ok(app.facts.baseline.some((fact) => fact.id === baselineFact.id))
  assert.ok(app.facts.integration.some((fact) => fact.id === integrationFact.id))
  assert.equal(app.pages.length, 1)
  assert.ok(app.candidates.some((c) => c.changeType === 'new'
    && c.evidence.some((e) => e.type === 'wiki' && e.ref.startsWith('wiki:') && typeof e.version === 'number')))

  // 优化 in the title flips matched features to modify with feature evidence.
  const modify = app.candidates.filter((c) => c.changeType === 'modify')
  assert.ok(modify.length >= 1)
  assert.ok(modify.some((c) => c.matchedFeature && c.matchedFeature.id === featureImport.id))
  for (const c of modify) {
    assert.ok(c.evidence.every((e) => e.type === 'feature' && e.ref === `feature:${c.matchedFeature.id}`))
  }

  // External system clue from the integration fact.
  assert.ok(app.externalSystems.some((s) => s.name === 'ERP系统'
    && s.evidence.some((e) => e.type === 'fact' && e.ref === `fact:${integrationFact.id}`)))

  // Deterministic: same inputs, same output.
  const again = impact.impactPrecheck(project.id, { requirementId: requirement.id })
  assert.deepEqual(again, result)
})

test('no change verb in the requirement keeps matches as reuse', () => {
  const requirement = seedRequirement(project, {
    title: '客户导入能力确认',
    involved_apps_json: JSON.stringify(['CRM']),
  })
  const result = impact.impactPrecheck(project.id, { requirementId: requirement.id })
  const app = result.applications.find((item) => item.id === crm.id)
  assert.ok(app.candidates.some((c) => c.changeType === 'reuse' && c.functionName === '客户导入'))
})

test('an application without base, features or pages reports base-missing gaps and no candidates', () => {
  const requirement = seedRequirement(project, {
    title: '订单自动拆单',
    involved_apps_json: JSON.stringify(['CRM', 'ERP']),
  })
  const result = impact.impactPrecheck(project.id, { requirementId: requirement.id })
  const erpView = result.applications.find((item) => item.id === erp.id)
  assert.ok(erpView)
  assert.ok(erpView.gaps.some((gap) => gap.includes('底座缺失')))
  assert.ok(erpView.gaps.some((gap) => gap.includes('缺少可用的产品基线')))
  assert.ok(erpView.gaps.some((gap) => gap.includes('尚无已实现功能索引')))
  assert.equal(erpView.candidates.length, 0)
  assert.ok(result.gaps.some((gap) => gap.includes('底座缺失')))

  // Other products keep producing results.
  const crmView = result.applications.find((item) => item.id === crm.id)
  assert.ok(crmView.candidates.length > 0 || crmView.uncoveredKeywords.length > 0)
})

test('scope rejection and read-only guarantee', () => {
  assert.throws(() => impact.impactPrecheck('P-NOPE', {}), (error) => error.code === 'PROJECT_NOT_FOUND')
  assert.throws(() => impact.impactPrecheck(project.id, { requirementId: 'R-NOPE' }), (error) => error.code === 'REQUIREMENT_NOT_FOUND')
  assert.throws(() => impact.impactPrecheck(project.id, { applicationIds: ['APP-NOPE'] }), (error) => error.code === 'APPLICATION_NOT_FOUND')

  const before = tableCounts()
  const requirement = seedRequirement(project, { title: '预检只读验证', involved_apps_json: JSON.stringify(['CRM']) })
  impact.impactPrecheck(project.id, { requirementId: requirement.id })
  const after = tableCounts()
  assert.deepEqual(after, before)
})

test('precheck shares the product base gaps with the context pack', () => {
  const requirement = seedRequirement(project, {
    title: '口径一致性验证',
    involved_apps_json: JSON.stringify(['CRM', 'ERP']),
  })
  const pack = contextPack.buildContextPack({ projectId: project.id, requirementId: requirement.id, stage: 'analysis' })
  const packProductGaps = pack.gaps.filter((gap) => gap.includes('产品「'))
  const result = impact.impactPrecheck(project.id, { requirementId: requirement.id })
  for (const gap of packProductGaps) {
    assert.ok(result.gaps.includes(gap), `precheck gaps should include context pack gap: ${gap}`)
  }
})
