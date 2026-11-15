/**
 * Iteration domain: planning, scope, capacity, release and close.
 *
 * Candidate rules are enforced in the kernel, not in the UI: a requirement can
 * enter an iteration from 待开发 onwards, must not be closed/discarded/suspended,
 * and must have no unresolved review suggestion.
 */
import { all, get, run, now, uid, nextCounter, logEvent } from '../db.mjs'
import {
  ITERATION_ELIGIBLE_INDEX,
  STATUS_INDEX,
  EXCEPTION_STATES,
  requireAction,
  recordAudit,
} from '../core.mjs'
import { listRequirements } from '../repo.mjs'
import { markIterationSpecsStale } from './iteration-spec.mjs'

const ITERATION_STATUSES = ['planning', 'released', 'closed']
export const ITERATION_STATUS_LABELS = { planning: '规划中', released: '已发布', closed: '已关闭' }

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

function clean(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max)
}

function nextIterationCode(projectId) {
  return `ITR-${String(nextCounter(`iteration-code:${projectId}`)).padStart(3, '0')}`
}

export function iterationView(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id,
    code: row.code,
    name: row.name,
    goal: row.goal,
    startDate: row.start_date,
    endDate: row.end_date,
    capacityDays: Number(row.capacity_days) || 0,
    status: row.status,
    statusLabel: ITERATION_STATUS_LABELS[row.status] || row.status,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    releasedAt: row.released_at,
    closedAt: row.closed_at,
  }
}

export function iterationSummaries(projectId) {
  const rows = all('SELECT * FROM iterations WHERE project_id = ? ORDER BY COALESCE(start_date, created_at) DESC', projectId)
  return rows.map((row) => {
    const requirements = all('SELECT id, status, priority_json FROM requirements WHERE iteration_id = ?', row.id)
    const plannedDays = requirements.reduce((sum, item) => {
      try {
        return sum + (Number(JSON.parse(item.priority_json || '{}').estimateDays) || 0)
      } catch {
        return sum
      }
    }, 0)
    const done = requirements.filter((item) => item.status === '已关闭').length
    return {
      ...iterationView(row),
      requirementCount: requirements.length,
      doneCount: done,
      plannedDays,
      capacityDays: Number(row.capacity_days) || 0,
      overCapacity: plannedDays > (Number(row.capacity_days) || 0),
      completionRate: requirements.length ? Math.round((done / requirements.length) * 100) : 0,
    }
  })
}

export function getIteration(iterationId) {
  const row = get('SELECT * FROM iterations WHERE id = ?', iterationId)
  if (!row) throw fail(404, '迭代不存在', 'ITERATION_NOT_FOUND')
  return row
}

export function createIteration(projectId, payload = {}, actor) {
  requireAction(actor?.role, 'iteration.create')
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) throw fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  if (project.status === 'archived') throw fail(409, '项目已归档，数据只读；请先恢复项目', 'PROJECT_ARCHIVED')
  const name = clean(payload.name, 60)
  if (!name) throw fail(400, '迭代名称不能为空', 'ITERATION_NAME_REQUIRED')
  if (get('SELECT id FROM iterations WHERE project_id = ? AND name = ?', projectId, name)) {
    throw fail(409, '同一项目下迭代名称不能重复', 'ITERATION_NAME_DUPLICATE')
  }
  const startDate = clean(payload.startDate, 20)
  const endDate = clean(payload.endDate, 20)
  if (startDate && endDate && startDate > endDate) {
    throw fail(400, '迭代开始日期不能晚于结束日期', 'ITERATION_DATE_INVALID')
  }
  const capacityDays = Number(payload.capacityDays || 0)
  if (!Number.isFinite(capacityDays) || capacityDays < 0) {
    throw fail(400, '迭代容量必须是不小于 0 的数字', 'ITERATION_CAPACITY_INVALID')
  }
  const id = uid('IT-')
  const timestamp = now()
  run(
    `INSERT INTO iterations (id, project_id, code, name, goal, start_date, end_date, capacity_days, status, owner_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?, 'planning', ?,?,?)`,
    id, projectId, nextIterationCode(projectId), name, clean(payload.goal, 2000), startDate, endDate,
    capacityDays, actor?.id || null, timestamp, timestamp,
  )
  logEvent({
    projectId, requirementId: null, type: 'iteration-created',
    message: `迭代 ${name} 已创建`, payload: { iterationId: id, code: get('SELECT code FROM iterations WHERE id = ?', id)?.code },
    actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId }, 'iteration.create', 'iteration', id, null, { name, capacityDays })
  return iterationDetail(id)
}

