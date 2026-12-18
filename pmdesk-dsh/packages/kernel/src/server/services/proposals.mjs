/**
 * Proposal lifecycle: the single write path for model-produced changes.
 *
 * A proposal row is created by a tool or by the workbench page, stays `pending`
 * until a human confirms it, and only then runs a registered handler. Handlers
 * are deterministic: they may reject, but they never call a model.
 */
import { now, parseJson, logEvent, run, get, all, uid } from '../db.mjs'
import { recordAudit, requireAction } from '../core.mjs'
import {
  CLARIFY_LABELS,
  PROPOSAL_BASE_TABLES,
  getProject,
  getProposal,
  getRequirement,
  gapsOf,
  latestVersionOf,
  listPendingProposals,
  markProposal,
  proposalView,
  scopeOf,
} from '../repo.mjs'
import { normalizeRequester, requesterIssues, submitProjection } from './requester.mjs'
import { confirmRequirement } from './confirm-core.mjs'
import { transitionRequirement } from './status.mjs'
import { syncRequirementOutputs } from './outputs.mjs'
import { warmThumbnail } from './thumbnails.mjs'
import { createWikiJob, publishWikiPage, archiveWikiPage, getWikiPage, saveWikiDraft } from './knowledge-base.mjs'

export { ACTION_NAMES } from './actions-list.mjs'
import { ACTION_NAMES } from './actions-list.mjs'

const handlers = new Map()

export class ProposalError extends Error {
  constructor(message, { statusCode = 400, code = 'PROPOSAL_INVALID', details = null } = {}) {
    super(message)
    this.name = 'ProposalError'
    this.statusCode = statusCode
    this.code = code
    this.details = details
  }
}

export function registerAction(name, handler) {
  if (!ACTION_NAMES.includes(name)) throw new Error(`未知动作：${name}`)
  if (typeof handler !== 'function') throw new Error('handler 必须是函数')
  handlers.set(name, handler)
  return () => handlers.delete(name)
}

export function registeredActions() {
  return ACTION_NAMES.filter(name => handlers.has(name))
}

/** Actions that are in the closed list but have no handler yet. */
export function pendingActions() {
  return ACTION_NAMES.filter(name => !handlers.has(name))
}

// --- clarification ----------------------------------------------------------

// Models quote the field labels they see in the UI, so accept both the stored
// keys and the Chinese labels before rejecting a proposal. Unknown keys are
// reported back instead of failing the whole payload.
const CLARIFY_ALIASES = {
  roles: 'roles', role: 'roles', 角色: 'roles', 角色与岗位: 'roles', 岗位: 'roles',
  goal: 'goal', 目标: 'goal', 目标与价值: 'goal', 业务目标: 'goal',
  scope: 'scope', 范围: 'scope', 场景: 'scope',
  boundary: 'boundary', 边界: 'boundary', 不做什么: 'boundary',
  acceptance: 'acceptance', 验收: 'acceptance', 验收口径: 'acceptance', 验收标准: 'acceptance',
  requester: 'requester', 提出方: 'requester', 提出人: 'requester', 提出方信息: 'requester',
  involvedApps: 'involvedApps', involved_apps: 'involvedApps', 涉及应用: 'involvedApps',
  关联应用: 'involvedApps', 涉及系统: 'involvedApps',
}

function unwrapValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if ('value' in value) return value.value
    if ('answer' in value) return value.answer
  }
  return value
}

/** Normalize any reasonable clarification shape into { field: value }. */
export function normalizeClarifyValues(payload) {
  const source = payload && typeof payload === 'object' ? payload : {}
  const bag = source.values || source.answers || (source.answers && source.answers.values) || source.fields || source
  const values = {}
  const ignored = []
  const push = (key, raw) => {
    const field = CLARIFY_ALIASES[key] || (key in CLARIFY_LABELS ? key : null)
    if (!field) {
      ignored.push(key)
      return
    }
    const value = unwrapValue(raw)
    if (value === undefined || value === null || value === '') return
    if (field === 'requester' && typeof value === 'string') {
      const parts = value.split(/[\/、,，]/).map(part => part.trim()).filter(Boolean)
      values.requester = {
        enterprise: parts[0] || '',
        department: parts[1] || '',
        name: parts[2] || '',
        level: parts[3] || '',
      }
      return
    }
    values[field] = value
  }
  if (bag && typeof bag === 'object' && !Array.isArray(bag)) {
    for (const [key, value] of Object.entries(bag)) {
      if (key === 'summary' || key === 'note' || key === 'rationale') continue
      push(key, value)
    }
  }
  // Flat requester fields: { enterprise, department, name, level }
  const flat = ['enterprise', 'department', 'name', 'level']
  if (!values.requester && flat.every(key => typeof source[key] === 'string')) {
    values.requester = { enterprise: source.enterprise, department: source.department, name: source.name, level: source.level }
  }
  return { values, ignored }
}

