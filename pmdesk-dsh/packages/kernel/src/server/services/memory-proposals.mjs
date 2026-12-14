/**
 * Memory proposals: session-generated memory docs, listed per project scope
 * and decided (adopt or reject) one by one or in batches. The content itself
 * lives in the proposals table; adopting writes the workspace MD through the
 * existing generate_memory_doc handler.
 */
import { all, get } from '../db.mjs'
import { proposalView } from '../repo.mjs'
import { applyProposal, discardProposal, ProposalError } from './proposals.mjs'

const MEMORY_ACTIONS = ['generate_memory_doc', 'publish_baseline']

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

function itemView(row) {
  const view = proposalView(row)
  const payload = view.payload || {}
  return {
    id: view.id,
    action: view.action,
    status: view.status,
    kind: payload.kind || '',
    applicationId: payload.applicationId || null,
    name: payload.name || '',
    content: payload.content || '',
    basis: Array.isArray(payload.basis) ? payload.basis : [],
    summary: view.summary,
    createdAt: view.createdAt,
    appliedAt: view.appliedAt,
    decidedBy: view.decidedBy,
    decidedAt: view.decidedAt,
    source: view.source,
    sessionId: view.sessionId,
  }
}

const jsonNull = (column) => `(${column} IS NULL OR ${column} = '')`

export function listMemoryProposals(projectId, { applicationId = null, kind = '', status = 'pending', limit = 50, offset = 0 } = {}) {
  const where = [`project_id = ?`, `(action = ? OR action = ?)`]
  const args = [projectId, ...MEMORY_ACTIONS]
  const countArgs = [projectId, ...MEMORY_ACTIONS]
  if (applicationId) {
    where.push(`json_extract(payload_json, '$.applicationId') = ?`)
    args.push(applicationId)
    countArgs.push(applicationId)
  } else {
    where.push(`${jsonNull("json_extract(payload_json, '$.applicationId')")}`)
  }
  if (kind) {
    where.push(`json_extract(payload_json, '$.kind') = ?`)
    args.push(kind)
    countArgs.push(kind)
  }
  const countWhere = [...where]
  if (status === 'all') {
    // every status, newest first
  } else if (status === 'decided') {
    where.push("status != 'pending'")
    countWhere.push("status != 'pending'")
  } else {
    where.push("status = 'pending'")
    countWhere.push("status = 'pending'")
  }
  const pendingWhere = where.filter((item) => item !== "status = 'pending'" && item !== "status != 'pending'")
  pendingWhere.push("status = 'pending'")
  const total = get(
    `SELECT COUNT(*) AS c FROM proposals WHERE ${countWhere.join(' AND ')}`,
    ...countArgs,
  )?.c || 0
  const pending = get(
    `SELECT COUNT(*) AS c FROM proposals WHERE ${pendingWhere.join(' AND ')}`,
    ...countArgs,
  )?.c || 0
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200)
  const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), 100000)
  const rows = all(
    `SELECT * FROM proposals WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...args, safeLimit, safeOffset,
  )
  return { total, pending, limit: safeLimit, offset: safeOffset, items: rows.map(itemView) }
}

export function decideMemoryProposals(projectId, { ids, decision }, user, role) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw fail(400, '至少选择一条待确认记忆', 'MEMORY_DECIDE_EMPTY')
  }
  if (decision !== 'apply' && decision !== 'discard') {
    throw fail(400, '操作只能是采纳或拒绝', 'MEMORY_DECIDE_INVALID')
  }
  const results = []
  let applied = 0
  let discarded = 0
  for (const id of ids) {
    const row = get('SELECT * FROM proposals WHERE id = ?', String(id))
    if (!row || row.project_id !== projectId) {
      results.push({ id: String(id), ok: false, error: '提案不存在或不属于本项目' })
      continue
    }
    try {
      if (decision === 'apply') {
        applyProposal({ proposalId: row.id, user, role })
        applied += 1
        results.push({ id: row.id, ok: true, status: 'applied' })
      } else {
        discardProposal({ proposalId: row.id, user, role })
        discarded += 1
        results.push({ id: row.id, ok: true, status: 'discarded' })
      }
    } catch (error) {
      const message = error instanceof ProposalError ? error.message : (error && error.message ? error.message : String(error))
      results.push({ id: row.id, ok: false, error: message })
    }
  }
  return { results, applied, discarded }
}
