/**
 * Read models and page-level write endpoints for the workbench UI.
 *
 * Everything here is deterministic: counts, gates, similarity and priority are
 * computed in code. Nothing in this module invokes a model.
 */
import { get, all, run, now, uid, parseJson, logEvent } from './db.mjs'
import { STAGES, EXCEPTION_STATES, TRANSITIONS, statusLabel, can, requireAction, recordAudit } from './core.mjs'
import { listRequirements, requirementBundle } from './repo.mjs'
import { transitionRequirement, gateIssues, nextStatuses } from './services/status.mjs'
import { milestoneView, applyMilestones, normalizeMilestones, MILESTONE_FIELDS } from './services/milestones.mjs'
import { buildPriority, comparePriority, DIMENSIONS, LEVEL_LABEL, PRIORITY_MODEL } from './services/priority.mjs'

export class ViewError extends Error {
  constructor(message, statusCode = 400, code = null, details = null) {
    super(message)
    this.statusCode = statusCode
    this.code = code
    this.details = details
  }
}

const MAIN_STAGES = STAGES.map((stage) => stage.name)

function countByStatus(projectId) {
  const rows = all('SELECT status, COUNT(*) AS c FROM requirements WHERE project_id = ? GROUP BY status', projectId)
  return Object.fromEntries(rows.map((row) => [row.status, row.c]))
}

export function overview(projectId) {
  const counts = countByStatus(projectId)
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0)
  const stat = statesToCards(counts)
  const participating = total - (counts['已丢弃'] || 0)
  const done = (counts['全国推广中'] || 0) + (counts['已关闭'] || 0)
  const completion = participating > 0 ? Math.round((done / participating) * 1000) / 10 : 0
  const stalled = all(
    "SELECT id, code, title, status, stall_since FROM requirements WHERE project_id = ? AND status NOT IN ('已关闭','已丢弃') AND stall_since IS NOT NULL",
    projectId,
  ).filter((row) => Date.now() - Date.parse(row.stall_since) > 7 * 24 * 3600 * 1000)
  const upcoming = all(
    "SELECT id, code, title, status FROM requirements WHERE project_id = ? AND status IN ('需求评审中','待开发','开发中') ORDER BY updated_at DESC LIMIT 5",
    projectId,
  )
  return {
    total,
    participating,
    completion,
    counts,
    cards: stat,
    stalled: stalled.length,
    stalledItems: stalled.slice(0, 10),
    upcoming,
    weekly: weeklyReport(projectId),
    dimensions: dimensions(projectId),
  }
}

/**
 * The four dimensions used by the PM console: project → iterations →
 * requirements → deliverables. Everything is counted in SQL so the UI never
 * derives business numbers on the client.
 */
