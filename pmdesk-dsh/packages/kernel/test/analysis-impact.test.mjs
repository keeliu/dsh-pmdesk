/**
 * Impact structure + evidence gate (requirement-analysis「影响面结构与证据校验」
 * P1): normalized impact shape and defaults, changeType enum, coverage of every
 * involved product, feature references for reuse/modify/deprecate, required
 * fields and same-name warnings for new changes, confirmed-evidence resolution
 * (feature/fact/wiki/doc/kb/qa), pending without evidence, evidenceless
 * noImpactReason downgrade, and history preservation on update.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, proposals, repo, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-IMP', name: '影响产品', role: 'pm' })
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

const crm = createApp('APP-IMP-CRM', 'CRM', '客户App')
const erp = createApp('APP-IMP-ERP', 'ERP', '订单App')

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
    source: overrides.source || { type: 'document', relPath: '产品基线/产品基线.md', quote: '客户资料统一由 CRM 维护' },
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

function appEntry(appId, changes, extra = {}) {
  return { applicationId: appId, changes, externalSystems: [], noImpactReason: '', ...extra }
}

function impactOf(applications, extra = {}) {
  return { applications, risks: [], pending: [], ...extra }
}

test('a normalized impact saves its structure with defaults and valid evidence passes', () => {
  const feature = seedFeatureRow(crm.id, { name: '客户导入' })
  const fact = seedConfirmedFact()
  const req = readyRequirement()
  const impact = impactOf([
    appEntry(crm.id, [
      {
        module: '客户管理', functionName: '批量导出客户', changeType: 'new',
        description: '新增导出能力', evidence: [{ type: 'feature', ref: feature.id }], status: 'confirmed',
      },
      {
        module: '客户管理', functionName: '客户导入', changeType: 'reuse', featureId: feature.id,
        description: '复用导入能力', evidence: [{ type: 'fact', ref: fact.id }],
      },
    ]),
  ])
  const result = apply(propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } }))
  assert.equal(result.result.version, 1)
  assert.deepEqual(result.result.impactWarnings, [])

  const saved = JSON.parse(versionOf(req.id).analysis_json)
  const savedEntry = saved.impact.applications[0]
  assert.equal(savedEntry.applicationId, crm.id)
  assert.equal(savedEntry.noImpactReason, '')
  assert.deepEqual(savedEntry.externalSystems, [])
  assert.equal(saved.impact.risks.length, 0)
  assert.equal(saved.impact.pending.length, 0)
  assert.equal(savedEntry.changes[0].changeType, 'new')
  assert.equal(savedEntry.changes[0].status, 'confirmed')
  assert.equal(savedEntry.changes[0].evidence[0].type, 'feature')
  assert.equal(savedEntry.changes[1].changeType, 'reuse')
  assert.equal(savedEntry.changes[1].status, 'pending', 'unstated status defaults to pending')
})

test('changeType outside the closed enum is a parameter error', () => {
  const req = readyRequirement()
  const impact = impactOf([
    appEntry(crm.id, [{ module: '客户管理', functionName: 'X', changeType: 'rewrite', description: 'x', evidence: [], status: 'pending' }]),
  ])
  const row = propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } })
  assert.throws(
    () => apply(row),
    (error) => error.code === 'ANALYSIS_IMPACT_CHANGE_TYPE' && error.details.allowed.includes('modify'),
  )
  assert.equal(versionOf(req.id), undefined)
  assert.equal(repo.getProposal(row.id).status, 'failed')
})

test('every involved product needs an entry or an evidenced noImpactReason', () => {
  const req = readyRequirement('待需求分析', ['CRM', 'ERP'])
  const impact = impactOf([
    appEntry(crm.id, [{ module: '客户管理', functionName: 'X', changeType: 'new', description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
  ])
  const row = propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } })
  assert.throws(
    () => apply(row),
    (error) => error.code === 'ANALYSIS_IMPACT_COVERAGE'
      && error.details.applications.some((app) => app.applicationId === erp.id && app.applicationName === '订单App'),
  )
  assert.equal(versionOf(req.id), undefined)
  const impactEvents = store.all(
    "SELECT payload_json FROM events WHERE project_id = ? AND requirement_id = ? AND type = 'analysis-impact-invalid'",
    project.id, req.id,
  )
  assert.ok(impactEvents.length >= 1, 'the blocked impact gate writes an analysis-impact-invalid event')
  assert.equal(JSON.parse(impactEvents[0].payload_json).code, 'ANALYSIS_IMPACT_COVERAGE')

  const emptyEntry = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: 'X', changeType: 'new', description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
        { applicationId: erp.id, changes: [], externalSystems: [], noImpactReason: '' },
      ]),
    },
  })
  assert.throws(
    () => apply(emptyEntry),
    (error) => error.code === 'ANALYSIS_IMPACT_COVERAGE'
      && /既无变更也无无影响说明/.test(error.details.applications.find((app) => app.applicationId === erp.id).reason),
  )
  assert.equal(versionOf(req.id), undefined)
})

test('reuse/modify/deprecate require an implemented feature of that product', () => {
  const planned = seedFeatureRow(crm.id, { name: '规划中功能', status: 'planned' })
  const erpFeature = seedFeatureRow(erp.id, { name: '订单导出' })
  const req = readyRequirement()

  const noRef = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'reuse', description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(noRef),
    (error) => error.code === 'ANALYSIS_FEATURE_INVALID'
      && error.details.changes[0].changeType === 'reuse'
      && /必须引用 featureId/.test(error.details.changes[0].reason),
  )

  const notImplemented = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '规划中功能', changeType: 'modify', featureId: planned.id, description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(notImplemented),
    (error) => error.code === 'ANALYSIS_FEATURE_INVALID'
      && /不是已实现/.test(error.details.changes[0].reason),
  )

  const foreign = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '订单导出', changeType: 'deprecate', featureId: erpFeature.id, description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(foreign),
    (error) => error.code === 'ANALYSIS_FEATURE_INVALID'
      && /不属于该产品/.test(error.details.changes[0].reason),
  )
  assert.equal(versionOf(req.id), undefined)
})

test('new changes need name/module/description and reject a mismatched featureId', () => {
  const erpFeature = seedFeatureRow(erp.id, { name: '订单导出' })
  const req = readyRequirement()

  const incomplete = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '', changeType: 'new', description: '', evidence: [], status: 'pending', reason: '待确认' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(incomplete),
    (error) => error.code === 'ANALYSIS_IMPACT_CHANGE_INVALID'
      && error.details.changes[0].missing.includes('functionName')
      && error.details.changes[0].missing.includes('description'),
  )

  const mismatched = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '新功能', changeType: 'new', featureId: erpFeature.id, description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(mismatched),
    (error) => error.code === 'ANALYSIS_FEATURE_INVALID' && /不匹配该产品/.test(error.details.changes[0].reason),
  )
  assert.equal(versionOf(req.id), undefined)
})

test('a new change similar to an implemented feature only warns', () => {
  seedFeatureRow(crm.id, { name: '客户导入' })
  const req = readyRequirement()
  const impact = impactOf([
    appEntry(crm.id, [
      { module: '客户管理', functionName: '客户导入', changeType: 'new', description: '重复已有能力', evidence: [], status: 'pending', reason: '待确认' },
    ]),
  ])
  const result = apply(propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } }))
  assert.equal(result.result.version, 1)
  assert.ok(result.result.impactWarnings.some((warning) => /高度相似/.test(warning)), 'same-name new change warns')
  const saved = JSON.parse(versionOf(req.id).analysis_json)
  assert.equal(saved.impact.applications[0].changes[0].changeType, 'new', 'the changeType is not rewritten')
})

test('confirmed impact needs resolvable evidence', () => {
  const feature = seedFeatureRow(crm.id, { name: '客户导入' })
  const proposedFact = seedProposedFact()
  const page = seedWikiPage(crm.id, { version: 1 })
  const req = readyRequirement()

  const noEvidence = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'reuse', featureId: feature.id, description: 'x', evidence: [], status: 'confirmed' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(noEvidence),
    (error) => error.code === 'ANALYSIS_IMPACT_EVIDENCE_REQUIRED'
      && error.details.changes[0].functionName === '客户导入',
  )

  const badFact = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'reuse', featureId: feature.id, description: 'x', evidence: [{ type: 'fact', ref: proposedFact.id }], status: 'confirmed' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(badFact),
    (error) => error.code === 'ANALYSIS_IMPACT_EVIDENCE_INVALID'
      && /不是已确认/.test(error.details.changes[0].issues[0].reason),
  )

  const badVersion = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'reuse', featureId: feature.id, description: 'x', evidence: [{ type: 'wiki', ref: `wiki:${page.id}@v2` }], status: 'confirmed' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(badVersion),
    (error) => error.code === 'ANALYSIS_IMPACT_EVIDENCE_INVALID'
      && /版本.*不一致/.test(error.details.changes[0].issues[0].reason),
  )
  assert.equal(versionOf(req.id), undefined)

  const lowConfidence = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'reuse', featureId: feature.id, description: 'x', evidence: [{ type: 'qa', ref: `page:${page.id}`, confidence: 0.4 }], status: 'confirmed' }]),
      ]),
    },
  })
  assert.throws(
    () => apply(lowConfidence),
    (error) => error.code === 'ANALYSIS_IMPACT_EVIDENCE_INVALID'
      && /低于 0\.6/.test(error.details.changes[0].issues[0].reason),
  )

  const ok = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'reuse', featureId: feature.id, description: 'x', evidence: [{ type: 'qa', ref: `page:${page.id}`, confidence: 0.9 }], status: 'confirmed' }]),
      ]),
    },
  })
  const result = apply(ok)
  assert.equal(result.result.version, 1)
})

test('pending entries stay allowed without evidence and keep their reason', () => {
  const req = readyRequirement()
  const impact = impactOf([
    appEntry(crm.id, [
      { module: '客户管理', functionName: '待定功能', changeType: 'new', description: '待确认', evidence: [], status: 'pending', reason: '待与业务确认' },
    ]),
  ])
  const result = apply(propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } }))
  assert.equal(result.result.version, 1)
  const saved = JSON.parse(versionOf(req.id).analysis_json)
  assert.equal(saved.impact.applications[0].changes[0].reason, '待与业务确认')

  const noReason = propose(req.id, 'update_analysis', {
    analysis: { impact: impactOf([appEntry(crm.id, [{ module: '客户管理', functionName: '另一待定', changeType: 'new', description: 'x', evidence: [], status: 'pending' }])]) },
  })
  const updated = apply(noReason)
  assert.equal(updated.result.version, 2)
  assert.ok(updated.result.impactWarnings.some((warning) => /缺少原因说明/.test(warning)))
})

test('an evidenceless noImpactReason is treated as pending with a warning', () => {
  const req = readyRequirement()
  const impact = impactOf([
    { applicationId: crm.id, changes: [], externalSystems: [], noImpactReason: '本需求不涉及客户App', evidence: [] },
  ])
  const result = apply(propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } }))
  assert.equal(result.result.version, 1)
  assert.ok(result.result.impactWarnings.some((warning) => /无影响声明缺少证据/.test(warning)))
  assert.ok(result.result.impactWarnings.some((warning) => /补充依据/.test(warning)))
})

test('doc evidence must match the current version and hash', () => {
  const { relPath, hash } = seedBaselineDoc(crm.id)
  const req = readyRequirement()

  const ok = propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      impact: impactOf([
        appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'new', description: 'x', evidence: [{ type: 'doc', ref: relPath, version: 1, hash }], status: 'confirmed' }]),
      ]),
    },
  })
  const result = apply(ok)
  assert.equal(result.result.version, 1)

  store.run('UPDATE project_memory_docs SET version = 2, updated_at = ? WHERE project_id = ? AND rel_path = ?', store.now(), project.id, relPath)
  const stale = propose(req.id, 'update_analysis', {
    analysis: { description: '补充说明' },
  })
  assert.throws(
    () => apply(stale),
    (error) => error.code === 'ANALYSIS_IMPACT_EVIDENCE_INVALID'
      && /版本.*不一致/.test(error.details.changes[0].issues[0].reason),
  )
  assert.equal(versionOf(req.id).version, 1, 'the previous version row stays intact')
})

test('update_analysis keeps the previous impact and the raw history is not rewritten', () => {
  const req = readyRequirement()
  const impact = impactOf([
    appEntry(crm.id, [{ module: '客户管理', functionName: '客户导入', changeType: 'new', description: 'x', evidence: [], status: 'pending', reason: '待确认' }]),
  ])
  apply(propose(req.id, 'generate_analysis', { analysis: { ...analysis, impact } }))

  const updated = apply(propose(req.id, 'update_analysis', { analysis: { description: '补充说明' } }))
  assert.equal(updated.result.version, 2)
  const v2 = JSON.parse(versionOf(req.id).analysis_json)
  assert.equal(v2.description, '补充说明')
  assert.equal(v2.impact.applications[0].changes[0].functionName, '客户导入', 'merged impact survives')

  const v1 = JSON.parse(store.get('SELECT * FROM requirement_versions WHERE requirement_id = ? AND version = 1', req.id).analysis_json)
  assert.equal(v1.impact.applications[0].changes[0].functionName, '客户导入')
  assert.equal(v1.description, '支持客户资料批量导入', 'historical rows are untouched')
})

test('an auto-registered product resolves by applicationName in the impact', () => {
  const req = readyRequirement('待需求分析', ['CRM'])
  const impact = impactOf([
    { applicationName: '售后App', changes: [{ module: '服务', functionName: '工单跟踪', changeType: 'new', description: 'x', evidence: [], status: 'pending', reason: '待确认' }], externalSystems: [], noImpactReason: '' },
    { applicationName: '客户App', changes: [{ module: '客户管理', functionName: '客户备注', changeType: 'new', description: 'x', evidence: [], status: 'pending', reason: '待确认' }], externalSystems: [], noImpactReason: '' },
  ])
  const result = apply(propose(req.id, 'generate_analysis', {
    analysis: {
      ...analysis,
      applicationDesigns: [{ name: '售后App', summary: 'x', functions: [{ name: '工单跟踪', description: 'x' }] }],
      impact,
    },
  }))
  assert.equal(result.result.version, 1, JSON.stringify(result))
  assert.equal(result.result.autoRegisteredApplications.length, 1)
})
