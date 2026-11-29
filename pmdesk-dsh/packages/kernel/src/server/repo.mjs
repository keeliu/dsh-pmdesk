/**
 * Query layer shared by the host routes and the agent tools.
 *
 * It deliberately exposes rows plus a small number of `*View` projections
 * (delegating to `core.mjs`), so HTTP responses and tool payloads cannot drift
 * apart. No permission checks live here: callers pass an already-authorized
 * `user` and the services do the gating.
 */
import { get, all, run, now, uid, parseJson, tx, logEvent } from './db.mjs'
import { requirementView, projectView } from './core.mjs'
import { normalizeRequester, requesterComplete } from './services/requester.mjs'
import { ACTION_NAMES } from './services/actions-list.mjs'

export const CLARIFY_LABELS = {
  requester: '提出方信息',
  roles: '角色与岗位',
  goal: '目标与价值',
  scope: '范围',
  boundary: '边界',
  acceptance: '验收口径',
  involvedApps: '涉及应用',
}

export const CLARIFY_FIELDS = ['roles', 'goal', 'scope', 'boundary', 'acceptance']
export const BLOCKING_CLARIFY_FIELDS = ['requester', ...CLARIFY_FIELDS, 'involvedApps']

export function scopeOf(project) {
  const scope = parseJson(project?.system_scope_json, {}) || {}
  return { ...scope, all: [...(scope.platforms || []), ...(scope.applications || []), ...(scope.modules || [])] }
}

export function gapsOf(req, project) {
  const clar = parseJson(req?.clarification_json, {}) || {}
  const answers = clar.answers || {}
  const gaps = CLARIFY_FIELDS.filter(key => !answers[key]?.value)
  const requester = parseJson(req?.requester_json, null) || normalizeRequester({}, project, {})
  if (!requesterComplete(requester, project)) gaps.unshift('requester')
  if (!parseJson(req?.involved_apps_json, []).length) gaps.push('involvedApps')
  return gaps
}

export function getProject(projectId) {
  return get('SELECT * FROM projects WHERE id = ?', projectId)
}

export function listProjectsForUser(user) {
  if (user.role === 'admin') return all('SELECT * FROM projects ORDER BY created_at DESC').map(projectView)
  return all(
    `SELECT p.* FROM projects p
      JOIN project_members m ON m.project_id = p.id
     WHERE m.user_id = ?
     ORDER BY p.created_at DESC`,
    user.id,
  ).map(projectView)
}

export function getRequirement(requirementId) {
  return get('SELECT * FROM requirements WHERE id = ?', requirementId)
}

export function listRequirements(projectId, { status, keyword, limit = 100, offset = 0 } = {}) {
  const where = ['project_id = ?']
  const args = [projectId]
  if (status) {
    where.push('status = ?')
    args.push(status)
  }
  if (keyword) {
    where.push('(title LIKE ? OR code LIKE ?)')
    args.push(`%${keyword}%`, `%${keyword}%`)
  }
  const rows = all(
    `SELECT * FROM requirements WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...args,
    Math.min(Number(limit) || 100, 200),
    Number(offset) || 0,
  )
  return rows.map(requirementView)
}

export function requirementBundle(requirementId) {
  const req = getRequirement(requirementId)
  if (!req) return null
  const project = getProject(req.project_id)
  return {
    requirement: requirementView(req),
    project: projectView(project),
    gaps: gapsOf(req, project),
  }
}

// --- proposals --------------------------------------------------------------

export const PROPOSAL_STATUS = ['pending', 'applied', 'discarded', 'failed']

export function createProposal({ requirementId = null, action, payload, summary = '', actorId, sessionId = null, callId = null, source = 'page' }) {
  if (!ACTION_NAMES.includes(action)) {
    const error = new Error(`动作不在封闭清单中：${action}`)
    error.statusCode = 400
    error.code = 'ACTION_NOT_ALLOWED'
    throw error
  }
  if (requirementId) {
    const req = getRequirement(requirementId)
    if (!req) {
      const error = new Error('需求不存在')
      error.statusCode = 404
      throw error
    }
  }
  const id = uid('PROP-')
  run(
    `INSERT INTO proposals (id, requirement_id, action, payload_json, diff_json, status, created_by, created_at, session_id, call_id, source)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    requirementId,
    action,
    JSON.stringify(payload || {}),
    JSON.stringify({ summary }),
    'pending',
    actorId || null,
    now(),
    sessionId,
    callId,
    source,
  )
  return getProposal(id)
}

