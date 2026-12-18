/**
 * Query layer shared by the host routes and the agent tools.
 *
 * It deliberately exposes rows plus a small number of `*View` projections
 * (delegating to `core.mjs`), so HTTP responses and tool payloads cannot drift
 * apart. No permission checks live here: callers pass an already-authorized
 * `user` and the services do the gating.
 */
import path from 'node:path'
import fs from 'node:fs'
import { get, all, run, now, uid, parseJson, tx, logEvent } from './db.mjs'
import { requirementView, projectView } from './core.mjs'
import { normalizeRequester, requesterComplete } from './services/requester.mjs'
import { ACTION_NAMES, MEMORY_SKILLS } from './services/actions-list.mjs'
import { projectWorkspaceRoot } from './services/workspace.mjs'
import { saveProjectDoc } from './services/project-docs.mjs'
import { extractDocumentText } from './services/knowledge.mjs'

/** The only file types a requirement intake may attach (requirement-intake). */
const ATTACH_EXT = new Set(['.doc', '.docx', '.pdf', '.ppt', '.pptx', '.md', '.markdown', '.html', '.htm'])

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
    project: { ...projectView(project), workspacePath: projectWorkspaceRoot(project.id) },
    gaps: gapsOf(req, project),
  }
}

// --- proposals --------------------------------------------------------------

export const PROPOSAL_STATUS = ['pending', 'applied', 'discarded', 'failed']

/**
 * Artifact-generating actions only run after the matching skill was loaded in
 * the requirement's session. The table lives in the kernel so a page request or
 * a cold-started process cannot bypass it.
 */
export const SKILL_REQUIRED_ACTIONS = {
  generate_analysis: { any: ['prd-analysis'], label: '需求分析' },
  update_analysis: { any: ['prd-analysis'], label: '需求分析' },
  generate_flowchart: { any: ['prd-visuals', 'archify'], label: '流程图' },
  generate_prototype: { any: ['prd-prototype'], label: '界面原型' },
  generate_spec: { any: ['prd-assemble'], label: '说明书' },
  run_spec_quality: { any: ['prd-quality'], label: '说明书质检' },
  generate_memory_doc: { any: ['prd-analysis', 'pmdesk-baseline', 'prd-design-spec'], label: '项目记忆' },
  propose_memory_facts: { any: ['pmdesk-memory'], label: '记忆事实' },
}

const SKILL_EVIDENCE_WINDOW_MS = 12 * 60 * 60 * 1000

/**
 * Versioned artifacts stamp the version they were drafted against, so confirming
 * a stale draft is refused instead of silently writing over newer content.
 * Flowcharts are not listed: every confirmation writes a new row.
 */
export const PROPOSAL_BASE_TABLES = {
  generate_analysis: 'requirement_versions',
  update_analysis: 'requirement_versions',
  generate_prototype: 'prototypes',
  revise_prototype: 'prototypes',
  generate_spec: 'specs',
}

/** Latest version number for a versioned artifact, 0 when none exists. */
export function latestVersionOf(requirementId, table) {
  if (!requirementId || !table) return 0
  const row = get(`SELECT MAX(version) AS version FROM ${table} WHERE requirement_id = ?`, requirementId)
  return (row && Number(row.version)) || 0
}

/** Recent `skill-loaded` event for one of the slugs, or null. */
export function latestSkillEvidence(requirementId, slugs, { sessionId = null, windowMs = SKILL_EVIDENCE_WINDOW_MS } = {}) {
  if (!requirementId || !Array.isArray(slugs) || !slugs.length) return null
  const rows = all(
    "SELECT * FROM events WHERE requirement_id = ? AND type = 'skill-loaded' ORDER BY created_at DESC LIMIT 20",
    requirementId,
  )
  const cutoff = Date.now() - windowMs
  for (const row of rows) {
    const at = Date.parse(row.created_at)
    if (!Number.isFinite(at) || at < cutoff) continue
    const payload = parseJson(row.payload_json, {}) || {}
    if (!slugs.includes(payload.slug)) continue
    if (sessionId && payload.sessionId && payload.sessionId !== sessionId) continue
    return {
      slug: payload.slug,
      version: payload.version || '',
      pack: payload.pack || '',
      at: row.created_at,
      sessionId: payload.sessionId || null,
    }
  }
  return null
}

