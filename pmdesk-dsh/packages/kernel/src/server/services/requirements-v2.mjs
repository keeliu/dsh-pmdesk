/**
 * Requirement model v2: epic/story levels, submitter identity, the four role
 * owners, function points and the function ↔ document links.
 */
import { get, all, run, now, uid, nextCounter, logEvent, tx } from '../db.mjs'
import { requirementView, recordAudit, requireAction, assertFresh } from '../core.mjs'
import { audit } from '../db.mjs'
import { createRequirement } from '../repo.mjs'
import { rememberPerson } from './stakeholders.mjs'
import { normalizeRequester, submitProjection } from './requester.mjs'

export const LEVELS = ['epic', 'story']
export const ROLE_KEYS = ['pm', 'tech', 'test', 'implement']
export const ROLE_LABELS = { pm: '产品负责人', tech: '技术负责人', test: '测试负责人', implement: '实施负责人' }

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function clean(value, max = 400) {
  return String(value ?? '').trim().slice(0, max)
}

export function requirementLevel(req) {
  return req?.level === 'epic' ? 'epic' : 'story'
}

export function setLevel(req, level) {
  if (!LEVELS.includes(level)) fail(400, '需求层次只能是 epic 或 story', 'LEVEL_INVALID', { allowed: LEVELS })
  if (level === 'epic' && req.parent_requirement_id) fail(409, '已是其他史诗的子需求，不能再改为史诗', 'LEVEL_PARENT_CONFLICT')
  run('UPDATE requirements SET level = ?, updated_at = ? WHERE id = ?', level, now(), req.id)
  return get('SELECT * FROM requirements WHERE id = ?', req.id)
}

