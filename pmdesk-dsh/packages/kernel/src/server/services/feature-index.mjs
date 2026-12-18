/**
 * Product feature index: the machine base for impact analysis. Entries come
 * from two sources: confirmed application baselines (bulk rebuild) and
 * confirmed product-scope facts of kind baseline/integration (incremental
 * upsert). Only `implemented` entries belong to the reusable set.
 */
import { createHash } from 'node:crypto'
import { all, get, now, run, tx, uid, parseJson } from '../db.mjs'

export const FEATURE_STATUSES = ['implemented', 'planned', 'pending']

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

function hashOf(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

function featureHash(name, module, description) {
  return hashOf([name, module, description].map((item) => String(item || '')).join('\n'))
}

/** `已实现`/`待核实`/`规划中` from the baseline contract map onto the enum. */
export function normalizeFeatureStatus(value) {
  if (!value) return 'pending'
  if (FEATURE_STATUSES.includes(String(value))) return String(value)
  if (String(value) === '已实现') return 'implemented'
  if (String(value) === '待核实' || String(value) === 'unverified') return 'pending'
  if (String(value) === '规划中') return 'planned'
  return 'pending'
}

/**
 * Rebuild the feature index for one application from a confirmed baseline's
 * features_json. Replaces all entries derived from baselines; entries derived
 * from confirmed facts (fact_id set) are kept.
 */
export function rebuildFeaturesForBaseline(projectId, applicationId, baseline) {
  const features = Array.isArray(parseJson(baseline.features_json, [])) ? parseJson(baseline.features_json, []) : []
  const stamp = now()
  tx(() => {
    run('DELETE FROM application_features WHERE application_id = ? AND fact_id IS NULL', applicationId)
    for (const item of features) {
      if (!item || typeof item !== 'object') continue
      const name = String(item.name || item.功能 || '').trim()
      if (!name) continue
      const module = String(item.module || item.模块 || '').trim()
      const description = String(item.description || item.描述 || '').trim()
      const status = normalizeFeatureStatus(item.status)
      run(
        `INSERT INTO application_features
          (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, content_hash, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?,?)`,
        uid('AFT-'), projectId, applicationId, module || null, name, description || null, status,
        `${baseline.content_path}#v${baseline.version}`, baseline.version,
        featureHash(name, module, description), stamp, stamp,
      )
    }
  })
  return listFeatures(projectId, { applicationId })
}

/**
 * Incremental upsert driven by a confirmed product-scope fact
 * (kind baseline/integration, fact_type implemented).
 */
export function upsertFeatureFromFact(projectId, applicationId, fact) {
  const name = String(fact.subject || '').trim() || firstSentence(fact.statement, 40)
  if (!name) return null
  const module = fact.source && fact.source.heading ? String(fact.source.heading).slice(0, 80) : ''
  const existing = get(
    'SELECT * FROM application_features WHERE application_id = ? AND name = ? LIMIT 1',
    applicationId, name,
  )
  const description = String(fact.statement || '').slice(0, 500)
  const hash = featureHash(name, module, description)
  const stamp = now()
  if (existing) {
    run(
      `UPDATE application_features SET module = COALESCE(?, module), description = ?, status = 'implemented', fact_id = ?, content_hash = ?, updated_at = ?
       WHERE id = ?`,
      module || null, description, fact.id, hash, stamp, existing.id,
    )
    return { id: existing.id, updated: true }
  }
  const id = uid('AFT-')
  run(
    `INSERT INTO application_features
      (id, project_id, application_id, module, name, description, status, source_ref, fact_id, baseline_version, content_hash, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?)`,
    id, projectId, applicationId, module || null, name, description || null, 'implemented', `fact:${fact.id}`, fact.id, hash, stamp, stamp,
  )
  return { id, updated: false }
}

function firstSentence(text, max) {
  const line = String(text || '').split(/\r?\n/).map((item) => item.trim()).find(Boolean)
  return (line || '').slice(0, max)
}

export function featureView(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id,
    applicationId: row.application_id,
    module: row.module || '',
    name: row.name,
    description: row.description || '',
    status: row.status,
    sourceRef: row.source_ref,
    factId: row.fact_id || null,
    baselineVersion: row.baseline_version || null,
    updatedAt: row.updated_at,
  }
}

export function listFeatures(projectId, { applicationId = null, module = '', status = '', keyword = '' } = {}) {
  return queryFeatures(projectId, { applicationId, module, status, keyword, limit: 500 }).items
}

/** Paginated feature query with the shared envelope used by the tools. */
export function queryFeatures(projectId, { applicationId = null, module = '', status = '', keyword = '', limit = 100, offset = 0 } = {}) {
  const where = ['project_id = ?']
  const args = [projectId]
  if (applicationId) {
    where.push('application_id = ?')
    args.push(applicationId)
  }
  if (module) {
    where.push('module = ?')
    args.push(module)
  }
  if (status) {
    where.push('status = ?')
    args.push(status)
  }
  if (keyword) {
    where.push('(name LIKE ? OR description LIKE ? OR module LIKE ?)')
    const like = `%${String(keyword).slice(0, 40)}%`
    args.push(like, like, like)
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500)
  const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), 100000)
  const total = get(`SELECT COUNT(*) AS c FROM application_features WHERE ${where.join(' AND ')}`, ...args)?.c || 0
  const items = all(
    `SELECT * FROM application_features WHERE ${where.join(' AND ')} ORDER BY application_id, module, name LIMIT ? OFFSET ?`,
    ...args, safeLimit, safeOffset,
  ).map(featureView)
  const nextOffset = safeOffset + items.length < total ? safeOffset + items.length : null
  return { items, total, limit: safeLimit, offset: safeOffset, nextOffset, truncated: nextOffset !== null }
}

export function getFeature(projectId, featureId) {
  const row = get('SELECT * FROM application_features WHERE id = ? AND project_id = ?', featureId, projectId)
  if (!row) fail(404, '功能条目不存在', 'FEATURE_NOT_FOUND')
  return featureView(row)
}
