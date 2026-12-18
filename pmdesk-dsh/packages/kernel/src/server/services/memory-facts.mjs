/**
 * Fact-level memory: the smallest unit is one fact with scope, kind, fact
 * type, statement and a resolvable source. Candidate facts wait for user
 * confirmation; confirmed facts render into the machine zone of a Markdown
 * document while the manual zone is preserved. User-scope facts never touch a
 * project. All writes go through validation here — the agent never writes the
 * tables directly.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { all, get, now, run, tx, uid, logEvent, parseJson } from '../db.mjs'
import { can, recordAudit } from '../core.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import { APPLICATIONS_DIR } from './applications.mjs'
import { upsertFeatureFromFact } from './feature-index.mjs'
import { compactQuote, MIN_QUOTE_LENGTH, sessionBinding, verifySessionQuote } from './memory-harvest.mjs'
import { MEMORY_KINDS } from './memory.mjs'

export const FACT_SCOPES = ['user', 'project', 'product']
export const FACT_TYPES = ['implemented', 'decided', 'constraint', 'term', 'preference', 'assumption', 'pending']
export const FACT_KINDS = ['profile', 'system-index', 'baseline', 'integration', 'design-spec', 'decision', 'glossary', 'preference', 'iteration']
export const SOURCE_TYPES = ['session', 'document', 'output', 'url', 'screenshot', 'memory']
export const IMPLEMENTED_EVIDENCE = ['requirement', 'baseline', 'code', 'manual']

export const FACT_TYPE_LABELS = {
  implemented: '已实现', decided: '已决策', constraint: '约束', term: '术语',
  preference: '偏好', assumption: '假设', pending: '待核实',
}
export const FACT_KIND_LABELS = {
  profile: '项目画像', 'system-index': '系统索引', baseline: '产品基线', integration: '集成关系',
  'design-spec': '设计规范', decision: '决策', glossary: '术语', preference: '偏好', iteration: '迭代记忆',
}
export const FACT_STATUS_LABELS = {
  proposed: '待确认', confirmed: '已确认', rejected: '已拒绝', superseded: '已替代',
}

const STATEMENT_LIMIT = 2000
const FACT_DOC_KIND = 'facts'

/**
 * Project-level fact-derived document kinds: confirmed `decision` facts render
 * into 决策记录.md, `glossary` facts into 术语表.md; everything else stays in
 * the facts doc. Products never get these documents. The doc meta lives in
 * MEMORY_KINDS (memory.mjs) — the single registry of memory documents.
 */
const FACT_DOC_EXTRA_KINDS = ['decision', 'glossary']

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function hashOf(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max)
}

function strOrNull(value) {
  const text = String(value ?? '').trim()
  return text || null
}

/** Parse and validate a fact source. Returns null when no source is present. */
function normalizeSource(raw, context = {}) {
  if (raw == null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    fail(400, '事实来源必须是对象', 'FACT_SOURCE_INVALID')
  }
  const type = String(raw.type || '').trim()
  if (!type && !Object.values(raw).some((value) => value)) return null
  if (!type) fail(400, '事实来源缺少 type', 'FACT_SOURCE_TYPE_REQUIRED')
  if (!SOURCE_TYPES.includes(type)) {
    fail(400, `事实来源类型不在允许范围：${type}`, 'FACT_SOURCE_TYPE_INVALID', { types: SOURCE_TYPES })
  }
  const source = {
    type,
    sessionId: strOrNull(raw.sessionId),
    messageId: strOrNull(raw.messageId),
    turnId: normalizeTurnId(raw.turnId),
    relPath: strOrNull(raw.relPath),
    heading: strOrNull(raw.heading),
    quote: strOrNull(raw.quote),
    url: strOrNull(raw.url),
    region: strOrNull(raw.region),
    evidence: strOrNull(raw.evidence),
  }
  if (type === 'url' && !source.url) fail(400, '链接来源需要 url', 'FACT_SOURCE_URL_REQUIRED')
  if (type === 'document' && !source.relPath) fail(400, '文档来源需要 relPath', 'FACT_SOURCE_PATH_REQUIRED')
  if (source.evidence && !IMPLEMENTED_EVIDENCE.includes(source.evidence)) {
    fail(400, `已实现证据类型不在允许范围：${source.evidence}`, 'FACT_EVIDENCE_INVALID', { evidence: IMPLEMENTED_EVIDENCE })
  }
  if (type === 'session') source.verified = verifySessionSource(source, context.projectId || null)
  return source
}

function normalizeTurnId(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : null
}

/**
 * Session sources must be attributable to the current project and carry a
 * locatable quote. Facts whose host session log is unavailable are kept with
 * `verified: false` — they stay proposed/pending and are never citable.
 */
function verifySessionSource(source, projectId) {
  const missing = []
  if (!source.sessionId) missing.push('sessionId')
  if (!source.messageId && source.turnId == null) missing.push('messageId 或 turnId')
  if (missing.length) {
    fail(400, `会话来源缺少定位字段：${missing.join('、')}`, 'FACT_SESSION_SOURCE_UNVERIFIED', { missing })
  }
  if (!source.quote || compactQuote(source.quote).length < MIN_QUOTE_LENGTH) {
    fail(400, `会话来源的引用原话去空白后不得少于 ${MIN_QUOTE_LENGTH} 个字符`, 'FACT_SESSION_QUOTE_TOO_SHORT', { min: MIN_QUOTE_LENGTH })
  }
  if (!projectId) return false
  const binding = sessionBinding(source.sessionId)
  if (!binding || binding.projectId !== projectId) {
    fail(400, '会话来源不属于当前项目，无法验证', 'FACT_SESSION_SOURCE_UNVERIFIED', {
      sessionId: source.sessionId,
      projectId,
    })
  }
  const rows = all('SELECT message_id, text FROM session_message_log WHERE session_id = ? ORDER BY seq', source.sessionId)
  if (rows.length === 0) return false
  const candidates = source.messageId ? rows.filter((row) => row.message_id === source.messageId) : rows
  const located = candidates.some((row) => verifySessionQuote(source.quote, row.text).ok)
  if (!located) {
    fail(400, '引用原话无法在会话日志中定位', 'FACT_SESSION_SOURCE_UNVERIFIED', {
      sessionId: source.sessionId,
      messageId: source.messageId,
      quote: source.quote,
    })
  }
  return true
}

/**
 * Normalize one candidate fact and enforce the truth rules:
 * no source -> pending only; implemented -> one of the four evidence classes.
 */
