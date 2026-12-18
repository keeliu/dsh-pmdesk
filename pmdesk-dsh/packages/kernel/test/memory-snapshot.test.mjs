/**
 * Memory snapshot contract (P0): doc metadata with hash/headings, the citable
 * fact partition, per-application feature summaries, and the paginated query
 * envelopes for facts and features.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { addMember, proposals, repo, seedProject, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-SNAP', name: '快照产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const memory = await import('../src/server/services/memory.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')
const featureIndex = await import('../src/server/services/feature-index.mjs')

const ws = workspace.projectWorkspaceRoot(project.id)

function loadSkill(slug) {
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    'EV-SNAP-' + Math.random().toString(36).slice(2), project.id, null, 'skill-loaded', `加载技能 ${slug}`,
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

function createApp() {
  const existing = store.get('SELECT * FROM applications WHERE id = ?', 'APP-SNAP')
  if (existing) return existing
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'APP-SNAP', project.id, 'CRM', '客户App', 'pc-web', '客户管理', ws, store.now(), store.now(),
  )
  return store.get('SELECT * FROM applications WHERE id = ?', 'APP-SNAP')
}

function seedFeature(appId, overrides = {}) {
  const id = overrides.id || 'AFT-S' + Math.random().toString(36).slice(2, 8).toUpperCase()
  store.run(
    `INSERT INTO application_features (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, appId, overrides.module || '客户管理', overrides.name || '客户导入',
    overrides.description || '批量导入客户资料', overrides.status || 'implemented',
    overrides.sourceRef || '产品基线/产品基线-2026-12-18.md#v1', overrides.factId || null,
    overrides.baselineVersion || 1, store.now(), store.now(),
  )
  return store.get('SELECT * FROM application_features WHERE id = ?', id)
}

function seedFact(overrides = {}) {
  const result = memoryFacts.proposeFacts(project.id, pm.id, 'pm', [{
    scope: overrides.scope || 'project',
    applicationId: overrides.applicationId || null,
    kind: overrides.kind || 'decision',
    factType: overrides.factType || 'decided',
    statement: overrides.statement || '客户资料统一由 CRM 维护',
    source: 'source' in overrides ? overrides.source : { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md', quote: '客户资料统一由 CRM 维护' },
    confidence: overrides.confidence ?? 0.9,
  }])
  if (overrides.proposed) return result.items[0]
  const factId = result.items[0].id
  store.run("UPDATE memory_facts SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?", pm.id, store.now(), factId)
  return store.get('SELECT * FROM memory_facts WHERE id = ?', factId)
}

test('project snapshot carries doc metadata, the citable partition and app feature summaries', () => {
  writeMemory('profile', '# 项目画像\n\n- 系统范围：CRM\n## 干系人\n\n- 林产品\n')
  const app = createApp()
  seedFeature(app.id)
  seedFact()
  seedFact({ proposed: true, scope: 'project', statement: '待确认的决策' })
  seedFact({ scope: 'project', kind: 'preference', factType: 'assumption', statement: '假设：后续支持导出', source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-SNAP', quote: '后续支持导出' } })

  const snapshot = memory.memorySnapshot(project.id, { withContent: false })
  assert.equal(snapshot.scope, 'project')
  const profile = snapshot.docs.find((doc) => doc.kind === 'profile')
  assert.equal(profile.version, 1)
  assert.equal(profile.status, 'active')
  assert.match(profile.hash, /^[0-9a-f]{64}$/)
  assert.ok(profile.updatedAt)
  assert.ok(profile.headings.some((heading) => heading.title === '干系人'))
  assert.equal(profile.content, null, 'withContent:false keeps bodies out')

  assert.ok(snapshot.facts.citable.every((fact) => fact.citable === true))
  assert.ok(snapshot.facts.citable.some((fact) => fact.statement === '客户资料统一由 CRM 维护'))
  assert.equal(snapshot.facts.pendingCount, 1)
  assert.ok(!snapshot.facts.citable.some((fact) => fact.statement.includes('假设')))
  assert.ok(Array.isArray(snapshot.facts.staleFactIds))

  const appEntry = snapshot.applications.find((entry) => entry.id === app.id)
  assert.ok(appEntry)
  assert.equal(appEntry.features.implemented, 1)
  assert.equal(appEntry.features.total, 1)
  assert.ok(appEntry.features.summary.some((entry) => entry.includes('客户导入')))
})

test('application snapshot isolates product facts and features and 404s foreign apps', () => {
  const app = createApp()
  seedFact({ scope: 'product', applicationId: app.id, kind: 'baseline', factType: 'implemented', statement: '客户导入已上线', source: { type: 'document', relPath: '产品基线/产品基线-2026-12-18.md', evidence: 'baseline' } })
  const snapshot = memory.memorySnapshot(project.id, { withContent: false, applicationId: app.id })
  assert.equal(snapshot.scope, 'application')
  assert.deepEqual(snapshot.application, { id: app.id, code: 'CRM', name: '客户App' })
  assert.ok(snapshot.facts.citable.some((fact) => fact.statement === '客户导入已上线'))
  assert.ok(!snapshot.facts.citable.some((fact) => fact.scope === 'project'), 'project facts never leak into an application snapshot')
  assert.throws(() => memory.memorySnapshot(project.id, { applicationId: 'FOREIGN' }), (error) => error.code === 'APPLICATION_NOT_FOUND')
})

test('stale and source-missing confirmed facts stay out of citable and land in staleFactIds', () => {
  const staleFact = seedFact({ scope: 'project', statement: '过期的决策内容' })
  store.run("UPDATE memory_facts SET freshness = 'stale' WHERE id = ?", staleFact.id)
  const missingSource = seedFact({ scope: 'project', statement: '来源文件已丢失' })
  store.run("UPDATE memory_facts SET freshness = 'source-missing' WHERE id = ?", missingSource.id)
  const partition = memoryFacts.factPartition(project.id, { scope: 'project' })
  assert.ok(!partition.citable.some((fact) => fact.id === staleFact.id))
  assert.ok(!partition.citable.some((fact) => fact.id === missingSource.id))
  assert.ok(partition.staleFactIds.includes(staleFact.id))
  assert.ok(partition.staleFactIds.includes(missingSource.id))
})

test('listFacts pages with nextOffset/truncated and filters by keyword', () => {
  for (let i = 0; i < 5; i += 1) {
    seedFact({ scope: 'project', kind: 'preference', statement: `分页关键字事实 ${i}` })
  }
  const first = memoryFacts.listFacts(project.id, { scope: 'project', kind: 'preference', keyword: '分页关键字', limit: 3, offset: 0 })
  assert.equal(first.items.length, 3)
  assert.equal(first.total, 5)
  assert.equal(first.truncated, true)
  assert.equal(first.nextOffset, 3)
  const second = memoryFacts.listFacts(project.id, { scope: 'project', kind: 'preference', keyword: '分页关键字', limit: 3, offset: first.nextOffset })
  assert.equal(second.items.length, 2)
  assert.equal(second.truncated, false)
  assert.equal(second.nextOffset, null)
  const all = new Set([...first.items, ...second.items].map((fact) => fact.id))
  assert.equal(all.size, 5)
})

test('queryFeatures pages and filters by module while listFeatures stays an array', () => {
  const app = createApp()
  seedFeature(app.id, { name: '导入A', module: '分页模块' })
  seedFeature(app.id, { name: '导入B', module: '分页模块' })
  seedFeature(app.id, { name: '报表导出', module: '报表' })
  const page = featureIndex.queryFeatures(project.id, { applicationId: app.id, module: '分页模块', limit: 1, offset: 0 })
  assert.equal(page.total, 2)
  assert.equal(page.items.length, 1)
  assert.equal(page.truncated, true)
  assert.equal(page.nextOffset, 1)
  assert.ok(page.items[0].sourceRef)
  assert.ok(page.items[0].baselineVersion)
  const list = featureIndex.listFeatures(project.id, { applicationId: app.id, module: '分页模块' })
  assert.ok(Array.isArray(list))
  assert.equal(list.length, 2)
  const byKeyword = featureIndex.queryFeatures(project.id, { applicationId: app.id, keyword: '报表' })
  assert.equal(byKeyword.total, 1)
})