export function updateIteration(iterationId, patch = {}, actor) {
  requireAction(actor?.role, 'iteration.edit')
  const row = getIteration(iterationId)
  if (row.status !== 'planning') throw fail(409, '已发布的迭代不能编辑', 'ITERATION_LOCKED')
  const name = patch.name === undefined ? row.name : clean(patch.name, 60)
  if (!name) throw fail(400, '迭代名称不能为空', 'ITERATION_NAME_REQUIRED')
  const startDate = patch.startDate === undefined ? row.start_date : clean(patch.startDate, 20)
  const endDate = patch.endDate === undefined ? row.end_date : clean(patch.endDate, 20)
  if (startDate && endDate && startDate > endDate) {
    throw fail(400, '迭代开始日期不能晚于结束日期', 'ITERATION_DATE_INVALID')
  }
  const capacityDays = patch.capacityDays === undefined ? row.capacity_days : Number(patch.capacityDays)
  if (!Number.isFinite(capacityDays) || capacityDays < 0) {
    throw fail(400, '迭代容量必须是不小于 0 的数字', 'ITERATION_CAPACITY_INVALID')
  }
  const before = { name: row.name, goal: row.goal, startDate: row.start_date, endDate: row.end_date, capacityDays: row.capacity_days }
  run(
    'UPDATE iterations SET name = ?, goal = ?, start_date = ?, end_date = ?, capacity_days = ?, updated_at = ? WHERE id = ?',
    name, patch.goal === undefined ? row.goal : clean(patch.goal, 2000), startDate, endDate, capacityDays, now(), iterationId,
  )
  recordAudit({ user: actor, projectId: row.project_id }, 'iteration.edit', 'iteration', iterationId, before, {
    name, goal: patch.goal, startDate, endDate, capacityDays,
  })
  return iterationDetail(iterationId)
}

export function iterationDetail(iterationId) {
  const row = getIteration(iterationId)
  const requirements = all('SELECT * FROM requirements WHERE iteration_id = ? ORDER BY created_at ASC', iterationId)
    .map((item) => ({
      id: item.id,
      code: item.code,
      title: item.title,
      status: item.status,
      statusIndex: STATUS_INDEX[item.status] ?? null,
      ownerId: item.owner_id,
      estimateDays: (() => {
        try {
          return Number(JSON.parse(item.priority_json || '{}').estimateDays) || 0
        } catch {
          return 0
        }
      })(),
    }))
  const plannedDays = requirements.reduce((sum, item) => sum + item.estimateDays, 0)
  const capacityDays = Number(row.capacity_days) || 0
  const blockers = requirements.filter((item) => EXCEPTION_STATES.includes(item.status))
  const specs = all('SELECT * FROM iteration_specs WHERE iteration_id = ? ORDER BY version DESC', iterationId)
    .map((spec) => ({
      id: spec.id,
      version: spec.version,
      status: spec.status,
      stale: Boolean(spec.stale),
      staleReason: spec.stale_reason,
      requirementCount: spec.requirement_count,
      missing: (() => {
        try {
          return JSON.parse(spec.missing_json || '[]')
        } catch {
          return []
        }
      })(),
      publishedAt: spec.published_at,
      createdAt: spec.created_at,
    }))
  return {
    iteration: iterationView(row),
    requirements,
    plannedDays,
    remainingDays: Math.max(0, capacityDays - plannedDays),
    overCapacity: plannedDays > capacityDays,
    blockers: blockers.map((item) => ({ id: item.id, code: item.code, status: item.status })),
    specs,
    canRelease: row.status === 'planning' && requirements.length > 0 && plannedDays <= capacityDays && blockers.length === 0,
  }
}

export function candidates(projectId, iterationId) {
  const iteration = iterationId ? getIteration(iterationId) : null
  if (iteration && iteration.project_id !== projectId) throw fail(404, '迭代不属于该项目', 'ITERATION_MISMATCH')
  return listRequirements(projectId, { limit: 200 })
    .filter((item) => {
      if (item.iteration_id) return false
      if (EXCEPTION_STATES.includes(item.status)) return false
      if ((STATUS_INDEX[item.status] ?? -1) < ITERATION_ELIGIBLE_INDEX) return false
      const open = get("SELECT id FROM suggestions WHERE requirement_id = ? AND status = '待处理' LIMIT 1", item.id)
      return !open
    })
    .map((item) => ({
      id: item.id,
      code: item.code,
      title: item.title,
      status: item.status,
      statusIndex: item.statusIndex,
      estimateDays: item.priority?.estimateDays || 0,
      priorityGrade: item.priority?.grade || '',
    }))
}