export function normalizeFact(input, { projectId, userId }) {
  if (!input || typeof input !== 'object') fail(400, '事实条目必须是对象', 'FACT_INVALID')
  const scope = clean(input.scope) || 'project'
  if (!FACT_SCOPES.includes(scope)) fail(400, `记忆范围不在允许范围：${scope}`, 'FACT_SCOPE_INVALID', { scopes: FACT_SCOPES })
  const kind = clean(input.kind)
  if (!FACT_KINDS.includes(kind)) fail(400, `事实类型不在允许范围：${kind || '(空)'}`, 'FACT_KIND_INVALID', { kinds: FACT_KINDS })
  const factType = clean(input.factType)
  if (!FACT_TYPES.includes(factType)) fail(400, `事实状态类型不在允许范围：${factType || '(空)'}`, 'FACT_FACT_TYPE_INVALID', { types: FACT_TYPES })
  const statement = String(input.statement ?? '').trim()
  if (!statement) fail(400, '事实陈述不能为空', 'FACT_STATEMENT_REQUIRED')
  if (statement.length > STATEMENT_LIMIT) fail(400, `事实陈述超过 ${STATEMENT_LIMIT} 字`, 'FACT_STATEMENT_TOO_LONG')

  const fact = {
    scope,
    kind,
    factType,
    subject: strOrNull(input.subject),
    predicate: strOrNull(input.predicate),
    object: strOrNull(input.object),
    statement,
    confidence: Math.min(Math.max(Number(input.confidence ?? 0) || 0, 0), 1),
    source: normalizeSource(input.source, { projectId }),
  }

  const iterationId = clean(input.iterationId, 60) || null
  if (kind === 'iteration' && fact.scope !== 'project') {
    fail(400, '迭代记忆只能为项目级', 'FACT_ITERATION_SCOPE_INVALID')
  }
  if (fact.scope === 'user') {
    // Project facts must never leak into the user scope: any project or
    // product binding on a user-scope candidate is rejected.
    if (input.projectId || input.applicationId || input.requirementId || iterationId) {
      fail(400, '项目事实不能保存为用户级记忆', 'FACT_USER_SCOPE_LEAK')
    }
  } else {
    if (!projectId) fail(400, '项目级与产品级事实需要项目上下文', 'FACT_PROJECT_REQUIRED')
    if (kind === 'iteration' && !iterationId) {
      fail(400, '迭代记忆需要迭代编号', 'FACT_ITERATION_REQUIRED')
    }
    if (iterationId) {
      const iteration = get('SELECT id FROM iterations WHERE id = ? AND project_id = ?', iterationId, projectId)
      if (!iteration) fail(404, '迭代不存在或不属于当前项目', 'FACT_ITERATION_NOT_FOUND', { iterationId })
      fact.iterationId = iterationId
    }
    fact.projectId = projectId
    if (fact.scope === 'product') {
      const applicationId = clean(input.applicationId, 60)
      if (!applicationId) fail(400, '产品级事实需要应用编号', 'FACT_APPLICATION_REQUIRED')
      const app = get('SELECT id FROM applications WHERE id = ? AND project_id = ?', applicationId, projectId)
      if (!app) fail(404, '应用不存在或不属于当前项目', 'FACT_APPLICATION_NOT_FOUND')
      fact.applicationId = applicationId
    }
  }

  // Truth rules: no source can only be a pending fact; implemented facts must
  // carry one of the four evidence classes.
  if (!fact.source) {
    if (fact.factType !== 'pending') {
      fail(400, '无来源的事实只能标记为待核实', 'FACT_SOURCE_REQUIRED', { hint: '请补充来源，或把事实类型改为待核实' })
    }
  } else if (fact.factType === 'implemented') {
    if (!fact.source.evidence) {
      fail(400, '「已实现」只认已上线需求、已确认产品基线、代码路径、操作手册四类证据', 'FACT_IMPLEMENTED_EVIDENCE', { evidence: IMPLEMENTED_EVIDENCE, hint: '请补充证据类型，或把事实类型改为假设/待核实' })
    }
  }

  fact.contentHash = hashOf(
    [fact.scope, fact.kind, fact.subject, fact.predicate, fact.object, fact.statement,
      fact.source ? fact.source.relPath : '', fact.source ? fact.source.quote : ''].join('\n'),
  )
  return fact
}

function sessionRefOf(source) {
  if (!source || source.type !== 'session' || !source.sessionId) return null
  return {
    sessionId: source.sessionId,
    messageId: source.messageId || null,
    turnId: source.turnId ?? null,
  }
}

