/**
 * Launch write-back (P1): when a requirement is released (全国推广中) and its
 * impact surface is confirmed (function points / involved applications), the
 * kernel proposes product facts plus feature-index increments. Confirming the
 * proposal turns the facts into implemented facts backed by the requirement
 * evidence and upserts the feature index; rejecting records the reason and
 * leaves facts and index untouched.
 */
import { all, get, now, run, tx, uid, logEvent, parseJson } from '../db.mjs'
import { recordAudit } from '../core.mjs'
import { factView, normalizeFact, proposeFacts, writeHistory } from './memory-facts.mjs'
import { upsertFeatureFromFact } from './feature-index.mjs'

export const WRITEBACK_STATUS_LABELS = {
  proposed: '待确认', confirmed: '已回写', rejected: '已拒绝',
}

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function resolveApplications(projectId, involved) {
  const resolved = new Map()
  for (const entry of Array.isArray(involved) ? involved : []) {
    let row = null
    if (typeof entry === 'string') {
      row = get(
        'SELECT * FROM applications WHERE project_id = ? AND (id = ? OR code = ? OR name = ?) LIMIT 1',
        projectId, entry, entry, entry,
      )
    } else if (entry && typeof entry === 'object') {
      row = get(
        'SELECT * FROM applications WHERE project_id = ? AND (id = ? OR (code IS NOT NULL AND code = ?) OR name = ?) LIMIT 1',
        projectId, entry.id || '', entry.code || '', entry.name || '',
      )
    }
    if (row && !resolved.has(row.id)) resolved.set(row.id, row)
  }
  return [...resolved.values()]
}

function writebackView(row, projectId) {
  const facts = parseJson(row.facts_json, []).map((entry) => {
    const fact = get('SELECT * FROM memory_facts WHERE id = ?', entry.id)
    return fact ? factView(fact) : { id: entry.id, statement: entry.statement, status: 'missing' }
  })
  return {
    id: row.id,
    projectId,
    requirementId: row.requirement_id,
    requirementCode: row.requirement_code || null,
    version: row.version || null,
    iterationId: row.iteration_id || null,
    status: row.status,
    statusLabel: WRITEBACK_STATUS_LABELS[row.status] || row.status,
    facts,
    features: parseJson(row.features_json, []),
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    decidedBy: row.decided_by || null,
    decidedAt: row.decided_at || null,
    reason: row.reason || '',
  }
}

/**
 * Build the write-back proposal for a released requirement. Idempotent: when
 * an open proposal already exists it is returned instead of regenerated.
 */