export function dimensions(projectId) {
  const requirements = all('SELECT id, status, priority_json, iteration_id, level, submit_enterprise, submitter_position, created_at FROM requirements WHERE project_id = ?', projectId)
  const byStage = { clarify: 0, analysis: 0, review: 0, delivered: 0 }
  const byPriority = { P0: 0, P1: 0, P2: 0, P3: 0 }
  const plannedByIteration = {}
  const byEnterprise = {}
  const byPosition = {}
  const byLevel = { epic: 0, story: 0 }
  const byMonth = {}
  for (const row of requirements) {
    const enterprise = String(row.submit_enterprise || '').trim() || '未登记'
    byEnterprise[enterprise] = (byEnterprise[enterprise] || 0) + 1
    const position = String(row.submitter_position || '').trim() || '未登记'
    byPosition[position] = (byPosition[position] || 0) + 1
    if (row.level === 'epic') byLevel.epic += 1
    else byLevel.story += 1
    const month = String(row.created_at || '').slice(0, 7)
    if (month) byMonth[month] = (byMonth[month] || 0) + 1
    if (row.status === '需求调研中' || row.status === '待需求分析') byStage.clarify += 1
    else if (row.status === '需求分析中') byStage.analysis += 1
    else if (row.status === '需求评审中') byStage.review += 1
    else if (row.status !== '已丢弃') byStage.delivered += 1
    const priority = parseJson(row.priority_json, {}) || {}
    if (priority.grade && byPriority[priority.grade] !== undefined) byPriority[priority.grade] += 1
    if (row.iteration_id) {
      const days = Number(priority.estimateDays) || 0
      plannedByIteration[row.iteration_id] = (plannedByIteration[row.iteration_id] || 0) + days
    }
  }
  const iterations = all(
    'SELECT id, name, status, capacity_days, end_date FROM iterations WHERE project_id = ? ORDER BY created_at DESC',
    projectId,
  ).map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    capacityDays: row.capacity_days,
    endDate: row.end_date,
    plannedDays: Math.round((plannedByIteration[row.id] || 0) * 10) / 10,
    overCapacity: (plannedByIteration[row.id] || 0) > Number(row.capacity_days || 0),
  }))
  const pendingProposals = get(
    `SELECT COUNT(*) AS c FROM proposals p JOIN requirements r ON r.id = p.requirement_id
     WHERE p.status = 'pending' AND r.project_id = ?`,
    projectId,
  )
  const deliverables = {
    analysisVersions: get(
      'SELECT COUNT(*) AS c FROM requirement_versions v JOIN requirements r ON r.id = v.requirement_id WHERE r.project_id = ?',
      projectId,
    ).c,
    prototypes: get(
      'SELECT COUNT(*) AS c FROM prototypes p JOIN requirements r ON r.id = p.requirement_id WHERE r.project_id = ?',
      projectId,
    ).c,
    prototypePages: all(
      'SELECT p.pages_json FROM prototypes p JOIN requirements r ON r.id = p.requirement_id WHERE r.project_id = ?',
      projectId,
    ).reduce((sum, row) => sum + (Array.isArray(parseJson(row.pages_json, [])) ? parseJson(row.pages_json, []).length : 0), 0),
    specs: get(
      'SELECT COUNT(*) AS c FROM specs s JOIN requirements r ON r.id = s.requirement_id WHERE r.project_id = ?',
      projectId,
    ).c,
    flowcharts: get(
      'SELECT COUNT(*) AS c FROM flowcharts f JOIN requirements r ON r.id = f.requirement_id WHERE r.project_id = ?',
      projectId,
    ).c,
    exports: get('SELECT COUNT(*) AS c FROM exports WHERE project_id = ?', projectId).c,
  }
  return {
    project: { requirements: requirements.length },
    requirementsExtra: {
      byEnterprise,
      byPosition,
      byLevel,
      byMonth: Object.keys(byMonth).sort().map((month) => ({ month, count: byMonth[month] })),
    },
    iterations: {
      total: iterations.length,
      planning: iterations.filter((item) => item.status === 'planning').length,
      released: iterations.filter((item) => item.status === 'released').length,
      overCapacity: iterations.filter((item) => item.overCapacity).length,
      recent: iterations.slice(0, 5),
    },
    requirements: { byStage, byPriority, pendingProposals: pendingProposals.c },
    deliverables,
  }
}

function statesToCards(counts) {
  return STAGES.map((stage) => ({
    index: stage.index,
    label: `${stage.index}-${stage.name}`,
    name: stage.name,
    count: counts[stage.name] || 0,
    stage: stage.stage,
  })).concat(
    EXCEPTION_STATES.map((name) => ({ index: null, label: name, name, count: counts[name] || 0, stage: 'exception' })),
  )
}

function weeklyReport(projectId) {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
  const events = all(
    'SELECT type, COUNT(*) AS c FROM events WHERE project_id = ? AND created_at >= ? GROUP BY type',
    projectId,
    since,
  )
  return {
    since,
    events: Object.fromEntries(events.map((row) => [row.type, row.c])),
    intake: events.find((row) => row.type === 'intake')?.c || 0,
    applied: events.find((row) => row.type === 'proposal-apply')?.c || 0,
    status: events.find((row) => row.type === 'status')?.c || 0,
  }
}

