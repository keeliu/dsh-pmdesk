/**
 * Transport-neutral HTTP handlers for `/pmdesk/api/*`.
 *
 * The DSH host bundle only adapts Node's `IncomingMessage` to this shape, so
 * every route stays testable with `node --test` and no sockets.
 */
import { get, all } from './db.mjs'
import { STAGES, EXCEPTION_STATES, STATES, TRANSITIONS, can, statusLabel } from './core.mjs'
import {
  CLARIFY_LABELS,
  gapsOf,
  getProject,
  getRequirement,
  listProjectsForUser,
  listRequirements,
  requirementBundle,
  proposalView,
  listPendingProposals,
  sessionIdOf,
  bindSession,
  projectCost,
  createRequirement,
  createProposal,
  getProposal,
  listIterations,
  createIteration,
  listSessions,
  requirementOfSession,
} from './repo.mjs'
import { ACTION_NAMES, applyProposal, discardProposal, registeredActions } from './services/proposals.mjs'
// Importing the module registers the remaining closed-list handlers.
import './services/actions.mjs'
import { nextStatuses, gateIssues } from './services/status.mjs'
import { milestoneView } from './services/milestones.mjs'
import { resolveActor, ensureBootstrap, ROLES, ROLE_LABELS, normalizeRole } from './identity.mjs'
import {
  overview,
  pool,
  tracking,
  knowledge,
  projectProfile,
  updateProjectProfile,
  requirementProfile,
  updateRequirementProfile,
  computePriorityFor,
  reviewConclude,
  changeHandle,
  iterationDetail,
  releaseIteration,
  batchAdvance,
  intake,
} from './views.mjs'

const API_PREFIX = '/pmdesk/api'

function ok(body) {
  return { status: 200, body }
}

function fail(status, message, extra = {}) {
  return { status, body: { error: message, ...extra } }
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function viewEvents(requirementId, limit = 60) {
  return all('SELECT * FROM events WHERE requirement_id = ? ORDER BY created_at DESC LIMIT ?', requirementId, limit)
    .map((row) => ({
      id: row.id,
      type: row.type,
      message: row.message,
      payload: row.payload_json ? JSON.parse(row.payload_json) : null,
      actorId: row.actor_id,
      effectiveAt: row.effective_at || row.created_at,
      at: row.created_at,
    }))
}

function requirementDetail(id, role) {
  const bundle = requirementBundle(id)
  if (!bundle) return null
  const { requirement, project, gaps } = bundle
  const transitions = Object.keys(TRANSITIONS[requirement.status] || {})
    .filter((to) => to !== '*')
    .map((to) => ({
      to,
      label: statusLabel(to),
      action: TRANSITIONS[requirement.status][to],
      allowed: can(role, 'status.advance'),
      issues: gateIssues(requirement, to),
    }))
  const proposals = all('SELECT * FROM proposals WHERE requirement_id = ? ORDER BY created_at DESC LIMIT 20', id).map(proposalView)
  const versions = all('SELECT * FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC', id).map((row) => ({
    id: row.id,
    version: row.version,
    note: row.note,
    createdAt: row.created_at,
    analysis: row.analysis_json ? JSON.parse(row.analysis_json) : null,
  }))
  const prototypes = all('SELECT * FROM prototypes WHERE requirement_id = ? ORDER BY version DESC', id).map((row) => ({
    id: row.id,
    version: row.version,
    status: row.status,
    analysisVersion: row.analysis_version,
    pages: row.pages_json ? JSON.parse(row.pages_json) : [],
    createdAt: row.created_at,
  }))
  const specs = all('SELECT * FROM specs WHERE requirement_id = ? ORDER BY version DESC', id).map((row) => ({
    id: row.id,
    version: row.version,
    status: row.status,
    analysisVersion: row.analysis_version,
    prototypeVersion: row.prototype_version,
    createdAt: row.created_at,
  }))
  const reviews = all('SELECT * FROM reviews WHERE requirement_id = ? ORDER BY round DESC', id).map((row) => ({
    id: row.id,
    round: row.round,
    status: row.status,
    reviewers: row.reviewers_json ? JSON.parse(row.reviewers_json) : [],
    conclusion: row.conclusion,
    createdAt: row.created_at,
  }))
  const suggestions = all('SELECT * FROM suggestions WHERE requirement_id = ? ORDER BY created_at DESC LIMIT 20', id).map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    resolutionVersion: row.resolution_version,
    createdAt: row.created_at,
  }))
  const changes = all('SELECT * FROM changes WHERE requirement_id = ? ORDER BY created_at DESC LIMIT 20', id).map((row) => ({
    id: row.id,
    reason: row.reason,
    grade: row.grade,
    status: row.status,
    createdAt: row.created_at,
  }))
  const relations = all('SELECT * FROM dependencies WHERE from_req = ? OR to_req = ?', id, id).map((row) => ({
    id: row.id,
    from: row.from_req,
    to: row.to_req,
  }))
  return {
    requirement,
    project,
    gaps,
    gapLabels: gaps.map((key) => CLARIFY_LABELS[key] || key),
    transitions,
    nextStatuses: nextStatuses(requirement.status, requirement.suspended_from),
    milestones: milestoneView(requirement.milestones || {}),
    proposals,
    pending: listPendingProposals(id),
    events: viewEvents(id),
    sessionId: sessionIdOf(id),
    cost: projectCost(project.id),
    versions,
    prototypes,
    specs,
    reviews,
    suggestions,
    changes,
    relations,
    iter: requirement.iteration_id || null,
  }
}

