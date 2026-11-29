/**
 * Project profile: the structured document every requirement inherits from.
 * Writes bump `revision` and append to `revision_history`; validation follows the
 * prd-profile contract (organizations, a platform system, scope consistency).
 */
import { get, run, now, parseJson } from '../db.mjs'
import { audit } from '../db.mjs'

export const PROFILE_SECTIONS = [
  'basic', 'organizations', 'stakeholders', 'systems', 'scope', 'confirmation', 'conventions',
]

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

export function readProfile(projectId) {
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  const stored = parseJson(project.profile_json, null) || {}
  return {
    schemaVersion: stored.schema_version || '1.0',
    revision: stored.revision || 1,
    projectId,
    kind: stored.kind || project.kind || 'master_platform',
    basic: stored.basic || { name: project.name, code: project.code, description: project.description || '', project_type: project.type || 'product' },
    organizations: stored.organizations || [],
    stakeholders: stored.stakeholders || [],
    systems: stored.systems || [],
    scope: stored.scope || { system_scope: parseJson(project.system_scope_json, {}), enterprise_scope: parseJson(project.enterprise_scope_json, {}) },
    confirmation: stored.confirmation || { status: 'pending_confirmation', confirmed_by: null, confirmed_at: null },
    conventions: stored.conventions || parseJson(project.conventions_json, {}),
    revisionHistory: stored.revision_history || [],
    workspacePath: project.workspace_path || '',
  }
}

export function validateProfile(profile) {
  const issues = []
  if (!Array.isArray(profile.organizations) || profile.organizations.length === 0) {
    issues.push({ field: 'organizations', message: '至少需要一个组织' })
  }
  if (!Array.isArray(profile.systems) || !profile.systems.some((system) => system.layer === 'platform')) {
    issues.push({ field: 'systems', message: '至少需要一个 layer=platform 的系统' })
  }
  const mode = profile.scope?.enterprise_scope?.mode
  if (mode === 'unified' || mode === 'mixed') {
    const list = profile.scope?.enterprise_scope?.organizations || []
    if (!Array.isArray(list) || list.length === 0) {
      issues.push({ field: 'scope.enterprise_scope', message: '统一口径时必须提供企业清单' })
    } else {
      const unique = new Set(list.map((item) => (typeof item === 'string' ? item : item.name)).filter(Boolean))
      const total = profile.scope.enterprise_scope.total
      if (typeof total === 'number' && total !== unique.size) {
        issues.push({ field: 'scope.enterprise_scope.total', message: `企业清单去重后为 ${unique.size} 条` })
      }
    }
  }
  return issues
}

/**
 * Patch by section. Unknown sections are rejected so typos cannot silently
 * create fields nobody reads.
 */
export function saveProfile(projectId, patch = {}, actor) {
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  const current = readProfile(projectId)
  const next = { ...current }
  const changed = []
  for (const [section, value] of Object.entries(patch)) {
    if (!PROFILE_SECTIONS.includes(section)) {
      fail(400, `未知的画像分区：${section}`, 'PROFILE_SECTION_UNKNOWN', { allowed: PROFILE_SECTIONS })
    }
    next[section] = section === 'confirmation' ? { ...current.confirmation, ...value } : value
    changed.push(section)
  }
  const issues = validateProfile(next)
  if (issues.length && patch.confirmation?.status === 'confirmed') {
    fail(400, '画像校验未通过，不能确认', 'PROFILE_INCOMPLETE', { issues })
  }
  const revision = current.revision + 1
  const timestamp = now()
  const stored = {
    schema_version: next.schemaVersion,
    revision,
    project_id: projectId,
    kind: next.kind,
    basic: next.basic,
    organizations: next.organizations,
    stakeholders: next.stakeholders,
    systems: next.systems,
    scope: next.scope,
    confirmation: next.confirmation,
    conventions: next.conventions,
    revision_history: [...current.revisionHistory, { revision, at: timestamp, by: actor?.id || null, fields: changed }],
  }
  run('UPDATE projects SET profile_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(stored), timestamp, projectId)
  audit({
    projectId, userId: actor?.id, action: 'project.profile.update', objectType: 'project', objectId: projectId,
    before: { revision: current.revision }, after: { revision, fields: changed },
  })
  return readProfile(projectId)
}