export function factView(row) {
  if (!row) return null
  const source = row.source_json ? parseJson(row.source_json, null) : null
  return {
    id: row.id,
    scope: row.scope,
    userId: row.user_id || null,
    projectId: row.project_id || null,
    applicationId: row.application_id || null,
    iterationId: row.iteration_id || null,
    kind: row.kind,
    kindLabel: FACT_KIND_LABELS[row.kind] || row.kind,
    factType: row.fact_type,
    factTypeLabel: FACT_TYPE_LABELS[row.fact_type] || row.fact_type,
    subject: row.subject || '',
    predicate: row.predicate || '',
    object: row.object || '',
    statement: row.statement,
    source,
    sessionRef: sessionRefOf(source),
    confidence: row.confidence,
    status: row.status,
    statusLabel: FACT_STATUS_LABELS[row.status] || row.status,
    freshness: row.freshness,
    conflictGroup: row.conflict_group || null,
    confirmedBy: row.confirmed_by || null,
    confirmedAt: row.confirmed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * A confirmed, non-stale fact with a valid source counts as citable evidence;
 * assumptions and pending items stay in their own partition. Facts whose
 * source file has gone missing (`source-missing`) are no longer evidence, and
 * session facts that the kernel could not verify against the host log never
 * are either.
 */
export function isCitableFact(view) {
  if (!view || view.status !== 'confirmed') return false
  if (view.freshness === 'stale' || view.freshness === 'source-missing') return false
  if (!view.source) return false
  if (view.source.type === 'session' && view.source.verified !== true) return false
  if (view.factType === 'implemented' && !view.source.evidence) return false
  if (view.factType === 'assumption' || view.factType === 'pending') return false
  return true
}

/**
 * The single partition rule behind the context pack and the memory snapshot:
 * citable confirmed facts on one side, proposed/stale/assumption bookkeeping
 * on the other. Citable entries carry `citable: true`.
 */
export function factPartition(projectId, { scope = '', applicationId = '' } = {}) {
  const filters = { status: 'confirmed', limit: 500, offset: 0 }
  if (scope) filters.scope = scope
  if (applicationId) filters.applicationId = applicationId
  const confirmed = listFacts(projectId, filters).items
  const citable = confirmed.filter(isCitableFact).map((fact) => ({ ...fact, citable: true }))
  const staleFactIds = confirmed
    .filter((fact) => fact.freshness === 'stale' || fact.freshness === 'source-missing')
    .map((fact) => fact.id)
  const assumptionCount = confirmed.filter((fact) => fact.factType === 'assumption' || fact.factType === 'pending').length
  const where = ["project_id = ?", "status = 'proposed'"]
  const args = [projectId]
  if (scope) {
    where.push('scope = ?')
    args.push(scope)
  }
  if (applicationId) {
    where.push('application_id = ?')
    args.push(applicationId)
  }
  const pendingCount = get(`SELECT COUNT(*) AS c FROM memory_facts WHERE ${where.join(' AND ')}`, ...args)?.c || 0
  return { citable, pendingCount, staleFactIds, assumptionCount }
}

export function writeHistory(factId, field, before, after, actorId) {
  run(
    'INSERT INTO memory_fact_history (id, fact_id, field, before, after, actor_id, created_at) VALUES (?,?,?,?,?,?,?)',
    uid('MFH-'), factId, field, before ?? null, after ?? null, actorId || null, now(),
  )
}

function groupConflictKey(fact) {
  return [fact.scope, fact.projectId || '', fact.applicationId || '', fact.subject || '', fact.predicate || ''].join('|')
}

function existingConflictGroup(fact, projectId, userId) {
  const key = groupConflictKey(fact)
  const row = fact.scope === 'user'
    ? get(
      `SELECT conflict_group FROM memory_facts
        WHERE scope = 'user' AND user_id = ? AND status IN ('proposed','confirmed') AND conflict_group IS NOT NULL
          AND (scope || '|' || '' || '|' || '' || '|' || IFNULL(subject,'') || '|' || IFNULL(predicate,'')) = ?
        LIMIT 1`,
      userId, key,
    )
    : get(
      `SELECT conflict_group FROM memory_facts
        WHERE project_id = ? AND status IN ('proposed','confirmed') AND conflict_group IS NOT NULL
          AND (scope || '|' || IFNULL(project_id,'') || '|' || IFNULL(application_id,'') || '|' || IFNULL(subject,'') || '|' || IFNULL(predicate,'')) = ?
        LIMIT 1`,
      projectId, key,
    )
  return row?.conflict_group || null
}

/** Candidate facts enter the tray; duplicates and conflicts are reported. */
export function proposeFacts(projectId, userId, role, facts) {
  if (!Array.isArray(facts) || facts.length === 0) fail(400, '至少提交一条候选事实', 'FACT_PROPOSE_EMPTY')
  if (facts.length > 200) fail(400, '单次最多提交 200 条候选事实', 'FACT_PROPOSE_TOO_MANY')
  const normalized = facts.map((input) => normalizeFact(input, { projectId, userId }))
  const duplicates = []
  const conflicts = []
  const inserted = []
  const stamp = now()
  tx(() => {
    for (const fact of normalized) {
      const existing = get(
        `SELECT * FROM memory_facts WHERE content_hash = ? AND status IN ('proposed','confirmed') LIMIT 1`,
        fact.contentHash,
      )
      if (existing) {
        duplicates.push({ fact, existing: factView(existing) })
        // an identical pending candidate that finally carries a source fills
        // the gap of its sourceless twin instead of creating a second row
        if (existing.status === 'proposed' && !parseJson(existing.source_json, null) && fact.source) {
          run('UPDATE memory_facts SET source_json = ?, content_hash = ?, updated_at = ? WHERE id = ?', JSON.stringify(fact.source), fact.contentHash, stamp, existing.id)
        }
        continue
      }
      let conflictGroup = null
      if (fact.subject || fact.predicate) {
        conflictGroup = existingConflictGroup(fact, projectId, userId)
        const rivals = fact.scope === 'user'
          ? all(
            `SELECT * FROM memory_facts WHERE scope = 'user' AND user_id = ?
               AND IFNULL(subject,'') = ? AND IFNULL(predicate,'') = ? AND status IN ('proposed','confirmed')`,
            userId, fact.subject || '', fact.predicate || '',
          )
          : all(
            `SELECT * FROM memory_facts WHERE project_id = ? AND scope = ? AND IFNULL(application_id,'') = ?
               AND IFNULL(subject,'') = ? AND IFNULL(predicate,'') = ? AND status IN ('proposed','confirmed')`,
            fact.projectId || null, fact.scope, fact.applicationId || '',
            fact.subject || '', fact.predicate || '',
          )
        const distinctStatements = new Set(rivals.map((row) => row.statement).concat(fact.statement))
        if (rivals.length && distinctStatements.size > 1) {
          conflictGroup = conflictGroup || uid('CFG-')
          run('UPDATE memory_facts SET conflict_group = ? WHERE id IN (' + rivals.map(() => '?').join(',') + ')',
            conflictGroup, ...rivals.map((row) => row.id))
          conflicts.push({ group: conflictGroup, subject: fact.subject, predicate: fact.predicate, count: rivals.length + 1 })
        }
      }
      const id = uid('MFT-')
      run(
        `INSERT INTO memory_facts
          (id, scope, user_id, project_id, application_id, iteration_id, kind, fact_type, subject, predicate, object,
           statement, source_json, confidence, status, freshness, conflict_group, content_hash, valid_from, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, fact.scope, fact.scope === 'user' ? userId : null, fact.projectId || null, fact.applicationId || null,
        fact.iterationId || null,
        fact.kind, fact.factType, fact.subject, fact.predicate, fact.object,
        fact.statement, JSON.stringify(fact.source ?? {}), fact.confidence, 'proposed', 'fresh',
        conflictGroup, fact.contentHash, stamp, stamp, stamp,
      )
      inserted.push({ id, conflictGroup, ...fact })
    }
  })
  logEvent({
    projectId,
    type: 'memory-fact-proposed',
    message: `收到 ${inserted.length} 条候选记忆事实`,
    payload: { inserted: inserted.length, duplicates: duplicates.length, conflicts: conflicts.length },
    actorId: userId,
  })
  return { inserted: inserted.length, duplicates: duplicates.length, conflicts, items: inserted }
}

export function listFacts(projectId, { scope = '', applicationId = '', iterationId = '', kind = '', factType = '', status = '', keyword = '', limit = 100, offset = 0 } = {}) {
  const where = ['project_id = ?']
  const args = [projectId]
  if (scope) {
    where.push('scope = ?')
    args.push(scope)
  }
  if (applicationId) {
    where.push('application_id = ?')
    args.push(applicationId)
  }
  if (iterationId) {
    where.push('iteration_id = ?')
    args.push(iterationId)
  }
  if (kind) {
    where.push('kind = ?')
    args.push(kind)
  }
  if (factType) {
    where.push('fact_type = ?')
    args.push(factType)
  }
  if (status) {
    if (status === 'active') {
      where.push("status IN ('proposed','confirmed')")
    } else {
      where.push('status = ?')
      args.push(status)
    }
  }
  if (keyword) {
    where.push('(statement LIKE ? OR subject LIKE ? OR predicate LIKE ? OR object LIKE ?)')
    const like = `%${String(keyword).slice(0, 40)}%`
    args.push(like, like, like, like)
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500)
  const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), 100000)
  const total = get(`SELECT COUNT(*) AS c FROM memory_facts WHERE ${where.join(' AND ')}`, ...args)?.c || 0
  const rows = all(
    `SELECT * FROM memory_facts WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...args, safeLimit, safeOffset,
  )
  const items = rows.map(factView)
  const nextOffset = safeOffset + items.length < total ? safeOffset + items.length : null
  return { items, total, limit: safeLimit, offset: safeOffset, nextOffset, truncated: nextOffset !== null }
}

export function listConflicts(projectId) {
  const rows = all(
    `SELECT * FROM memory_facts WHERE project_id = ? AND conflict_group IS NOT NULL
       AND status IN ('proposed','confirmed') ORDER BY conflict_group, created_at`,
    projectId,
  ).map(factView)
  const groups = new Map()
  for (const row of rows) {
    if (!groups.has(row.conflictGroup)) groups.set(row.conflictGroup, [])
    groups.get(row.conflictGroup).push(row)
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }))
}

function assertProjectFactPermission(row, actor) {
  if (row.scope === 'user') {
    if (row.user_id !== actor.id) {
      fail(403, '只能处理自己的用户级事实', 'FACT_USER_FORBIDDEN')
    }
    return
  }
  if (!can(actor.role, 'project.edit')) {
    fail(403, '只有产品经理与管理员可确认、编辑或失效项目级/产品级事实', 'FACT_DECIDE_FORBIDDEN')
  }
}

/**
 * Adopt or reject candidate facts, optionally with edits. All rows are
 * validated before anything is written: one failure rejects the whole batch.
 */
export function decideFacts(projectId, actor, { ids, decision, edits } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) fail(400, '至少选择一条事实', 'FACT_DECIDE_EMPTY')
  if (decision !== 'adopt' && decision !== 'reject') fail(400, '操作只能是采纳或拒绝', 'FACT_DECIDE_INVALID')
  const editMap = edits && typeof edits === 'object' ? edits : {}
  const targets = ids.map((id) => {
    const row = get('SELECT * FROM memory_facts WHERE id = ?', String(id))
    if (!row) fail(404, '事实不存在', 'FACT_NOT_FOUND')
    if (projectId == null) {
      if (row.scope !== 'user') fail(404, '事实不属于用户记忆', 'FACT_NOT_IN_PROJECT')
    } else if (row.scope === 'user' || row.project_id !== projectId) {
      fail(404, '事实不属于当前项目', 'FACT_NOT_IN_PROJECT')
    }
    if (row.status !== 'proposed') fail(409, '只有待确认事实可以采纳或拒绝', 'FACT_NOT_PROPOSED')
    assertProjectFactPermission(row, actor)
    return row
  })
  const stamp = now()
  const results = []
  const renderedScopes = new Set()
  tx(() => {
    for (const row of targets) {
      const edit = editMap[row.id]
      if (decision === 'reject') {
        run("UPDATE memory_facts SET status = 'rejected', updated_at = ? WHERE id = ?", stamp, row.id)
        writeHistory(row.id, 'status', 'proposed', 'rejected', actor.id)
        results.push({ id: row.id, status: 'rejected' })
        continue
      }
      if (edit && Object.keys(edit).length) {
        const merged = {
          scope: row.scope, kind: edit.kind ?? row.kind, factType: edit.factType ?? row.fact_type,
          subject: edit.subject ?? row.subject, predicate: edit.predicate ?? row.predicate,
          object: edit.object ?? row.object, statement: edit.statement ?? row.statement,
          confidence: edit.confidence ?? row.confidence,
          source: edit.source !== undefined ? edit.source : (row.source_json ? parseJson(row.source_json, null) : null),
          applicationId: row.application_id || edit.applicationId || undefined,
          iterationId: row.iteration_id || edit.iterationId || undefined,
        }
        const normalized = normalizeFact({ ...merged, projectId: row.project_id || projectId }, { projectId: row.project_id || projectId, userId: actor.id })
        for (const field of ['kind', 'fact_type', 'subject', 'predicate', 'object', 'statement', 'source_json', 'confidence']) {
          const before = field === 'source_json' ? row.source_json : row[field]
          const after = field === 'source_json' ? JSON.stringify(normalized.source ?? {}) : normalized[field === 'fact_type' ? 'factType' : field] ?? null
          if (String(before ?? '') !== String(after ?? '')) writeHistory(row.id, field, before, after, actor.id)
        }
        run(
          `UPDATE memory_facts SET kind = ?, fact_type = ?, subject = ?, predicate = ?, object = ?, statement = ?,
             source_json = ?, confidence = ?, content_hash = ?, status = 'confirmed', freshness = 'fresh',
             confirmed_by = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`,
          normalized.kind, normalized.factType, normalized.subject, normalized.predicate, normalized.object,
          normalized.statement, JSON.stringify(normalized.source ?? {}), normalized.confidence, normalized.contentHash,
          actor.id, stamp, stamp, row.id,
        )
        if (normalized.scope === 'product' && normalized.factType === 'implemented' && ['baseline', 'integration'].includes(normalized.kind)) {
          upsertFeatureFromFact(projectId, normalized.applicationId, { ...normalized, id: row.id })
        }
        writeHistory(row.id, 'status', 'proposed', 'confirmed', actor.id)
      } else {
        run(
          `UPDATE memory_facts SET status = 'confirmed', freshness = 'fresh', confirmed_by = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`,
          actor.id, stamp, stamp, row.id,
        )
        if (row.scope === 'product' && row.fact_type === 'implemented' && ['baseline', 'integration'].includes(row.kind)) {
          upsertFeatureFromFact(projectId, row.application_id, { ...row, source: row.source_json ? parseJson(row.source_json, null) : null })
        }
        writeHistory(row.id, 'status', 'proposed', 'confirmed', actor.id)
      }
      results.push({ id: row.id, status: 'confirmed' })
      if (row.scope !== 'user') renderedScopes.add(`${row.project_id}|${row.application_id || ''}`)
    }
  })
  for (const key of renderedScopes) {
    const [pid, appId] = key.split('|')
    try {
      renderFactsDoc(pid, appId || null, actor)
    } catch (error) {
      logEvent({ projectId: pid, type: 'memory-fact-render-failed', message: error.message, actorId: actor.id })
    }
  }
  for (const row of targets) {
    recordAudit({ projectId: row.project_id || projectId, user: actor }, decision === 'adopt' ? 'memory.fact.confirm' : 'memory.fact.reject', 'fact', row.id, null,
      { decision, statement: row.statement.slice(0, 120) })
  }
  const confirmed = results.filter((item) => item.status === 'confirmed').length
  logEvent({
    projectId,
    type: 'memory-fact-confirmed',
    message: `记忆事实${decision === 'adopt' ? '确认' : '拒绝'} ${results.length} 条`,
    payload: { ids: results.map((item) => item.id), decision, confirmed },
    actorId: actor.id,
  })
  return { results, confirmed, rejected: results.length - confirmed }
}

/** A newer fact replaces an older one; the old row keeps pointing at it. */
export function supersedeFact(projectId, actor, factId, supersededBy) {
  const row = get('SELECT * FROM memory_facts WHERE id = ?', factId)
  if (!row) fail(404, '事实不存在', 'FACT_NOT_FOUND')
  if (row.scope !== 'user' && row.project_id !== projectId) fail(404, '事实不属于当前项目', 'FACT_NOT_IN_PROJECT')
  assertProjectFactPermission(row, actor)
  const stamp = now()
  tx(() => {
    run("UPDATE memory_facts SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?", supersededBy || null, stamp, factId)
    // downstream feature entries lose their backing fact and return to pending
    run("UPDATE application_features SET status = 'pending', fact_id = NULL WHERE fact_id = ?", factId)
    writeHistory(factId, 'status', row.status, 'superseded', actor.id)
  })
  recordAudit({ projectId, user: actor }, 'memory.fact.supersede', 'fact', factId, null, { supersededBy: supersededBy || null })
  if (row.scope !== 'user') renderFactsDoc(projectId, row.application_id || null, actor)
  return factView(get('SELECT * FROM memory_facts WHERE id = ?', factId))
}

// --- user scope -------------------------------------------------------------

export function listUserFacts(userId, { status = 'active', limit = 200, offset = 0 } = {}) {
  const where = ["scope = 'user'", 'user_id = ?']
  const args = [userId]
  if (status === 'active') where.push("status IN ('proposed','confirmed')")
  else if (status) {
    where.push('status = ?')
    args.push(status)
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500)
  const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), 100000)
  const total = get(`SELECT COUNT(*) AS c FROM memory_facts WHERE ${where.join(' AND ')}`, ...args)?.c || 0
  const rows = all(
    `SELECT * FROM memory_facts WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...args, safeLimit, safeOffset,
  )
  return { total, limit: safeLimit, offset: safeOffset, items: rows.map(factView) }
}

export function deleteUserFact(userId, factId) {
  const row = get("SELECT * FROM memory_facts WHERE id = ? AND scope = 'user'", factId)
  if (!row || row.user_id !== userId) fail(404, '用户级事实不存在', 'FACT_NOT_FOUND')
  if (row.status === 'superseded') fail(404, '该事实已删除', 'FACT_NOT_FOUND')
  const stamp = now()
  tx(() => {
    run("UPDATE memory_facts SET status = 'superseded', updated_at = ? WHERE id = ?", stamp, factId)
    writeHistory(factId, 'status', row.status, 'deleted', userId)
  })
  recordAudit({ projectId: null, user: { id: userId } }, 'memory.user_fact.delete', 'fact', factId, null, { statement: row.statement.slice(0, 120) })
  return { deleted: true, id: factId }
}

export function exportUserFacts(userId, format = 'json') {
  const { items } = listUserFacts(userId, { status: 'confirmed', limit: 500 })
  if (format === 'md') {
    const lines = ['# 用户级记忆', '']
    const groups = {}
    for (const item of items) {
      const key = item.factTypeLabel
      if (!groups[key]) groups[key] = []
      groups[key].push(item)
    }
    for (const [label, list] of Object.entries(groups)) {
      lines.push(`## ${label}`, '')
      for (const item of list) lines.push(`- ${item.statement}`)
      lines.push('')
    }
    return { format: 'md', content: lines.join('\n'), count: items.length }
  }
  return { format: 'json', content: JSON.stringify(items, null, 2), count: items.length }
}