export function pool(projectId, { status, keyword, priority, limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  let rows = listRequirements(projectId, { status: status || undefined, keyword: keyword || undefined, limit: 500, offset: 0 })
  if (priority) {
    rows = rows.filter((row) => (parseJson(row.priority_json, {})?.grade || '') === priority)
  }
  const total = rows.length
  rows.sort(comparePriority)
  const page = rows.slice(safeOffset, safeOffset + safeLimit)
  return {
    total,
    limit: safeLimit,
    offset: safeOffset,
    requirements: page.map((row) => ({
      ...row,
      priorityGrade: parseJson(row.priority_json, {})?.grade || null,
      priorityScore: parseJson(row.priority_json, {})?.score ?? null,
      estimateDays: parseJson(row.priority_json, {})?.estimateDays ?? null,
    })),
  }
}

export function tracking(projectId) {
  const rows = listRequirements(projectId, { limit: 500 })
  const buckets = MAIN_STAGES.map((name) => ({
    name,
    label: statusLabel(name),
    items: rows.filter((row) => row.status === name).map((row) => ({ id: row.id, code: row.code, title: row.title })),
  })).concat(
    EXCEPTION_STATES.map((name) => ({
      name,
      label: name,
      items: rows.filter((row) => row.status === name).map((row) => ({ id: row.id, code: row.code, title: row.title })),
    })),
  )
  const todos = {
    pm: rows.filter((row) => row.status === '需求调研中').map((row) => ({ id: row.id, code: row.code, title: row.title, kind: '待确认入池' })),
    reviewer: rows.filter((row) => row.status === '需求评审中').map((row) => ({ id: row.id, code: row.code, title: row.title, kind: '待评审' })),
    developer: rows.filter((row) => ['待开发', '开发中'].includes(row.status)).map((row) => ({ id: row.id, code: row.code, title: row.title, kind: '开发跟进' })),
    guest: [],
  }
  return { buckets, todos }
}

export function knowledge(projectId) {
  const prototypes = all(
    'SELECT p.id, p.requirement_id, p.version, p.status, p.created_at, r.code, r.title FROM prototypes p JOIN requirements r ON r.id = p.requirement_id WHERE r.project_id = ? ORDER BY p.created_at DESC LIMIT 100',
    projectId,
  ).map((row) => ({ id: row.id, kind: 'prototype', requirementId: row.requirement_id, code: row.code, title: row.title, version: row.version, status: row.status, createdAt: row.created_at }))
  const specs = all(
    'SELECT s.id, s.requirement_id, s.version, s.status, s.created_at, r.code, r.title FROM specs s JOIN requirements r ON r.id = s.requirement_id WHERE r.project_id = ? ORDER BY s.created_at DESC LIMIT 100',
    projectId,
  ).map((row) => ({ id: row.id, kind: 'spec', requirementId: row.requirement_id, code: row.code, title: row.title, version: row.version, status: row.status, createdAt: row.created_at }))
  const flowcharts = all(
    'SELECT f.id, f.requirement_id, f.analysis_version, f.created_at, r.code, r.title FROM flowcharts f JOIN requirements r ON r.id = f.requirement_id WHERE r.project_id = ? ORDER BY f.created_at DESC LIMIT 100',
    projectId,
  ).map((row) => ({ id: row.id, kind: 'flowchart', requirementId: row.requirement_id, code: row.code, title: row.title, version: row.analysis_version, status: 'rendered', createdAt: row.created_at }))
  return {
    items: prototypes.concat(specs, flowcharts).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    counts: { prototype: prototypes.length, spec: specs.length, flowchart: flowcharts.length },
  }
}

export function projectProfile(projectId) {
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) throw new ViewError('项目不存在', 404, 'PROJECT_NOT_FOUND')
  return {
    projectId: project.id,
    code: project.code,
    name: project.name,
    description: project.description || '',
    background: project.background || '',
    goals: parseJson(project.goals_json, []) || [],
    ownerOrg: project.owner_org || '',
    systemScope: parseJson(project.system_scope_json, {}) || {},
    enterpriseScope: parseJson(project.enterprise_scope_json, {}) || {},
    conventions: parseJson(project.conventions_json, {}) || {},
    updatedAt: project.updated_at,
  }
}

