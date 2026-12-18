/**
 * Memory metrics aggregation (change 2026-12-18-memory-dsh-native-context,
 * ai-orchestration 增量 P2): derived read of the append-only event log.
 * Zeroed buckets on empty ranges, range filtering, project isolation,
 * role guard (pm/admin/reviewer), and payloads that never carry memory or
 * document text.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { seedProject, store, api } from './helpers.mjs'

const { get, run, now, uid, logEvent } = store

const memoryMetrics = (await import('../src/server/services/memory-metrics.mjs')).memoryMetrics

function seedEvents(projectId, rows) {
  for (const row of rows) {
    run(
      'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, actor_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
      uid('EV-'), row.projectId ?? projectId, row.requirementId ?? null, row.type, row.message || '',
      JSON.stringify(row.payload || {}), null, row.createdAt || now(),
    )
  }
}

const call = (method, pathname, body = {}, role = 'pm', query = {}) =>
  api.handleApi({ method, pathname, body, role, query })

test('aggregates context, harvest, tool and citation buckets from events', () => {
  const project = seedProject({ name: '指标演示' })
  seedEvents(project.id, [
    { type: 'context-pack-injected', payload: { chars: 1000, truncated: false, omittedRefs: 2 } },
    { type: 'context-pack-injected', payload: { chars: 3000, truncated: true, omittedRefs: 0 } },
    { type: 'context-pack-skipped', payload: {} },
    { type: 'context-pack-skipped', payload: {} },
    { type: 'context-pack-rebuilt', payload: {} },
    { type: 'context-pack-failed', payload: { error: 'boom' } },
    { type: 'context-tool-call', payload: { tool: 'pmdesk_query', kind: 'facts', limit: 20, resultCount: 5, truncated: false, durationMs: 12 } },
    { type: 'context-tool-call', payload: { tool: 'pmdesk_query', kind: 'facts', limit: 20, resultCount: 7, truncated: true, durationMs: 15 } },
    { type: 'context-tool-call', payload: { tool: 'pmdesk_kb', op: 'ask', resultCount: 3, truncated: false, durationMs: 8 } },
    { type: 'memory-harvest', payload: { messages: 4, candidates: 3, proposed: 2, inserted: 1, duplicates: 1, conflicts: 1, rejected: 1 } },
    { type: 'memory-harvest-failed', payload: {} },
    { type: 'memory-fact-proposed', payload: {} },
    { type: 'memory-fact-proposed', payload: {} },
    { type: 'analysis-ref-invalid', payload: { code: 'ANALYSIS_REF_INVALID' } },
    { type: 'analysis-impact-invalid', payload: { code: 'ANALYSIS_IMPACT_COVERAGE' } },
    { type: 'kb-citation', payload: { covered: true, typeCounts: { page: 1, chunk: 2 }, staleFiltered: 1 } },
    { type: 'kb-citation', payload: { covered: true, typeCounts: { 'memory-fact': 1 }, staleFiltered: 0 } },
  ])

  const metrics = memoryMetrics(project.id, {})
  assert.deepEqual(metrics.context, {
    injected: 2,
    skipped: 2,
    rebuilt: 1,
    failed: 1,
    avgChars: 2000,
    truncatedRate: 0.5,
    omittedRefsCount: 2,
  })
  assert.deepEqual(metrics.harvest, {
    turnsProcessed: 4,
    proposed: 2,
    duplicates: 1,
    conflicts: 1,
    rejected: 1,
    failed: 1,
  })
  assert.deepEqual(metrics.tools, [
    { tool: 'pmdesk_kb', key: 'ask', count: 1, truncatedRate: 0 },
    { tool: 'pmdesk_query', key: 'facts', count: 2, truncatedRate: 0.5 },
  ])
  assert.deepEqual(metrics.citations, {
    byType: { page: 1, chunk: 2, 'memory-fact': 1 },
    staleFiltered: 1,
    invalid: 2,
  })
})

test('empty event log returns zeroed buckets', () => {
  const project = seedProject({ name: '空指标' })
  const metrics = memoryMetrics(project.id, {})
  assert.deepEqual(metrics.context, { injected: 0, skipped: 0, rebuilt: 0, failed: 0, avgChars: 0, truncatedRate: 0, omittedRefsCount: 0 })
  assert.deepEqual(metrics.harvest, { turnsProcessed: 0, proposed: 0, duplicates: 0, conflicts: 0, rejected: 0, failed: 0 })
  assert.deepEqual(metrics.tools, [])
  assert.deepEqual(metrics.citations, { byType: {}, staleFiltered: 0, invalid: 0 })
})

test('from/to range filters events and other projects stay isolated', () => {
  const project = seedProject({ name: '范围过滤' })
  const other = seedProject({ name: '别的项目' })
  seedEvents(project.id, [
    { type: 'context-pack-injected', createdAt: '2026-12-01T10:00:00.000Z', payload: { chars: 100, truncated: false, omittedRefs: 0 } },
    { type: 'context-pack-injected', createdAt: '2026-12-15T10:00:00.000Z', payload: { chars: 200, truncated: false, omittedRefs: 0 } },
    { type: 'context-pack-injected', createdAt: '2026-12-31T10:00:00.000Z', payload: { chars: 400, truncated: false, omittedRefs: 0 } },
  ])
  seedEvents(other.id, [
    { type: 'context-pack-injected', createdAt: '2026-12-15T10:00:00.000Z', payload: { chars: 900, truncated: false, omittedRefs: 0 } },
  ])

  const ranged = memoryMetrics(project.id, { from: '2026-12-10', to: '2026-12-20' })
  assert.equal(ranged.context.injected, 1, 'only the in-range event counts')
  assert.equal(ranged.context.avgChars, 200)

  const all = memoryMetrics(project.id, {})
  assert.equal(all.context.injected, 3, 'other projects never leak into this project')
  const foreign = memoryMetrics(other.id, {})
  assert.equal(foreign.context.injected, 1)
})

test('the metrics endpoint guards roles and stays inside the project', async () => {
  const project = seedProject({ name: '权限指标' })
  seedEvents(project.id, [{ type: 'context-pack-skipped', payload: {} }])

  const pmRes = await call('GET', `/projects/${project.id}/memory/metrics`)
  assert.equal(pmRes.status, 200)
  assert.equal(pmRes.body.context.skipped, 1)

  const guestRes = await call('GET', `/projects/${project.id}/memory/metrics`, {}, 'guest')
  assert.equal(guestRes.status, 403)
  assert.equal(guestRes.body.code, 'FORBIDDEN')

  const other = seedProject({ name: '无事件项目' })
  const empty = await call('GET', `/projects/${other.id}/memory/metrics`)
  assert.equal(empty.status, 200)
  assert.equal(empty.body.context.injected, 0)
})

test('metric events never carry memory or document text', () => {
  const project = seedProject({ name: '载荷检查' })
  logEvent({ projectId: project.id, type: 'context-pack-injected', message: '', payload: { chars: 42, truncated: false, omittedRefs: 0 } })
  logEvent({ projectId: project.id, type: 'kb-citation', message: '', payload: { typeCounts: { page: 1 }, staleFiltered: 0 } })
  const rows = store.all("SELECT payload_json FROM events WHERE project_id = ? AND type IN ('context-pack-injected','kb-citation')", project.id)
  const text = JSON.stringify(rows)
  assert.ok(!/正文|全文|quote|snippet|statement/.test(text), 'metric payloads must stay free of content text')
})
