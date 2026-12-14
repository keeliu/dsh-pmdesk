/**
 * Org/team memory (P2): explicitly published facts with dual approval — a
 * project manager proposes, an admin approves. Personal memories never
 * auto-upgrade; the suggestions endpoint only points at publishable groups.
 */
import { all, get, now, run, uid, logEvent, parseJson } from '../db.mjs'
import { recordAudit } from '../core.mjs'
import { factView } from './memory-facts.mjs'

export const ORG_PUBLISH_STATUS_LABELS = {
  proposed: '待审批', approved: '已发布', rejected: '已驳回', withdrawn: '已撤回',
}

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

function requireAdmin(actor) {
  if (!actor || actor.role !== 'admin') fail(403, '组织记忆审批与撤回仅限组织管理员', 'ORG_ADMIN_REQUIRED')
}

function publishView(row) {
  const fact = get('SELECT * FROM memory_facts WHERE id = ?', row.fact_id)
  return {
    id: row.id,
    projectId: row.project_id || null,
    factId: row.fact_id,
    statement: row.statement,
    fact: fact ? factView(fact) : null,
    publishedBy: row.published_by || null,
    publishedByRole: row.published_by_role || null,
    approvedBy: row.approved_by || null,
    approvedByRole: row.approved_by_role || null,
    status: row.status,
    statusLabel: ORG_PUBLISH_STATUS_LABELS[row.status] || row.status,
    note: row.note || '',
    reason: row.reason || '',
    createdAt: row.created_at,
    decidedAt: row.decided_at || null,
  }
}