registerAction('update_clarification', ({ payload, req, project, user }) => {
  if (req.status !== '需求调研中') {
    throw new ProposalError('需求已确认，澄清信息已冻结；如需调整请通过分析补充或发起变更')
  }
  const { values, ignored } = normalizeClarifyValues(payload)
  const entries = Object.entries(values)
  if (!entries.length) {
    throw new ProposalError('提案缺少澄清内容：未识别到任何澄清字段', { details: { ignored } })
  }
  for (const [field, value] of entries) {
    if (!(field in CLARIFY_LABELS)) throw new ProposalError('未知澄清字段')
    if (value === undefined || value === null || value === '') {
      throw new ProposalError(`澄清字段「${CLARIFY_LABELS[field]}」内容为空`)
    }
  }

  const clar = parseJson(req.clarification_json, { answers: {}, history: [] }) || { answers: {}, history: [] }
  clar.answers = clar.answers || {}
  clar.history = clar.history || []
  let apps = parseJson(req.involved_apps_json, []) || []
  let requester = parseJson(req.requester_json, null) || normalizeRequester({}, project, {})
  const scope = scopeOf(project)

  const applyField = (field, value) => {
    if (field === 'involvedApps') {
      const names = Array.isArray(value) ? value : String(value).split(/[、,，\s]+/).filter(Boolean)
      apps = names.map(name => {
        const hit = scope.all.find(candidate => candidate === name || name.includes(candidate))
        return { name: hit || name, kind: hit ? 'internal' : 'external', confidence: hit ? 0.9 : 0.5, reason: '会话确认' }
      })
      clar.history.push({ field, answer: apps.map(app => app.name).join('、'), at: now(), by: user.name, source: 'ai' })
      return
    }
    if (field === 'requester') {
      requester = normalizeRequester(typeof value === 'object' ? value : {}, project, requester)
      requester.source = 'ai'
      clar.history.push({
        field,
        answer: `${requester.enterprise || '—'} / ${requester.department || '—'} / ${requester.name || '—'}`,
        at: now(),
        by: user.name,
        source: 'ai',
      })
      return
    }
    clar.answers[field] = { value, at: now(), by: user.name, source: 'ai' }
    clar.history.push({ field, answer: value, at: now(), by: user.name, source: 'ai' })
  }

  for (const [field, value] of entries) applyField(field, value)

  const merged = {
    ...req,
    clarification_json: JSON.stringify(clar),
    involved_apps_json: JSON.stringify(apps),
    requester_json: JSON.stringify(requester),
  }
  clar.completed = gapsOf(merged, project).length === 0

  const submit = submitProjection(requester)
  run(
    `UPDATE requirements SET clarification_json = ?, involved_apps_json = ?, requester_json = ?,
       submit_enterprise = COALESCE(NULLIF(?, ''), submit_enterprise),
       submit_department = COALESCE(NULLIF(?, ''), submit_department),
       submitter_name = COALESCE(NULLIF(?, ''), submitter_name),
       submitter_position = COALESCE(NULLIF(?, ''), submitter_position),
       updated_at = ?, stall_since = ? WHERE id = ?`,
    JSON.stringify(clar), JSON.stringify(apps), JSON.stringify(requester),
    submit.enterprise, submit.department, submit.name, submit.position,
    now(), now(), req.id,
  )
  return { gaps: gapsOf(merged, project), requesterIssues: requesterIssues(requester, project) }
})

// --- confirmation -----------------------------------------------------------

const CLARIFY_VALUE_FIELDS = ['roles', 'goal', 'scope', 'boundary', 'acceptance']

const sameText = (a, b) => String(a == null ? '' : a).trim() === String(b == null ? '' : b).trim()

/**
 * Which of the proposed clarification values would actually change what is already stored.
 * An empty list means the proposal is a no-op duplicate and must not block confirmation.
 */