export function updateProjectProfile(projectId, patch = {}, actor) {
  requireAction(actor.role, 'project.edit')
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) throw new ViewError('项目不存在', 404, 'PROJECT_NOT_FOUND')
  const before = projectProfile(projectId)
  const next = {
    description: patch.description ?? project.description ?? '',
    background: patch.background ?? project.background ?? '',
    goals: patch.goals ?? before.goals,
    ownerOrg: patch.ownerOrg ?? project.owner_org ?? '',
    systemScope: patch.systemScope ?? before.systemScope,
    enterpriseScope: patch.enterpriseScope ?? before.enterpriseScope,
    conventions: patch.conventions ?? before.conventions,
  }
  run(
    'UPDATE projects SET description=?, background=?, goals_json=?, owner_org=?, system_scope_json=?, enterprise_scope_json=?, conventions_json=?, updated_at=? WHERE id=?',
    next.description,
    next.background,
    JSON.stringify(next.goals || []),
    next.ownerOrg,
    JSON.stringify(next.systemScope || {}),
    JSON.stringify(next.enterpriseScope || {}),
    JSON.stringify(next.conventions || {}),
    now(),
    projectId,
  )
  logEvent({ projectId, type: 'profile-update', message: '更新项目画像', actorId: actor.id, payload: { fields: Object.keys(patch) } })
  recordAudit({ projectId, user: actor }, 'project.profile.update', 'project', projectId, before, projectProfile(projectId))
  return projectProfile(projectId)
}

export function requirementProfile(requirementId) {
  const bundle = requirementBundle(requirementId)
  if (!bundle) throw new ViewError('需求不存在', 404, 'REQUIREMENT_NOT_FOUND')
  const { requirement } = bundle
  return {
    requirementId,
    code: requirement.code,
    title: requirement.title,
    description: requirement.description || '',
    requester: parseJson(requirement.requester_json, {}) || {},
    involvedApps: parseJson(requirement.involved_apps_json, []) || [],
    leads: parseJson(requirement.leads_json, {}) || {},
    milestoneFields: ['tech', 'test', 'implementation'],
    updatedAt: requirement.updated_at,
  }
}

export function updateRequirementProfile(requirementId, patch = {}, actor) {
  const bundle = requirementBundle(requirementId)
  if (!bundle) throw new ViewError('需求不存在', 404, 'REQUIREMENT_NOT_FOUND')
  requireAction(actor.role, 'requirement.clarify')
  const { requirement } = bundle
  const before = requirementProfile(requirementId)
  const leads = { ...before.leads, ...(patch.leads || {}) }
  const apps = Array.isArray(patch.involvedApps)
    ? patch.involvedApps.map((item) => (typeof item === 'string' ? { name: item, kind: 'internal', confidence: 1, reason: '人工维护' } : item))
    : before.involvedApps
  run(
    'UPDATE requirements SET description=?, leads_json=?, involved_apps_json=?, updated_at=?, stall_since=? WHERE id=?',
    patch.description ?? before.description,
    JSON.stringify(leads),
    JSON.stringify(apps),
    now(),
    now(),
    requirementId,
  )
  logEvent({ projectId: requirement.project_id, requirementId, type: 'profile-update', message: '更新需求档案', actorId: actor.id, payload: { fields: Object.keys(patch) } })
  recordAudit({ projectId: requirement.project_id, user: actor }, 'requirement.profile.update', 'requirement', requirementId, before, requirementProfile(requirementId))
  return requirementProfile(requirementId)
}

export function computePriorityFor(requirementId, input = {}, actor) {
  const bundle = requirementBundle(requirementId)
  if (!bundle) throw new ViewError('需求不存在', 404, 'REQUIREMENT_NOT_FOUND')
  const { requirement, project } = bundle
  requireAction(actor.role, 'requirement.clarify')
  const text = [requirement.title, requirement.description || '', requirement.source_json ? parseJson(requirement.source_json, {})?.text || '' : ''].join(' ')
  const priority = buildPriority({ req: requirement, project, text, input, actor: actor.id })
  run('UPDATE requirements SET priority_json=?, updated_at=? WHERE id=?', JSON.stringify(priority), now(), requirementId)
  logEvent({
    projectId: requirement.project_id,
    requirementId,
    type: 'priority',
    message: `优先级 ${priority.grade}（${priority.score} 分）`,
    actorId: actor.id,
    payload: { grade: priority.grade, score: priority.score, manual: priority.manual },
  })
  recordAudit({ projectId: requirement.project_id, user: actor }, 'requirement.priority', 'requirement', requirementId, requirement.priority_json, JSON.stringify(priority))
  return { priority, dimensions: DIMENSIONS, labels: LEVEL_LABEL, model: PRIORITY_MODEL }
}