// --- machine-zone rendering --------------------------------------------------

export function factDocRelPath(projectId, applicationId) {
  const app = applicationId ? get('SELECT * FROM applications WHERE id = ? AND project_id = ?', applicationId, projectId) : null
  if (applicationId && !app) fail(404, '应用不存在', 'APPLICATION_NOT_FOUND')
  if (app) return `${APPLICATIONS_DIR}/${app.code}/产品记忆.md`
  return `项目记忆/项目记忆.md`
}

function sourceLabel(source) {
  if (!source) return '无来源（待核实）'
  const part = source.relPath || source.url || source.sessionId || source.type
  const pos = [source.heading, source.quote ? `「${source.quote.slice(0, 40)}」` : ''].filter(Boolean).join(' ')
  return pos ? `${part} ${pos}` : part
}

/**
 * Walk confirmed facts with document sources; a missing file marks the fact
 * freshness `source-missing` so analysis never treats it as evidence again.
 */
export function refreshFreshness(projectId) {
  const rows = all("SELECT * FROM memory_facts WHERE project_id = ? AND status = 'confirmed'", projectId)
  const root = projectWorkspaceRoot(projectId)
  let changed = 0
  const scopes = new Set()
  for (const row of rows) {
    const source = row.source_json ? parseJson(row.source_json, null) : null
    if (!source || !source.relPath) continue
    const absolute = path.resolve(root, source.relPath)
    const next = fs.existsSync(absolute) ? 'fresh' : 'source-missing'
    if (row.freshness !== next) {
      run('UPDATE memory_facts SET freshness = ?, updated_at = ? WHERE id = ?', next, now(), row.id)
      changed += 1
      scopes.add(row.application_id || '')
    }
  }
  for (const applicationId of scopes) {
    try {
      renderFactsDoc(projectId, applicationId || null, null, { reconcileLog: true })
    } catch {
      // freshness must never break reads; the next confirm re-renders anyway
    }
  }
  return { checked: rows.length, changed }
}