export function getProposal(proposalId) {
  return get('SELECT * FROM proposals WHERE id = ?', proposalId)
}

export function listPendingProposals(requirementId) {
  return all(
    "SELECT * FROM proposals WHERE requirement_id = ? AND status = 'pending' ORDER BY created_at DESC",
    requirementId,
  ).map(proposalView)
}

export function proposalView(row) {
  if (!row) return null
  const diff = parseJson(row.diff_json, {}) || {}
  return {
    id: row.id,
    requirementId: row.requirement_id,
    action: row.action,
    payload: parseJson(row.payload_json, {}) || {},
    summary: diff.summary || '',
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    appliedAt: row.applied_at,
    decidedBy: row.decided_by || null,
    decidedAt: row.decided_at || null,
    sessionId: row.session_id || null,
    callId: row.call_id || null,
    source: row.source || 'page',
  }
}

export function markProposal(proposalId, { status, decidedBy = null, appliedAt = null, diff = null }) {
  const row = getProposal(proposalId)
  if (!row) return null
  const merged = diff ? JSON.stringify({ ...(parseJson(row.diff_json, {}) || {}), ...diff }) : row.diff_json
  run(
    'UPDATE proposals SET status = ?, decided_by = ?, decided_at = ?, applied_at = COALESCE(?, applied_at), diff_json = ? WHERE id = ?',
    status,
    decidedBy,
    now(),
    appliedAt,
    merged,
    proposalId,
  )
  return getProposal(proposalId)
}

// --- requirement <-> session binding ---------------------------------------

export function bindSession(requirementId, sessionId, createdBy = null) {
  const existing = sessionOf(requirementId)
  if (existing && existing.session_id !== sessionId) {
    const error = new Error('该需求已绑定其它会话')
    error.statusCode = 409
    error.details = { sessionId: existing.session_id }
    throw error
  }
  if (existing) return existing
  run(
    'INSERT INTO requirement_sessions (requirement_id, session_id, created_at, created_by) VALUES (?,?,?,?)',
    requirementId,
    sessionId,
    now(),
    createdBy,
  )
  // Artifacts synced before the session existed still need an address to preview.
  run('UPDATE output_files SET session_id = ? WHERE requirement_id = ?', sessionId, requirementId)
  return sessionOf(requirementId)
}

export function sessionOf(requirementId) {
  return get('SELECT * FROM requirement_sessions WHERE requirement_id = ?', requirementId)
}

/** Session id bound to a requirement, or null. */
export function sessionIdOf(requirementId) {
  const row = sessionOf(requirementId)
  return row ? row.session_id : null
}

/** Requirement bound to a session, or null. Used by the in-session workbench view. */
export function requirementOfSession(sessionId) {
  return (
    get(
      `SELECT s.requirement_id AS requirementId, r.code, r.title, r.status, r.project_id AS projectId
         FROM requirement_sessions s
         JOIN requirements r ON r.id = s.requirement_id
        WHERE s.session_id = ?`,
      sessionId,
    ) || null
  )
}

export function sessionMap(projectId) {
  return all(
    `SELECT rs.* FROM requirement_sessions rs
       JOIN requirements r ON r.id = rs.requirement_id
      WHERE r.project_id = ?`,
    projectId,
  )
}

/** Every requirement/session binding, newest first, with a readable label. */
export function listSessions(projectId) {
  if (projectId) {
    return all(
      `SELECT rs.requirement_id, rs.session_id, rs.created_at, r.code, r.title, r.status
         FROM requirement_sessions rs
         JOIN requirements r ON r.id = rs.requirement_id
        WHERE r.project_id = ?
        ORDER BY rs.created_at DESC`,
      projectId,
    )
  }
  return all(
    `SELECT rs.requirement_id, rs.session_id, rs.created_at, r.code, r.title, r.status
       FROM requirement_sessions rs
       JOIN requirements r ON r.id = rs.requirement_id
      ORDER BY rs.created_at DESC`,
  )
}