export function reviewConclude(reviewId, { conclusion, summary = '' } = {}, actor) {
  const review = get('SELECT * FROM reviews WHERE id = ?', reviewId)
  if (!review) throw new ViewError('评审不存在', 404, 'REVIEW_NOT_FOUND')
  if (!['通过', '不通过'].includes(conclusion)) throw new ViewError('结论只能是「通过」或「不通过」', 400, 'REVIEW_CONCLUSION_INVALID')
  requireAction(actor.role, 'review.decide')
  const requirement = get('SELECT * FROM requirements WHERE id = ?', review.requirement_id)
  if (review.status === 'closed') throw new ViewError('评审已结束，不能重复提交结论', 409, 'REVIEW_CLOSED')
  if (conclusion === '通过') {
    const open = get("SELECT COUNT(*) AS c FROM suggestions WHERE requirement_id = ? AND status IN ('待处理','处理中','不采纳待确认')", requirement.id)
    if (open.c > 0) throw new ViewError(`仍有 ${open.c} 条建议未闭环，不能通过评审`, 409, 'REVIEW_OPEN_SUGGESTIONS', { open: open.c })
  }
  run('UPDATE reviews SET status=?, conclusion=?, summary=?, decided_at=? WHERE id=?', 'closed', conclusion, summary, now(), reviewId)
  logEvent({
    projectId: requirement.project_id,
    requirementId: requirement.id,
    type: 'review-conclude',
    message: `第 ${review.round} 轮评审${conclusion}`,
    actorId: actor.id,
    payload: { reviewId, conclusion },
  })
  recordAudit({ projectId: requirement.project_id, user: actor }, 'review.conclude', 'review', reviewId, review.status, conclusion)
  return { reviewId, conclusion, status: 'closed' }
}

export function changeHandle(changeId, { handling = 'applied', note = '' } = {}, actor) {
  const change = get('SELECT * FROM changes WHERE id = ?', changeId)
  if (!change) throw new ViewError('变更不存在', 404, 'CHANGE_NOT_FOUND')
  requireAction(actor.role, 'change.create')
  const requirement = get('SELECT * FROM requirements WHERE id = ?', change.requirement_id)
  if (change.status !== 'open') throw new ViewError('变更已处理，不能重复操作', 409, 'CHANGE_CLOSED')
  const allowed = ['applied', 'review', 'rejected']
  if (!allowed.includes(handling)) throw new ViewError(`处理方式只能是 ${allowed.join(' / ')}`, 400, 'CHANGE_HANDLING_INVALID')
  if (change.grade === '重大' && handling === 'applied') {
    throw new ViewError('重大变更不能直接应用，必须重走评审', 409, 'CHANGE_MAJOR_REVIEW')
  }
  if (change.grade === '中等' && handling === 'applied' && !['reviewer', 'admin'].includes(actor.role)) {
    throw new ViewError('中等变更需要评审人确认后才能应用', 403, 'CHANGE_REVIEWER_REQUIRED')
  }
  const nextStatus = handling === 'applied' ? 'applied' : handling === 'review' ? 'review' : 'rejected'
  run('UPDATE changes SET status=?, handling=?, after_spec=? WHERE id=?', nextStatus, handling, note, changeId)
  logEvent({
    projectId: requirement.project_id,
    requirementId: requirement.id,
    type: 'change-handle',
    message: `变更 ${change.grade} · ${handling}`,
    actorId: actor.id,
    payload: { changeId, handling, note },
  })
  recordAudit({ projectId: requirement.project_id, user: actor }, 'change.handle', 'change', changeId, change.status, nextStatus)
  return { changeId, status: nextStatus, handling }
}

export function iterationDetail(iterationId) {
  const iteration = get('SELECT * FROM iterations WHERE id = ?', iterationId)
  if (!iteration) throw new ViewError('迭代不存在', 404, 'ITERATION_NOT_FOUND')
  const requirements = all('SELECT * FROM requirements WHERE iteration_id = ? ORDER BY created_at', iterationId)
  const planned = requirements.reduce((sum, row) => sum + (Number(parseJson(row.priority_json, {})?.estimateDays) || 0), 0)
  const capacity = Number(iteration.capacity_days) || 0
  const blockers = requirements
    .filter((row) => ['已关闭', '已丢弃'].includes(row.status))
    .map((row) => ({ id: row.id, code: row.code, title: row.title, reason: `需求已${row.status}` }))
  return {
    iteration: {
      id: iteration.id,
      projectId: iteration.project_id,
      code: iteration.code,
      name: iteration.name,
      goal: iteration.goal || '',
      startDate: iteration.start_date,
      endDate: iteration.end_date,
      capacityDays: capacity,
      status: iteration.status,
    },
    requirements: requirements.map((row) => ({ id: row.id, code: row.code, title: row.title, status: row.status })),
    plannedDays: planned,
    remainingDays: Math.max(capacity - planned, 0),
    overCapacity: planned > capacity,
    blockers,
  }
}

