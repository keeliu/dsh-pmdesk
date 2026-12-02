/**
 * Iteration domain: planning, scope, capacity, release and close.
 *
 * Candidate rules are enforced in the kernel, not in the UI: a requirement can
 * enter an iteration once it has entered requirement analysis (待需求分析 and
 * later), must not be closed/discarded/suspended, and must have no unresolved
 * review suggestion.
 */
import { all, get, run, now, uid, nextCounter, logEvent, parseJson } from '../db.mjs'
import {
  isIterationEligible,
  STATUS_INDEX,
  STAGES,
  EXCEPTION_STATES,
  requireAction,
  recordAudit,
} from '../core.mjs'
import { MILESTONE_FIELDS, MILESTONE_KEYS, normalizeMilestones, applyMilestones } from './milestones.mjs'
import { listRequirements, requirementQualitySummary } from '../repo.mjs'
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
    purpose: row.purpose || '',
    scope: (() => {
      try {
        return JSON.parse(row.scope_json || '{}')
      } catch {
        return {}
      }
    })(),
    roles: (() => {
      try {
        return JSON.parse(row.roles_json || '{}')
      } catch {
        return {}
      }
    })(),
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

const SHIPPED = ['全国推广中', '已关闭']

function dateText(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

function daysBetween(from, to) {
  const start = Date.parse(`${from}T00:00:00`)
  const end = Date.parse(`${to}T00:00:00`)
  if (Number.isNaN(start) || Number.isNaN(end)) return 0
  return Math.round((end - start) / 86400000)
}

function milestoneSummaryOf(ms, today) {
  const overdue = MILESTONE_FIELDS.find((field) => ms.plan[field.key] && !ms[field.key] && ms.plan[field.key] < today)
  if (overdue) return { state: 'overdue', label: `${overdue.short}逾期`, at: ms.plan[overdue.key] }
  const done = [...MILESTONE_FIELDS].reverse().find((field) => ms[field.key])
  if (done) return { state: 'done', label: done.short, at: ms[done.key] }
  return { state: 'none', label: '', at: '' }
}

function userNamesOf(ids) {
  const map = {}
  for (const id of ids.filter(Boolean)) {
    const row = get('SELECT name FROM users WHERE id = ?', id)
    if (row) map[id] = row.name
  }
  return map
}

function openSuggestionCounts(ids) {
  if (!ids.length) return {}
  const marks = ids.map(() => '?').join(',')
  const counts = {}
  for (const row of all(
    `SELECT requirement_id, COUNT(*) AS n FROM suggestions
     WHERE status IN ('待处理','处理中','不采纳待确认') AND requirement_id IN (${marks})
     GROUP BY requirement_id`,
    ...ids,
  )) counts[row.requirement_id] = row.n
  return counts
}

export function iterationDetail(iterationId) {
  const row = getIteration(iterationId)
  const today = dateText()
  const raw = all('SELECT * FROM requirements WHERE iteration_id = ? ORDER BY created_at ASC', iterationId)
  const roleRows = raw.map((item) => parseJson(item.roles_json, {}) || {})
  const names = userNamesOf(raw.map((item) => item.owner_id).concat(roleRows.flatMap((roles) => Object.values(roles))))
  const suggestions = openSuggestionCounts(raw.map((item) => item.id))
  const analysisSet = new Set(all(
    `SELECT DISTINCT requirement_id FROM requirement_versions WHERE requirement_id IN (${raw.map(() => '?').join(',') || 'NULL'})`,
    ...raw.map((item) => item.id),
  ).map((item) => item.requirement_id))
  const prototypeSet = new Set(all(
    `SELECT DISTINCT requirement_id FROM prototypes WHERE status = 'confirmed' AND requirement_id IN (${raw.map(() => '?').join(',') || 'NULL'})`,
    ...raw.map((item) => item.id),
  ).map((item) => item.requirement_id))

  const requirements = raw.map((item, index) => {
    const roles = roleRows[index]
    const ms = normalizeMilestones(parseJson(item.milestones_json, {}))
    return {
      id: item.id,
      code: item.code,
      title: item.title,
      status: item.status,
      statusIndex: STATUS_INDEX[item.status] ?? null,
      ownerId: item.owner_id,
      ownerName: names[item.owner_id] || '',
      productManager: names[roles.pm] || '',
      estimateDays: Number(parseJson(item.priority_json, {}).estimateDays) || 0,
      priorityGrade: parseJson(item.priority_json, {}).grade || '',
      milestone: milestoneSummaryOf(ms, today),
      coverage: { analysis: analysisSet.has(item.id), prototype: prototypeSet.has(item.id) },
      openSuggestions: suggestions[item.id] || 0,
    }
  })
  const plannedDays = requirements.reduce((sum, item) => sum + item.estimateDays, 0)
  const capacityDays = Number(row.capacity_days) || 0
  const doneCount = requirements.filter((item) => SHIPPED.includes(item.status)).length
  const totalDays = row.start_date && row.end_date ? Math.max(1, daysBetween(row.start_date, row.end_date) + 1) : 0
  const usedDays = row.start_date
    ? Math.min(totalDays || 0, Math.max(0, daysBetween(row.start_date, today) + 1))
    : 0
  const specPublished = get(
    "SELECT id, version FROM iteration_specs WHERE iteration_id = ? AND status = 'published' AND stale = 0 ORDER BY version DESC LIMIT 1",
    iterationId,
  )
  const analysisDone = requirements.filter((item) => item.coverage.analysis).length
  const prototypeDone = requirements.filter((item) => item.coverage.prototype).length
  const pct = (done, total) => (total ? Math.round((done / total) * 100) : 0)

  const statusDistribution = [
    ...STAGES.map((stage) => ({
      status: stage.name,
      index: stage.index,
      count: requirements.filter((item) => item.status === stage.name).length,
    })),
    ...['挂起', '已关闭'].map((name) => ({
      status: name,
      index: null,
      count: requirements.filter((item) => item.status === name).length,
    })),
  ].filter((item) => item.count > 0)

  const milestones = []
  for (const item of raw) {
    const ms = normalizeMilestones(parseJson(item.milestones_json, {}))
    for (const field of MILESTONE_FIELDS) {
      const planDate = ms.plan[field.key] || ''
      const actualDate = ms[field.key] || ''
      if (!planDate && !actualDate) continue
      milestones.push({
        requirementId: item.id,
        code: item.code,
        title: item.title,
        field: field.key,
        label: field.short,
        planDate,
        actualDate,
        state: actualDate ? 'done' : planDate < today ? 'overdue' : 'pending',
      })
    }
  }
  milestones.sort((a, b) => String(a.planDate || a.actualDate).localeCompare(String(b.planDate || b.actualDate)))

  const blockerItems = []
  if (row.status !== 'closed' && row.end_date && row.end_date < today) {
    blockerItems.push({ type: 'iteration-overdue', level: 'high', code: row.code, title: `迭代已超过结束日期 ${row.end_date}`, requirementId: null, since: row.end_date })
  }
  for (const item of raw) {
    const ms = normalizeMilestones(parseJson(item.milestones_json, {}))
    if (item.status === '挂起') {
      blockerItems.push({ type: 'suspended', level: 'high', code: item.code, title: item.title, detail: '需求处于挂起状态', requirementId: item.id, since: item.stall_since || '' })
    } else if (!EXCEPTION_STATES.includes(item.status) && item.stall_since && daysBetween(item.stall_since, today) > 7) {
      blockerItems.push({ type: 'stalled', level: 'high', code: item.code, title: item.title, detail: `停滞 ${daysBetween(item.stall_since, today)} 天`, requirementId: item.id, since: item.stall_since })
    }
    for (const field of MILESTONE_FIELDS) {
      const planDate = ms.plan[field.key]
      if (planDate && !ms[field.key] && planDate < today) {
        blockerItems.push({ type: 'milestone', level: 'mid', code: item.code, title: item.title, detail: `${field.short}计划 ${planDate} 已逾期`, requirementId: item.id, since: planDate })
      }
    }
  }
  blockerItems.sort((a, b) => (a.level === b.level ? 0 : a.level === 'high' ? -1 : 1))

  const blockersLegacy = requirements.filter((item) => EXCEPTION_STATES.includes(item.status))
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
  const qualityRows = requirements.map((item) => ({
    id: item.id,
    code: item.code,
    title: item.title,
    ...requirementQualitySummary(item.id),
  }))
  const quality = {
    pass: qualityRows.filter((item) => item.status === 'pass').length,
    blocked: qualityRows.filter((item) => item.status === 'blocked'),
    unchecked: qualityRows.filter((item) => item.status === 'unchecked'),
    unpublished: qualityRows.filter((item) => item.status === 'unpublished'),
    ready: qualityRows.length > 0 && qualityRows.every((item) => item.status === 'pass'),
  }
  return {
    iteration: iterationView(row),
    requirements,
    quality,
    plannedDays,
    remainingDays: Math.max(0, capacityDays - plannedDays),
    overCapacity: plannedDays > capacityDays,
    blockers: blockersLegacy.map((item) => ({ id: item.id, code: item.code, status: item.status })),
    blockerItems: blockerItems.slice(0, 20),
    metrics: {
      capacityDays,
      plannedDays,
      utilization: capacityDays ? Math.round((plannedDays / capacityDays) * 100) : null,
      totalDays,
      usedDays,
      progress: totalDays ? Math.min(100, Math.round((usedDays / totalDays) * 100)) : null,
      total: requirements.length,
      doneCount,
      completionRate: pct(doneCount, requirements.length),
    },
    coverage: {
      analysis: { done: analysisDone, total: requirements.length, pct: pct(analysisDone, requirements.length) },
      prototype: { done: prototypeDone, total: requirements.length, pct: pct(prototypeDone, requirements.length) },
      spec: { published: Boolean(specPublished), version: specPublished ? specPublished.version : null, total: requirements.length },
    },
    statusDistribution,
    milestones: milestones.slice(0, 60),
    specs,
    canRelease: row.status === 'planning' && requirements.length > 0 && plannedDays <= capacityDays && blockersLegacy.length === 0,
  }
}

export function candidates(projectId, iterationId) {
  const iteration = iterationId ? getIteration(iterationId) : null
  if (iteration && iteration.project_id !== projectId) throw fail(404, '迭代不属于该项目', 'ITERATION_MISMATCH')
  return listRequirements(projectId, { limit: 200 })
    .filter((item) => {
      if (item.iteration_id) return false
      if (EXCEPTION_STATES.includes(item.status)) return false
      if (!isIterationEligible(item.status)) return false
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
  if (!isIterationEligible(requirement.status)) {
    throw fail(400, '需求还在澄清环节，先完成澄清并进入需求分析才能排期', 'REQUIREMENT_NOT_READY')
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

/** Batch progress maintenance: one milestone date for the selected requirements. */
export function batchMilestones(iterationId, { requirementIds, field, date } = {}, actor) {
  requireAction(actor?.role, 'milestone.edit')
  const iteration = getIteration(iterationId)
  if (iteration.status !== 'planning') throw fail(409, '已发布的迭代不能维护进展', 'ITERATION_LOCKED')
  if (!MILESTONE_KEYS.includes(field)) throw fail(400, '里程碑字段不合法', 'MILESTONE_FIELD_INVALID', { fields: MILESTONE_KEYS })
  const value = String(date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw fail(400, '日期必须是 YYYY-MM-DD', 'MILESTONE_DATE_INVALID')
  }
  const ids = [...new Set(Array.isArray(requirementIds) ? requirementIds : [])]
  if (!ids.length) throw fail(400, '先选择要维护的需求', 'MILESTONE_IDS_REQUIRED')
  const results = []
  for (const id of ids) {
    const row = get('SELECT * FROM requirements WHERE id = ? AND iteration_id = ?', id, iterationId)
    if (!row) {
      results.push({ id, ok: false, error: '需求不在该迭代中' })
      continue
    }
    const current = parseJson(row.milestones_json, {}) || {}
    const applied = applyMilestones(current, { [field]: value }, { by: actor?.name })
    if (!applied.ok) {
      results.push({ id, code: row.code, ok: false, error: applied.issues.map((issue) => issue.message).join('；') })
      continue
    }
    run('UPDATE requirements SET milestones_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(applied.milestones), now(), id)
    recordAudit({ user: actor, projectId: iteration.project_id }, 'requirement.milestones', 'requirement', id, current, applied.milestones)
    results.push({ id, code: row.code, ok: true })
  }
  const succeeded = results.filter((item) => item.ok).length
  logEvent({
    projectId: iteration.project_id, requirementId: null, type: 'iteration-milestones',
    message: `批量维护进展：成功 ${succeeded} 条，失败 ${results.length - succeeded} 条`,
    payload: { iterationId, field, date: value, succeeded, failed: results.length - succeeded },
    actorId: actor?.id || null,
  })
  markIterationSpecsStale(iterationId, '需求进展已变化，请重新生成迭代说明书')
  return { succeeded, failed: results.length - succeeded, results }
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