function factLine(item) {
  const stale = item.freshness === 'source-missing' ? '（来源失效）' : ''
  return `- [${item.factTypeLabel}] ${item.statement} — 来源：${sourceLabel(item.source)}${stale}`
}

function renderMachineZone(projectId, applicationId, actor) {
  const scope = applicationId ? 'product' : 'project'
  const kindExclude = applicationId ? '' : " AND kind NOT IN ('decision','glossary')"
  const rows = all(
    `SELECT * FROM memory_facts WHERE project_id = ? AND scope = ? AND IFNULL(application_id,'') = ? AND status = 'confirmed'${kindExclude}
       ORDER BY kind, fact_type, created_at`,
    projectId, scope, applicationId || '',
  ).map(factView)
  const lines = []
  const title = applicationId ? '产品记忆' : '项目记忆'
  lines.push(`# ${title}`, '')
  const summary = rows.slice(0, 5).map((item) => item.statement.replace(/\s+/g, ' ').slice(0, 80))
  lines.push(`> ${summary.length ? summary.join('；') : '尚无已确认事实'}`, '')
  lines.push('<!-- machine:start -->', '')

  const grouped = new Map()
  for (const item of rows) {
    const key = item.kindLabel
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(item)
  }
  const confirmed = rows.filter((item) => item.factType !== 'assumption' && item.factType !== 'pending')
  if (confirmed.length) {
    lines.push('## 已确认事实', '')
    for (const [label, list] of grouped) {
      const solid = list.filter((item) => item.factType !== 'assumption' && item.factType !== 'pending')
      if (!solid.length) continue
      lines.push(`### ${label}`, '')
      for (const item of solid) {
        lines.push(factLine(item))
      }
      lines.push('')
    }
  }

  const links = applicationId
    ? all('SELECT * FROM application_links WHERE project_id = ? AND from_application_id = ?', projectId, applicationId)
    : all('SELECT * FROM application_links WHERE project_id = ?', projectId)
  const integrationFacts = rows.filter((item) => item.kind === 'integration' && item.factType !== 'assumption' && item.factType !== 'pending')
  if (links.length || integrationFacts.length) {
    lines.push('## 集成关系', '')
    for (const item of integrationFacts) lines.push(`- ${item.statement} — 来源：${sourceLabel(item.source)}${item.freshness === 'source-missing' ? '（来源失效）' : ''}`)
    for (const link of links) {
      const target = link.to_system_name || (link.to_application_id ? get('SELECT name FROM applications WHERE id = ?', link.to_application_id)?.name || link.to_application_id : '')
      lines.push(`- ${link.direction === 'in' ? '入站' : link.direction === 'both' ? '双向' : '出站'}${link.kind ? `（${link.kind}）` : ''} ${target}${link.detail ? `：${link.detail}` : ''} — 来源：${link.source_ref}`)
    }
    lines.push('')
  }

  const decisions = rows.filter((item) => item.kind === 'decision' || item.factType === 'constraint')
  if (decisions.length) {
    lines.push('## 决策与约束', '')
    for (const item of decisions) lines.push(`- ${item.statement} — 来源：${sourceLabel(item.source)}${item.freshness === 'source-missing' ? '（来源失效）' : ''}`)
    lines.push('')
  }

  const terms = rows.filter((item) => item.kind === 'glossary' || item.factType === 'term')
  if (terms.length) {
    lines.push('## 术语', '')
    for (const item of terms) lines.push(`- ${item.subject ? `${item.subject}：` : ''}${item.statement} — 来源：${sourceLabel(item.source)}${item.freshness === 'source-missing' ? '（来源失效）' : ''}`)
    lines.push('')
  }

  const assumptions = rows.filter((item) => item.factType === 'assumption' || item.factType === 'pending')
  if (assumptions.length) {
    lines.push('## 假设与待核实', '')
    for (const item of assumptions) lines.push(`- [${item.factTypeLabel}] ${item.statement}${item.source ? ` — 来源：${sourceLabel(item.source)}` : ''}`)
    lines.push('')
  }

  const historyRows = all(
    `SELECT h.*, f.statement FROM memory_fact_history h JOIN memory_facts f ON f.id = h.fact_id
      WHERE f.project_id = ? AND f.scope = ? AND IFNULL(f.application_id,'') = ?${kindExclude} ORDER BY h.created_at DESC LIMIT 30`,
    projectId, scope, applicationId || '',
  )
  lines.push('## 变更记录', '')
  if (historyRows.length) {
    for (const row of historyRows) {
      const action = row.field === 'status' ? (row.after === 'confirmed' ? '确认' : row.after === 'rejected' ? '拒绝' : row.after === 'superseded' ? '失效' : row.after === 'deleted' ? '删除' : '变更') : `修改${row.field}`
      lines.push(`- ${row.created_at} ${action}：${String(row.statement || '').slice(0, 60)}`)
    }
  } else {
    lines.push('- （暂无记录）')
  }
  lines.push('')
  lines.push('<!-- machine:end -->')
  return { lines, title }
}

