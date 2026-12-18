/**
 * Memory-bridge QA citations and virtual graph nodes (change
 * 2026-12-18-memory-dsh-native-context, knowledge-base 增量):
 * retrieval order 页面 → 图谱邻居 → 记忆虚拟命中 → 原文回退, numbered
 * `id=C1..` citations with `stale:false`, stale memory never becomes
 * determinate evidence, and the graph merges read-only virtual
 * feature/fact nodes without writing kg tables.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, seedProject, seedUser, store, api } from './helpers.mjs'
import { workspace } from './helpers.mjs'

const { get, all, run, now, uid } = store

const memory = await import('../src/server/services/memory.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')

function ensureWorkspace(project) {
  const root = workspace.projectWorkspaceRoot(project.id)
  fs.mkdirSync(root, { recursive: true })
  run('UPDATE projects SET workspace_path = ? WHERE id = ?', root, project.id)
  return root
}

const call = (method, pathname, body = {}, role = 'pm', query = {}) =>
  api.handleApi({ method, pathname, body, role, query })

function createApp(project, id, name) {
  const existing = get('SELECT * FROM applications WHERE id = ?', id)
  if (existing) return existing
  run(
    `INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id, project.id, id, name, 'pc-web', '', workspace.projectWorkspaceRoot(project.id), store.now(), store.now(),
  )
  return get('SELECT * FROM applications WHERE id = ?', id)
}

async function uploadDoc(project, { name, content, applicationId = null } = {}) {
  const res = await call('POST', `/projects/${project.id}/docs/upload`, {
    section: 'functions', name, applicationId, contentBase64: Buffer.from(content).toString('base64'),
  })
  assert.equal(res.status, 201, `upload failed: ${JSON.stringify(res.body)}`)
  return res.body.doc
}

function validDraft(project, sourceRelPath, overrides = {}) {
  return {
    title: overrides.title || '客户资料导入',
    pageType: overrides.pageType || 'feature',
    module: overrides.module || '资料管理',
    summary: overrides.summary || '客户资料的批量导入功能',
    contentMd: overrides.contentMd || '## 结论\n客户资料支持 Excel 批量导入。\n\n来源见引用。',
    citations: overrides.citations !== undefined ? overrides.citations : [
      { source: sourceRelPath, quote: '客户资料支持 Excel 批量导入', heading: '结论' },
    ],
    ...(overrides.extra || {}),
  }
}

async function publishPage(project, docRelPath, overrides = {}) {
  const draft = await call('POST', `/projects/${project.id}/wiki/drafts`, { pages: [validDraft(project, docRelPath, overrides)] })
  assert.equal(draft.status, 200, `draft failed: ${JSON.stringify(draft.body)}`)
  const pageId = draft.body.pages[0].id
  const pub = await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/publish`)
  assert.equal(pub.status, 200, `publish failed: ${JSON.stringify(pub.body)}`)
  return pageId
}

function seedFeature(project, appId, { name = '批量导入客户', module = '资料管理' } = {}) {
  const id = 'AFT-' + Math.random().toString(36).slice(2, 8).toUpperCase()
  run(
    `INSERT INTO application_features (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, appId, module, name, '', 'implemented', '产品基线/基线.md', null, 1, store.now(), store.now(),
  )
  return get('SELECT * FROM application_features WHERE id = ?', id)
}

function seedConfirmedFact(project, pm, { applicationId, statement, source = null, factType = 'decided', confidence = 0.9 }) {
  const view = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: 'product',
    applicationId,
    kind: 'baseline',
    factType,
    statement,
    source: source || { type: 'document', relPath: '产品基线/基线.md', quote: statement },
    confidence,
  }])
  const factId = view.items[0].id
  run('UPDATE memory_facts SET status = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ?', 'confirmed', pm.id, store.now(), factId)
  return get('SELECT * FROM memory_facts WHERE id = ?', factId)
}

function seedMemoryDoc(project, { content, applicationId = null } = {}) {
  const written = memory.writeMemoryDoc(project.id, {
    kind: 'baseline', content, applicationId,
  }, { id: 'U-MB-PM', role: 'pm' })
  return written
}

function seedMember(project, id) {
  const pm = seedUser({ id, name: '记忆桥产品', role: 'pm' })
  addMember(project.id, pm.id, 'pm')
  return pm
}

const ask = (project, question, extra = {}) =>
  call('POST', `/projects/${project.id}/knowledge/ask`, { question, ...extra })

test('page, memory and chunk hits are ordered and numbered with stale markers', async () => {
  const project = seedProject({ name: '混合引用' })
  ensureWorkspace(project)
  const app = createApp(project, 'APP-MIX-CRM', '客户App')
  const pm = seedMember(project, 'U-MIX-PM')
  const doc = await uploadDoc(project, { name: '功能清单.md', content: '# 功能\n客户资料支持 Excel 批量导入。', applicationId: app.id })
  await publishPage(project, doc.relPath, { applicationId: app.id })
  const fact = seedConfirmedFact(project, pm, {
    applicationId: app.id,
    statement: '客户资料由 CRM 统一维护，批量导入支持 Excel 模板。',
  })

  const res = await ask(project, '客户资料如何批量导入')
  assert.equal(res.status, 200)
  assert.equal(res.body.covered, true)
  const citations = res.body.citations
  assert.ok(citations.some((citation) => citation.type === 'page'), 'page citation expected')
  assert.ok(citations.some((citation) => citation.type === 'memory-fact' && citation.factId === fact.id), 'memory-fact citation expected')
  assert.ok(citations.some((citation) => citation.type === 'chunk'), 'chunk citation expected')
  const pageIndex = citations.findIndex((citation) => citation.type === 'page')
  const factIndex = citations.findIndex((citation) => citation.type === 'memory-fact')
  const chunkIndex = citations.findIndex((citation) => citation.type === 'chunk')
  assert.ok(pageIndex < factIndex, 'pages come before memory')
  assert.ok(factIndex < chunkIndex, 'memory comes before chunk fallback')
  assert.equal(citations[chunkIndex].type, 'chunk', 'chunk fallback is last')
  citations.forEach((citation, index) => {
    assert.equal(citation.id, `C${index + 1}`, 'citations are numbered C1..Cn in order')
    assert.equal(citation.stale, false, 'every determinate citation is marked stale:false')
  })
  assert.equal(res.body.confidence, 0.7, 'single page keeps page-driven confidence')
})

test('memory-only questions answer from virtual citations without touching source tables', async () => {
  const project = seedProject({ name: '记忆问答' })
  ensureWorkspace(project)
  const app = createApp(project, 'APP-MEM-CRM', '客户App')
  const pm = seedMember(project, 'U-MEM-PM')
  seedMemoryDoc(project, { content: '# 产品基线\n统一采购平台项目。', applicationId: app.id })
  seedConfirmedFact(project, pm, { applicationId: app.id, statement: '统一采购由平台部负责。' })

  const res = await ask(project, '统一采购由谁负责')
  assert.equal(res.status, 200)
  assert.equal(res.body.covered, true)
  assert.ok(res.body.answer.includes('根据项目记忆中的已确认内容'), `answer prefix: ${res.body.answer}`)
  const types = res.body.citations.map((citation) => citation.type)
  assert.ok(types.includes('memory-fact'), 'fact cited')
  assert.ok(types.includes('memory-doc'), 'doc cited')
  for (const citation of res.body.citations) {
    assert.match(citation.id, /^C\d+$/)
    assert.equal(citation.stale, false)
    if (citation.type === 'memory-doc') {
      assert.ok(citation.relPath && citation.kind && citation.version && citation.hash, 'doc citation carries relPath/kind/version/hash')
    }
    if (citation.type === 'memory-fact') {
      assert.ok(citation.factId && citation.kind && citation.factType && citation.updatedAt && citation.source, 'fact citation carries factId/kind/factType/updatedAt/source')
    }
  }
  assert.equal(res.body.confidence, 0.7, 'confirmed facts drive memory confidence')
  assert.equal(get('SELECT COUNT(*) AS c FROM knowledge_sources WHERE project_id = ?', project.id).c, 0, 'no source rows registered')
  assert.equal(get('SELECT COUNT(*) AS c FROM knowledge_chunks c JOIN knowledge_sources s ON s.id = c.source_id WHERE s.project_id = ?', project.id).c, 0, 'no chunk rows registered')
})

test('stale-only memory records a gap and never becomes determinate evidence', async () => {
  const project = seedProject({ name: '失效记忆' })
  ensureWorkspace(project)
  const app = createApp(project, 'APP-STALE-CRM', '客户App')
  const written = seedMemoryDoc(project, { content: '# 对账规则\n对账规则按日对账。', applicationId: app.id })
  run("UPDATE project_memory_docs SET status = 'stale' WHERE project_id = ? AND rel_path = ?", project.id, written.relPath)

  const res = await ask(project, '对账规则是什么')
  assert.equal(res.status, 200)
  assert.equal(res.body.covered, false)
  assert.ok(res.body.answer.includes('知识库未覆盖'))
  assert.equal(res.body.citations.length, 0, 'stale hits are never cited')
  assert.ok(res.body.gaps.some((gap) => /失效/.test(gap.suggestion)), 'stale memory records a gap with a stale suggestion')
  const gapRow = get('SELECT * FROM knowledge_gaps WHERE project_id = ?', project.id)
  assert.ok(gapRow, 'gap row persisted')
})

test('qa history and determinism keep the new citation types', async () => {
  const project = seedProject({ name: '问答留痕' })
  ensureWorkspace(project)
  const app = createApp(project, 'APP-HIST-CRM', '客户App')
  const pm = seedMember(project, 'U-HIST-PM')
  seedConfirmedFact(project, pm, { applicationId: app.id, statement: '积分规则按消费金额累计。' })

  const first = await ask(project, '积分规则是什么')
  const second = await ask(project, '积分规则是什么')
  assert.equal(first.body.covered, true)
  assert.equal(second.body.covered, true)
  assert.deepEqual(first.body.citations, second.body.citations, 'identical inputs yield identical citations')
  assert.equal(first.body.answer, second.body.answer, 'deterministic extractive answer')
  assert.equal(first.body.confidence, second.body.confidence)

  const detail = await call('GET', `/projects/${project.id}/knowledge/ask/conversations/${first.body.conversationId}`)
  assert.equal(detail.status, 200)
  const qa = detail.body.conversation.messages[1].qa
  assert.ok(qa.citations.some((citation) => citation.type === 'memory-fact'), 'history keeps the new citation type')
  const saved = qa.citations.find((citation) => citation.type === 'memory-fact')
  assert.ok(saved.id && saved.factId && saved.updatedAt && saved.source, 'history keeps id/factId/updatedAt/source')
})

test('graph merges read-only virtual feature nodes and edges without writing kg tables', async () => {
  const project = seedProject({ name: '图谱虚拟' })
  ensureWorkspace(project)
  const app = createApp(project, 'APP-GRAPH-CRM', '客户App')
  const doc = await uploadDoc(project, { name: '功能清单.md', content: '# 功能\n客户资料支持 Excel 批量导入。', applicationId: app.id })
  await publishPage(project, doc.relPath, { extra: { applicationId: app.id } })
  const feature = seedFeature(project, app.id)
  const beforeNodes = get('SELECT COUNT(*) AS c FROM kg_nodes WHERE project_id = ?', project.id).c
  const beforeEdges = get('SELECT COUNT(*) AS c FROM kg_edges WHERE project_id = ?', project.id).c

  const typed = await call('GET', `/projects/${project.id}/knowledge/graph`, {}, 'pm', { types: 'feature' })
  assert.equal(typed.status, 200)
  const featureNode = typed.body.nodes.find((node) => node.type === 'feature')
  assert.ok(featureNode, 'virtual feature node present')
  assert.equal(featureNode.id, `feature:${feature.id}`)
  assert.equal(featureNode.virtual, true)
  assert.equal(featureNode.meta.module, '资料管理')
  assert.ok(typed.body.edges.some((edge) => edge.virtual === true && edge.to === `feature:${feature.id}` && edge.relation === 'contains'), 'virtual contains edge to the product node')

  const overview = await call('GET', `/projects/${project.id}/knowledge/graph`)
  assert.ok(!overview.body.nodes.some((node) => node.virtual), 'default overview stays persisted-only')

  assert.equal(get('SELECT COUNT(*) AS c FROM kg_nodes WHERE project_id = ?', project.id).c, beforeNodes, 'kg_nodes untouched')
  assert.equal(get('SELECT COUNT(*) AS c FROM kg_edges WHERE project_id = ?', project.id).c, beforeEdges, 'kg_edges untouched')
})

test('graph seed resolves a virtual fact node with a derived_from edge', async () => {
  const project = seedProject({ name: '事实种子' })
  ensureWorkspace(project)
  const app = createApp(project, 'APP-FSEED-CRM', '客户App')
  const pm = seedMember(project, 'U-FSEED-PM')
  run(
    `INSERT INTO kg_nodes (id, project_id, type, name, ref_id, meta_json) VALUES (?,?,?,?,?,?)`,
    'KGN-DOC-SEED', project.id, 'document', '基线.md', null, JSON.stringify({ relPath: '产品基线/基线.md' }),
  )
  const fact = seedConfirmedFact(project, pm, {
    applicationId: app.id,
    statement: '采购申请须经平台部审批后生效。',
    source: { type: 'document', relPath: '产品基线/基线.md', quote: '采购申请须经平台部审批后生效。' },
  })
  const beforeNodes = get('SELECT COUNT(*) AS c FROM kg_nodes WHERE project_id = ?', project.id).c

  const res = await call('GET', `/projects/${project.id}/knowledge/graph`, {}, 'pm', { seed: `fact:${fact.id}` })
  assert.equal(res.status, 200)
  const factNode = res.body.nodes.find((node) => node.id === `fact:${fact.id}`)
  assert.ok(factNode, 'virtual fact node resolved by seed')
  assert.equal(factNode.virtual, true)
  assert.equal(factNode.meta.factType, 'decided')
  assert.ok(res.body.nodes.some((node) => node.id === 'KGN-DOC-SEED'), 'referenced document node included')
  assert.ok(res.body.edges.some((edge) => edge.virtual === true && edge.from === `fact:${fact.id}` && edge.to === 'KGN-DOC-SEED' && edge.relation === 'derived_from'), 'derived_from edge to the document')

  const unknown = await call('GET', `/projects/${project.id}/knowledge/graph`, {}, 'pm', { seed: 'fact:NOT-A-FACT' })
  assert.equal(unknown.body.empty, true)
  assert.equal(get('SELECT COUNT(*) AS c FROM kg_nodes WHERE project_id = ?', project.id).c, beforeNodes, 'kg_nodes untouched')
})

test('memory facts are scoped by application and project', async () => {
  const project = seedProject({ name: '范围过滤' })
  ensureWorkspace(project)
  const appA = createApp(project, 'APP-SCOPE-A', '甲App')
  const appB = createApp(project, 'APP-SCOPE-B', '乙App')
  const pm = seedMember(project, 'U-SCOPE-PM')
  seedConfirmedFact(project, pm, { applicationId: appA.id, statement: '对账规则按日对账。' })

  const inScope = await ask(project, '对账规则是什么', { applicationId: appA.id })
  assert.equal(inScope.body.covered, true)
  assert.ok(inScope.body.citations.some((citation) => citation.type === 'memory-fact'), 'fact answers within its application scope')

  const outOfApp = await ask(project, '对账规则是什么', { applicationId: appB.id })
  assert.equal(outOfApp.body.covered, false, 'fact of another application never answers')

  const other = seedProject({ name: '范围过滤乙' })
  ensureWorkspace(other)
  const crossProject = await ask(other, '对账规则是什么')
  assert.equal(crossProject.body.covered, false, 'fact of another project never answers')
})