// --- cost ledger ------------------------------------------------------------

export function addCost(projectId, { promptTokens = 0, completionTokens = 0, cost = 0 } = {}) {
  const row = get('SELECT * FROM project_cost WHERE project_id = ?', projectId)
  const total = {
    prompt: (row?.prompt_tokens || 0) + Number(promptTokens || 0),
    completion: (row?.completion_tokens || 0) + Number(completionTokens || 0),
    cost: Number(((row?.cost_usd || 0) + Number(cost || 0)).toFixed(6)),
  }
  tx(() => {
    if (row) {
      run(
        'UPDATE project_cost SET prompt_tokens = ?, completion_tokens = ?, cost_usd = ?, tokens = ?, updated_at = ? WHERE project_id = ?',
        total.prompt,
        total.completion,
        total.cost,
        total.prompt + total.completion,
        now(),
        projectId,
      )
    } else {
      run(
        'INSERT INTO project_cost (project_id, prompt_tokens, completion_tokens, cost_usd, tokens, updated_at) VALUES (?,?,?,?,?,?)',
        projectId,
        total.prompt,
        total.completion,
        total.cost,
        total.prompt + total.completion,
        now(),
      )
    }
  })
  return { promptTokens: total.prompt, completionTokens: total.completion, cost: total.cost, tokens: total.prompt + total.completion }
}

export function projectCost(projectId) {
  const row = get('SELECT * FROM project_cost WHERE project_id = ?', projectId)
  return { promptTokens: row?.prompt_tokens || 0, completionTokens: row?.completion_tokens || 0, tokens: row?.tokens || 0, cost: row?.cost_usd || 0 }
}

export function listIterations(projectId) {
  return all('SELECT * FROM iterations WHERE project_id = ? ORDER BY start_date DESC, created_at DESC', projectId).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    goal: row.goal || '',
    startDate: row.start_date,
    endDate: row.end_date,
    capacityDays: row.capacity_days,
    status: row.status,
  }))
}

export function createIteration({ projectId, name, goal = '', startDate = '', endDate = '', capacityDays = 0 }) {
  const project = getProject(projectId)
  if (!project) throw Object.assign(new Error('项目不存在'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
  const clean = String(name || '').trim()
  if (!clean) throw Object.assign(new Error('迭代名称不能为空'), { statusCode: 400, code: 'ITERATION_NAME_REQUIRED' })
  const id = uid('IT-')
  run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id,
    projectId,
    clean,
    goal,
    startDate,
    endDate,
    Number(capacityDays) || 0,
    'planning',
    now(),
  )
  logEvent({ projectId, requirementId: null, type: 'iteration-create', message: `新建迭代 ${clean}`, payload: { iterationId: id }, actorId: null })
  return listIterations(projectId).find((item) => item.id === id)
}

export function createRequirement({ projectId, title, sourceText = '', description = '', originType = '会话', actorId = null }) {
  const project = getProject(projectId)
  if (!project) throw Object.assign(new Error('项目不存在'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
  if (project.status === 'archived') throw Object.assign(new Error('项目已归档，数据只读；请先恢复项目'), { statusCode: 409, code: 'PROJECT_ARCHIVED' })
  const clean = String(title || '').trim()
  if (!clean) throw Object.assign(new Error('需求标题不能为空'), { statusCode: 400, code: 'TITLE_REQUIRED' })
  const id = uid('R-')
  const stamp = now()
  run(
    `INSERT INTO requirements (id, project_id, title, status, origin_type, source_json, description, created_at, updated_at, stall_since)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id,
    projectId,
    clean,
    '需求调研中',
    originType,
    JSON.stringify({ text: sourceText, excerpt: sourceText.slice(0, 200) }),
    description,
    stamp,
    stamp,
    stamp,
  )
  logEvent({
    projectId,
    requirementId: id,
    type: 'intake',
    message: `登记需求：${clean}`,
    payload: { originType, hasSource: Boolean(sourceText) },
    actorId,
  })
  return getRequirement(id)
}
