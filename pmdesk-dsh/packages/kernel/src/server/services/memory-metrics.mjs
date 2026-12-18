import { all, parseJson } from '../db.mjs'

// Metric events carry scope/count/hash/duration/result-code payloads only —
// never memory or source document text. The aggregation below is a derived
// read of the append-only event log; empty ranges yield zeroed buckets.
const EVENT_TYPES = {
  injected: 'context-pack-injected',
  skipped: 'context-pack-skipped',
  rebuilt: 'context-pack-rebuilt',
  failed: 'context-pack-failed',
  toolCall: 'context-tool-call',
  harvest: 'memory-harvest',
  harvestFailed: 'memory-harvest-failed',
  factProposed: 'memory-fact-proposed',
  refInvalid: 'analysis-ref-invalid',
  impactInvalid: 'analysis-impact-invalid',
  kbCitation: 'kb-citation',
}

function normalizeRange(from, to) {
  const day = /^\d{4}-\d{2}-\d{2}$/
  return {
    from: from ? (day.test(String(from)) ? `${String(from)}T00:00:00.000Z` : String(from)) : '',
    to: to ? (day.test(String(to)) ? `${String(to)}T23:59:59.999Z` : String(to)) : '',
  }
}

function avg(values) {
  if (!values.length) return 0
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100
}

function ratio(numerator, denominator) {
  if (!denominator) return 0
  return Math.round((numerator / denominator) * 100) / 100
}

export function memoryMetrics(projectId, { from = '', to = '' } = {}) {
  const range = normalizeRange(from, to)
  const conditions = ['project_id = ?']
  const args = [projectId]
  if (range.from) { conditions.push('created_at >= ?'); args.push(range.from) }
  if (range.to) { conditions.push('created_at <= ?'); args.push(range.to) }
  const rows = all(
    `SELECT type, payload_json FROM events WHERE ${conditions.join(' AND ')} ORDER BY created_at ASC`,
    ...args,
  ).map((row) => ({ type: row.type, payload: parseJson(row.payload_json, {}) }))

  let injectedCount = 0
  let injectedChars = []
  let truncatedCount = 0
  let omittedRefs = 0
  let skipped = 0
  let rebuilt = 0
  let contextFailed = 0

  let turnsProcessed = 0
  let proposed = 0
  let duplicates = 0
  let conflicts = 0
  let rejected = 0
  let harvestFailed = 0

  const toolBuckets = new Map()
  const typeCounts = {}
  let staleFiltered = 0
  let refInvalid = 0
  let impactInvalid = 0

  for (const { type, payload } of rows) {
    switch (type) {
      case EVENT_TYPES.injected: {
        injectedCount += 1
        if (Number.isFinite(Number(payload.chars))) injectedChars.push(Number(payload.chars))
        if (payload.truncated) truncatedCount += 1
        omittedRefs += Number(payload.omittedRefs) || 0
        break
      }
      case EVENT_TYPES.skipped:
        skipped += 1
        break
      case EVENT_TYPES.rebuilt:
        rebuilt += 1
        break
      case EVENT_TYPES.failed:
        contextFailed += 1
        break
      case EVENT_TYPES.toolCall: {
        const tool = String(payload.tool || 'unknown')
        const key = String(payload.kind || payload.op || '')
        const bucketKey = `${tool}\u0000${key}`
        const bucket = toolBuckets.get(bucketKey) || { tool, key, count: 0, truncated: 0 }
        bucket.count += 1
        if (payload.truncated) bucket.truncated += 1
        toolBuckets.set(bucketKey, bucket)
        break
      }
      case EVENT_TYPES.harvest:
        turnsProcessed += Number(payload.messages) || 0
        duplicates += Number(payload.duplicates) || 0
        conflicts += Number(payload.conflicts) || 0
        rejected += Number(payload.rejected) || 0
        break
      case EVENT_TYPES.harvestFailed:
        harvestFailed += 1
        break
      case EVENT_TYPES.factProposed:
        proposed += 1
        break
      case EVENT_TYPES.refInvalid:
        refInvalid += 1
        break
      case EVENT_TYPES.impactInvalid:
        impactInvalid += 1
        break
      case EVENT_TYPES.kbCitation: {
        if (payload.typeCounts && typeof payload.typeCounts === 'object') {
          for (const [typeName, count] of Object.entries(payload.typeCounts)) {
            typeCounts[typeName] = (typeCounts[typeName] || 0) + (Number(count) || 0)
          }
        }
        staleFiltered += Number(payload.staleFiltered) || 0
        break
      }
      default:
        break
    }
  }

  return {
    projectId,
    from: range.from || null,
    to: range.to || null,
    context: {
      injected: injectedCount,
      skipped,
      rebuilt,
      failed: contextFailed,
      avgChars: avg(injectedChars),
      truncatedRate: ratio(truncatedCount, injectedCount),
      omittedRefsCount: omittedRefs,
    },
    harvest: {
      turnsProcessed,
      proposed,
      duplicates,
      conflicts,
      rejected,
      failed: harvestFailed,
    },
    tools: [...toolBuckets.values()]
      .map((bucket) => ({ tool: bucket.tool, key: bucket.key, count: bucket.count, truncatedRate: ratio(bucket.truncated, bucket.count) }))
      .sort((a, b) => a.tool.localeCompare(b.tool) || a.key.localeCompare(b.key)),
    citations: {
      byType: typeCounts,
      staleFiltered,
      invalid: refInvalid + impactInvalid,
    },
  }
}