export function releaseIteration(iterationId, actor) {
  const detail = iterationDetail(iterationId)
  requireAction(actor.role, 'iteration.publish')
  if (detail.iteration.status === 'released') throw new ViewError('迭代已发布，不能再修改', 409, 'ITERATION_RELEASED')
  if (!detail.requirements.length) {
    throw new ViewError('迭代还没有需求，不能发布', 409, 'ITERATION_EMPTY')
  }
  if (detail.overCapacity) {
    throw new ViewError(`计划 ${detail.plannedDays} 人日超出容量 ${detail.iteration.capacityDays} 人日，不能发布`, 409, 'ITERATION_OVER_CAPACITY')
  }
  if (detail.blockers.length) {
    throw new ViewError(`迭代内有 ${detail.blockers.length} 条需求已关闭或丢弃，请先移出`, 409, 'ITERATION_BLOCKERS', { blockers: detail.blockers })
  }
  run("UPDATE iterations SET status='released', released_at=?, updated_at=? WHERE id=?", now(), now(), iterationId)
  logEvent({ projectId: detail.iteration.projectId, type: 'iteration-release', message: `发布迭代 ${detail.iteration.name}`, actorId: actor.id, payload: { iterationId } })
  recordAudit({ projectId: detail.iteration.projectId, user: actor }, 'iteration.release', 'iteration', iterationId, 'planning', 'released')
  return { iterationId, status: 'released', plannedDays: detail.plannedDays }
}

export function batchAdvance(projectId, { ids = [], to, note = '', effectiveAt = null } = {}, actor) {
  if (!Array.isArray(ids) || ids.length === 0) throw new ViewError('批量更新需要指定需求范围', 400, 'BATCH_EMPTY')
  if (!to) throw new ViewError('缺少目标状态', 400, 'BATCH_TARGET_REQUIRED')
  requireAction(actor.role, 'batch.status')
  if (actor.role !== 'admin') {
    for (const id of ids) {
      const row = get('SELECT * FROM requirements WHERE id = ? AND project_id = ?', id, projectId)
      if (!row) throw new ViewError(`需求不属于当前项目：${id}`, 403, 'BATCH_CROSS_PROJECT')
      if (!can(actor.role, 'status.advance')) throw new ViewError(`无权推进需求：${row.code || id}`, 403, 'BATCH_FORBIDDEN')
    }
  }
  const batchId = uid('BAT-')
  const results = ids.map((id) => {
    const row = get('SELECT * FROM requirements WHERE id = ?', id)
    if (!row) return { id, ok: false, reason: '需求不存在' }
    try {
      const result = transitionRequirement({ req: row, to, note, effectiveAt, actorId: actor.id, batchId })
      return { id, code: row.code, ok: result.ok, reason: result.reason || '', issues: result.issues || [] }
    } catch (error) {
      return { id, code: row.code, ok: false, reason: error.message }
    }
  })
  run(
    'INSERT INTO batch_operations (id, project_id, iteration_id, target_status, effective_at, scope_json, success_json, failed_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    batchId,
    projectId,
    null,
    to,
    effectiveAt,
    JSON.stringify({ ids }),
    JSON.stringify(results.filter((item) => item.ok)),
    JSON.stringify(results.filter((item) => !item.ok)),
    actor.id,
    now(),
  )
  return { batchId, to, total: results.length, succeeded: results.filter((item) => item.ok).length, failed: results.filter((item) => !item.ok).length, results }
}

