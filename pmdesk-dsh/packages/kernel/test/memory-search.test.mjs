/**
 * Read-only memory bridge (P0, change 2026-12-18-memory-dsh-native-context):
 * virtual memory hits in search, origin='memory' filtering, KB isolation
 * boundaries (no knowledge_sources/chunks writes, no memory rows in listings,
 * SOURCE_NOT_COMPILABLE for compile requests), scope filtering and stale
 * marking.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, proposals, repo, seedProject, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-MSEARCH', name: '检索产品', role: 'pm' })
const otherPm = seedUser({ id: 'U-MSEARCH-2', name: '他项目产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM'] } })
const otherProject = seedProject({ scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')
addMember(otherProject.id, otherPm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(otherProject.id), otherProject.id)

const knowledgeBase = await import('../src/server/services/knowledge-base.mjs')
const memorySearch = await import('../src/server/services/memory-search.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')
const knowledge = await import('../src/server/services/knowledge.mjs')
const deliverables = await import('../src/server/services/deliverables.mjs')
const docs = await import('../src/server/services/project-docs.mjs')

function loadSkill(slug) {
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    'EV-MSEARCH-' + Math.random().toString(36).slice(2), project.id, null, 'skill-loaded', `加载技能 ${slug}`,
    JSON.stringify({ slug, version: '1.4.0', pack: 'test@1.4.0' }), new Date().toISOString(),
  )
}

function writeMemory(kind, content, applicationId = null) {
  loadSkill({ profile: 'prd-profile', baseline: 'pmdesk-baseline', 'design-spec': 'prd-design-spec' }[kind])
  const row = repo.createProposal({
    action: 'generate_memory_doc',
    payload: { projectId: project.id, kind, content, applicationId },
    summary: '测试记忆',
    actorId: pm.id,
    source: 'agent',
  })
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

function seedFact(overrides = {}) {
  const result = memoryFacts.proposeFacts(overrides.projectId || project.id, pm.id, 'pm', [{
    scope: overrides.scope || 'project',
    applicationId: overrides.applicationId || null,
    kind: overrides.kind || 'decision',
    factType: overrides.factType || 'decided',
    statement: overrides.statement || '客户资料统一由 CRM 维护',
    source: 'source' in overrides ? overrides.source : { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md', quote: '客户资料统一由 CRM 维护' },
    confidence: overrides.confidence ?? 0.9,
  }])
  const factId = result.items[0].id
  store.run("UPDATE memory_facts SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?", pm.id, store.now(), factId)
  return store.get('SELECT * FROM memory_facts WHERE id = ?', factId)
}

function createApp(id, code, name) {
  const existing = store.get('SELECT * FROM applications WHERE id = ?', id)
  if (existing) return existing
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, project.id, code, name, 'pc-web', '测试应用', workspace.projectWorkspaceRoot(project.id), store.now(), store.now(),
  )
  return store.get('SELECT * FROM applications WHERE id = ?', id)
}

const counts = () => ({
  sources: store.get('SELECT COUNT(*) AS n FROM knowledge_sources')?.n || 0,
  chunks: store.get('SELECT COUNT(*) AS n FROM knowledge_chunks')?.n || 0,
  fts: store.get('SELECT COUNT(*) AS n FROM knowledge_chunks_fts')?.n || 0,
})

test('search returns virtual memory doc and fact hits with origin/virtual and ref fields', () => {
  const written = writeMemory('profile', '# 项目画像\n\n## 干系人\n\n- 客户资料统一由 CRM 维护\n')
  assert.equal(written.result.kind, 'profile')
  seedFact({ statement: '客户资料统一由 CRM 维护' })

  const result = knowledgeBase.searchKnowledge(project.id, { q: '客户资料 CRM 维护' })
  assert.ok(Array.isArray(result.items))
  assert.ok(Array.isArray(result.memoryHits))

  const docHit = result.memoryHits.find((hit) => hit.type === 'memory-doc')
  assert.ok(docHit, 'memory doc section should surface as a virtual hit')
  assert.equal(docHit.virtual, true)
  assert.equal(docHit.origin, 'memory')
  assert.equal(docHit.relPath, '项目画像/项目画像.md')
  assert.equal(docHit.kind, 'profile')
  assert.equal(docHit.version, 1)
  assert.match(docHit.hash, /^[0-9a-f]{64}$/)
  assert.ok(docHit.heading)
  assert.equal(docHit.stale, false)
  assert.ok(docHit.snippet.includes('客户资料'))

  const factHit = result.memoryHits.find((hit) => hit.type === 'memory-fact')
  assert.ok(factHit, 'confirmed fact should surface as a virtual hit')
  assert.equal(factHit.virtual, true)
  assert.equal(factHit.origin, 'memory')
  assert.ok(factHit.factId)
  assert.equal(factHit.kind, 'decision')
  assert.equal(factHit.factType, 'decided')
  assert.ok(factHit.updatedAt)
  assert.ok(factHit.source)
  assert.equal(factHit.stale, false)
})

test("origin='memory' search returns memory hits only", () => {
  const result = knowledgeBase.searchKnowledge(project.id, { q: '客户资料', origin: 'memory' })
  assert.deepEqual(result.items, [])
  assert.equal(result.total, result.memoryHits.length)
  assert.ok(result.memoryHits.every((hit) => hit.origin === 'memory' && hit.virtual === true))
})

test('bridge stays read-only and keeps memory docs out of every KB listing', () => {
  docs.saveProjectDoc(project.id, {
    section: 'functions',
    name: '功能清单.md',
    contentBase64: Buffer.from('# 功能\n\n- 客户导入\n').toString('base64'),
  })
  const before = counts()
  const memoryRelPath = '项目画像/项目画像.md'

  knowledgeBase.searchKnowledge(project.id, { q: '客户资料' })
  knowledgeBase.searchKnowledge(project.id, { q: '客户资料', origin: 'memory' })
  memorySearch.memoryCorpus(project.id, {})
  assert.deepEqual(counts(), before, 'memory bridge must not write knowledge_sources/chunks/fts')
  assert.equal(store.get('SELECT COUNT(*) AS n FROM knowledge_sources WHERE origin = ?', 'memory')?.n || 0, 0)

  const sources = knowledgeBase.listKnowledgeSources(project.id, { autoIndex: false }).items
  assert.ok(!sources.some((item) => item.relPath === memoryRelPath), 'memory docs stay out of op=sources')

  const snapshot = knowledge.knowledgeSnapshot(project.id)
  assert.ok(!snapshot.uploads.some((item) => item.relPath === memoryRelPath), 'memory docs stay out of the knowledge snapshot')
  assert.ok(snapshot.uploads.some((item) => item.name === '功能清单.md'))

  const items = deliverables.listDeliverables(project.id, { kind: 'feature-list', limit: 50 })
  assert.ok(!items.items.some((item) => item.id === `doc:${memoryRelPath}`), 'memory docs stay out of deliverables')
  assert.ok(items.items.some((item) => item.id === 'doc:功能清单/功能清单.md'))

  const coverage = knowledgeBase.knowledgeCoverage(project.id)
  assert.ok(!coverage.sources.byOrigin.some((entry) => entry.origin === 'memory'), 'coverage source stats exclude memory')

  assert.throws(
    () => knowledgeBase.createWikiJob(project.id, { trigger: 'manual', sourceIds: [memoryRelPath] }, pm),
    (error) => error.code === 'SOURCE_NOT_COMPILABLE',
  )
  assert.throws(
    () => knowledgeBase.createWikiJob(project.id, { trigger: 'manual', sourceIds: ['KBS-NOPE'] }, pm),
    (error) => error.code === 'KB_SOURCE_NOT_FOUND',
  )
})

test('application scope filters product facts and foreign project memory never leaks', () => {
  const appA = createApp('APP-MSEARCH-A', 'CRM-A', '甲应用')
  const appB = createApp('APP-MSEARCH-B', 'CRM-B', '乙应用')
  seedFact({ scope: 'product', applicationId: appA.id, statement: '甲应用独有口径甲' })
  seedFact({ scope: 'product', applicationId: appB.id, statement: '乙应用独有口径乙' })
  writeMemory('profile', '# 项目画像\n\n## 干系人\n\n- 客户资料统一由 CRM 维护\n\n## 哨兵\n\n- 项目级哨兵字样\n')

  const scoped = knowledgeBase.searchKnowledge(project.id, { q: '独有口径', applicationId: appA.id })
  assert.ok(scoped.memoryHits.some((hit) => hit.type === 'memory-fact' && hit.factId && hit.statement.includes('甲')))
  assert.ok(!scoped.memoryHits.some((hit) => hit.type === 'memory-fact' && hit.statement.includes('乙')), 'other app facts never leak')

  const otherProfile = `# 项目画像\n\n## 外来词\n\n- ${otherProject.id} 专属：绝不跨项目外来词\n`
  const otherWs = workspace.projectWorkspaceRoot(otherProject.id)
  fs.mkdirSync(path.join(otherWs, '项目画像'), { recursive: true })
  fs.writeFileSync(path.join(otherWs, '项目画像', '项目画像.md'), otherProfile)
  store.run(
    `INSERT INTO project_memory_docs (id, project_id, kind, rel_path, version, title, summary, status, content_hash, confirmed_at, confirmed_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'PMD-OTHER', otherProject.id, 'profile', '项目画像/项目画像.md', 1, '项目画像', otherProfile, 'active',
    'a'.repeat(64), store.now(), otherPm.id, store.now(), store.now(),
  )
  const cross = knowledgeBase.searchKnowledge(project.id, { q: '外来词' })
  assert.equal(cross.memoryHits.length, 0, 'foreign project memory docs must not leak into search')
})

test('stale docs are marked stale and stale/unconfirmed facts never become hits', () => {
  store.run("UPDATE project_memory_docs SET status = 'stale' WHERE project_id = ? AND kind = 'profile'", project.id)
  const result = knowledgeBase.searchKnowledge(project.id, { q: '客户资料' })
  const docHit = result.memoryHits.find((hit) => hit.type === 'memory-doc')
  assert.ok(docHit)
  assert.equal(docHit.stale, true)

  const staleFact = seedFact({ statement: '已过期的检索口径事实' })
  store.run("UPDATE memory_facts SET freshness = 'stale' WHERE id = ?", staleFact.id)
  const unconfirmed = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: 'project',
    kind: 'decision',
    factType: 'decided',
    statement: '未确认的检索口径事实',
    source: { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md', quote: '未确认' },
    confidence: 0.9,
  }])
  assert.ok(unconfirmed.items.length)
  const freshSearch = knowledgeBase.searchKnowledge(project.id, { q: '检索口径事实' })
  assert.ok(!freshSearch.memoryHits.some((hit) => hit.type === 'memory-fact' && hit.statement.includes('已过期')))
  assert.ok(!freshSearch.memoryHits.some((hit) => hit.type === 'memory-fact' && hit.statement.includes('未确认')))
})

test('generate_memory_doc sweeps legacy memory knowledge rows', () => {
  const relPath = '设计规范/设计规范.md'
  store.run(
    `INSERT INTO knowledge_sources (id, project_id, application_id, origin, section, rel_path, title, ext, bytes, content_hash, extract_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'KBS-LEGACY-MEM', project.id, null, 'memory', '', relPath, '设计规范', '.md', 10, 'b'.repeat(64), 'indexed', store.now(), store.now(),
  )
  assert.ok(store.get('SELECT id FROM knowledge_sources WHERE id = ?', 'KBS-LEGACY-MEM'))
  writeMemory('design-spec', '# 设计规范\n\n## 色彩\n\n- 主色 #2f54eb\n')
  assert.ok(!store.get('SELECT id FROM knowledge_sources WHERE id = ?', 'KBS-LEGACY-MEM'), 'legacy memory source rows are purged on regeneration')
})
