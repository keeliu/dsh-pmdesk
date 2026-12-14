/**
 * Project domain: creation wizard, code allocation, profile basics, archive.
 *
 * A project is the workspace boundary: requirements, iterations, deliverables,
 * skills and the requirement sessions all hang off it. Project codes stay
 * short and stable (`PRJ-001`) because requirement numbers embed them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { all, get, run, now, uid, nextCounter, logEvent, audit } from '../db.mjs'
import { projectView, requireAction } from '../core.mjs'
import { ensureProjectSkills } from './skills.mjs'
import { projectWorkspace } from './outputs.mjs'

export const PROJECT_KINDS = [
  { value: 'master_platform', label: '主平台' },
  { value: 'subproject', label: '子项目' },
]

export const WORKSPACE_DIRS = ['requirements', '项目画像', '产品基线', '设计规范', '应用管理', '功能清单', '操作手册', '需求规格说明书']

export const PROJECT_TYPES = [
  { value: 'product', label: '产品项目' },
  { value: 'platform', label: '平台项目' },
  { value: 'internal', label: '内部工具' },
  { value: 'other', label: '其他' },
]

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

function clean(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max)
}

function nextProjectCode() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const code = `PRJ-${String(nextCounter('project-code')).padStart(3, '0')}`
    if (!get('SELECT id FROM projects WHERE code = ?', code)) return code
  }
  throw fail(500, '项目编号分配失败', 'PROJECT_CODE_EXHAUSTED')
}

export function createProject(payload = {}, actor) {
  requireAction(actor?.role, 'project.create')
  const name = clean(payload.name, 60)
  if (!name) throw fail(400, '项目名称不能为空', 'PROJECT_NAME_REQUIRED')
  if (get('SELECT id FROM projects WHERE name = ?', name)) {
    throw fail(409, '项目名称已存在', 'PROJECT_NAME_DUPLICATE')
  }
  const requestedCode = payload.code ? clean(payload.code, 20).toUpperCase() : ''
  let code = requestedCode || nextProjectCode()
  if (!/^[A-Z][A-Z0-9-]{1,15}$/.test(code)) {
    throw fail(400, '项目编号只能包含大写字母、数字和连字符，且以字母开头', 'PROJECT_CODE_INVALID')
  }
  if (get('SELECT id FROM projects WHERE code = ?', code)) {
    throw fail(409, '项目编号已存在', 'PROJECT_CODE_DUPLICATE')
  }
  const id = uid('P-')
  const timestamp = now()
  const kind = clean(payload.kind, 20) || 'master_platform'
  if (!PROJECT_KINDS.some((item) => item.value === kind)) {
    throw fail(400, '项目层次只能是主平台或子项目', 'PROJECT_KIND_INVALID')
  }
  const parentProjectId = clean(payload.parentProjectId, 40) || null
  if (kind === 'subproject') {
    const parent = parentProjectId ? get('SELECT id, kind FROM projects WHERE id = ?', parentProjectId) : null
    if (!parent || parent.kind === 'subproject') {
      throw fail(400, '子项目必须指定一个主平台作为上级', 'PROJECT_PARENT_INVALID')
    }
  } else if (parentProjectId) {
    throw fail(400, '主平台项目不能指定上级项目', 'PROJECT_PARENT_INVALID')
  }
  const requestedWorkspace = clean(payload.workspacePath, 400)
  let workspacePath = projectWorkspace(id)
  if (requestedWorkspace) {
    if (!path.isAbsolute(requestedWorkspace)) {
      throw fail(400, '工作区必须是绝对路径', 'WORKSPACE_PATH_INVALID')
    }
    workspacePath = path.resolve(requestedWorkspace)
  }
  const goals = Array.isArray(payload.goals) ? payload.goals.map((item) => clean(item, 200)).filter(Boolean) : []
  run(
    `INSERT INTO projects (id, code, name, description, background, goals_json, owner_org, owner_id,
      system_scope_json, enterprise_scope_json, conventions_json, type, status, kind, parent_project_id,
      workspace_path, profile_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'active', ?,?,?,?,?,?)`,
    id, code, name,
    clean(payload.description), clean(payload.background, 4000), JSON.stringify(goals),
    clean(payload.ownerOrg, 120), actor?.id || null,
    JSON.stringify(payload.systemScope || {}), JSON.stringify(payload.enterpriseScope || {}),
    JSON.stringify(payload.conventions || {}), clean(payload.type || 'product', 20),
    kind, parentProjectId, workspacePath,
    JSON.stringify({
      schema_version: '1.0',
      revision: 1,
      project_id: id,
      kind: kind === 'subproject' ? 'subproject_container' : 'master_platform',
      basic: { name, code, description: clean(payload.description), project_type: clean(payload.type || 'product', 20) },
      organizations: [],
      stakeholders: [],
      systems: [],
      scope: { system_scope: payload.systemScope || {}, enterprise_scope: payload.enterpriseScope || {} },
      confirmation: { status: 'pending_confirmation', confirmed_by: null, confirmed_at: null },
      revision_history: [{ revision: 1, at: timestamp, by: actor?.id || null, fields: ['created'] }],
    }),
    timestamp, timestamp,
  )
  for (const dir of WORKSPACE_DIRS) {
    fs.mkdirSync(path.join(workspacePath, dir), { recursive: true })
  }
  run('INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?,?,?,?)',
    id, actor?.id || 'U-LOCAL', 'pm', timestamp)
  logEvent({
    projectId: id, requirementId: null, type: 'project-created',
    message: `项目 ${code} 已创建`, payload: { name, code }, actorId: actor?.id || null,
  })
  audit({
    projectId: id, userId: actor?.id, action: 'project.create', objectType: 'project', objectId: id,
    before: null, after: { code, name },
  })
  let skills = null
  try {
    const bindings = ensureProjectSkills(id, actor)
    skills = { bound: bindings.length }
  } catch (error) {
    skills = { bound: 0, error: error.message }
  }
  return { project: projectView(get('SELECT * FROM projects WHERE id = ?', id)), skills }
}

export function listProjects(user, { keyword = '', includeArchived = false, sort = 'recent' } = {}) {
  const where = []
  const args = []
  if (user.role !== 'admin') {
    where.push('EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = ?)')
    args.push(user.id)
  }
  if (!includeArchived) where.push("p.status = 'active'")
  if (keyword) {
    where.push('(p.name LIKE ? OR p.code LIKE ?)')
    args.push(`%${keyword}%`, `%${keyword}%`)
  }
  const order = sort === 'name' ? 'p.name ASC' : (sort === 'created' ? 'p.created_at DESC' : 'COALESCE(p.last_opened_at, p.updated_at) DESC')
  const rows = all(`SELECT p.* FROM projects p ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order}`, ...args)
  return rows.map((row) => summarizeProject(row))
}

function summarizeProject(row) {
  const project = projectView(row)
  const requirementCount = get('SELECT COUNT(*) AS c FROM requirements WHERE project_id = ?', row.id)?.c || 0
  const pendingCount = get("SELECT COUNT(*) AS c FROM requirements WHERE project_id = ? AND status = '需求调研中'", row.id)?.c || 0
  const iterationCount = get("SELECT COUNT(*) AS c FROM iterations WHERE project_id = ? AND status IN ('planning','released')", row.id)?.c || 0
  return {
    ...project,
    counts: {
      requirements: requirementCount,
      pendingClarification: pendingCount,
      iterations: iterationCount,
    },
  }
}

export function projectDetail(projectId) {
  const row = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!row) throw fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  const project = summarizeProject(row)
  const members = all('SELECT * FROM project_members WHERE project_id = ? ORDER BY created_at ASC', projectId)
    .map((member) => {
      const user = get('SELECT * FROM users WHERE id = ?', member.user_id)
      return {
        userId: member.user_id,
        role: member.role,
        name: user?.name || member.user_id,
        title: user?.title || '',
      }
    })
  const iterations = all('SELECT * FROM iterations WHERE project_id = ? ORDER BY COALESCE(start_date, created_at) DESC', projectId)
  const boundSkills = get(
    'SELECT COUNT(*) AS c FROM project_skills ps JOIN skills s ON s.id = ps.skill_id WHERE ps.project_id = ? AND ps.enabled = 1',
    projectId,
  )?.c || 0
  return {
    project,
    members,
    iterations: iterations.map((iteration) => ({
      id: iteration.id,
      code: iteration.code,
      name: iteration.name,
      status: iteration.status,
      startDate: iteration.start_date,
      endDate: iteration.end_date,
      capacityDays: iteration.capacity_days,
    })),
    skills: { bound: boundSkills },
  }
}

export function updateProjectBasics(projectId, patch = {}, actor) {
  requireAction(actor?.role, 'project.create')
  const row = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!row) throw fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  const before = { name: row.name, description: row.description, type: row.type, ownerOrg: row.owner_org }
  const name = patch.name === undefined ? row.name : clean(patch.name, 60)
  if (!name) throw fail(400, '项目名称不能为空', 'PROJECT_NAME_REQUIRED')
  if (name !== row.name && get('SELECT id FROM projects WHERE name = ? AND id <> ?', name, projectId)) {
    throw fail(409, '项目名称已存在', 'PROJECT_NAME_DUPLICATE')
  }
  run(
    `UPDATE projects SET name = ?, description = ?, type = ?, owner_org = ?, updated_at = ? WHERE id = ?`,
    name, patch.description === undefined ? row.description : clean(patch.description), clean(patch.type || row.type, 20),
    patch.ownerOrg === undefined ? row.owner_org : clean(patch.ownerOrg, 120), now(), projectId,
  )
  audit({
    projectId, userId: actor?.id, action: 'project.update', objectType: 'project', objectId: projectId,
    before, after: { name, description: patch.description, type: patch.type, ownerOrg: patch.ownerOrg },
  })
  return projectView(get('SELECT * FROM projects WHERE id = ?', projectId))
}

export function archiveProject(projectId, actor) {
  requireAction(actor?.role, 'project.archive')
  const row = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!row) throw fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  if (row.status === 'archived') throw fail(409, '项目已归档', 'PROJECT_ALREADY_ARCHIVED')
  run("UPDATE projects SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?", now(), now(), projectId)
  logEvent({ projectId, type: 'project-archived', message: '项目已归档', actorId: actor?.id || null })
  audit({ projectId, userId: actor?.id, action: 'project.archive', objectType: 'project', objectId: projectId, before: { status: row.status }, after: { status: 'archived' } })
  return projectView(get('SELECT * FROM projects WHERE id = ?', projectId))
}

export function restoreProject(projectId, actor) {
  requireAction(actor?.role, 'project.archive')
  const row = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!row) throw fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  run("UPDATE projects SET status = 'active', archived_at = NULL, updated_at = ? WHERE id = ?", now(), projectId)
  logEvent({ projectId, type: 'project-restored', message: '项目已恢复', actorId: actor?.id || null })
  audit({ projectId, userId: actor?.id, action: 'project.restore', objectType: 'project', objectId: projectId, before: { status: row.status }, after: { status: 'active' } })
  return projectView(get('SELECT * FROM projects WHERE id = ?', projectId))
}

export function touchProject(projectId) {
  run('UPDATE projects SET last_opened_at = ? WHERE id = ?', now(), projectId)
}