export function clarifyFieldsWithChanges(values, req) {
  const clar = parseJson(req.clarification_json, null) || {}
  const answers = clar.answers || {}
  const storedRequester = parseJson(req.requester_json, null) || {}
  const storedApps = parseJson(req.involved_apps_json, []) || []
  const changed = []
  for (const field of CLARIFY_VALUE_FIELDS) {
    if (values[field] === undefined) continue
    const stored = answers[field] && answers[field].value
    if (!sameText(values[field], stored)) changed.push(field)
  }
  if (values.requester !== undefined) {
    const proposed = values.requester || {}
    const keys = ['enterprise', 'department', 'name', 'level', 'position', 'contact', 'external']
    if (keys.some((key) => proposed[key] !== undefined && !sameText(proposed[key], storedRequester[key]))) {
      changed.push('requester')
    }
  }
  if (values.involvedApps !== undefined) {
    const names = Array.isArray(values.involvedApps)
      ? values.involvedApps
      : String(values.involvedApps).split(/[、,，\s]+/).filter(Boolean)
    const storedNames = (storedApps || []).map((app) => app.name)
    if (names.map((name) => String(name).trim()).join('|') !== storedNames.join('|')) changed.push('involvedApps')
  }
  return changed
}

registerAction('confirm_requirement', ({ payload, req, project, user, role }) => {
  requireAction(role, 'requirement.confirm')
  if (req.status !== '需求调研中') throw new ProposalError('仅需求调研中的需求可确认')
  const openClarify = listPendingProposals(req.id).filter(item => item.action === 'update_clarification')
  const blocking = []
  for (const item of openClarify) {
    const fields = clarifyFieldsWithChanges(normalizeClarifyValues(item.payload || {}).values, req)
    if (fields.length) blocking.push({ id: item.id, fields })
  }
  if (blocking.length) {
    const labels = [...new Set(blocking.flatMap((item) => item.fields))].map(field => CLARIFY_LABELS[field] || field)
    throw new ProposalError(`还有 ${blocking.length} 份澄清修改没确认：${labels.join('、')}；请在会话里回复「确认」再入池`, {
      details: { pending: blocking, fields: [...new Set(blocking.flatMap((item) => item.fields))] },
    })
  }
  // Pending proposals that carry nothing new are stale duplicates: retire them instead of blocking.
  for (const item of openClarify) {
    markProposal(item.id, { status: 'superseded', decidedBy: user ? user.id : null, diff: { note: '与已写入内容一致，已自动作废' } })
    logEvent({ projectId: project.id, requirementId: req.id, type: 'proposal-superseded', message: '作废重复的澄清提案', actorId: user ? user.id : null, payload: { proposalId: item.id } })
  }
  const gaps = gapsOf(req, project)
  if (gaps.length) {
    throw new ProposalError(`确认清单不完整：${gaps.map(field => CLARIFY_LABELS[field]).join('、')}`, { details: { gaps } })
  }
  const apps = parseJson(req.involved_apps_json, []) || []
  const scope = scopeOf(project)
  const outside = apps.filter(app => app.kind !== 'external' && !scope.all.includes(app.name))
  if (outside.length) throw new ProposalError(`涉及应用超出项目范围：${outside.map(app => app.name).join('、')}`)
  const clar = parseJson(req.clarification_json, {}) || {}
  const requester = parseJson(req.requester_json, null) || normalizeRequester({}, project, {})
  const issues = requesterIssues(requester, project)
  if (issues.length) throw new ProposalError(issues.map(issue => issue.message).join('；'), { details: { issues } })

  const result = confirmRequirement({
    req: { ...req, requester_json: JSON.stringify(requester) },
    project,
    user,
    body: payload,
    requester,
    apps,
    clar,
    scopeAll: scope.all,
  })
  recordAudit({ user, projectId: project.id }, 'requirement.confirm', 'requirement', req.id,
    { status: '需求调研中' }, { status: '待需求分析', code: result.code, grade: result.priority.grade })
  return { code: result.code, priority: result.priority.gradeLabel, milestones: result.milestones }
})

// --- status -----------------------------------------------------------------

registerAction('advance_status', ({ payload, req, user, role }) => {
  requireAction(role, 'status.advance')
  const result = transitionRequirement({
    req,
    to: payload.to,
    note: payload.note || '',
    effectiveAt: payload.effectiveAt,
    actorId: user.id,
  })
  if (!result.ok) throw new ProposalError(result.reason, { details: result.issues })
  return { status: result.to, milestones: result.milestones }
})

// --- relations --------------------------------------------------------------

function dependsOn(projectId, from, to) {
  const rows = all('SELECT from_req, to_req FROM dependencies WHERE project_id = ?', projectId)
  const graph = new Map()
  for (const row of rows) {
    if (!graph.has(row.from_req)) graph.set(row.from_req, [])
    graph.get(row.from_req).push(row.to_req)
  }
  const seen = new Set()
  const stack = [to]
  while (stack.length) {
    const current = stack.pop()
    if (current === from) return true
    if (seen.has(current)) continue
    seen.add(current)
    for (const next of graph.get(current) || []) stack.push(next)
  }
  return false
}