export async function handleApi({ method = 'GET', pathname = '/', query = {}, body = {}, role } = {}) {
  const actor = resolveActor(role)
  const parts = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)

  try {
    if (method === 'GET' && parts[0] === 'health') {
      ensureBootstrap()
      return ok({ ok: true, version: 1, user: actor, roles: ROLES, roleLabels: ROLE_LABELS })
    }

    if (method === 'GET' && parts[0] === 'meta') {
      return ok({
        stages: STAGES,
        states: STATES,
        exceptions: EXCEPTION_STATES,
        transitions: TRANSITIONS,
        actions: ACTION_NAMES,
        migratedActions: registeredActions(),
        roles: ROLES,
        roleLabels: ROLE_LABELS,
      })
    }

    if (method === 'GET' && parts[0] === 'sessions' && parts.length === 3 && parts[2] === 'requirement') {
      const bound = requirementOfSession(parts[1])
      if (!bound) return fail(404, '该会话没有绑定需求')
      const requirement = getRequirement(bound.requirementId)
      if (!requirement) return fail(404, '需求不存在')
      return ok({
        requirementId: requirement.id,
        code: requirement.code || null,
        title: requirement.title,
        status: requirement.status,
        projectId: requirement.project_id,
        statusLabel: statusLabel(requirement.status),
      })
    }

    if (method === 'GET' && parts[0] === 'sessions') {
      const projectId = query.projectId || null
      return ok({ sessions: listSessions(projectId || undefined) })
    }

    // Fallback for the dev server: the agent bundle registers a richer
    // /pmdesk/api/session/open (it also creates the agent). This kernel-level
    // route only binds the deterministic session id so the UI stays usable
    // when the agent bundle is not loaded (longest-prefix routing keeps the
    // agent bundle in charge at runtime).
    if (method === 'POST' && parts[0] === 'session' && parts[1] === 'open') {
      const requirementId = body.requirementId
      const requirement = requirementId ? getRequirement(requirementId) : null
      if (!requirement) return fail(404, '需求不存在')
      const existing = sessionIdOf(requirement.id)
      const sessionId = existing || 'pmdesk-' + requirement.id
      if (!existing) bindSession(requirement.id, sessionId, actor.id)
      return ok({ sessionId, reused: Boolean(existing), requirementId: requirement.id })
    }

    if (method === 'GET' && parts[0] === 'batches') {
      const projectId = query.projectId || null
      const rows = projectId
        ? all('SELECT * FROM batch_operations WHERE project_id = ? ORDER BY created_at DESC LIMIT 20', projectId)
        : all('SELECT * FROM batch_operations ORDER BY created_at DESC LIMIT 20')
      return ok({
        batches: rows.map((row) => {
          const success = parseJsonSafe(row.success_json, [])
          const failed = parseJsonSafe(row.failed_json, [])
          return {
            id: row.id,
            projectId: row.project_id,
            to: row.target_status,
            effectiveAt: row.effective_at,
            total: success.length + failed.length,
            succeeded: success.length,
            failed: failed.length,
            createdBy: row.created_by,
            createdAt: row.created_at,
          }
        }),
      })
    }

    if (method === 'GET' && parts[0] === 'projects' && parts.length === 1) {
      const projects = listProjectsForUser({ id: actor.id, role: actor.role })
      return ok({ projects, cost: projects.map((project) => projectCost(project.id)) })
    }

    if (parts[0] === 'projects' && parts.length >= 2) {
      const project = getProject(parts[1])
      if (!project) return fail(404, '项目不存在')

      if (method === 'GET' && parts.length === 2) {
        return ok({ project, requirements: listRequirements(project.id, { limit: 200 }), cost: projectCost(project.id) })
      }

      if (parts[2] === 'cost' && method === 'GET') {
        return ok({ cost: projectCost(project.id), sessions: listSessions(project.id) })
      }

      if (parts[2] === 'overview' && method === 'GET') {
        return ok(overview(project.id))
      }

      if (parts[2] === 'pool' && method === 'GET') {
        return ok(pool(project.id, {
          status: query.status || undefined,
          keyword: query.keyword || undefined,
          priority: query.priority || undefined,
          limit: query.limit,
          offset: query.offset,
        }))
      }

      if (parts[2] === 'tracking' && method === 'GET') {
        return ok(tracking(project.id))
      }

      if (parts[2] === 'knowledge' && method === 'GET') {
        return ok(knowledge(project.id))
      }

      if (parts[2] === 'profile') {
        if (method === 'GET') return ok({ profile: projectProfile(project.id) })
        if (method === 'POST' || method === 'PUT') {
          return ok({ profile: updateProjectProfile(project.id, body, actor) })
        }
      }

      if (parts[2] === 'intake' && method === 'POST') {
        return { status: 201, body: intake(project.id, body, actor) }
      }

      if (parts[2] === 'advance-batch' && method === 'POST') {
        return ok(batchAdvance(project.id, body, actor))
      }

      if (parts[2] === 'iterations') {
        if (method === 'GET' && parts.length === 3) {
          return ok({ iterations: listIterations(project.id) })
        }
        if (method === 'POST' && parts.length === 3) {
          const created = createIteration({ projectId: project.id, ...body, actorId: actor.id })
          return { status: 201, body: { iteration: created } }
        }
        if (method === 'GET' && parts.length === 4) {
          return ok(iterationDetail(parts[3]))
        }
        if (method === 'POST' && parts.length === 5 && parts[4] === 'release') {
          return ok(releaseIteration(parts[3], actor))
        }
      }

      if (parts[2] === 'requirements') {
        if (method === 'GET' && parts.length === 3) {
          const rows = listRequirements(project.id, {
            status: query.status || undefined,
            keyword: query.keyword || undefined,
            limit: Number(query.limit) || 200,
            offset: Number(query.offset) || 0,
          })
          return ok({ requirements: rows })
        }
        if (method === 'POST' && parts.length === 3) {
          const created = createRequirement({
            projectId: project.id,
            title: body.title,
            sourceText: body.sourceText || '',
            description: body.description || '',
            originType: body.originType || '会话',
            actorId: actor.id,
          })
          return { status: 201, body: { requirement: created } }
        }
      }
    }

    if (parts[0] === 'requirements' && parts.length >= 2) {
      const requirement = getRequirement(parts[1])
      if (!requirement) return fail(404, '需求不存在')

      if (method === 'GET' && parts.length === 2) {
        return ok(requirementDetail(requirement.id, actor.role))
      }
      if (method === 'GET' && parts[2] === 'workbench') {
        return ok(requirementDetail(requirement.id, actor.role))
      }
      if (method === 'GET' && parts[2] === 'events') {
        return ok({ events: viewEvents(requirement.id) })
      }
      if (method === 'GET' && parts[2] === 'proposals') {
        return ok({ proposals: all('SELECT * FROM proposals WHERE requirement_id = ? ORDER BY created_at DESC LIMIT 50', requirement.id).map(proposalView) })
      }
      if (method === 'POST' && parts[2] === 'proposals') {
        const action = body.action
        if (!ACTION_NAMES.includes(action)) {
          return fail(400, `动作不在封闭清单中：${action}`, { actions: ACTION_NAMES })
        }
        const row = createProposal({
          requirementId: requirement.id,
          action,
          payload: body.payload || {},
          summary: body.summary || '',
          actorId: actor.id,
          sessionId: body.sessionId || sessionIdOf(requirement.id),
          callId: body.callId || null,
          source: 'page',
        })
        return { status: 201, body: { proposal: proposalView(row) } }
      }
      if (method === 'POST' && parts[2] === 'actions') {
        const action = body.action
        if (!ACTION_NAMES.includes(action)) {
          return fail(400, `动作不在封闭清单中：${action}`, { actions: ACTION_NAMES })
        }
        const row = createProposal({
          requirementId: requirement.id,
          action,
          payload: body.payload || {},
          summary: body.summary || '页面直接确认',
          actorId: actor.id,
          sessionId: sessionIdOf(requirement.id),
          source: 'page',
        })
        const applied = applyProposal({ proposalId: row.id, user: actor, role: actor.role })
        return ok(applied)
      }
      if (method === 'GET' && parts[2] === 'relations') {
        const rows = all('SELECT * FROM dependencies WHERE project_id = ? AND (from_req = ? OR to_req = ?)', requirement.project_id, requirement.id, requirement.id)
        return ok({ relations: rows })
      }
      if (parts[2] === 'profile') {
        if (method === 'GET') return ok({ profile: requirementProfile(requirement.id) })
        if (method === 'POST' || method === 'PUT') {
          return ok({ profile: updateRequirementProfile(requirement.id, body, actor) })
        }
      }

      if (parts[2] === 'priority' && method === 'POST') {
        return ok(computePriorityFor(requirement.id, body, actor))
      }
    }

    if (parts[0] === 'specs' && parts.length === 3 && parts[2] === 'html' && method === 'GET') {
      const spec = get('SELECT * FROM specs WHERE id = ?', parts[1])
      if (!spec) return fail(404, '说明书不存在')
      const requirement = get('SELECT * FROM requirements WHERE id = ?', spec.requirement_id)
      if (!requirement) return fail(404, '需求不存在')
      return {
        status: 200,
        raw: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'" },
        body: spec.html || '<!doctype html><html><body><p>说明书正文为空</p></body></html>',
      }
    }

    if (parts[0] === 'reviews' && parts.length === 3 && parts[2] === 'conclude' && method === 'POST') {
      return ok(reviewConclude(parts[1], body, actor))
    }

    if (parts[0] === 'changes' && parts.length === 3 && parts[2] === 'handle' && method === 'POST') {
      return ok(changeHandle(parts[1], body, actor))
    }

    if (parts[0] === 'proposals' && parts.length === 3) {
      const row = getProposal(parts[1])
      if (!row) return fail(404, '提案不存在')
      if (method === 'GET' && parts[2] === 'view') return ok({ proposal: proposalView(row) })
      if (method === 'POST' && parts[2] === 'apply') return ok(applyProposal({ proposalId: row.id, user: actor, role: actor.role }))
      if (method === 'POST' && parts[2] === 'discard') return ok(discardProposal({ proposalId: row.id, user: actor, role: actor.role }))
    }

    if (method === 'GET' && parts[0] === 'requirements' && parts.length === 1) {
      return ok({ requirements: [] })
    }

    return fail(404, '接口不存在')
  } catch (error) {
    const status = Number(error.statusCode) || 500
    if (status >= 500 && !error.statusCode) throw error
    return fail(status, error.message, { code: error.code || null, details: error.details || null })
  }
}

export { API_PREFIX, normalizeRole, gapsOf }