export function similarity(a = '', b = '') {
  const norm = (text) => String(text || '').toLowerCase().replace(/[\s\p{P}]/gu, '')
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const grams = (text) => {
    const set = new Map()
    for (let i = 0; i < text.length - 1; i += 1) {
      const key = text.slice(i, i + 2)
      set.set(key, (set.get(key) || 0) + 1)
    }
    return set
  }
  const gx = grams(x)
  const gy = grams(y)
  let overlap = 0
  for (const [key, count] of gx) overlap += Math.min(count, gy.get(key) || 0)
  const total = Math.max(x.length - 1, 1) + Math.max(y.length - 1, 1)
  return Math.round((overlap * 2 / total) * 100) / 100
}

export function splitIntake(text = '') {
  const lines = String(text).split(/\r?\n/)
  const segments = []
  let current = ''
  const push = (value) => {
    const trimmed = String(value || '').trim()
    if (trimmed.length >= 2) segments.push(trimmed)
    current = ''
  }
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      push(current)
      continue
    }
    if (/^(\d+[.、)）]|[-*•])/.test(trimmed)) {
      push(current)
      current = trimmed.replace(/^(\d+[.、)）]|[-*•])\s*/, '')
      continue
    }
    current = current ? `${current} ${trimmed}` : trimmed
  }
  push(current)
  return segments
}

export function intake(projectId, { text = '', originType = '会话' } = {}, actor) {
  requireAction(actor.role, 'requirement.intake')
  const segments = splitIntake(text)
  if (segments.length === 0) throw new ViewError('没有可登记的需求内容', 400, 'INTAKE_EMPTY')
  const created = []
  const duplicates = []
  for (const segment of segments) {
    const title = segment.slice(0, 60)
    const existing = all('SELECT id, code, title FROM requirements WHERE project_id = ? LIMIT 200', projectId)
    const best = existing
      .map((row) => ({ row, score: similarity(title, row.title) }))
      .sort((a, b) => b.score - a.score)[0]
    const row = createRequirementRow(projectId, title, segment, originType, actor)
    created.push(row)
    if (best && best.score > 0.16) duplicates.push({ id: row.id, title, similarTo: best.row.code || best.row.id, similarTitle: best.row.title, score: best.score })
  }
  return { created, count: created.length, duplicates }
}

function createRequirementRow(projectId, title, sourceText, originType, actor) {
  const id = uid('R-')
  const ts = now()
  run(
    "INSERT INTO requirements (id, project_id, title, status, origin_type, source_json, created_at, updated_at, stall_since) VALUES (?,?,?,?,?,?,?,?,?)",
    id,
    projectId,
    title,
    '需求调研中',
    originType,
    JSON.stringify({ text: sourceText }),
    ts,
    ts,
    ts,
  )
  logEvent({ projectId, requirementId: id, type: 'intake', message: `登记需求 ${title}`, actorId: actor.id })
  return { id, title, status: '需求调研中', originType }
}


const ROW_ROLE_KEYS = ['pm', 'tech', 'test', 'implement']

function userNames(ids) {
  const map = {}
  for (const id of ids.filter(Boolean)) {
    const row = get('SELECT name FROM users WHERE id = ?', id)
    if (row) map[id] = row.name
  }
  return map
}