registerAction('link_related', ({ payload, req, project }) => {
  const refs = Array.isArray(payload.ids) ? payload.ids : payload.relatedIds
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new ProposalError('关联需求需指定至少一个目标需求', { code: 'LINK_EMPTY' })
  }
  const linked = []
  for (const ref of refs) {
    const target = get('SELECT * FROM requirements WHERE project_id = ? AND (id = ? OR code = ?)',
      project.id, String(ref), String(ref))
    if (!target) throw new ProposalError(`未找到关联需求：${ref}`, { code: 'LINK_NOT_FOUND' })
    if (target.id === req.id) throw new ProposalError('需求不能关联自身', { code: 'LINK_SELF' })
    const exists = get('SELECT id FROM dependencies WHERE project_id = ? AND from_req = ? AND to_req = ?',
      project.id, req.id, target.id)
    if (exists) {
      linked.push({ id: target.id, code: target.code || '', created: false })
      continue
    }
    if (dependsOn(project.id, req.id, target.id)) {
      throw new ProposalError(`关联会形成依赖环：${req.code || req.id} → ${target.code || target.id}`, { code: 'LINK_CYCLE' })
    }
    run('INSERT INTO dependencies (id, project_id, from_req, to_req, created_at) VALUES (?,?,?,?,?)',
      uid('DEP-'), project.id, req.id, target.id, now())
    linked.push({ id: target.id, code: target.code || '', created: true })
  }
  return { linked }
})

// --- wiki -------------------------------------------------------------------

/** Wiki proposals are project-scoped: they always carry payload.projectId. */
function wikiProject(payload) {
  const projectId = String(payload && payload.projectId || '').trim()
  if (!projectId) throw new ProposalError('需要项目范围（payload.projectId）', { code: 'KB_PROJECT_REQUIRED' })
  const project = getProject(projectId)
  if (!project) throw new ProposalError('项目不存在', { statusCode: 404, code: 'KB_PROJECT_NOT_FOUND' })
  return project
}

registerAction('request_wiki_compile', ({ payload, project, user, role }) => {
  requireAction(role, 'project.edit')
  const target = project || wikiProject(payload)
  const job = createWikiJob(target.id, {
    trigger: 'manual',
    sourceIds: Array.isArray(payload.sourceIds) ? payload.sourceIds : [],
    pageIds: Array.isArray(payload.pageIds) ? payload.pageIds : [],
    applicationId: payload.applicationId || null,
  }, user)
  return { job }
})

registerAction('save_wiki_drafts', ({ payload, project, user, role }) => {
  requireAction(role, 'project.edit')
  const target = project || wikiProject(payload)
  const pages = Array.isArray(payload.pages) ? payload.pages : []
  if (!pages.length) throw new ProposalError('没有页面草稿', { code: 'KB_DRAFT_EMPTY' })
  const jobId = payload.jobId ? String(payload.jobId) : null
  return { pages: saveWikiDraft(target.id, { jobId, pages }, user).pages }
})

registerAction('publish_wiki_pages', ({ payload, project, user, role }) => {
  requireAction(role, 'project.edit')
  const target = project || wikiProject(payload)
  const pageIds = Array.isArray(payload.pageIds) ? payload.pageIds.map(String).filter(Boolean).slice(0, 50) : []
  if (!pageIds.length) throw new ProposalError('至少指定一个页面', { code: 'KB_PUBLISH_EMPTY' })
  const pages = pageIds.map((pageId) => getWikiPage(target.id, publishWikiPage(target.id, pageId, user).id))
  return { pages }
})

registerAction('archive_wiki_page', ({ payload, project, user, role }) => {
  requireAction(role, 'project.edit')
  const target = project || wikiProject(payload)
  const pageId = String(payload.pageId || '').trim()
  if (!pageId) throw new ProposalError('缺少页面 id', { code: 'KB_ARCHIVE_EMPTY' })
  return { page: archiveWikiPage(target.id, pageId, user) }
})

// --- lifecycle --------------------------------------------------------------