/** Machine zone for a dedicated project doc (决策记录 / 术语表). */
function renderSingleKindZone(projectId, kind) {
  const meta = MEMORY_KINDS[kind]
  const rows = all(
    `SELECT * FROM memory_facts WHERE project_id = ? AND scope = 'project' AND status = 'confirmed' AND kind = ?
       ORDER BY fact_type, created_at`,
    projectId, kind,
  ).map(factView)
  const lines = [`# ${meta.label}`, '']
  const summary = rows.slice(0, 5).map((item) => item.statement.replace(/\s+/g, ' ').slice(0, 80))
  lines.push(`> ${summary.length ? summary.join('；') : '尚无已确认事实'}`, '')
  lines.push('<!-- machine:start -->', '')
  const solid = rows.filter((item) => item.factType !== 'assumption' && item.factType !== 'pending')
  if (solid.length) {
    lines.push(kind === 'decision' ? '## 已确认决策' : '## 术语', '')
    for (const item of solid) {
      const stale = item.freshness === 'source-missing' ? '（来源失效）' : ''
      lines.push(kind === 'glossary'
        ? `- ${item.subject ? `${item.subject}：` : ''}${item.statement} — 来源：${sourceLabel(item.source)}${stale}`
        : `- ${item.statement} — 来源：${sourceLabel(item.source)}${stale}`)
    }
    lines.push('')
  }
  const assumptions = rows.filter((item) => item.factType === 'assumption' || item.factType === 'pending')
  if (assumptions.length) {
    lines.push('## 假设与待核实', '')
    for (const item of assumptions) lines.push(`- [${item.factTypeLabel}] ${item.statement}${item.source ? ` — 来源：${sourceLabel(item.source)}` : ''}`)
    lines.push('')
  }
  lines.push('<!-- machine:end -->')
  return { lines, title: meta.label }
}

function docRow(projectId, applicationId, kind = FACT_DOC_KIND) {
  return get(
    `SELECT * FROM project_memory_docs WHERE project_id = ? AND kind = ? AND IFNULL(application_id,'') = ? AND status <> 'superseded'
       ORDER BY version DESC LIMIT 1`,
    projectId, kind, applicationId || '',
  ) || null
}