export function generateLaunchWriteback(projectId, requirementId, actor, { reason = '' } = {}) {
  const req = get('SELECT * FROM requirements WHERE id = ? AND project_id = ?', requirementId, projectId)
  if (!req) fail(404, '需求不存在', 'WRITEBACK_REQUIREMENT_NOT_FOUND')
  const open = get(
    "SELECT * FROM memory_writebacks WHERE requirement_id = ? AND status = 'proposed' ORDER BY created_at DESC LIMIT 1",
    requirementId,
  )
  if (open) return { existing: true, writeback: writebackView(open, projectId) }

  const code = req.code || req.id
  const iteration = req.iteration_id
    ? get('SELECT * FROM iterations WHERE id = ? AND project_id = ?', req.iteration_id, projectId)
    : null
  const iterationId = iteration ? iteration.id : null
  const changeReason = String(reason || '').slice(0, 500)
  const version = get('SELECT MAX(version) AS v FROM requirement_versions WHERE requirement_id = ?', requirementId)?.v || 1
  const fields = parseJson(req.analysis_fields_json, {})
  const functions = Array.isArray(fields.functions) ? fields.functions : []
  const apps = resolveApplications(projectId, parseJson(req.involved_apps_json, []))

  const facts = []
  const features = []
  const appIdsWithFunctions = new Set()
  for (const fn of functions) {
    const app = fn.appId ? apps.find((item) => item.id === fn.appId) || get('SELECT * FROM applications WHERE id = ? AND project_id = ?', fn.appId, projectId) : null
    if (!app) continue
    appIdsWithFunctions.add(app.id)
    const existing = get('SELECT id FROM application_features WHERE application_id = ? AND name = ? LIMIT 1', app.id, String(fn.name || '').trim())
    facts.push({
      scope: 'product',
      applicationId: app.id,
      kind: 'baseline',
      factType: 'pending',
      subject: String(fn.name || '').trim(),
      predicate: '已上线',
      object: code,
      statement: `需求 ${code}（${req.title}）已上线，功能「${String(fn.name || '').trim()}」${fn.ui ? `：${String(fn.ui).slice(0, 120)}` : ''}（分析版本 V${version}）`,
      confidence: 0.8,
      source: { type: 'output', relPath: `需求/${code}`, heading: `V${version}`, quote: String(fn.name || '').trim() },
      iterationId: iterationId || undefined,
    })
    features.push({
      applicationId: app.id,
      name: String(fn.name || '').trim(),
      module: fn.moduleId ? String(fn.moduleId) : '',
      description: `${code} ${req.title}`.slice(0, 500),
      changeType: existing ? 'modify' : 'new',
    })
  }
  for (const app of apps) {
    if (appIdsWithFunctions.has(app.id)) continue
    facts.push({
      scope: 'product',
      applicationId: app.id,
      kind: 'decision',
      factType: 'pending',
      predicate: '已上线',
      object: code,
      statement: `需求 ${code}（${req.title}）已上线，涉及产品「${app.name}」（分析版本 V${version}）`,
      confidence: 0.8,
      source: { type: 'output', relPath: `需求/${code}`, heading: `V${version}`, quote: app.name },
      iterationId: iterationId || undefined,
    })
  }

  if (!facts.length) {
    return { skipped: true, reason: '需求没有可回写的影响面：分析稿缺少功能点或关联产品', requirementId, version }
  }

  const stamp = now()
  const id = uid('MWB-')
  run(
    `INSERT INTO memory_writebacks
      (id, project_id, requirement_id, requirement_code, version, iteration_id, reason, status, facts_json, features_json, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, projectId, requirementId, code, version, iterationId, changeReason, 'proposed', '[]', JSON.stringify(features),
    actor && actor.id ? actor.id : null, stamp,
  )
  let proposed = null
  try {
    // proposeFacts runs its own transaction, so the row is inserted first and
    // linked afterwards; a failed proposal parks the row as rejected.
    proposed = proposeFacts(projectId, actor && actor.id ? actor.id : null, (actor && actor.role) || 'admin', facts)
    run('UPDATE memory_writebacks SET facts_json = ? WHERE id = ?',
      JSON.stringify(proposed.items.map((item) => ({ id: item.id, statement: item.statement }))), id)
  } catch (error) {
    run("UPDATE memory_writebacks SET status = 'rejected', reason = ?, decided_at = ? WHERE id = ?",
      `提案生成失败：${error.message}`.slice(0, 500), stamp, id)
    throw error
  }
  recordAudit({ projectId, user: actor }, 'memory.writeback.propose', 'writeback', id, null,
    { requirementId, version, facts: proposed.inserted, features: features.length })
  logEvent({
    projectId, requirementId, type: 'memory-writeback-proposed',
    message: `需求 ${code} 上线回写提案生成：${proposed.inserted} 条事实、${features.length} 项功能增量`,
    payload: { writebackId: id, version, iterationId, facts: proposed.inserted, duplicates: proposed.duplicates, features: features.length },
    actorId: actor && actor.id ? actor.id : null,
  })
  return { existing: false, writeback: writebackView(get('SELECT * FROM memory_writebacks WHERE id = ?', id), projectId), duplicates: proposed.duplicates }
}

/**
 * Release-transition hook: never blocks the transition itself, and runs after
 * any wrapping transaction has committed.
 */
export function tryGenerateLaunchWriteback(requirementId, actorId) {
  try {
    const req = get('SELECT * FROM requirements WHERE id = ?', requirementId)
    if (!req || req.status !== '全国推广中') return null
    return generateLaunchWriteback(req.project_id, req.id, { id: actorId || null, role: 'admin' })
  } catch (error) {
    const req = get('SELECT * FROM requirements WHERE id = ?', requirementId)
    logEvent({
      projectId: req?.project_id || null,
      requirementId,
      type: 'memory-writeback-failed',
      message: `上线回写提案生成失败：${error.message}`,
      actorId: actorId || null,
    })
    return null
  }
}

export function listWritebacks(projectId, { requirementId = '', status = '', iterationId = '' } = {}) {
  const where = ['project_id = ?']
  const args = [projectId]
  if (requirementId) {
    where.push('requirement_id = ?')
    args.push(requirementId)
  }
  if (status) {
    where.push('status = ?')
    args.push(status)
  }
  if (iterationId) {
    where.push('iteration_id = ?')
    args.push(iterationId)
  }
  const rows = all(`SELECT * FROM memory_writebacks WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 100`, ...args)
  return rows.map((row) => writebackView(row, projectId))
}

export function getWriteback(projectId, writebackId) {
  const row = get('SELECT * FROM memory_writebacks WHERE id = ? AND project_id = ?', writebackId, projectId)
  if (!row) fail(404, '回写提案不存在', 'WRITEBACK_NOT_FOUND')
  return writebackView(row, projectId)
}

/**
 * Confirm or reject a write-back proposal. Confirm adopts every fact as an
 * implemented fact with the requirement as evidence and updates the feature
 * index; the whole batch is validated before anything is written.
 */
export function decideWriteback(projectId, actor, writebackId, { decision, reason = '' } = {}) {
  if (decision !== 'confirm' && decision !== 'reject') fail(400, '操作只能是确认或拒绝', 'WRITEBACK_DECIDE_INVALID')
  const row = get('SELECT * FROM memory_writebacks WHERE id = ? AND project_id = ?', writebackId, projectId)
  if (!row) fail(404, '回写提案不存在', 'WRITEBACK_NOT_FOUND')
  if (row.status !== 'proposed') fail(409, '只有待确认的回写提案可以处理', 'WRITEBACK_NOT_PROPOSED')
  const factIds = parseJson(row.facts_json, []).map((entry) => entry.id)
  const targets = factIds.map((id) => {
    const fact = get('SELECT * FROM memory_facts WHERE id = ?', id)
    if (!fact) fail(404, '回写事实不存在', 'WRITEBACK_FACT_MISSING')
    if (fact.project_id !== projectId) fail(404, '事实不属于当前项目', 'FACT_NOT_IN_PROJECT')
    return fact
  })
  const stamp = now()
  const results = []
  tx(() => {
    for (const fact of targets) {
      if (decision === 'reject') {
        if (fact.status !== 'proposed') continue
        run("UPDATE memory_facts SET status = 'rejected', updated_at = ? WHERE id = ?", stamp, fact.id)
        writeHistory(fact.id, 'status', 'proposed', 'rejected', actor.id)
        results.push({ id: fact.id, status: 'rejected' })
        continue
      }
      if (fact.status !== 'proposed') continue
      const currentSource = fact.source_json ? parseJson(fact.source_json, null) : null
      const implemented = ['baseline', 'integration'].includes(fact.kind)
      const source = {
        type: (currentSource && currentSource.type) || 'output',
        relPath: (currentSource && currentSource.relPath) || `需求/${row.requirement_code || row.requirement_id}`,
        heading: currentSource && currentSource.heading ? currentSource.heading : `V${row.version || 1}`,
        quote: currentSource && currentSource.quote ? currentSource.quote : null,
        evidence: implemented ? 'requirement' : null,
      }
      const normalized = normalizeFact({
        scope: fact.scope,
        kind: fact.kind,
        factType: implemented ? 'implemented' : 'decided',
        subject: fact.subject,
        predicate: fact.predicate,
        object: fact.object,
        statement: fact.statement,
        confidence: fact.confidence,
        source,
        applicationId: fact.application_id || undefined,
      }, { projectId, userId: actor.id })
      if (fact.fact_type !== normalized.factType) writeHistory(fact.id, 'fact_type', fact.fact_type, normalized.factType, actor.id)
      const nextSource = JSON.stringify(normalized.source ?? {})
      if (String(fact.source_json ?? '') !== nextSource) writeHistory(fact.id, 'source_json', fact.source_json, nextSource, actor.id)
      run(
        `UPDATE memory_facts SET fact_type = ?, source_json = ?, content_hash = ?, status = 'confirmed',
           freshness = 'fresh', confirmed_by = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`,
        normalized.factType, nextSource, normalized.contentHash, actor.id, stamp, stamp, fact.id,
      )
      writeHistory(fact.id, 'status', 'proposed', 'confirmed', actor.id)
      if (fact.scope === 'product' && normalized.factType === 'implemented' && ['baseline', 'integration'].includes(normalized.kind)) {
        upsertFeatureFromFact(projectId, fact.application_id, { ...normalized, id: fact.id })
      }
      results.push({ id: fact.id, status: 'confirmed' })
    }
    run(
      `UPDATE memory_writebacks SET status = ?, reason = ?, decided_by = ?, decided_at = ? WHERE id = ?`,
      decision === 'confirm' ? 'confirmed' : 'rejected', reason ? String(reason).slice(0, 500) : null, actor.id, stamp, writebackId,
    )
  })
  for (const fact of targets) {
    recordAudit({ projectId, user: actor }, decision === 'confirm' ? 'memory.writeback.confirm' : 'memory.writeback.reject', 'fact', fact.id, null,
      { writebackId, statement: fact.statement.slice(0, 120) })
  }
  logEvent({
    projectId, requirementId: row.requirement_id, type: decision === 'confirm' ? 'memory-writeback-confirmed' : 'memory-writeback-rejected',
    message: `上线回写提案${decision === 'confirm' ? '确认' : '拒绝'}：${results.length} 条事实${reason ? `，原因：${reason}` : ''}`,
    payload: { writebackId, results, reason: reason || null },
    actorId: actor.id,
  })
  return { decision, results, writeback: writebackView(get('SELECT * FROM memory_writebacks WHERE id = ?', writebackId), projectId) }
}
