/**
 * Applications inside a project: the unit that owns a product baseline and a
 * design spec. Each application gets its own directory under the project
 * workspace, so requirement analysis can resolve app-specific documents first
 * and fall back to the project-level ones.
 */
import fs from 'node:fs'
import path from 'node:path'
import { all, get, nextCounter, now, run, uid } from '../db.mjs'
import { recordAudit } from '../core.mjs'
import { workspaceOf } from './project-docs.mjs'
import { rebuildFeaturesForBaseline } from './feature-index.mjs'
import { registerKnowledgeSource } from './knowledge-base.mjs'

export const APPLICATIONS_DIR = '应用管理'
export const APPLICATION_SOURCE_KINDS = ['document', 'feature-list', 'manual', 'source-code', 'screenshot', 'link']

export const APPLICATION_TYPES = [
  { value: 'ios', label: 'iOS' },
  { value: 'android', label: '安卓' },
  { value: 'miniprogram', label: '小程序' },
  { value: 'pc-web', label: 'PC web端' },
  { value: 'pc-client', label: 'PC 客户端' },
  { value: 'sdk', label: 'SDK' },
  { value: 'h5', label: 'H5' },
  { value: 'other', label: '其它' },
]

const APPLICATION_TYPE_VALUES = new Set(APPLICATION_TYPES.map((item) => item.value))

function cleanType(value) {
  const type = clean(value, 40)
  if (!type) return ''
  if (!APPLICATION_TYPE_VALUES.has(type)) {
    fail(400, `应用类型不在允许范围：${type}`, 'APPLICATION_TYPE_INVALID', { types: [...APPLICATION_TYPE_VALUES] })
  }
  return type
}

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max)
}

function applicationView(row) {
  if (!row) return null
  const type = APPLICATION_TYPES.find((item) => item.value === row.type)
  return {
    id: row.id,
    projectId: row.project_id,
    code: row.code,
    name: row.name,
    type: row.type || '',
    typeLabel: type ? type.label : '',
    description: row.description || '',
    workspacePath: row.workspace_path,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function sourceView(row) {
  return {
    id: row.id,
    applicationId: row.application_id,
    kind: row.kind,
    location: row.location || '',
    title: row.title || '',
    license: row.license || '',
    status: row.status,
    note: row.note || '',
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at || null,
  }
}

export function applicationRoot(projectId, code) {
  return path.join(workspaceOf(projectId), APPLICATIONS_DIR, code)
}

export function listApplications(projectId, options = {}) {
  const rows = all('SELECT * FROM applications WHERE project_id = ? ORDER BY created_at ASC', projectId)
  return rows
    .filter((row) => (options.includeDisabled ? true : row.status !== 'disabled'))
    .map(applicationView)
}

export function getApplication(id) {
  const row = get('SELECT * FROM applications WHERE id = ?', id)
  if (!row) fail(404, '应用不存在', 'APPLICATION_NOT_FOUND')
  return row
}

export function applicationDetail(id) {
  const row = getApplication(id)
  const sources = all('SELECT * FROM application_sources WHERE application_id = ? ORDER BY created_at DESC', id)
  const baselines = all('SELECT * FROM application_baselines WHERE application_id = ? ORDER BY version DESC', id)
  return {
    application: applicationView(row),
    sources: sources.map(sourceView),
    baselines: baselines.map((item) => ({
      id: item.id,
      version: item.version,
      status: item.status,
      contentPath: item.content_path,
      sources: safeJson(item.sources_json, []),
      confirmedAt: item.confirmed_at || null,
      createdAt: item.created_at,
    })),
  }
}

function safeJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback
  } catch {
    return fallback
  }
}