/** The requirement table: filters, paging and the columns the list actually shows. */
export function requirementRows(projectId, { keyword, status, iterationId, level, ownerId, limit = 200, offset = 0 } = {}) {
  const where = ['r.project_id = ?']
  const args = [projectId]
  if (status) { where.push('r.status = ?'); args.push(status) }
  if (iterationId) { where.push('r.iteration_id = ?'); args.push(iterationId) }
  if (level) { where.push('r.level = ?'); args.push(level) }
  if (ownerId) { where.push('r.owner_id = ?'); args.push(ownerId) }
  if (keyword) {
    where.push('(r.title LIKE ? OR r.code LIKE ?)')
    args.push('%' + keyword + '%', '%' + keyword + '%')
  }
  const sqlWhere = where.join(' AND ')
  const total = get('SELECT COUNT(*) AS n FROM requirements r WHERE ' + sqlWhere, ...args).n
  const size = Math.min(Math.max(Number(limit) || 200, 1), 200)
  const rows = all(
    'SELECT r.*, i.name AS iteration_name, u.name AS owner_name FROM requirements r' +
    ' LEFT JOIN iterations i ON i.id = r.iteration_id' +
    ' LEFT JOIN users u ON u.id = r.owner_id' +
    ' WHERE ' + sqlWhere + ' ORDER BY r.created_at DESC LIMIT ? OFFSET ?',
    ...args, size, Math.max(Number(offset) || 0, 0),
  )
  const roles = rows.map((row) => parseJson(row.roles_json, {}) || {})
  const names = userNames(roles.flatMap((item) => Object.values(item)))
  const requirements = rows.map((row, index) => {
    const ms = normalizeMilestones(parseJson(row.milestones_json, {}))
    return {
      id: row.id,
      code: row.code,
      title: row.title,
      status: row.status,
      statusLabel: statusLabel(row.status),
      level: row.level || 'story',
      iterationId: row.iteration_id || null,
      iterationName: row.iteration_name || '',
      ownerId: row.owner_id || null,
      ownerName: row.owner_name || '',
      roles: ROW_ROLE_KEYS.reduce((acc, key) => ({ ...acc, [key]: roles[index][key] || null }), {}),
      roleNames: ROW_ROLE_KEYS.reduce((acc, key) => ({ ...acc, [key]: names[roles[index][key]] || '' }), {}),
      submitter: {
        enterprise: row.submit_enterprise || '',
        department: row.submit_department || '',
        name: row.submitter_name || '',
        position: row.submitter_position || '',
      },
      submittedAt: row.submitted_at || '',
      createdAt: row.created_at,
      priority: parseJson(row.priority_json, null),
      milestones: {
        reviewedAt: ms.reviewedAt,
        submittedAt: ms.submittedAt,
        testedAt: ms.testedAt,
        uatAt: ms.uatAt,
        pilotAt: ms.pilotAt,
        releasedAt: ms.releasedAt,
      },
      stalled: Boolean(row.stall_since),
    }
  })
  return { total, limit: size, offset: Math.max(Number(offset) || 0, 0), requirements }
}

/** Owner and the four role slots, editable straight from the list. */
export function setRequirementPeople(req, patch = {}, actor) {
  requireAction(actor.role, 'requirement.clarify')
  const before = { ownerId: req.owner_id || null, roles: parseJson(req.roles_json, {}) || {} }
  const roles = { ...before.roles }
  for (const key of ROW_ROLE_KEYS) {
    if (patch.roles && patch.roles[key] !== undefined) {
      const value = patch.roles[key] || null
      if (value && !get('SELECT id FROM users WHERE id = ?', value)) {
        throw new ViewError(key + ' 必须是项目成员', 400, 'ROLE_NOT_MEMBER', { field: key })
      }
      roles[key] = value
    }
  }
  const ownerId = patch.ownerId === undefined ? before.ownerId : (patch.ownerId || null)
  if (ownerId && !get('SELECT id FROM users WHERE id = ?', ownerId)) {
    throw new ViewError('负责人不存在', 400, 'OWNER_NOT_FOUND', { field: 'ownerId' })
  }
  run('UPDATE requirements SET owner_id = ?, roles_json = ?, updated_at = ? WHERE id = ?', ownerId, JSON.stringify(roles), now(), req.id)
  recordAudit({ projectId: req.project_id, user: actor }, 'requirement.people', 'requirement', req.id, before, { ownerId, roles })
  logEvent({ projectId: req.project_id, requirementId: req.id, type: 'requirement-people', message: '更新负责人与角色', actorId: actor.id })
  return { ownerId, roles }
}

/** Milestone dates, with the same monotonic rules the detail page uses. */
export function setRequirementMilestones(req, values = {}, actor) {
  requireAction(actor.role, 'requirement.advance')
  const current = parseJson(req.milestones_json, {}) || {}
  const result = applyMilestones(current, values, { by: actor.name })
  if (!result.ok) throw new ViewError('里程碑时间不合法：' + result.issues.map((item) => item.message).join('；'), 400, 'MILESTONE_INVALID', { issues: result.issues })
  run('UPDATE requirements SET milestones_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(result.milestones), now(), req.id)
  recordAudit({ projectId: req.project_id, user: actor }, 'requirement.milestones', 'requirement', req.id, current, result.milestones)
  logEvent({ projectId: req.project_id, requirementId: req.id, type: 'milestone-update', message: '更新关键时间节点', actorId: actor.id, payload: { changed: result.changed } })
  return result.milestones
}

export { MILESTONE_FIELDS }

export { milestoneView, nextStatuses, gateIssues, TRANSITIONS }
