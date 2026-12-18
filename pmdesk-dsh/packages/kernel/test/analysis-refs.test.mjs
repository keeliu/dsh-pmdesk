/**
 * Analysis ref snapshot + invalidation gate (requirement-analysis「分析引用快照与
 * 失效门禁」P0): valid contextRefs are enriched and saved, stale docs return 409
 * ANALYSIS_MEMORY_STALE, invalid facts/features/pages return their stable codes,
 * legacy submissions without refs keep the docGaps flow, and historical versions
 * are never rewritten.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, proposals, repo, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-ARF', name: '引用产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM', 'ERP'] } })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const memoryFacts = await import('../src/server/services/memory-facts.mjs')
const { fileHash } = await import('../src/server/services/doc-digest.mjs')

const wsRoot = workspace.projectWorkspaceRoot(project.id)

let seq = 0

function propose(requirementId, action, payload, summary = '测试提案') {
  const gate = repo.SKILL_REQUIRED_ACTIONS[action]
  if (gate && requirementId) {
    seq += 1
    store.run(
      'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
      `EV-SKILL-${seq}`, project.id, requirementId, 'skill-loaded', `加载技能 ${gate.any[0]}`,
      JSON.stringify({ slug: gate.any[0], version: 'test', pack: 'test@1' }), new Date().toISOString(),
    )
  }
  return repo.createProposal({ requirementId, action, payload, summary, actorId: pm.id, source: 'agent' })
}

function apply(row) {
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

function createApp(id, code, name) {
  const existing = store.get('SELECT * FROM applications WHERE id = ?', id)
  if (existing) return existing
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, project.id, code, name, 'pc-web', '', wsRoot, store.now(), store.now(),
  )
  return store.get('SELECT * FROM applications WHERE id = ?', id)
}

const crm = createApp('APP-ARF-CRM', 'CRM', '客户App')
const erp = createApp('APP-ARF-ERP', 'ERP', '订单App')

function seedBaselineDoc(appId, { version = 1 } = {}) {
  const token = Math.random().toString(36).slice(2, 8)
  const relPath = `应用管理/${appId}/产品基线/产品基线-${token}.md`
  fs.mkdirSync(path.dirname(path.join(wsRoot, relPath)), { recursive: true })
  fs.writeFileSync(path.join(wsRoot, relPath), '# 产品基线\n\n## 模块\n\n- 客户导入\n', 'utf8')
  const hash = fileHash(project.id, relPath)
  store.run(
    `INSERT INTO project_memory_docs (id, project_id, kind, application_id, rel_path, version, title, summary, status, content_hash, confirmed_at, confirmed_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'PMD-' + token, project.id, 'baseline', appId, relPath, version, '产品基线', '', 'active', hash, store.now(), pm.id, store.now(), store.now(),
  )
  return { relPath, hash }
}

function seedFeatureRow(appId, { name, status = 'implemented', module = '客户管理' } = {}) {
  const id = 'AFT-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO application_features (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, appId, module, name, '', status,
    '产品基线/产品基线.md', null, 1, store.now(), store.now(),
  )
  return store.get('SELECT * FROM application_features WHERE id = ?', id)
}

function seedConfirmedFact(overrides = {}) {
  const view = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: overrides.scope || 'product',
    applicationId: overrides.applicationId || crm.id,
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

function seedProposedFact() {
  const view = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: 'product',
    applicationId: crm.id,
    kind: 'baseline',
    factType: 'decided',
    statement: '待确认事实',
    source: { type: 'document', relPath: '产品基线/产品基线.md', quote: '待确认事实' },
  }])
  return store.get('SELECT * FROM memory_facts WHERE id = ?', view.items[0].id)
}

function seedWikiPage(appId, { status = 'published', version = 1 } = {}) {
  const pageId = 'WIKI-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO wiki_pages (id, project_id, application_id, slug, title, page_type, module, status, version, summary, content_md, citations_json, source_hashes_json, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    pageId, project.id, appId, 'page-' + pageId.toLowerCase(), '客户导入说明', 'module', '客户管理', status,
    version, '客户资料批量导入的操作说明', '# 页面\n\n正文。', '[]', '{}', store.now(),
  )
  return store.get('SELECT * FROM wiki_pages WHERE id = ?', pageId)
}

const analysis = {
  description: '支持客户资料批量导入',
  functions: [{ name: '导入客户资料', description: '上传模板后校验并写入客户主数据' }],
}

function readyRequirement(status = '待需求分析', involved = ['CRM']) {
  return seedRequirement(project, { status, involved_apps_json: JSON.stringify(involved) })
}

function versionOf(reqId) {
  return store.get('SELECT * FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', reqId)
}

test('valid contextRefs are enriched and saved with the analysis version', () => {
  const { relPath, hash } = seedBaselineDoc(crm.id)
  const feature = seedFeatureRow(crm.id, { name: '客户导入' })
  const fact = seedConfirmedFact()
  const page = seedWikiPage(crm.id)
  const req = readyRequirement()
  const refs = {
    docs: [{ relPath, version: 1, hash }],
    facts: [{ factId: fact.id }],
    features: [{ featureId: feature.id }],
    pages: [{ pageId: page.id, version: 1 }],
    citations: ['本文依据产品基线第 1 版整理'],
  }
  const result = apply(propose(req.id, 'generate_analysis', { analysis: { ...analysis, contextRefs: refs } }))
  assert.equal(result.result.version, 1)
  assert.equal(repo.getRequirement(req.id).status, '需求分析中')

  const saved = JSON.parse(versionOf(req.id).analysis_json)
  assert.equal(saved.contextRefs.docs[0].relPath, relPath)
  assert.equal(saved.contextRefs.docs[0].version, 1)
  assert.equal(saved.contextRefs.docs[0].hash, hash)
  assert.equal(saved.contextRefs.docs[0].status, 'active')
  assert.ok(saved.contextRefs.docs[0].updatedAt)
  assert.equal(saved.contextRefs.facts[0].factId, fact.id)
  assert.equal(saved.contextRefs.facts[0].status, 'confirmed')
  assert.ok(saved.contextRefs.facts[0].updatedAt)
  assert.equal(saved.contextRefs.features[0].featureId, feature.id)
  assert.equal(saved.contextRefs.features[0].applicationId, crm.id)
  assert.ok(saved.contextRefs.features[0].updatedAt)
  assert.equal(saved.contextRefs.pages[0].pageId, page.id)
  assert.equal(saved.contextRefs.pages[0].version, 1)
  assert.ok(saved.contextRefs.pages[0].updatedAt)
  assert.deepEqual(saved.contextRefs.citations, refs.citations)

  const keys = ['relPath', 'kind', 'scope', 'applicationId', 'version', 'hash', 'status', 'updatedAt', 'headings']
  for (const doc of saved.docSources.docs) {
    for (const key of keys) assert.ok(key in doc, `docSources 条目缺少 ${key}`)
  }
})

test('a stale or missing doc ref blocks with 409 ANALYSIS_MEMORY_STALE and writes nothing', () => {
  const { relPath, hash } = seedBaselineDoc(crm.id)
  const req = readyRequirement()
  const base = { docs: [{ relPath, version: 2, hash }] }

  const stale = propose(req.id, 'generate_analysis', { analysis: { ...analysis, contextRefs: base } })
  assert.throws(
    () => apply(stale),
    (error) => error.code === 'ANALYSIS_MEMORY_STALE' && error.statusCode === 409
      && error.details.docs[0].relPath === relPath
      && error.details.docs[0].refVersion === 2
      && error.details.docs[0].version === 1
      && error.details.docs[0].status === 'active',
  )
  assert.equal(versionOf(req.id), undefined)
  assert.equal(repo.getRequirement(req.id).status, '待需求分析')
  assert.equal(repo.getProposal(stale.id).status, 'failed')

  const refEvents = store.all(
    "SELECT payload_json FROM events WHERE project_id = ? AND requirement_id = ? AND type = 'analysis-ref-invalid'",
    project.id, req.id,
  )
  assert.ok(refEvents.length >= 1, 'each blocked ref validation writes an analysis-ref-invalid event')
  assert.equal(JSON.parse(refEvents[0].payload_json).code, 'ANALYSIS_MEMORY_STALE')
  assert.equal(JSON.parse(refEvents[0].payload_json).counts.docs, 1)

  const hashed = propose(req.id, 'generate_analysis', { analysis: { ...analysis, contextRefs: { docs: [{ relPath, version: 1, hash: 'deadbeef' }] } } })
  assert.throws(
    () => apply(hashed),
    (error) => error.code === 'ANALYSIS_MEMORY_STALE' && error.statusCode === 409
      && error.details.docs[0].hash === hash,
  )
  assert.equal(versionOf(req.id), undefined)

  const missing = propose(req.id, 'generate_analysis', { analysis: { ...analysis, contextRefs: { docs: [{ relPath: '不存在的文档.md', version: 1, hash: '' }] } } })
  assert.throws(
    () => apply(missing),
    (error) => error.code === 'ANALYSIS_MEMORY_STALE' && error.statusCode === 409
      && error.details.docs[0].status === 'missing',
  )
  assert.equal(versionOf(req.id), undefined)
  assert.equal(repo.getRequirement(req.id).status, '待需求分析')
})

test('invalid fact refs block with ANALYSIS_REF_INVALID and list factId plus reason', () => {
  const fact = seedProposedFact()
  const req = readyRequirement()
  const row = propose(req.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { facts: [{ factId: fact.id }] } },
  })
  assert.throws(
    () => apply(row),
    (error) => error.code === 'ANALYSIS_REF_INVALID'
      && error.details.facts[0].factId === fact.id
      && /不是已确认/.test(error.details.facts[0].reason),
  )
  assert.equal(versionOf(req.id), undefined)
  assert.equal(repo.getRequirement(req.id).status, '待需求分析')
})

test('invalid feature refs block with ANALYSIS_FEATURE_INVALID and list product plus reason', () => {
  const planned = seedFeatureRow(crm.id, { name: '规划中功能', status: 'planned' })
  const req1 = readyRequirement()
  const row1 = propose(req1.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { features: [{ featureId: planned.id }] } },
  })
  assert.throws(
    () => apply(row1),
    (error) => error.code === 'ANALYSIS_FEATURE_INVALID'
      && error.details.features[0].featureId === planned.id
      && error.details.features[0].applicationId === crm.id
      && /不是已实现/.test(error.details.features[0].reason),
  )
  assert.equal(versionOf(req1.id), undefined)

  const erpFeature = seedFeatureRow(erp.id, { name: '订单导出' })
  const req2 = readyRequirement('待需求分析', ['CRM'])
  const row2 = propose(req2.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { features: [{ featureId: erpFeature.id }] } },
  })
  assert.throws(
    () => apply(row2),
    (error) => error.code === 'ANALYSIS_FEATURE_INVALID'
      && error.details.features[0].featureId === erpFeature.id
      && error.details.features[0].applicationName === '订单App'
      && /不在需求涉及产品内/.test(error.details.features[0].reason),
  )
  assert.equal(versionOf(req2.id), undefined)
})

test('invalid page refs block with ANALYSIS_REF_INVALID', () => {
  const draft = seedWikiPage(crm.id, { status: 'draft' })
  const req1 = readyRequirement()
  const row1 = propose(req1.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { pages: [{ pageId: draft.id }] } },
  })
  assert.throws(
    () => apply(row1),
    (error) => error.code === 'ANALYSIS_REF_INVALID'
      && error.details.pages[0].pageId === draft.id
      && /未发布或已归档/.test(error.details.pages[0].reason),
  )
  assert.equal(versionOf(req1.id), undefined)

  const published = seedWikiPage(crm.id, { status: 'published', version: 1 })
  const req2 = readyRequirement()
  const row2 = propose(req2.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { pages: [{ pageId: published.id, version: 2 }] } },
  })
  assert.throws(
    () => apply(row2),
    (error) => error.code === 'ANALYSIS_REF_INVALID'
      && error.details.pages[0].refVersion === 2
      && error.details.pages[0].version === 1
      && /版本.*不一致/.test(error.details.pages[0].reason),
  )
  assert.equal(versionOf(req2.id), undefined)

  const req3 = readyRequirement()
  const row3 = propose(req3.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { pages: [{ pageId: 'WIKI-NOPE' }] } },
  })
  assert.throws(
    () => apply(row3),
    (error) => error.code === 'ANALYSIS_REF_INVALID'
      && /不存在或不属于当前项目/.test(error.details.pages[0].reason),
  )
  assert.equal(versionOf(req3.id), undefined)
})

test('legacy submissions without contextRefs keep the docGaps flow', () => {
  const req = readyRequirement()
  const result = apply(propose(req.id, 'generate_analysis', { analysis }))
  assert.equal(result.result.version, 1)
  const saved = JSON.parse(versionOf(req.id).analysis_json)
  assert.equal(saved.contextRefs, undefined)
  assert.ok(Array.isArray(saved.docSources.gaps))
  assert.equal(repo.getRequirement(req.id).status, '需求分析中')
})

test('historical versions keep their ref snapshots after the doc changes', () => {
  const { relPath, hash } = seedBaselineDoc(crm.id)
  const req = readyRequirement()
  apply(propose(req.id, 'generate_analysis', {
    analysis: { ...analysis, contextRefs: { docs: [{ relPath, version: 1, hash }] } },
  }))
  store.run('UPDATE project_memory_docs SET version = ?, updated_at = ? WHERE project_id = ? AND rel_path = ?',
    2, store.now(), project.id, relPath)

  const saved = JSON.parse(versionOf(req.id).analysis_json)
  assert.equal(saved.contextRefs.docs[0].version, 1)
  assert.equal(saved.contextRefs.docs[0].hash, hash)

  const row = propose(req.id, 'update_analysis', { analysis: { description: '补充说明' } })
  assert.throws(
    () => apply(row),
    (error) => error.code === 'ANALYSIS_MEMORY_STALE' && error.details.docs[0].version === 2,
  )
  assert.equal(versionOf(req.id).version, 1)
})