export function createApplication(projectId, input = {}, actor) {
  const name = clean(input.name, 80)
  if (!name) fail(400, '应用名称不能为空', 'APPLICATION_NAME_REQUIRED')
  if (get('SELECT id FROM applications WHERE project_id = ? AND name = ?', projectId, name)) {
    fail(409, `应用名称已存在：${name}`, 'APPLICATION_NAME_TAKEN', { name })
  }
  const project = get('SELECT code FROM projects WHERE id = ?', projectId)
  if (!project) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  const seq = nextCounter(`app:${projectId}`)
  const code = clean(input.code, 40) || `APP-${String(seq).padStart(4, '0')}`
  if (get('SELECT id FROM applications WHERE project_id = ? AND code = ?', projectId, code)) {
    fail(409, `应用编号已存在：${code}`, 'APPLICATION_CODE_TAKEN', { code })
  }
  const root = applicationRoot(projectId, code)
  const relative = path.relative(workspaceOf(projectId), root)
  if (relative.startsWith('..') || path.isAbsolute(relative)) fail(400, '应用目录越界', 'APPLICATION_PATH_UNSAFE')
  for (const dir of ['产品基线', '设计规范', '功能清单', '操作手册', '需求规格说明书']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
  const id = uid('APPX-')
  const at = now()
  run(
    `INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, projectId, code, name, cleanType(input.type), clean(input.description, 1000), root,
    'active', actor?.id || null, at, at,
  )
  if (actor) recordAudit({ projectId, user: actor }, 'application.create', 'application', id, null, { code, name })
  return applicationDetail(id)
}

export function patchApplication(id, input = {}, actor) {
  const row = getApplication(id)
  const next = {}
  if (input.name !== undefined) {
    const name = clean(input.name, 80)
    if (!name) fail(400, '应用名称不能为空', 'APPLICATION_NAME_REQUIRED')
    const clash = get('SELECT id FROM applications WHERE project_id = ? AND name = ? AND id != ?', row.project_id, name, id)
    if (clash) fail(409, `应用名称已存在：${name}`, 'APPLICATION_NAME_TAKEN', { name })
    next.name = name
  }
  if (input.type !== undefined) next.type = cleanType(input.type)
  if (input.description !== undefined) next.description = clean(input.description, 1000)
  if (input.status !== undefined) {
    const status = input.status === 'disabled' ? 'disabled' : 'active'
    if (status === 'disabled') assertNotReferenced(row)
    next.status = status
  }
  if (!Object.keys(next).length) fail(400, '没有可更新的字段', 'APPLICATION_PATCH_EMPTY')
  const sets = Object.keys(next).map((key) => `${key} = ?`).join(', ')
  run(`UPDATE applications SET ${sets}, updated_at = ? WHERE id = ?`, ...Object.values(next), now(), id)
  if (actor) recordAudit({ projectId: row.project_id, user: actor }, 'application.update', 'application', id, null, next)
  return applicationDetail(id)
}

export function disableApplication(id, actor) {
  const row = getApplication(id)
  assertNotReferenced(row)
  run("UPDATE applications SET status = 'disabled', updated_at = ? WHERE id = ?", now(), id)
  if (actor) recordAudit({ projectId: row.project_id, user: actor }, 'application.disable', 'application', id, null, null)
  return applicationDetail(id)
}

/** Open requirements that still reference this application by id or name. */
export function referencesOf(row) {
  const rows = all(
    "SELECT id, title, status, involved_apps_json FROM requirements WHERE project_id = ? AND status NOT IN ('已关闭','已丢弃')",
    row.project_id,
  )
  return rows.filter((item) => {
    let apps = []
    try { apps = item.involved_apps_json ? JSON.parse(item.involved_apps_json) : [] } catch { apps = [] }
    return apps.some((app) => {
      if (typeof app === 'string') return app === row.id || app === row.name || app === row.code
      return app && (app.id === row.id || app.name === row.name || app.code === row.code)
    })
  }).map((item) => ({ id: item.id, title: item.title, status: item.status }))
}

function assertNotReferenced(row) {
  const refs = referencesOf(row)
  if (refs.length) fail(409, `应用仍被 ${refs.length} 条需求引用，不能停用`, 'APPLICATION_IN_USE', { requirements: refs })
}

export function registerSource(applicationId, input = {}, actor) {
  const row = getApplication(applicationId)
  const kind = clean(input.kind, 40) || 'document'
  if (!APPLICATION_SOURCE_KINDS.includes(kind)) {
    fail(400, `来源类型不在允许范围：${kind}`, 'APPLICATION_SOURCE_KIND_INVALID', { kinds: APPLICATION_SOURCE_KINDS })
  }
  const location = clean(input.location, 500)
  const title = clean(input.title, 200) || location.split('/').pop() || kind
  if (kind !== 'link' && !location) fail(400, '来源需要位置', 'APPLICATION_SOURCE_LOCATION_REQUIRED')
  const id = uid('APS-')
  run(
    `INSERT INTO application_sources (id, application_id, kind, location, title, license, status, note, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id, applicationId, kind, location, title, clean(input.license, 200), 'draft', clean(input.note, 500), actor?.id || null, now(),
  )
  if (kind === 'screenshot' && location) {
    const workspace = workspaceOf(row.project_id)
    const absolute = path.resolve(workspace, location)
    const relative = path.relative(workspace, absolute)
    if (!relative.startsWith('..') && !path.isAbsolute(relative) && fs.existsSync(absolute)) {
      try {
        registerKnowledgeSource(row.project_id, {
          origin: 'screenshot',
          applicationId: applicationId,
          relPath: relative.split(path.sep).join('/'),
          title,
          ext: path.extname(location).toLowerCase(),
        })
      } catch {
        // rescan will pick the file up later if registration fails here
      }
    }
  }
  if (actor) recordAudit({ projectId: row.project_id, user: actor }, 'application.source.add', 'application', applicationId, null, { kind, title })
  return sourceView(get('SELECT * FROM application_sources WHERE id = ?', id))
}

export function createBaselineDraft(applicationId, input = {}, actor) {
  const row = getApplication(applicationId)
  const workspace = workspaceOf(row.project_id)
  const contentPath = clean(input.contentPath, 500) || `${APPLICATIONS_DIR}/${row.code}/产品基线/产品基线.md`
  const absolute = path.resolve(workspace, contentPath)
  const relative = path.relative(workspace, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) fail(400, '基线路径越界', 'BASELINE_PATH_UNSAFE')
  const appRelative = `${APPLICATIONS_DIR}/${row.code}/产品基线/`
  if (!relative.split(path.sep).join('/').startsWith(appRelative)) {
    fail(400, '基线文件必须位于应用的产品基线目录', 'BASELINE_PATH_NOT_ALLOWED')
  }
  if (!fs.existsSync(absolute)) fail(400, `基线文件不存在：${contentPath}`, 'BASELINE_FILE_MISSING')
  const latest = get('SELECT MAX(version) AS v FROM application_baselines WHERE application_id = ?', applicationId)
  const version = (latest?.v || 0) + 1
  const id = uid('ABL-')
  run(
    `INSERT INTO application_baselines (id, application_id, version, status, content_path, features_json, sources_json, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    id, applicationId, version, 'draft', relative.split(path.sep).join('/'),
    JSON.stringify(Array.isArray(input.features) ? input.features : []),
    JSON.stringify(Array.isArray(input.sources) ? input.sources : []),
    now(),
  )
  if (actor) recordAudit({ projectId: row.project_id, user: actor }, 'application.baseline.draft', 'application', applicationId, null, { version })
  return applicationDetail(applicationId)
}

export function confirmBaseline(applicationId, baselineId, actor) {
  const row = getApplication(applicationId)
  const baseline = get('SELECT * FROM application_baselines WHERE id = ? AND application_id = ?', baselineId, applicationId)
  if (!baseline) fail(404, '基线版本不存在', 'BASELINE_NOT_FOUND')
  if (baseline.status === 'confirmed') fail(409, '该基线已确认', 'BASELINE_ALREADY_CONFIRMED')
  const features = safeJson(baseline.features_json, [])
  const pending = features.filter((item) => item && (item.status === '待核实' || item.unverified === true))
  if (pending.length) {
    fail(400, `仍有 ${pending.length} 条待核实功能，确认前请先处理`, 'BASELINE_UNVERIFIED_FEATURES', { features: pending })
  }
  run("UPDATE application_baselines SET status = 'superseded', confirmed_at = COALESCE(confirmed_at, created_at) WHERE application_id = ? AND status = 'confirmed'", applicationId)
  run(
    "UPDATE application_baselines SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?",
    actor?.id || null, now(), baselineId,
  )
  // a confirmed baseline is the source of truth for the feature index
  rebuildFeaturesForBaseline(row.project_id, applicationId, baseline)
  if (actor) recordAudit({ projectId: row.project_id, user: actor }, 'application.baseline.confirm', 'application', applicationId, null, { version: baseline.version })
  return applicationDetail(applicationId)
}

export function deleteApplication(id, actor) {
  const row = getApplication(id)
  assertNotReferenced(row)
  run('DELETE FROM application_sources WHERE application_id = ?', id)
  run('DELETE FROM application_baselines WHERE application_id = ?', id)
  run('DELETE FROM applications WHERE id = ?', id)
  if (actor) recordAudit({ projectId: row.project_id, user: actor }, 'application.delete', 'application', id, null, { code: row.code, name: row.name })
  return { deleted: true, id }
}

export function confirmSource(applicationId, sourceId, actor) {
  getApplication(applicationId)
  const source = get('SELECT * FROM application_sources WHERE id = ? AND application_id = ?', sourceId, applicationId)
  if (!source) fail(404, '来源不存在', 'APPLICATION_SOURCE_NOT_FOUND')
  run("UPDATE application_sources SET status = 'confirmed', confirmed_at = ? WHERE id = ?", now(), sourceId)
  return sourceView(get('SELECT * FROM application_sources WHERE id = ?', sourceId))
}