/** First step of dual approval: a pm/admin explicitly publishes confirmed facts. */
export function publishOrgFacts(actor, { factIds, note = '' } = {}) {
  if (!Array.isArray(factIds) || factIds.length === 0) fail(400, '至少选择一条已确认事实', 'ORG_PUBLISH_EMPTY')
  if (factIds.length > 100) fail(400, '单次最多发布 100 条', 'ORG_PUBLISH_TOO_MANY')
  const published = []
  const skipped = []
  const stamp = now()
  for (const factId of factIds) {
    const fact = get('SELECT * FROM memory_facts WHERE id = ?', String(factId))
    if (!fact) fail(404, '事实不存在', 'FACT_NOT_FOUND')
    if (fact.status !== 'confirmed') {
      skipped.push({ id: fact.id, reason: '只有已确认事实可以发布' })
      continue
    }
    if (fact.scope === 'user' && fact.user_id !== actor.id) {
      skipped.push({ id: fact.id, reason: '只能发布自己的用户级事实' })
      continue
    }
    const open = get(
      "SELECT id FROM memory_org_publishes WHERE fact_id = ? AND status IN ('proposed','approved') LIMIT 1",
      fact.id,
    )
    if (open) {
      skipped.push({ id: fact.id, reason: '该事实已有待审批或已发布的记录' })
      continue
    }
    const publishId = uid('MOP-')
    run(
      `INSERT INTO memory_org_publishes
        (id, project_id, fact_id, statement, published_by, published_by_role, status, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      publishId, fact.project_id || null, fact.id, fact.statement, actor.id, actor.role, 'proposed',
      note ? String(note).slice(0, 300) : null, stamp,
    )
    published.push(publishId)
  }
  if (published.length) {
    recordAudit({ projectId: null, user: actor }, 'memory.org.publish', 'fact', null, null,
      { publishIds: published, note: note || null })
    logEvent({
      type: 'memory-org-publish-proposed',
      message: `提交 ${published.length} 条组织记忆发布，等待组织管理员审批`,
      payload: { publishIds: published, skipped: skipped.length },
      actorId: actor.id,
    })
  }
  return { published: published.length, skipped }
}

export function listOrgPublishes({ status = '', limit = 100, offset = 0 } = {}) {
  const where = []
  const args = []
  if (status) {
    where.push('status = ?')
    args.push(status)
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 300)
  const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), 100000)
  const total = get(`SELECT COUNT(*) AS c FROM memory_org_publishes${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, ...args)?.c || 0
  const rows = all(
    `SELECT * FROM memory_org_publishes${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...args, safeLimit, safeOffset,
  )
  return { total, limit: safeLimit, offset: safeOffset, items: rows.map(publishView) }
}

/** Approved org facts are what authorized members actually see. */
export function listOrgFacts() {
  return all(
    `SELECT * FROM memory_org_publishes WHERE status = 'approved' ORDER BY decided_at DESC, created_at DESC LIMIT 300`,
  ).map(publishView)
}

/** Second step of dual approval: only an admin may approve or reject. */
export function decideOrgPublish(actor, publishId, { decision, reason = '' } = {}) {
  requireAdmin(actor)
  if (decision !== 'approve' && decision !== 'reject') fail(400, '操作只能是审批通过或驳回', 'ORG_DECIDE_INVALID')
  const row = get('SELECT * FROM memory_org_publishes WHERE id = ?', publishId)
  if (!row) fail(404, '发布记录不存在', 'ORG_PUBLISH_NOT_FOUND')
  if (row.status !== 'proposed') fail(409, '该记录已处理', 'ORG_PUBLISH_DECIDED')
  if (row.published_by_role === 'admin') {
    fail(409, '双人审批要求由产品经理发起、组织管理员审批；管理员发起的记录请撤回后由产品经理重新发起', 'ORG_DUAL_APPROVAL')
  }
  const stamp = now()
  run(
    `UPDATE memory_org_publishes SET status = ?, approved_by = ?, approved_by_role = 'admin', reason = ?, decided_at = ? WHERE id = ?`,
    decision === 'approve' ? 'approved' : 'rejected', actor.id,
    decision === 'reject' ? String(reason || '未说明原因').slice(0, 300) : null, stamp, publishId,
  )
  recordAudit({ projectId: row.project_id || null, user: actor }, decision === 'approve' ? 'memory.org.approve' : 'memory.org.reject', 'fact', row.fact_id, null,
    { publishId, decision })
  logEvent({
    projectId: row.project_id || null,
    type: decision === 'approve' ? 'memory-org-publish-approved' : 'memory-org-publish-rejected',
    message: `组织记忆${decision === 'approve' ? '发布通过' : '被驳回'}：${row.statement.slice(0, 60)}`,
    payload: { publishId, factId: row.fact_id, decision, reason: reason || null },
    actorId: actor.id,
  })
  return publishView(get('SELECT * FROM memory_org_publishes WHERE id = ?', publishId))
}

/** Withdrawal stops the fact from being returned to members; audit is kept. */
export function withdrawOrgPublishes(actor, { ids } = {}) {
  requireAdmin(actor)
  if (!Array.isArray(ids) || ids.length === 0) fail(400, '至少选择一条发布记录', 'ORG_WITHDRAW_EMPTY')
  const stamp = now()
  const withdrawn = []
  for (const id of ids) {
    const row = get('SELECT * FROM memory_org_publishes WHERE id = ?', String(id))
    if (!row) fail(404, '发布记录不存在', 'ORG_PUBLISH_NOT_FOUND')
    if (!['proposed', 'approved'].includes(row.status)) continue
    run("UPDATE memory_org_publishes SET status = 'withdrawn', decided_at = ? WHERE id = ?", stamp, row.id)
    withdrawn.push(row.id)
  }
  if (withdrawn.length) {
    recordAudit({ projectId: null, user: actor }, 'memory.org.withdraw', 'fact', null, null, { publishIds: withdrawn })
    logEvent({
      type: 'memory-org-publish-withdrawn',
      message: `撤回 ${withdrawn.length} 条组织记忆发布`,
      payload: { publishIds: withdrawn },
      actorId: actor.id,
    })
  }
  return { withdrawn: withdrawn.length }
}

/**
 * Similar confirmed user facts grouped by subject/predicate: a publish
 * candidate list only. Never writes — personal memory must not auto-upgrade.
 */
export function orgPublishSuggestions(userId) {
  const rows = all(
    `SELECT * FROM memory_facts WHERE scope = 'user' AND user_id = ? AND status = 'confirmed'
       AND subject IS NOT NULL AND subject <> '' AND predicate IS NOT NULL AND predicate <> ''
       ORDER BY subject, predicate, created_at`,
    userId,
  ).map(factView)
  const groups = new Map()
  for (const item of rows) {
    const key = `${item.subject}||${item.predicate}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.values()].filter((items) => items.length >= 2).map((items) => ({
    subject: items[0].subject,
    predicate: items[0].predicate,
    count: items.length,
    items,
  }))
}