export function saveEpicFields(req, epic = {}) {
  if (requirementLevel(req) !== 'epic') fail(409, '只有史诗可以填写史诗信息', 'NOT_AN_EPIC')
  const next = {
    business_flow: clean(epic.businessFlow || epic.business_flow, 4000),
    architecture_notes: clean(epic.architectureNotes || epic.architecture_notes, 4000),
    diagram_ids: Array.isArray(epic.diagramIds) ? epic.diagramIds.slice(0, 50) : [],
    relations: Array.isArray(epic.relations) ? epic.relations.slice(0, 100) : [],
    delivery_note: clean(epic.deliveryNote || epic.delivery_note, 1000),
  }
  run('UPDATE requirements SET epic_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), req.id)
  return next
}

/** Epic cannot produce analysis versions, prototypes or specs. */
export function assertArtifactCapable(req) {
  if (requirementLevel(req) === 'epic') {
    fail(409, '史诗不产生分析、原型与说明书，请对其下的普通需求操作', 'EPIC_HAS_NO_ARTIFACTS')
  }
}

export function saveSubmitInfo(req, input = {}, actor) {
  assertFresh(req, input.baseUpdatedAt)
  const projectId = req.project_id
  const person = {
    name: clean(input.name || input.submitterName, 40),
    position: clean(input.position || input.submitterPosition, 60),
    enterprise: clean(input.enterprise || input.submitEnterprise, 120),
    department: clean(input.department || input.submitDepartment, 120),
  }
  const stakeholderId = person.name
    ? rememberPerson(projectId, { ...person, affiliation: 'business', company: person.enterprise }, 'requirement_submitter')
    : null
  const timestamp = now()
  // Keep the single truth in sync: only the fields this request actually set
  // override requester_json; level / contact / external survive untouched.
  const existing = (() => {
    try { return JSON.parse(req.requester_json || '{}') || {} } catch { return {} }
  })()
  const provided = {}
  for (const key of ['name', 'position', 'enterprise', 'department']) {
    if (person[key]) provided[key] = person[key]
  }
  const project = get('SELECT * FROM projects WHERE id = ?', projectId) || {}
  const requester = normalizeRequester(provided, project, existing)
  const submit = submitProjection(requester)
  run(
    `UPDATE requirements SET submit_enterprise = ?, submit_department = ?, submitter_name = ?,
      submitter_position = ?, submitted_at = ?, submitter_stakeholder_id = ?, requester_json = ?, updated_at = ? WHERE id = ?`,
    submit.enterprise, submit.department, submit.name, submit.position,
    timestamp, stakeholderId, JSON.stringify(requester), timestamp, req.id,
  )
  logEvent({
    projectId, requirementId: req.id, type: 'requirement-submit-info',
    message: `记录提交方：${person.name || '未署名'}`, payload: person, actorId: actor?.id || null,
  })
  return { ...person, stakeholderId, submittedAt: timestamp }
}

export function saveRoles(req, roles = {}, actor) {
  assertFresh(req, roles.baseUpdatedAt)
  const next = {}
  for (const key of ROLE_KEYS) {
    const value = roles[key]
    if (value === undefined) continue
    const user = value ? get('SELECT id, name FROM users WHERE id = ?', value) : null
    if (value && !user) fail(400, `${ROLE_LABELS[key]}必须是项目成员`, 'ROLE_NOT_MEMBER', { field: key })
    next[key] = value || null
  }
  run('UPDATE requirements SET roles_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), req.id)
  if (actor) recordAudit({ projectId: req.project_id, user: actor }, 'requirement.roles', 'requirement', req.id, null, next)
  return next
}

/** Field-level edit from the detail page: name and description only. */
export function patchRequirement(req, patch = {}, actor) {
  requireAction(actor && actor.role, 'requirement.clarify')
  assertFresh(req, patch.baseUpdatedAt)
  const next = {}
  if (patch.title !== undefined) {
    const title = clean(patch.title, 200)
    if (!title) fail(400, '需求名称不能为空', 'REQUIREMENT_TITLE_REQUIRED', { field: 'title' })
    next.title = title
  }
  if (patch.description !== undefined) next.description = clean(patch.description, 8000)
  if (!Object.keys(next).length) fail(400, '没有可更新的字段', 'REQUIREMENT_PATCH_EMPTY')
  const at = now()
  if (next.title !== undefined && next.description !== undefined) {
    run('UPDATE requirements SET title = ?, description = ?, updated_at = ? WHERE id = ?', next.title, next.description, at, req.id)
  } else if (next.title !== undefined) {
    run('UPDATE requirements SET title = ?, updated_at = ? WHERE id = ?', next.title, at, req.id)
  } else {
    run('UPDATE requirements SET description = ?, updated_at = ? WHERE id = ?', next.description, at, req.id)
  }
  logEvent({
    projectId: req.project_id, requirementId: req.id, type: 'requirement-patch',
    message: '更新需求基本信息', payload: { fields: Object.keys(next) }, actorId: actor?.id || null,
  })
  if (actor) {
    recordAudit({ projectId: req.project_id, user: actor }, 'requirement.edit', 'requirement', req.id,
      { title: req.title, description: req.description || '' },
      { title: next.title ?? req.title, description: next.description ?? (req.description || '') })
  }
  return get('SELECT * FROM requirements WHERE id = ?', req.id)
}

export function decomposeEpic(req, items = [], actor) {
  if (requirementLevel(req) !== 'epic') fail(409, '只有史诗可以拆解', 'NOT_AN_EPIC')
  const list = (Array.isArray(items) ? items : []).map((item) => clean(item.title || item, 200)).filter(Boolean)
  if (!list.length) fail(400, '拆解至少需要一条子需求', 'DECOMPOSE_EMPTY')
  const epicJson = JSON.parse(req.epic_json || '{}')
  const roles = JSON.parse(req.roles_json || '{}')
  const created = []
  tx(() => {
    for (const title of list) {
      const child = createRequirement({
        projectId: req.project_id, title, originType: '史诗拆解', actorId: actor?.id || null,
        description: `来自史诗 ${req.code || req.title}`,
      })
      run(
        `UPDATE requirements SET parent_requirement_id = ?, level = 'story',
          submit_enterprise = ?, submit_department = ?, submitter_name = ?, submitter_position = ?,
          submitter_stakeholder_id = ?, roles_json = ?, updated_at = ? WHERE id = ?`,
        req.id, req.submit_enterprise || null, req.submit_department || null, req.submitter_name || null,
        req.submitter_position || null, req.submitter_stakeholder_id || null, JSON.stringify(roles), now(), child.id,
      )
      created.push(child.id)
    }
    run('UPDATE requirements SET decomposed_at = ?, epic_json = ?, updated_at = ? WHERE id = ?',
      now(), JSON.stringify({ ...epicJson, decomposed: (epicJson.decomposed || 0) + created.length }), now(), req.id)
    logEvent({
      projectId: req.project_id, requirementId: req.id, type: 'epic-decompose',
      message: `史诗拆解出 ${created.length} 条需求`, payload: { created }, actorId: actor?.id || null,
    })
  })
  return created
}

// --- function points --------------------------------------------------------

export function listFunctions(requirementId) {
  const row = get('SELECT analysis_fields_json, project_id FROM requirements WHERE id = ?', requirementId)
  if (!row) fail(404, '需求不存在', 'REQUIREMENT_NOT_FOUND')
  const fields = JSON.parse(row.analysis_fields_json || '{}')
  return Array.isArray(fields.functions) ? fields.functions : []
}

export function addFunction(req, input = {}, actor) {
  assertArtifactCapable(req)
  const name = clean(input.name, 80)
  if (!name) fail(400, '功能点名称不能为空', 'FUNCTION_NAME_REQUIRED')
  if (name === req.title) fail(400, '功能点名称不能与需求标题相同', 'FUNCTION_NAME_INVALID')
  if (name.replace(/\s/g, '').length < 2) fail(400, '功能点名称至少 2 个字符', 'FUNCTION_NAME_INVALID')
  const project = get('SELECT code FROM projects WHERE id = ?', req.project_id)
  const seq = nextCounter(`fun:${req.project_id}`)
  const id = `FUN-${project?.code || 'PRJ'}-${String(seq).padStart(4, '0')}`
  const fields = JSON.parse(req.analysis_fields_json || '{}')
  const functions = Array.isArray(fields.functions) ? fields.functions : []
  const next = [...functions, {
    id, name,
    appId: clean(input.appId, 40) || null,
    moduleId: clean(input.moduleId, 40) || null,
    ui: clean(input.ui, 200),
    acceptance: clean(input.acceptance, 400),
  }]
  run('UPDATE requirements SET analysis_fields_json = ?, updated_at = ? WHERE id = ?',
    JSON.stringify({ ...fields, functions: next }), now(), req.id)
  if (actor) recordAudit({ projectId: req.project_id, user: actor }, 'requirement.function.add', 'requirement', req.id, null, { id, name })
  const added = next[next.length - 1]
  return { ...added, code: id }
}

export function linkFunctionDoc(req, input = {}) {
  const functionId = clean(input.functionId, 40)
  if (!functionId) fail(400, '必须指定功能点', 'FUNCTION_ID_REQUIRED')
  if (!listFunctions(req.id).some((fn) => fn.id === functionId)) {
    fail(404, `功能点不存在：${functionId}`, 'FUNCTION_NOT_FOUND')
  }
  const docKind = clean(input.docKind, 20)
  if (!['flowchart', 'prototype', 'spec'].includes(docKind)) {
    fail(400, '文档类型只能是 flowchart/prototype/spec', 'DOC_KIND_INVALID')
  }
  const id = uid('FD-')
  run(
    `INSERT INTO function_docs (id, requirement_id, function_id, doc_kind, doc_id, anchor, stale, missing_at, created_at)
     VALUES (?,?,?,?,?,?,0,NULL,?)`,
    id, req.id, functionId, docKind, clean(input.docId, 60), clean(input.anchor, 120), now(),
  )
  return { id, functionId, docKind, docId: clean(input.docId, 60), anchor: clean(input.anchor, 120) }
}

export function listFunctionDocs(requirementId) {
  return all('SELECT * FROM function_docs WHERE requirement_id = ? ORDER BY created_at ASC', requirementId).map((row) => ({
    id: row.id, functionId: row.function_id, docKind: row.doc_kind, docId: row.doc_id,
    anchor: row.anchor, stale: row.stale === 1, missingAt: row.missing_at,
  }))
}

export function markDocMissing(requirementId, docKind, docId) {
  const timestamp = now()
  run('UPDATE function_docs SET missing_at = ? WHERE requirement_id = ? AND doc_kind = ? AND doc_id = ? AND missing_at IS NULL',
    timestamp, requirementId, docKind, docId)
  run('UPDATE function_docs SET stale = 1 WHERE requirement_id = ? AND doc_kind = ?', requirementId, docKind)
}

export function requirementV2View(req) {
  const view = requirementView(req)
  return {
    ...view,
    level: requirementLevel(req),
    parentRequirementId: req.parent_requirement_id || null,
    epic: JSON.parse(req.epic_json || 'null'),
    submit: {
      enterprise: req.submit_enterprise || '',
      department: req.submit_department || '',
      name: req.submitter_name || '',
      position: req.submitter_position || '',
      submittedAt: req.submitted_at || null,
      stakeholderId: req.submitter_stakeholder_id || null,
    },
    roles: JSON.parse(req.roles_json || '{}'),
    analysisFields: JSON.parse(req.analysis_fields_json || 'null'),
    functions: listFunctions(req.id),
  }
}

export { audit }
