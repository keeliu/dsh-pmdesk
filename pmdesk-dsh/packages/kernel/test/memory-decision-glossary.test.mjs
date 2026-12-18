/**
 * P2 of the project-memory sub-change: decision (决策记录) and glossary
 * (术语表) project memory docs, rendered from confirmed facts with manual-zone
 * preservation, listing/reading/extraction, product-scope rejection and
 * fact-driven staleness.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
process.env.PMDESK_SKIP_SEED = '1'
const { api, store } = await import('./helpers.mjs')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })
const { get, run } = store

function hashOf(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

let projectSeq = 0
async function fixtureProject() {
  projectSeq += 1
  const created = await call('POST', '/projects', { name: `决策术语项目 ${projectSeq}`, code: `DGL${projectSeq}` }, 'admin')
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return { id: created.body.project.id, workspace: get('SELECT workspace_path FROM projects WHERE id = ?', created.body.project.id).workspace_path }
}

async function fixtureApplication(projectId, name = '报表中心') {
  const created = await call('POST', `/projects/${projectId}/applications`, { name })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.application
}

function sessionSource(project, statement) {
  return { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: `M-${statement.slice(0, 4)}`, quote: statement }
}

async function confirmFact(project, fact) {
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [fact] })
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body))
  const decided = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [proposed.body.items[0].id], decision: 'adopt' })
  assert.equal(decided.status, 200, JSON.stringify(decided.body))
  return get('SELECT * FROM memory_facts WHERE id = ?', proposed.body.items[0].id)
}

function decisionFact(project, statement) {
  return {
    kind: 'decision', factType: 'decided', subject: '决策', predicate: '为', statement,
    source: sessionSource(project, statement),
  }
}

function glossaryFact(project, statement, subject) {
  return {
    kind: 'glossary', factType: 'term', subject, predicate: '指', statement,
    source: sessionSource(project, statement),
  }
}

// --- rendering ----------------------------------------------------------------

test('decision and glossary facts render into dedicated project docs', async () => {
  const project = await fixtureProject()
  const decision = `统一采购由平台部负责-${project.id}`
  const term = `对账口径指跨系统金额核对规则-${project.id}`
  await confirmFact(project, decisionFact(project, decision))
  await confirmFact(project, glossaryFact(project, term, '对账口径'))

  const decisionPath = path.join(project.workspace, '决策记录', '决策记录.md')
  const glossaryPath = path.join(project.workspace, '术语表', '术语表.md')
  const factsPath = path.join(project.workspace, '项目记忆', '项目记忆.md')
  assert.ok(fs.existsSync(decisionPath), 'decision doc is rendered')
  assert.ok(fs.existsSync(glossaryPath), 'glossary doc is rendered')
  const decisionContent = fs.readFileSync(decisionPath, 'utf8')
  assert.match(decisionContent, /machine:start/)
  assert.match(decisionContent, new RegExp(decision.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const glossaryContent = fs.readFileSync(glossaryPath, 'utf8')
  assert.match(glossaryContent, /对账口径：/)
  assert.match(glossaryContent, new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

  // the facts doc no longer carries decision/glossary facts
  const factsContent = fs.readFileSync(factsPath, 'utf8')
  assert.ok(!factsContent.includes(decision))
  assert.ok(!factsContent.includes(term))

  // registered rows with kind, version, hash; nothing lands in knowledge sources
  for (const kind of ['decision', 'glossary']) {
    const row = get("SELECT * FROM project_memory_docs WHERE project_id = ? AND kind = ? AND status <> 'superseded'", project.id, kind)
    assert.ok(row, `${kind} row is registered`)
    assert.ok(row.version >= 1)
    assert.ok(row.content_hash)
  }
  const knowledge = store.all('SELECT rel_path FROM knowledge_sources WHERE project_id = ?', project.id).map((row) => row.rel_path || '')
  assert.ok(knowledge.every((relPath) => !relPath.includes('决策记录')), 'decision docs never register as knowledge sources')
  assert.ok(knowledge.every((relPath) => !relPath.includes('术语表')), 'glossary docs never register as knowledge sources')
})

// --- list / read / index / extract --------------------------------------------

test('decision and glossary docs list, read, index and extract; empty state is not an error', async () => {
  const project = await fixtureProject()
  const empty = await call('GET', `/projects/${project.id}/memory/decision`)
  assert.equal(empty.status, 200, JSON.stringify(empty.body))
  assert.equal(empty.body.status, 'missing')
  assert.equal(empty.body.doc, null)

  const memory = await import('../src/server/services/memory.mjs')
  const emptyIndex = memory.memoryDocsIndex(project.id, { kind: 'decision' })
  assert.equal(emptyIndex.items.length, 0)

  const statement = `采购走统一入口-${project.id}`
  await confirmFact(project, decisionFact(project, statement))

  const listed = await call('GET', `/projects/${project.id}/memory`)
  assert.equal(listed.status, 200, JSON.stringify(listed.body))
  const decisionEntry = listed.body.memory.find((item) => item.kind === 'decision')
  assert.ok(decisionEntry)
  assert.equal(decisionEntry.status, 'active')
  assert.ok(decisionEntry.relPath.endsWith('决策记录/决策记录.md'))
  const glossaryEntry = listed.body.memory.find((item) => item.kind === 'glossary')
  assert.ok(glossaryEntry)
  assert.equal(glossaryEntry.status, 'active')

  const read = await call('GET', `/projects/${project.id}/memory/decision`)
  assert.equal(read.status, 200, JSON.stringify(read.body))
  assert.equal(read.body.status, 'active')
  assert.match(read.body.content, new RegExp(statement.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

  const index = memory.memoryDocsIndex(project.id, { kind: 'decision' })
  assert.equal(index.items.length, 1)
  assert.equal(index.items[0].kind, 'decision')
  assert.ok(index.items[0].hash)
  assert.ok(Array.isArray(index.items[0].headings))

  // pmdesk_read_doc surface: the extract route serves the memory doc
  const extracted = await call('GET', `/projects/${project.id}/docs/extract`, {}, 'pm', { path: '决策记录/决策记录.md' })
  assert.equal(extracted.status, 200, JSON.stringify(extracted.body))
  assert.match(extracted.body.text || '', new RegExp(statement.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

// --- product scope rejection ---------------------------------------------------

test('product scope rejects decision and glossary memory docs', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project.id)

  const write = await call('POST', `/projects/${project.id}/memory/decision`, { applicationId: app.id, content: '# 决策\n' })
  assert.equal(write.status, 400, JSON.stringify(write.body))
  assert.equal(write.body.code, 'MEMORY_KIND_NOT_APPLICATION')
  const read = await call('GET', `/projects/${project.id}/memory/glossary`, {}, 'pm', { applicationId: app.id })
  assert.equal(read.status, 400, JSON.stringify(read.body))
  assert.equal(read.body.code, 'MEMORY_KIND_NOT_APPLICATION')

  // confirming product facts renders the product facts doc only
  await confirmFact(project, {
    scope: 'product', applicationId: app.id, kind: 'baseline', factType: 'implemented',
    subject: '导出', statement: `报表中心支持导出-${project.id}`,
    source: { type: 'document', relPath: '产品基线.md', quote: '导出', evidence: 'baseline' },
  })
  assert.ok(!fs.existsSync(path.join(project.workspace, '决策记录', '决策记录.md')), 'no project decision doc from product renders')
  const row = get("SELECT * FROM project_memory_docs WHERE project_id = ? AND kind = 'decision'", project.id)
  assert.equal(row, undefined)
})

// --- manual zone + external modification ---------------------------------------

test('manual zone of the decision doc survives re-renders', async () => {
  const project = await fixtureProject()
  const first = `周五联调-${project.id}`
  await confirmFact(project, decisionFact(project, first))

  const decisionPath = path.join(project.workspace, '决策记录', '决策记录.md')
  let content = fs.readFileSync(decisionPath, 'utf8')
  content = content.replace('<!-- machine:end -->', '<!-- machine:end -->\n<!-- manual:start -->\n- 人工补充：决策记录勿删\n<!-- manual:end -->')
  fs.writeFileSync(decisionPath, content, 'utf8')
  const row = get("SELECT id FROM project_memory_docs WHERE project_id = ? AND kind = 'decision' ORDER BY version DESC LIMIT 1", project.id)
  run('UPDATE project_memory_docs SET content_hash = ? WHERE id = ?', hashOf(content), row.id)

  const second = `每周三评审-${project.id}`
  await confirmFact(project, decisionFact(project, second))
  const updated = fs.readFileSync(decisionPath, 'utf8')
  assert.match(updated, /人工补充：决策记录勿删/, 'manual zone survives the re-render')
  assert.match(updated, new RegExp(second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(updated, new RegExp(first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('external modification of the decision doc is never silently overwritten', async () => {
  const project = await fixtureProject()
  const first = `外部修改前决策-${project.id}`
  await confirmFact(project, decisionFact(project, first))

  const decisionPath = path.join(project.workspace, '决策记录', '决策记录.md')
  const external = '系统外直接修改：新增决策\n'
  fs.writeFileSync(decisionPath, external, 'utf8')

  const second = `外部修改后决策-${project.id}`
  await confirmFact(project, decisionFact(project, second))
  const after = fs.readFileSync(decisionPath, 'utf8')
  assert.equal(after, external, 'the externally modified decision doc keeps its content')

  // the facts doc still re-renders normally
  const factsPath = path.join(project.workspace, '项目记忆', '项目记忆.md')
  assert.ok(fs.existsSync(factsPath))
})

// --- fact-driven staleness -----------------------------------------------------

test('decision doc staleness follows its confirmed facts', async () => {
  const project = await fixtureProject()
  const fact = await confirmFact(project, decisionFact(project, `决策新鲜度-${project.id}`))

  const before = await call('GET', `/projects/${project.id}/memory`)
  assert.equal(before.body.memory.find((item) => item.kind === 'decision').status, 'active')

  run('UPDATE memory_facts SET updated_at = ? WHERE id = ?', new Date(Date.now() + 60000).toISOString(), fact.id)
  const after = await call('GET', `/projects/${project.id}/memory`)
  assert.equal(after.body.memory.find((item) => item.kind === 'decision').status, 'stale')

  // unrelated analysis versions never flip a fact-derived doc
  const row = get("SELECT * FROM project_memory_docs WHERE project_id = ? AND kind = 'decision' AND status <> 'superseded'", project.id)
  run('UPDATE project_memory_docs SET updated_at = ? WHERE id = ?', new Date(Date.now() + 120000).toISOString(), row.id)
  const settled = await call('GET', `/projects/${project.id}/memory`)
  assert.equal(settled.body.memory.find((item) => item.kind === 'decision').status, 'active')
})
