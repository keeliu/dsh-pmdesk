/**
 * Iteration v2: purpose/scope/roles, deterministic analysis and the release
 * gate that requires a published, non-stale iteration spec.
 */
import { all, get, run, now, parseJson } from '../db.mjs'
import { ROLE_KEYS, ROLE_LABELS } from './requirements-v2.mjs'
import { STATUS_STAGE, STAGES, recordAudit } from '../core.mjs'
import { rememberPerson } from './stakeholders.mjs'

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function clean(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max)
}

export function saveIterationMeta(iterationId, patch = {}, actor) {
  const iteration = get('SELECT * FROM iterations WHERE id = ?', iterationId)
  if (!iteration) fail(404, '迭代不存在', 'ITERATION_NOT_FOUND')
  if (iteration.status === 'released') fail(409, '已发布的迭代只读', 'ITERATION_RELEASED')
  const roles = patch.roles
    ? Object.fromEntries(ROLE_KEYS.map((key) => {
      const value = patch.roles[key]
      if (value) {
        const user = get('SELECT id FROM users WHERE id = ?', value)
        if (!user) fail(400, `${ROLE_LABELS[key]}必须是项目成员`, 'ITERATION_ROLE_NOT_MEMBER', { field: key })
      }
      return [key, value || null]
    }))
    : null
  run(
    `UPDATE iterations SET purpose = COALESCE(?, purpose), scope_json = COALESCE(?, scope_json),
      roles_json = COALESCE(?, roles_json), updated_at = ? WHERE id = ?`,
    patch.purpose === undefined ? null : clean(patch.purpose, 4000),
    patch.scope === undefined ? null : JSON.stringify(patch.scope),
    roles ? JSON.stringify(roles) : null,
    now(), iterationId,
  )
  if (roles) {
    for (const [key, userId] of Object.entries(roles)) {
      if (!userId) continue
      try {
        const user = get('SELECT name FROM users WHERE id = ?', userId)
        if (user && user.name) rememberPerson(iteration.project_id, { name: user.name, role: ROLE_LABELS[key] }, 'iteration_role')
      } catch {
        /* registration is best effort */
      }
    }
  }
  if (actor) {
    recordAudit({ projectId: iteration.project_id, user: actor }, 'iteration.meta.update', 'iteration', iterationId,
      parseJson(iteration.roles_json, null), { ...patch })
  }
  return iterationDetailV2(iterationId)
}

export function iterationDetailV2(iterationId) {
  const iteration = get('SELECT * FROM iterations WHERE id = ?', iterationId)
  if (!iteration) fail(404, '迭代不存在', 'ITERATION_NOT_FOUND')
  const requirements = all('SELECT * FROM requirements WHERE iteration_id = ? ORDER BY created_at ASC', iterationId)
  const specs = all('SELECT * FROM iteration_specs WHERE iteration_id = ? ORDER BY version DESC', iterationId)
  return {
    ...iteration,
    purpose: iteration.purpose || '',
    scope: parseJson(iteration.scope_json, {}),
    roles: parseJson(iteration.roles_json, {}),
    requirements: requirements.map((row) => ({
      id: row.id, code: row.code, title: row.title, status: row.status,
      level: row.level || 'story', estimateDays: parseJson(row.priority_json, {})?.estimateDays ?? null,
      code2: undefined,
    })),
    specs: specs.map((row) => ({
      id: row.id, version: row.version, status: row.status, stale: row.stale === 1,
      requirementCount: row.requirement_count, createdAt: row.created_at,
      mode: row.mode, skillSlug: row.skill_slug, skillVersion: row.skill_version,
      publishedAt: row.published_at,
      formats: parseJson(row.formats_json, {}),
      missing: parseJson(row.missing_json, []),
    })),
  }
}

/** Deterministic analysis; the caller may append a model-written summary. */
/**
 * Deterministic statistics only. A model-written narrative is produced by the
 * agent (pmdesk_propose_action) because the kernel never calls a model.
 */
export function analyzeIteration(iterationId) {
  const detail = iterationDetailV2(iterationId)
  const byStatus = {}
  const byStage = { clarify: 0, analysis: 0, design: 0, review: 0, delivery: 0 }
  const missingAnalysis = []
  for (const requirement of detail.requirements) {
    byStatus[requirement.status] = (byStatus[requirement.status] || 0) + 1
    const stage = STATUS_STAGE[requirement.status]
    if (stage) byStage[stage] += 1
    if (requirement.level === 'story') {
      const versions = get('SELECT COUNT(*) AS n FROM requirement_versions WHERE requirement_id = ?', requirement.id)
      if (!versions || versions.n === 0) missingAnalysis.push({ id: requirement.id, code: requirement.code, title: requirement.title })
    }
  }
  const plannedDays = detail.requirements.reduce((sum, item) => sum + (item.estimateDays || 0), 0)
  const capacity = Number(detail.capacity_days) || 0
  const risks = []
  if (capacity && plannedDays > capacity) risks.push({ code: 'OVER_CAPACITY', message: `规划 ${plannedDays} 人日超过容量 ${capacity} 人日` })
  if (missingAnalysis.length) risks.push({ code: 'MISSING_ANALYSIS', message: `${missingAnalysis.length} 条需求还没有分析版本` })
  const published = detail.specs.find((spec) => spec.status === 'published' && !spec.stale)
  if (!published) risks.push({ code: 'SPEC_MISSING', message: '没有已发布且未失效的迭代说明书' })
  return {
    iteration: { id: detail.id, name: detail.name, status: detail.status, capacityDays: capacity },
    totals: { requirements: detail.requirements.length, plannedDays, capacity, utilization: capacity ? Math.round((plannedDays / capacity) * 100) : null },
    byStatus,
    byStage,
    stageLabels: { clarify: '澄清', analysis: '分析', design: '设计', review: '评审', delivery: '交付' },
    missingAnalysis,
    risks,
  }
}

/** Throws when the iteration cannot be released. */
export function assertReleasable(iterationId) {
  const iteration = get('SELECT * FROM iterations WHERE id = ?', iterationId)
  if (!iteration) fail(404, '迭代不存在', 'ITERATION_NOT_FOUND')
  const requirements = all('SELECT id, status FROM requirements WHERE iteration_id = ?', iterationId)
  const blockers = requirements.filter((row) => ['已关闭', '已丢弃'].includes(row.status))
  const spec = get('SELECT * FROM iteration_specs WHERE iteration_id = ? AND status = \'published\' AND stale = 0 ORDER BY version DESC', iterationId)
  const plannedDays = requirements.reduce((sum, row) => {
    const requirement = get('SELECT priority_json FROM requirements WHERE id = ?', row.id)
    return sum + (parseJson(requirement?.priority_json, {})?.estimateDays || 0)
  }, 0)
  const capacity = Number(iteration.capacity_days) || 0
  if (!spec) fail(409, '发布前必须生成并发布迭代说明书', 'ITERATION_SPEC_MISSING', { iterationId })
  if (blockers.length) fail(409, '迭代内含已关闭或已丢弃的需求，不能发布', 'ITERATION_BLOCKERS', { blockers })
  if (capacity && plannedDays > capacity) fail(409, '规划人日超过迭代容量', 'ITERATION_OVER_CAPACITY', { plannedDays, capacity })
  return { spec, plannedDays, capacity, requirementCount: requirements.length, totalStages: STAGES.length }
}