export function applyProposal({ proposalId, user, role }) {
  const row = getProposal(proposalId)
  if (!row) throw new ProposalError('提案不存在', { statusCode: 404 })
  if (row.status !== 'pending') {
    throw new ProposalError('提案已处理，不能重复确认', { statusCode: 409, code: 'PROPOSAL_DECIDED' })
  }
  if (row.created_by && row.created_by !== user.id && role !== 'admin') {
    throw new ProposalError('只能确认自己发起的提案', { statusCode: 403, code: 'PROPOSAL_FORBIDDEN' })
  }
  const req = row.requirement_id ? getRequirement(row.requirement_id) : null
  if (row.requirement_id && !req) throw new ProposalError('需求不存在', { statusCode: 404 })
  const payload = parseJson(row.payload_json, {}) || {}
  const project = req
    ? getProject(req.project_id)
    : (payload.projectId ? getProject(payload.projectId) : null)
  if (req && !project) throw new ProposalError('项目不存在', { statusCode: 404 })
  if (project && project.status === 'archived') {
    throw new ProposalError('项目已归档，数据只读；请先恢复项目', { statusCode: 409, code: 'PROJECT_ARCHIVED' })
  }

  const handler = handlers.get(row.action)
  if (!handler) {
    throw new ProposalError(`动作「${row.action}」尚未迁移到内核`, { statusCode: 501, code: 'ACTION_NOT_MIGRATED' })
  }

  const baseTable = req ? PROPOSAL_BASE_TABLES[row.action] : null
  if (baseTable && typeof payload.baseVersion === 'number') {
    const current = latestVersionOf(req.id, baseTable)
    if (current !== payload.baseVersion) {
      throw new ProposalError(
        `草稿基于旧版本（起草时 V${payload.baseVersion}，当前 V${current}），请载入最新内容后重新产出`,
        { statusCode: 409, code: 'DRAFT_BASELINE_CONFLICT', details: { baseVersion: payload.baseVersion, currentVersion: current } },
      )
    }
  }

  let result
  try {
    result = handler({ payload, req, project, user, role, proposal: proposalView(row) })
  } catch (error) {
    if (error instanceof ProposalError) {
      markProposal(proposalId, { status: 'failed', decidedBy: user.id, diff: { error: error.message, code: error.code } })
    }
    throw error
  }

  const decided = markProposal(proposalId, { status: 'applied', decidedBy: user.id, appliedAt: now(), diff: { result } })
  // Artifacts must exist on disk to be previewable from the DSH Sidebar: writing them
  // here keeps every write path (page, tool, agent) producing the same files.
  if (req) {
    try {
      syncRequirementOutputs(req.id)
    } catch (error) {
      // A preview file failing must never fail the confirmed write.
      logEvent({
        projectId: project ? project.id : null,
        requirementId: req.id,
        type: 'output-sync-failed',
        message: `产物落盘失败：${error && error.message ? error.message : error}`,
      })
    }
    if (row.action === 'generate_flowchart' || row.action === 'generate_prototype') {
      const kind = row.action === 'generate_flowchart' ? 'flowchart' : 'prototype'
      const table = kind === 'flowchart' ? 'flowcharts' : 'prototypes'
      const latestRow = get(`SELECT id FROM ${table} WHERE requirement_id = ? ORDER BY created_at DESC LIMIT 1`, req.id)
      if (latestRow) warmThumbnail(req, { kind, artifactId: latestRow.id, page: 0 })
    }
  }
  logEvent({
    projectId: project ? project.id : null,
    requirementId: req ? req.id : null,
    type: 'proposal-apply',
    message: `确认提案：${row.action}`,
    payload: { action: row.action, proposalId, result },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project ? project.id : null }, 'proposal.apply', 'proposal', proposalId,
    { status: 'pending' }, { status: 'applied', action: row.action, sessionId: row.session_id || null, callId: row.call_id || null })
  return { proposal: proposalView(decided), result }
}

export function discardProposal({ proposalId, user, role }) {
  const row = getProposal(proposalId)
  if (!row) throw new ProposalError('提案不存在', { statusCode: 404 })
  if (row.status !== 'pending') {
    throw new ProposalError('提案已处理，不能重复放弃', { statusCode: 409, code: 'PROPOSAL_DECIDED' })
  }
  if (row.created_by && row.created_by !== user.id && role !== 'admin') {
    throw new ProposalError('只能放弃自己发起的提案', { statusCode: 403, code: 'PROPOSAL_FORBIDDEN' })
  }
  const req = row.requirement_id ? getRequirement(row.requirement_id) : null
  const decided = markProposal(proposalId, { status: 'discarded', decidedBy: user.id })
  if (req) {
    logEvent({
      projectId: req.project_id,
      requirementId: req.id,
      type: 'proposal-discard',
      message: `放弃提案：${row.action}`,
      payload: { action: row.action, proposalId },
      actorId: user.id,
    })
  } else {
    const payload = parseJson(row.payload_json, {}) || {}
    logEvent({
      projectId: payload.projectId || null,
      requirementId: null,
      type: 'proposal-discard',
      message: `放弃提案：${row.action}`,
      payload: { action: row.action, proposalId },
      actorId: user.id,
    })
  }
  return { proposal: proposalView(decided) }
}