function renderDoc(projectId, kind, applicationId, relPath, title, lines, actor, options) {
  const root = projectWorkspaceRoot(projectId)
  const absolute = path.resolve(root, relPath)
  const relative = path.relative(root, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) fail(400, '记忆文档路径越界', 'FACT_DOC_PATH_UNSAFE')

  const machine = lines.join('\n')
  let manual = ''
  let previousMachine = null
  const existingRow = docRow(projectId, applicationId, kind)
  let externallyModified = false
  if (fs.existsSync(absolute)) {
    const current = fs.readFileSync(absolute, 'utf8')
    if (existingRow && existingRow.content_hash && existingRow.content_hash !== hashOf(current)) {
      externallyModified = true
    } else {
      manual = manualZoneOf(current)
      const start = current.indexOf('<!-- machine:start -->')
      const end = current.indexOf('<!-- machine:end -->')
      if (start >= 0 && end > start) previousMachine = current.slice(start + '<!-- machine:start -->'.length, end).trim()
    }
  }
  if (externallyModified) {
    return {
      blocked: 'external-modified',
      relPath,
      kind,
      applicationId: applicationId || null,
      message: '记忆文档已在系统外被修改，未覆盖；请先在界面中导入为候选事实',
    }
  }

  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  const body = manual
    ? `${machine}\n<!-- manual:start -->\n${manual}\n<!-- manual:end -->\n`
    : `${machine}\n`
  fs.writeFileSync(absolute, body, 'utf8')
  if (options.reconcileLog && existingRow && previousMachine !== null && previousMachine !== machine) {
    logEvent({
      projectId,
      type: 'memory-render-reconciled',
      message: `${title}机器区与事实不一致，已按事实重建：${relPath}`,
      payload: { relPath, applicationId: applicationId || null, kind, version: existingRow.version + 1 },
      actorId: actor && actor.id ? actor.id : null,
    })
  }
  const hash = hashOf(body)
  const stamp = now()
  const version = (existingRow ? existingRow.version : 0) + 1
  const summary = lines.find((line) => line.startsWith('> '))?.slice(2, 160) || ''
  if (existingRow) {
    run(
      `UPDATE project_memory_docs SET version = ?, content_hash = ?, summary = ?, confirmed_at = ?, confirmed_by = ?, updated_at = ?, rel_path = ?
       WHERE id = ?`,
      version, hash, summary, stamp,
      actor && actor.id ? actor.id : null, stamp, relPath, existingRow.id,
    )
  } else {
    run(
      `INSERT INTO project_memory_docs
        (id, project_id, application_id, kind, title, rel_path, status, version, summary, content_hash, source_json, confirmed_at, confirmed_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid('MEM-'), projectId, applicationId || null, kind, title,
      relPath, 'active', version, summary,
      hash, JSON.stringify({ generatedFrom: 'memory_facts' }), stamp, actor && actor.id ? actor.id : null, stamp, stamp,
    )
  }
  return { blocked: false, relPath, kind, applicationId: applicationId || null, version, externallyModified: false }
}

/**
 * Render confirmed facts into the machine zone of their target Markdown doc.
 * Product scope keeps the single facts doc; project scope also renders the
 * dedicated 决策记录 / 术语表 docs. Manual zones survive; a file changed
 * outside the system blocks the overwrite and asks for an import instead.
 * The returned object describes the primary facts doc.
 */
export function renderFactsDoc(projectId, applicationId = null, actor, options = {}) {
  const { lines, title } = renderMachineZone(projectId, applicationId, actor)
  const result = renderDoc(
    projectId, FACT_DOC_KIND, applicationId, factDocRelPath(projectId, applicationId),
    title, lines, actor, options,
  )
  if (!applicationId) {
    for (const kind of FACT_DOC_EXTRA_KINDS) {
      const meta = MEMORY_KINDS[kind]
      const zone = renderSingleKindZone(projectId, kind)
      renderDoc(projectId, kind, null, `${meta.dir}/${meta.file}`, meta.label, zone.lines, actor, options)
    }
  }
  return result
}

function manualZoneOf(content) {
  const start = content.indexOf('<!-- manual:start -->')
  const end = content.indexOf('<!-- manual:end -->')
  if (start >= 0 && end > start) return content.slice(start + '<!-- manual:start -->'.length, end).trim()
  const machineEnd = content.indexOf('<!-- machine:end -->')
  if (machineEnd >= 0) return ''
  // A doc rendered before the machine zone existed keeps its whole body.
  return content.trim()
}

export function factDocStatus(projectId, applicationId = null) {
  refreshFreshness(projectId)
  const scope = applicationId ? 'product' : 'project'
  const row = docRow(projectId, applicationId)
  const root = projectWorkspaceRoot(projectId)
  let externallyModified = false
  if (row) {
    try {
      const content = fs.readFileSync(path.resolve(root, row.rel_path), 'utf8')
      externallyModified = Boolean(row.content_hash && row.content_hash !== hashOf(content))
    } catch {
      // missing file is reported as such, not as external modification
    }
  }
  const counts = {
    proposed: get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ? AND scope = ? AND IFNULL(application_id,\'\') = ? AND status = \'proposed\'', projectId, scope, applicationId || '')?.c || 0,
    confirmed: get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ? AND scope = ? AND IFNULL(application_id,\'\') = ? AND status = \'confirmed\'', projectId, scope, applicationId || '')?.c || 0,
    pending: get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ? AND scope = ? AND IFNULL(application_id,\'\') = ? AND status = \'confirmed\' AND fact_type = \'pending\'', projectId, scope, applicationId || '')?.c || 0,
    conflicts: get('SELECT COUNT(DISTINCT conflict_group) AS c FROM memory_facts WHERE project_id = ? AND scope = ? AND IFNULL(application_id,\'\') = ? AND conflict_group IS NOT NULL AND status IN (\'proposed\',\'confirmed\')', projectId, scope, applicationId || '')?.c || 0,
  }
  return {
    scope,
    applicationId: applicationId || null,
    doc: row ? {
      id: row.id, title: row.title, relPath: row.rel_path, version: row.version,
      summary: row.summary || '', confirmedAt: row.confirmed_at, updatedAt: row.updated_at,
    } : null,
    externallyModified,
    counts,
  }
}

/**
 * Import an externally modified facts doc as pending candidates: every
 * non-empty content line becomes one candidate the user can reclassify.
 */
export function importExternalFactsDoc(projectId, applicationId, actor) {
  const row = docRow(projectId, applicationId)
  if (!row) fail(404, '事实文档尚未生成', 'FACT_DOC_MISSING')
  const root = projectWorkspaceRoot(projectId)
  const absolute = path.resolve(root, row.rel_path)
  if (!fs.existsSync(absolute)) fail(404, '事实文档文件缺失', 'FACT_DOC_FILE_MISSING')
  const content = fs.readFileSync(absolute, 'utf8')
  if (row.content_hash && row.content_hash === hashOf(content)) {
    return { imported: 0, message: '文档没有外部修改，无需导入' }
  }
  const candidates = content.split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^\s*[-*>]\s+/, '').trim())
    .filter((line) => line && !line.startsWith('<!--') && line.length >= 4)
    .map((line) => ({
      scope: applicationId ? 'product' : 'project',
      applicationId: applicationId || undefined,
      kind: applicationId ? 'baseline' : 'profile',
      factType: 'pending',
      statement: line.slice(0, STATEMENT_LIMIT),
      confidence: 0,
      source: { type: 'document', relPath: row.rel_path, quote: line.slice(0, 200) },
    }))
  const result = proposeFacts(projectId, actor.id, actor.role, candidates)
  return { imported: result.inserted, duplicates: result.duplicates, candidates: candidates.length }
}

// --- P1: version history, manual-zone recompilation, index consistency -------

const FIELD_LABELS = {
  kind: '类型', fact_type: '事实类型', subject: '主体', predicate: '谓词', object: '对象',
  statement: '陈述', source_json: '来源', confidence: '置信度', status: '状态',
}

/**
 * Field-level change history grouped into events; one event is one edit action
 * (rows written within two seconds by the same actor belong together).
 */
export function factHistory(projectId, userId, factId) {
  const row = get('SELECT * FROM memory_facts WHERE id = ?', String(factId))
  if (!row) fail(404, '事实不存在', 'FACT_NOT_FOUND')
  if (projectId == null) {
    if (row.scope !== 'user' || row.user_id !== userId) fail(404, '事实不属于用户记忆', 'FACT_NOT_IN_PROJECT')
  } else if (row.scope === 'user' || row.project_id !== projectId) {
    fail(404, '事实不属于当前项目', 'FACT_NOT_IN_PROJECT')
  }
  const rows = all('SELECT * FROM memory_fact_history WHERE fact_id = ? ORDER BY created_at ASC', row.id)
  const events = []
  let current = null
  for (const item of rows) {
    const within = current
      && item.actor_id === current.actorId
      && Date.parse(item.created_at) - Date.parse(current.createdAt) <= 2000
    if (!within) {
      current = { id: item.id, createdAt: item.created_at, actorId: item.actor_id || null, changes: [] }
      events.push(current)
    }
    current.changes.push({
      field: item.field,
      label: FIELD_LABELS[item.field] || item.field,
      before: item.before,
      after: item.after,
    })
  }
  events.reverse()
  return { fact: factView(row), events }
}

/**
 * Turn the manual zone of the facts doc into pending candidates; the machine
 * zone is left alone. Used when the user wants manual notes to join memory.
 */
export function importManualFactsDoc(projectId, applicationId, actor) {
  const row = docRow(projectId, applicationId)
  if (!row) fail(404, '事实文档尚未生成', 'FACT_DOC_MISSING')
  const root = projectWorkspaceRoot(projectId)
  const absolute = path.resolve(root, row.rel_path)
  if (!fs.existsSync(absolute)) fail(404, '事实文档文件缺失', 'FACT_DOC_FILE_MISSING')
  const content = fs.readFileSync(absolute, 'utf8')
  const manual = manualZoneOf(content)
  const candidates = manual.split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^\s*[-*>]\s+/, '').trim())
    .filter((line) => line && line.length >= 4)
    .map((line) => ({
      scope: applicationId ? 'product' : 'project',
      applicationId: applicationId || undefined,
      kind: applicationId ? 'baseline' : 'profile',
      factType: 'pending',
      statement: line.slice(0, STATEMENT_LIMIT),
      confidence: 0,
      source: { type: 'document', relPath: row.rel_path, quote: line.slice(0, 200) },
    }))
  if (!candidates.length) return { imported: 0, duplicates: 0, candidates: 0, message: '人工区没有可导入的内容' }
  const result = proposeFacts(projectId, actor.id, actor.role, candidates)
  return { imported: result.inserted, duplicates: result.duplicates, candidates: candidates.length }
}

/**
 * Cross-check facts against the feature index. `fix` repairs the drift: facts
 * are the source of truth, so superseded backing facts park their feature
 * entries and implemented facts re-create their index rows.
 */
export function checkFactIndexConsistency(projectId, { fix = false } = {}) {
  const items = []
  const stamp = now()

  const orphaned = all(
    `SELECT f.* FROM application_features f JOIN memory_facts m ON m.id = f.fact_id
      WHERE f.project_id = ? AND m.status = 'superseded'`,
    projectId,
  )
  for (const row of orphaned) {
    items.push({ type: 'feature_fact_superseded', featureId: row.id, applicationId: row.application_id, name: row.name, detail: '功能条目的来源事实已失效' })
    if (fix) run("UPDATE application_features SET status = 'pending', fact_id = NULL, updated_at = ? WHERE id = ?", stamp, row.id)
  }

  const stale = all(
    `SELECT f.* FROM application_features f JOIN memory_facts m ON m.id = f.fact_id
      WHERE f.project_id = ? AND m.status = 'confirmed' AND m.updated_at > f.updated_at`,
    projectId,
  )
  for (const row of stale) {
    items.push({ type: 'feature_fact_stale', featureId: row.id, applicationId: row.application_id, name: row.name, factId: row.fact_id, detail: '来源事实更新晚于功能条目' })
    if (fix) {
      const fact = get('SELECT * FROM memory_facts WHERE id = ?', row.fact_id)
      if (fact) upsertFeatureFromFact(projectId, row.application_id, { ...fact, source: fact.source_json ? parseJson(fact.source_json, null) : null })
    }
  }

  const facts = all(
    `SELECT * FROM memory_facts WHERE project_id = ? AND scope = 'product' AND status = 'confirmed'
       AND fact_type = 'implemented' AND kind IN ('baseline','integration')`,
    projectId,
  )
  for (const fact of facts) {
    const feature = get('SELECT id FROM application_features WHERE fact_id = ? LIMIT 1', fact.id)
    if (!feature) {
      items.push({ type: 'fact_missing_feature', factId: fact.id, applicationId: fact.application_id, name: fact.subject || String(fact.statement).slice(0, 40), detail: '已实现事实缺少对应功能条目' })
      if (fix) upsertFeatureFromFact(projectId, fact.application_id, { ...fact, source: fact.source_json ? parseJson(fact.source_json, null) : null })
    }
  }

  const unbacked = all(
    `SELECT * FROM application_features WHERE project_id = ? AND status = 'implemented'
       AND fact_id IS NULL AND baseline_version IS NULL`,
    projectId,
  )
  for (const row of unbacked) {
    items.push({ type: 'feature_evidence_missing', featureId: row.id, applicationId: row.application_id, name: row.name, detail: '已实现功能既无来源事实也无基线版本' })
    if (fix) run("UPDATE application_features SET status = 'pending', updated_at = ? WHERE id = ?", stamp, row.id)
  }

  return { total: items.length, fixed: fix ? items.length : 0, items }
}