export function assignRequirement(iterationId, requirementId, actor) {
  requireAction(actor?.role, 'iteration.assign')
  const iteration = getIteration(iterationId)
  if (iteration.status !== 'planning') throw fail(409, '只能向规划中的迭代分配需求', 'ITERATION_LOCKED')
  const requirement = get('SELECT * FROM requirements WHERE id = ?', requirementId)
  if (!requirement) throw fail(404, '需求不存在', 'REQUIREMENT_NOT_FOUND')
  if (requirement.project_id !== iteration.project_id) throw fail(400, '需求与迭代不属于同一项目', 'PROJECT_MISMATCH')
  if (EXCEPTION_STATES.includes(requirement.status)) {
    throw fail(400, `需求处于「${requirement.status}」，不能排期`, 'REQUIREMENT_NOT_PLANNABLE')
  }
  if ((STATUS_INDEX[requirement.status] ?? -1) < ITERATION_ELIGIBLE_INDEX) {
    throw fail(400, '需求至少要进入「待开发」才能排期', 'REQUIREMENT_NOT_READY')
  }
  if (get("SELECT id FROM suggestions WHERE requirement_id = ? AND status = '待处理' LIMIT 1", requirementId)) {
    throw fail(400, '需求还有未闭环的评审建议，不能排期', 'SUGGESTION_OPEN')
  }
  run('UPDATE requirements SET iteration_id = ?, updated_at = ? WHERE id = ?', iterationId, now(), requirementId)
  logEvent({
    projectId: iteration.project_id, requirementId, type: 'iteration-assigned',
    message: `需求已纳入迭代 ${iteration.name}`, payload: { iterationId }, actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId: iteration.project_id }, 'iteration.assign', 'requirement', requirementId,
    { iterationId: requirement.iteration_id || null }, { iterationId })
  markIterationSpecsStale(iterationId, '需求范围已变化，请重新生成迭代说明书')
  return iterationDetail(iterationId)
}

export function unassignRequirement(iterationId, requirementId, actor) {
  requireAction(actor?.role, 'iteration.assign')
  const iteration = getIteration(iterationId)
  if (iteration.status !== 'planning') throw fail(409, '已发布的迭代不能调整范围', 'ITERATION_LOCKED')
  const requirement = get('SELECT * FROM requirements WHERE id = ? AND iteration_id = ?', requirementId, iterationId)
  if (!requirement) throw fail(404, '需求不在该迭代中', 'REQUIREMENT_NOT_IN_ITERATION')
  run('UPDATE requirements SET iteration_id = NULL, updated_at = ? WHERE id = ?', now(), requirementId)
  logEvent({
    projectId: iteration.project_id, requirementId, type: 'iteration-unassigned',
    message: `需求已移出迭代 ${iteration.name}`, payload: { iterationId }, actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId: iteration.project_id }, 'iteration.unassign', 'requirement', requirementId,
    { iterationId }, { iterationId: null })
  markIterationSpecsStale(iterationId, '需求范围已变化，请重新生成迭代说明书')
  return iterationDetail(iterationId)
}

export function closeIteration(iterationId, actor) {
  requireAction(actor?.role, 'iteration.close')
  const row = getIteration(iterationId)
  if (row.status !== 'released') throw fail(409, '只有已发布的迭代可以关闭', 'ITERATION_NOT_RELEASED')
  run("UPDATE iterations SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?", now(), now(), iterationId)
  logEvent({ projectId: row.project_id, type: 'iteration-closed', message: `迭代 ${row.name} 已关闭`, payload: { iterationId }, actorId: actor?.id || null })
  recordAudit({ user: actor, projectId: row.project_id }, 'iteration.close', 'iteration', iterationId,
    { status: 'released' }, { status: 'closed' })
  return iterationDetail(iterationId)
}

export function iterationStats(iterationId) {
  const detail = iterationDetail(iterationId)
  const byStatus = new Map()
  for (const item of detail.requirements) {
    byStatus.set(item.status, (byStatus.get(item.status) || 0) + 1)
  }
  return {
    ...detail,
    statusDistribution: [...byStatus.entries()].map(([status, count]) => ({ status, count })),
  }
}
