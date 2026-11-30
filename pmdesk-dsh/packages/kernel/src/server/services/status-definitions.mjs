/**
 * Status dictionary: projects may rename states, but every state maps to one of
 * the five fixed stages. Disabling keeps history readable.
 */
import { all, get, run, now, uid } from '../db.mjs'
import { STATES, STATUS_STAGE, STATUS_INDEX, statusLabel } from '../core.mjs'

export const STAGES_FIVE = ['clarify', 'analysis', 'design', 'review', 'delivery']

export const STAGE_LABELS = {
  clarify: '澄清',
  analysis: '分析',
  design: '设计',
  review: '评审',
  delivery: '交付',
}

/** Built-in states with their default stage. Design is only used by the UI. */
export const BUILTIN_STATUSES = STATES.map((name) => ({
  name,
  stage: STATUS_STAGE[name] || 'delivery',
  terminal: ['已关闭', '已丢弃'].includes(name) ? 1 : 0,
  sortOrder: STATUS_INDEX[name] ?? 99,
}))

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

export function ensureBuiltinStatuses(projectId = null) {
  const timestamp = now()
  for (const status of BUILTIN_STATUSES) {
    const existing = projectId
      ? get('SELECT id FROM status_definitions WHERE project_id = ? AND name = ?', projectId, status.name)
      : get('SELECT id FROM status_definitions WHERE project_id IS NULL AND name = ?', status.name)
    if (!existing) {
      run(
        `INSERT INTO status_definitions (id, project_id, name, stage, sort_order, terminal, rollback_json, enabled, created_at, updated_at)
         VALUES (?,?,?,?,?,?, '[]', 1, ?, ?)`,
        uid('STD-'), projectId, status.name, status.stage, status.sortOrder, status.terminal, timestamp, timestamp,
      )
    }
  }
}

export function listStatusDefinitions(projectId) {
  ensureBuiltinStatuses(null)
  ensureBuiltinStatuses(projectId)
  const rows = all(
    `SELECT * FROM status_definitions WHERE project_id IS NULL OR project_id = ?
     ORDER BY sort_order ASC, name ASC`,
    projectId,
  )
  const seen = new Set()
  const merged = []
  for (const row of rows) {
    if (seen.has(row.name)) continue
    seen.add(row.name)
    merged.push(row)
  }
  return merged.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    stage: row.stage,
    stageLabel: STAGE_LABELS[row.stage] || row.stage,
    sortOrder: row.sort_order,
    terminal: row.terminal === 1,
    rollback: JSON.parse(row.rollback_json || '[]'),
    enabled: row.enabled === 1,
    builtin: row.project_id === null,
    label: STATUS_STAGE[row.name] ? statusLabel(row.name) : row.name,
  }))
}

export function createStatusDefinition(projectId, input = {}, actor) {
  const name = String(input.name || '').trim().slice(0, 30)
  if (!name) fail(400, '状态名称不能为空', 'STATUS_NAME_REQUIRED')
  if (!STAGES_FIVE.includes(input.stage)) {
    fail(400, `状态环节必须是 ${STAGES_FIVE.join('/')}`, 'STATUS_STAGE_INVALID', { allowed: STAGES_FIVE })
  }
  if (get('SELECT id FROM status_definitions WHERE IFNULL(project_id, \'\') = ? AND name = ?', projectId || '', name)) {
    fail(409, '状态名称已存在', 'STATUS_NAME_DUPLICATE')
  }
  const timestamp = now()
  const id = uid('STD-')
  run(
    `INSERT INTO status_definitions (id, project_id, name, stage, sort_order, terminal, rollback_json, enabled, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,1,?,?)`,
    id, projectId || null, name, input.stage, Number(input.sortOrder) || 50,
    input.terminal ? 1 : 0, JSON.stringify(input.rollback || []), timestamp, timestamp,
  )
  return listStatusDefinitions(projectId).find((item) => item.id === id)
}

export function toggleStatusDefinition(projectId, id, action, actor) {
  const row = get('SELECT * FROM status_definitions WHERE id = ?', id)
  if (!row) fail(404, '状态不存在', 'STATUS_NOT_FOUND')
  if (row.project_id === null) fail(409, '内置状态只能停用，不能删除或重命名', 'STATUS_BUILTIN_LOCKED')
  if (action === 'delete') fail(409, '状态只能停用，不能删除', 'STATUS_DELETE_FORBIDDEN')
  const enabled = action === 'enable' ? 1 : 0
  run('UPDATE status_definitions SET enabled = ?, updated_at = ? WHERE id = ?', enabled, now(), id)
  return listStatusDefinitions(projectId).find((item) => item.id === id)
}

/** Stage of a custom status, falling back to the built-in stage machine. */
export function stageOfStatus(projectId, statusName) {
  if (!statusName) return null
  const row = get(
    'SELECT stage FROM status_definitions WHERE name = ? AND (project_id = ? OR project_id IS NULL) ORDER BY project_id IS NULL ASC LIMIT 1',
    statusName, projectId,
  )
  return row?.stage || STATUS_STAGE[statusName] || null
}