/** Recent `skill-loaded` event anywhere in a project, for project-level proposals. */
export function latestProjectSkillEvidence(projectId, slugs, { sessionId = null, windowMs = SKILL_EVIDENCE_WINDOW_MS } = {}) {
  if (!projectId || !Array.isArray(slugs) || !slugs.length) return null
  const rows = all(
    "SELECT * FROM events WHERE project_id = ? AND type = 'skill-loaded' ORDER BY created_at DESC LIMIT 40",
    projectId,
  )
  const cutoff = Date.now() - windowMs
  for (const row of rows) {
    const at = Date.parse(row.created_at)
    if (!Number.isFinite(at) || at < cutoff) continue
    const payload = parseJson(row.payload_json, {}) || {}
    if (!slugs.includes(payload.slug)) continue
    if (sessionId && payload.sessionId && payload.sessionId !== sessionId) continue
    return {
      slug: payload.slug,
      version: payload.version || '',
      pack: payload.pack || '',
      at: row.created_at,
      sessionId: payload.sessionId || null,
    }
  }
  return null
}

export function saveSpecQuality({
  requirementId, specId, specVersion, conclusion, findings, checks, sources,
  skillSlug = null, skillVersion = null, createdBy = null,
}) {
  const id = uid('SQ-')
  const createdAt = now()
  run(
    `INSERT INTO spec_quality_checks (id, requirement_id, spec_id, spec_version, conclusion, findings_json,
      checks_json, sources_json, skill_slug, skill_version, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, requirementId, specId, Number(specVersion) || 0, conclusion,
    JSON.stringify(findings || []), JSON.stringify(checks || []), JSON.stringify(sources || []),
    skillSlug, skillVersion, createdBy, createdAt,
  )
  return { id, requirementId, specId, specVersion: Number(specVersion) || 0, conclusion, findings: findings || [], createdAt }
}

export function latestSpecQuality(specId) {
  const row = get(
    'SELECT * FROM spec_quality_checks WHERE spec_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    specId,
  )
  if (!row) return null
  return {
    id: row.id,
    requirementId: row.requirement_id,
    specId: row.spec_id,
    specVersion: row.spec_version,
    conclusion: row.conclusion,
    findings: parseJson(row.findings_json, []) || [],
    checks: parseJson(row.checks_json, []) || [],
    sources: parseJson(row.sources_json, []) || [],
    skillSlug: row.skill_slug,
    skillVersion: row.skill_version,
    createdBy: row.created_by,
    createdAt: row.created_at,
  }
}

export function specQualitySummary(specId) {
  const report = latestSpecQuality(specId)
  if (!report) return null
  const blockers = report.findings.filter((item) => item.level === 'blocker').length
  return {
    conclusion: report.conclusion,
    blockers,
    suggestions: report.findings.length - blockers,
    checkedAt: report.createdAt,
    findings: report.findings.slice(0, 8),
    checks: report.checks,
  }
}

/** Latest published spec of a requirement plus its newest quality report. */
export function requirementQualitySummary(requirementId) {
  const spec = get(
    "SELECT id, version FROM specs WHERE requirement_id = ? AND status = 'published' ORDER BY version DESC LIMIT 1",
    requirementId,
  )
  if (!spec) return { status: 'unpublished', specVersion: null, blockers: 0, checkedAt: null }
  const report = latestSpecQuality(spec.id)
  if (!report) return { status: 'unchecked', specVersion: spec.version, blockers: 0, checkedAt: null }
  const blockers = report.findings.filter((item) => item.level === 'blocker').length
  return {
    status: report.conclusion === 'pass' ? 'pass' : 'blocked',
    specVersion: spec.version,
    blockers,
    checkedAt: report.createdAt,
  }
}

function assertSkillEvidence({ requirementId, action, payload, sessionId, source }) {
  const gate = SKILL_REQUIRED_ACTIONS[action]
  if (!gate) return
  // Project-level proposals do not produce a requirement artifact.
  if (action === 'create_project') return
  if (action === 'publish_baseline' && payload && payload.projectId) return
  if (action === 'generate_memory_doc') {
    const projectId = payload && payload.projectId
    if (!projectId) return
    const skills = MEMORY_SKILLS[payload.kind] || gate.any
    if (source !== 'agent') {
      const error = new Error('项目记忆只能在项目或需求会话里由助手加载技能后生成，请从设置 → 应用管理点「立即整理」。')
      error.statusCode = 409
      error.code = 'SKILL_REQUIRED'
      error.details = { action, skills, source }
      throw error
    }
    if (!latestProjectSkillEvidence(projectId, skills, { sessionId })) {
      const error = new Error(`「${gate.label}」需要先在会话中加载技能 ${skills.join(' 或 ')}（pmdesk_skill），再提交提案。`)
      error.statusCode = 409
      error.code = 'SKILL_NOT_LOADED'
      error.details = { action, skills, sessionId }
      throw error
    }
    return
  }
  if (action === 'propose_memory_facts') {
    if (source !== 'agent') {
      const error = new Error(`「${gate.label}」只能由助手加载 ${gate.any.join(' 或 ')} 技能后在会话中提交。`)
      error.statusCode = 409
      error.code = 'SKILL_REQUIRED'
      error.details = { action, skills: gate.any, source }
      throw error
    }
    const projectId = payload && payload.projectId
    if (projectId && !requirementId) {
      if (!latestProjectSkillEvidence(projectId, gate.any, { sessionId })) {
        const error = new Error(`「${gate.label}」需要先在会话中加载技能 ${gate.any.join(' 或 ')}（pmdesk_skill），再提交提案。`)
        error.statusCode = 409
        error.code = 'SKILL_NOT_LOADED'
        error.details = { action, skills: gate.any, sessionId }
        throw error
      }
      return
    }
  }
  if (!requirementId) return
  // Deterministic-only rechecks from the workbench need no skill; semantic
  // findings are reviewed by prd-quality and still require the evidence.
  if (action === 'run_spec_quality' && !(Array.isArray(payload?.findings) && payload.findings.length)) return
  if (source !== 'agent') {
    const error = new Error(`「${gate.label}」只能在需求会话里由助手加载技能后生成，请到该需求的会话中发起该环节。`)
    error.statusCode = 409
    error.code = 'SKILL_REQUIRED'
    error.details = { action, skills: gate.any, source }
    throw error
  }
  if (!latestSkillEvidence(requirementId, gate.any, { sessionId })) {
    const error = new Error(`「${gate.label}」需要先在会话中加载技能 ${gate.any.join(' 或 ')}（pmdesk_skill），再提交提案。`)
    error.statusCode = 409
    error.code = 'SKILL_NOT_LOADED'
    error.details = { action, skills: gate.any, sessionId }
    throw error
  }
}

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
  assertSkillEvidence({ requirementId, action, payload, sessionId, source })
  const stored = payload && typeof payload === 'object' ? { ...payload } : {}
  const baseTable = requirementId ? PROPOSAL_BASE_TABLES[action] : null
  if (baseTable) stored.baseVersion = latestVersionOf(requirementId, baseTable)
  const projectId = requirementId
    ? getRequirement(requirementId).project_id
    : (stored.projectId ? String(stored.projectId) : null)
  const id = uid('PROP-')
  run(
    `INSERT INTO proposals (id, requirement_id, action, payload_json, diff_json, status, created_by, created_at, session_id, call_id, source, project_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    requirementId,
    action,
    JSON.stringify(stored),
    JSON.stringify({ summary }),
    'pending',
    actorId || null,
    now(),
    sessionId,
    callId,
    source,
    projectId,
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

/** One session serves one requirement; the later binder is refused. */
function assertSessionFree(sessionId, requirementId) {
  const occupied = get(
    'SELECT requirement_id FROM requirement_sessions WHERE session_id = ? AND requirement_id <> ?',
    sessionId,
    requirementId,
  )
  if (occupied) {
    const error = new Error('该会话已绑定其它需求')
    error.statusCode = 409
    error.code = 'SESSION_ALREADY_BOUND'
    error.details = { requirementId: occupied.requirement_id }
    throw error
  }
}

export function bindSession(requirementId, sessionId, createdBy = null, cwd = null) {
  const existing = sessionOf(requirementId)
  if (existing && existing.session_id !== sessionId) {
    const error = new Error('该需求已绑定其它会话')
    error.statusCode = 409
    error.code = 'SESSION_BINDING_LOCKED'
    error.details = { sessionId: existing.session_id }
    throw error
  }
  if (existing) {
    if (cwd) run('UPDATE requirement_sessions SET cwd = ? WHERE requirement_id = ?', cwd, requirementId)
    return sessionOf(requirementId)
  }
  assertSessionFree(sessionId, requirementId)
  run(
    'INSERT INTO requirement_sessions (requirement_id, session_id, created_at, created_by, cwd) VALUES (?,?,?,?,?)',
    requirementId,
    sessionId,
    now(),
    createdBy,
    cwd || null,
  )
  // Artifacts synced before the session existed still need an address to preview.
  run('UPDATE output_files SET session_id = ? WHERE requirement_id = ?', sessionId, requirementId)
  return sessionOf(requirementId)
}

/**
 * Point a requirement at a rebuilt session (workspace move). The old session row
 * is replaced in place; the host keeps the old conversation, it just stops
 * being the requirement's session.
 */
export function rebindSession(requirementId, sessionId, createdBy = null, cwd = null) {
  assertSessionFree(sessionId, requirementId)
  run(
    'INSERT INTO requirement_sessions (requirement_id, session_id, created_at, created_by, cwd) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT (requirement_id) DO UPDATE SET session_id = excluded.session_id, cwd = excluded.cwd, created_by = COALESCE(requirement_sessions.created_by, excluded.created_by)',
    requirementId,
    sessionId,
    now(),
    createdBy,
    cwd || null,
  )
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

export function createRequirement({ projectId, title, sourceText = '', description = '', originType = '会话', actorId = null, attachments = [] }) {
  const project = getProject(projectId)
  if (!project) throw Object.assign(new Error('项目不存在'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
  if (project.status === 'archived') throw Object.assign(new Error('项目已归档，数据只读；请先恢复项目'), { statusCode: 409, code: 'PROJECT_ARCHIVED' })
  const clean = String(title || '').trim()
  if (!clean) throw Object.assign(new Error('需求标题不能为空'), { statusCode: 400, code: 'TITLE_REQUIRED' })
  const id = uid('R-')
  const stamp = now()
  // Files land on disk inside the transaction; on any failure the written
  // files are removed and the DB rows roll back, so no orphan stays behind.
  const written = []
  try {
    tx(() => {
      let mergedText = String(sourceText || '')
      const names = []
      for (const item of Array.isArray(attachments) ? attachments : []) {
        const ext = path.extname(String(item && item.name ? item.name : '')).toLowerCase()
        if (!ATTACH_EXT.has(ext)) {
          throw Object.assign(new Error(`附件类型不支持：${item && item.name ? item.name : ext}（支持 word / pdf / ppt / md / html）`), {
            statusCode: 400,
            code: 'ATTACH_TYPE_UNSUPPORTED',
          })
        }
        const saved = saveProjectDoc(projectId, {
          section: 'materials',
          applicationId: null,
          name: item.name,
          contentBase64: item.contentBase64,
        })
        const absolute = path.resolve(projectWorkspaceRoot(projectId), saved.relPath)
        written.push(absolute)
        const extracted = extractDocumentText(absolute, path.extname(saved.name).toLowerCase())
        if (extracted.text) {
          mergedText += `\n\n【附件《${saved.name}》正文】\n${extracted.text}${extracted.truncated ? '\n（正文过长，仅并入开头部分）' : ''}`
        }
        run(
          `INSERT INTO requirement_docs (id, project_id, requirement_id, rel_path, name, section, created_at)
           VALUES (?,?,?,?,?,?,?)`,
          uid('D-'),
          projectId,
          id,
          saved.relPath,
          saved.name,
          saved.section,
          stamp,
        )
        names.push(saved.name)
      }
      run(
        `INSERT INTO requirements (id, project_id, title, status, origin_type, source_json, description, created_at, updated_at, stall_since)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        id,
        projectId,
        clean,
        '需求调研中',
        originType,
        JSON.stringify({ text: mergedText, excerpt: mergedText.slice(0, 200) }),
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
        payload: { originType, hasSource: Boolean(mergedText), attachments: names },
        actorId,
      })
    })
    return getRequirement(id)
  } catch (error) {
    for (const file of written) {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // best-effort cleanup only
      }
    }
    throw error
  }
}
