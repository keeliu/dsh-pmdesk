/**
 * Transport-neutral HTTP handlers for `/pmdesk/api/*`.
 *
 * The DSH host bundle only adapts Node's `IncomingMessage` to this shape, so
 * every route stays testable with `node --test` and no sockets.
 */
import { get, all, dataRoot, logEvent } from './db.mjs'
import { STAGES, EXCEPTION_STATES, STATES, TRANSITIONS, can, statusLabel, statusStage, ROLE_ACTIONS, recordAudit } from './core.mjs'
import { handleV2 } from './services/v2.mjs'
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
  listSessions,
  requirementOfSession,
} from './repo.mjs'
import {
  createProject,
  listProjects,
  projectDetail,
  updateProjectBasics,
  archiveProject,
  restoreProject,
  touchProject,
} from './services/projects.mjs'
import {
  createIteration,
  updateIteration,
  iterationSummaries,
  iterationDetail as iterationDetailFull,
  candidates,
  assignRequirement,
  unassignRequirement,
  closeIteration,
} from './services/iterations.mjs'
import {
  generateIterationSpec,
  publishIterationSpec,
  iterationSpecContent,
  specView,
} from './services/iteration-spec.mjs'
import {
  listDeliverables,
  deliverablesSummary,
  deliverableDetail,
  exportDeliverable,
  downloadExport,
  flowchartContent,
} from './services/deliverables.mjs'
import {
  listSkills,
  importSkillPack,
  saveProjectSkills,
  projectBindings,
  materializeProject,
  sessionSkillFiles,
  skillImportHistory,
  toggleSkill,
  STAGE_KEYS,
  STAGE_LABELS,
} from './services/skills.mjs'
import { ACTION_NAMES, applyProposal, discardProposal, registeredActions, normalizeClarifyValues, clarifyFieldsWithChanges } from './services/proposals.mjs'
import { renderPrototypePage } from './services/prototype-html.mjs'
import { listOutputs, listProjectOutputs, syncRequirementOutputs, readOutput, saveOutput, getOutput } from './services/outputs.mjs'
// Importing the module registers the remaining closed-list handlers.
import './services/actions.mjs'
import { nextStatuses, gateIssues } from './services/status.mjs'
import { milestoneView } from './services/milestones.mjs'
import { resolveActor, ensureBootstrap, ROLES, ROLE_LABELS, normalizeRole } from './identity.mjs'
import {
  overview,
  pool,
  requirementRows,
  setRequirementPeople,
  setRequirementMilestones,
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

function impactOf(text, analysis) {
  const haystack = String(text || '').toLowerCase()
  const impacts = []
  if (!haystack) return impacts
  const functions = analysis && Array.isArray(analysis.functions) ? analysis.functions : []
  for (const entry of functions) {
    const name = typeof entry === 'string' ? entry : entry && entry.name
    if (!name) continue
    if (haystack.includes(String(name).toLowerCase())) impacts.push({ kind: 'function', label: String(name) })
  }
  const rules = analysis && Array.isArray(analysis.rules) ? analysis.rules : []
  for (const entry of rules) {
    const label = typeof entry === 'string' ? entry : entry && (entry.name || entry.title || entry.rule)
    if (!label) continue
    const head = String(label).slice(0, 6).toLowerCase()
    if (head && haystack.includes(head)) impacts.push({ kind: 'rule', label: String(label) })
  }
  return impacts
}

function requirementDossier(id, role) {
  const detail = requirementDetail(id, role)
  if (!detail) return null
  const requirement = detail.requirement
  return {
    requirement,
    project: detail.project,
    basic: {
      code: requirement.code || null,
      title: requirement.title,
      status: requirement.status,
      statusLabel: statusLabel(requirement.status),
      priority: requirement.priority || null,
      iterationId: detail.iter,
      ownerId: requirement.owner_id || null,
      createdAt: requirement.created_at,
      updatedAt: requirement.updated_at,
    },
    levels: { level: requirement.level || 'story', parentId: requirement.parent_requirement_id || null },
    status: { id: requirement.status_id || null, stage: statusStage(requirement.status), stageLabel: STAGE_LABELS[statusStage(requirement.status)] || statusStage(requirement.status) },
    submitter: {
      enterprise: requirement.submit_enterprise || '',
      department: requirement.submit_department || '',
      name: requirement.submitter_name || '',
      position: requirement.submitter_position || '',
      submittedAt: requirement.submitted_at || null,
      stakeholderId: requirement.submitter_stakeholder_id || null,
    },
    roles: requirement.roles || {},
    functions: requirement.functions || [],
    functionDocs: all('SELECT * FROM function_docs WHERE requirement_id = ? ORDER BY created_at ASC', id),
    clarification: requirement.clarification || {},
    requester: requirement.requester || null,
    involvedApps: requirement.involvedApps || [],
    analysis: detail.versions.length ? { version: detail.versions[0].version, analysis: detail.versions[0].analysis } : null,
    flowcharts: detail.flowcharts,
    prototypes: detail.prototypes,
    specs: detail.specs,
    reviews: detail.reviews,
    suggestions: detail.suggestions,
    changes: detail.changes,
    relations: detail.relations,
    milestones: detail.milestones,
    events: detail.events,
    proposals: detail.proposals,
    outputs: detail.outputs,
  }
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
  const latestAnalysis = versions.length ? versions[0].analysis : null
  const suggestions = all('SELECT * FROM suggestions WHERE requirement_id = ? ORDER BY created_at DESC LIMIT 20', id).map((row) => ({
    id: row.id,
    title: row.title,
    detail: row.detail || '',
    expected: row.expected || '',
    status: row.status,
    resolutionVersion: row.resolution_version,
    createdAt: row.created_at,
    impact: impactOf([row.title, row.detail, row.expected].filter(Boolean).join(' '), latestAnalysis),
  }))
  const flowcharts = all('SELECT id, analysis_version, renderer, created_at FROM flowcharts WHERE requirement_id = ? ORDER BY created_at DESC', id).map((row) => ({
    id: row.id,
    analysisVersion: row.analysis_version,
    renderer: row.renderer,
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
  const pendingProposals = listPendingProposals(id)
  const pendingClarifyRow = pendingProposals.find((item) => item.action === 'update_clarification') || null
  const pendingClarify = pendingClarifyRow
    ? (() => {
        const normalized = normalizeClarifyValues(pendingClarifyRow.payload || {})
        return {
          proposalId: pendingClarifyRow.id,
          values: normalized.values,
          ignored: normalized.ignored,
          fields: clarifyFieldsWithChanges(normalized.values, requirement),
        }
      })()
    : null
  return {
    requirement,
    project,
    gaps,
    gapLabels: gaps.map((key) => CLARIFY_LABELS[key] || key),
    transitions,
    nextStatuses: nextStatuses(requirement.status, requirement.suspended_from),
    milestones: milestoneView(requirement.milestones || {}),
    proposals,
    pending: pendingProposals,
    pendingClarify,
    events: viewEvents(id),
    sessionId: sessionIdOf(id),
    cost: projectCost(project.id),
    versions,
    prototypes,
    specs,
    reviews,
    suggestions,
    flowcharts,
    changes,
    relations,
    iter: requirement.iteration_id || null,
    outputs: listOutputs(id),
  }
}

export async function handleApi({ method = 'GET', pathname = '/', query = {}, body = {}, role } = {}) {
  const actor = resolveActor(role)
  const parts = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)

  try {
    if (method === 'GET' && parts[0] === 'health') {
      ensureBootstrap()
      return ok({
        ok: true, version: 1, user: actor, roles: ROLES, roleLabels: ROLE_LABELS,
        dataDir: dataRoot,
        skillCount: get('SELECT COUNT(*) AS n FROM skills')?.n || 0,
        exportCount: get('SELECT COUNT(*) AS n FROM exports')?.n || 0,
      })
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

    if (parts[0] === 'projects' && parts.length === 1) {
      if (method === 'GET') {
        const projects = listProjects({ id: actor.id, role: actor.role }, {
          keyword: query.keyword || '',
          includeArchived: query.includeArchived === '1' || query.includeArchived === 'true',
          sort: query.sort || 'recent',
        })
        return ok({ projects, cost: projects.map((project) => projectCost(project.id)) })
      }
      if (method === 'POST') {
        const created = createProject(body, actor)
        return { status: 201, body: created }
      }
    }

    if (method === 'GET' && parts[0] === 'skills' && parts.length === 1) {
      return ok({
        skills: listSkills(query.projectId || null),
        stages: STAGE_KEYS,
        stageLabels: STAGE_LABELS,
        imports: skillImportHistory(10),
      })
    }

    if (method === 'POST' && parts[0] === 'skills' && parts[1] === 'import') {
      const fileName = String(body.fileName || 'skills.zip')
      const base64 = String(body.base64 || body.contentBase64 || '')
      if (!base64) return fail(400, '缺少技能包内容（base64）')
      const buffer = Buffer.from(base64, 'base64')
      if (!buffer.length) return fail(400, '技能包内容为空')
      if (buffer.length > 50 * 1024 * 1024) return fail(413, '技能包超过 50MB 限制')
      const result = importSkillPack(buffer, { fileName, actor })
      return { status: 201, body: result }
    }

    if (parts[0] === 'skills' && parts.length === 2 && method === 'PATCH') {
      return ok({ skill: toggleSkill(parts[1], body, actor) })
    }

    if (method === 'GET' && parts[0] === 'session' && parts[1] === 'skills') {
      const requirementId = body?.requirementId || query.requirementId
      if (!requirementId) return fail(400, '缺少 requirementId')
      const requirement = getRequirement(requirementId)
      if (!requirement) return fail(404, '需求不存在')
      return ok({ requirementId: requirement.id, projectId: requirement.project_id, skills: sessionSkillFiles(requirement.project_id) })
    }

    if (parts[0] === 'projects' && parts.length >= 2) {
      const project = getProject(parts[1])
      if (!project) return fail(404, '项目不存在')

      if (parts.length === 2) {
        if (method === 'GET') {
          touchProject(project.id, actor)
          return ok(projectDetail(project.id))
        }
        if (method === 'PUT' || method === 'PATCH') {
          return ok({ project: updateProjectBasics(project.id, body, actor) })
        }
      }

      if (parts[2] === 'docs' && method === 'GET') {
        if (parts.length === 3) return ok(listProjectDocs(project.id))
        if (parts[3] === 'content') return ok(readProjectDoc(project.id, query.path))
      }

      if (parts[2] === 'archive' && method === 'POST') {
        return ok({ project: archiveProject(project.id, actor) })
      }

      if (parts[2] === 'restore' && method === 'POST') {
        return ok({ project: restoreProject(project.id, actor) })
      }

      if (parts[2] === 'cost' && method === 'GET') {
        return ok({ cost: projectCost(project.id), sessions: listSessions(project.id) })
      }

      if (parts[2] === 'outputs' && method === 'GET') {
        return ok({ outputs: listProjectOutputs(project.id) })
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

      if (parts[2] === 'skills') {
        if (method === 'GET' && parts.length === 3) {
          return ok({
            projectId: project.id,
            skills: listSkills(project.id),
            bindings: projectBindings(project.id),
            stages: STAGE_KEYS,
            stageLabels: STAGE_LABELS,
          })
        }
        if ((method === 'PUT' || method === 'POST') && parts.length === 3) {
          const saved = saveProjectSkills(project.id, body.bindings || [], actor)
          return ok({ skills: listSkills(project.id), bindings: saved.bindings, materialize: saved.materialize })
        }
        if (method === 'POST' && parts[3] === 'materialize') {
          return ok(materializeProject(project.id))
        }
      }

      if (parts[2] === 'deliverables') {
        if (method === 'GET' && parts.length === 3) {
          return ok(listDeliverables(project.id, {
            kind: query.kind || undefined,
            keyword: query.keyword || undefined,
            requirementId: query.requirementId || undefined,
            iterationId: query.iterationId || undefined,
            limit: query.limit,
            offset: query.offset,
          }))
        }
        if (method === 'GET' && parts[3] === 'summary') {
          return ok(deliverablesSummary(project.id))
        }
        if (method === 'GET' && parts.length === 5) {
          return ok(deliverableDetail(project.id, parts[3], parts[4]))
        }
        if (method === 'POST' && parts.length === 6 && parts[5] === 'export') {
          const exported = exportDeliverable(project.id, parts[3], parts[4], body, actor)
          return {
            status: 201,
            body: {
              exportId: exported.export.id,
              fileName: exported.export.fileName,
              sha256: exported.export.sha256,
              export: exported.export,
            },
          }
        }
      }

      if (parts[2] === 'exports' && parts.length === 5 && parts[4] === 'download' && method === 'GET') {
        const file = downloadExport(parts[3], project.id)
        return {
          status: 200,
          raw: file.headers['content-type'],
          headers: {
            'content-disposition': file.headers['content-disposition'],
            'x-checksum-sha256': file.headers['x-checksum-sha256'],
          },
          body: file.body,
        }
      }

      if (parts[2] === 'iterations') {
        if (method === 'GET' && parts.length === 3) {
          return ok({ iterations: iterationSummaries(project.id) })
        }
        if (method === 'POST' && parts.length === 3) {
          return { status: 201, body: { iteration: createIteration(project.id, body, actor).iteration } }
        }
        if (method === 'GET' && parts.length === 4) {
          return ok(iterationDetailFull(parts[3]))
        }
        if (method === 'PUT' && parts.length === 4) {
          return ok({ iteration: updateIteration(parts[3], body, actor).iteration })
        }
        if (parts.length === 5 && method === 'POST' && parts[4] === 'advance') {
          const ids = all('SELECT id FROM requirements WHERE iteration_id = ?', parts[3]).map((row) => row.id)
          return ok(batchAdvance(project.id, { ids, to: body && body.to, note: body && body.note, effectiveAt: body && body.effectiveAt }, actor))
        }
        if (parts.length === 5) {
          if (method === 'GET' && parts[4] === 'candidates') {
            return ok({ candidates: candidates(project.id, parts[3]) })
          }
          if (method === 'GET' && parts[4] === 'spec') {
            return ok({ spec: iterationDetailFull(parts[3]).specs?.[0] || null })
          }
          if (method === 'POST' && parts[4] === 'spec') {
            return { status: 201, body: { spec: generateIterationSpec(parts[3], actor) } }
          }
          if (method === 'POST' && parts[4] === 'release') {
            return ok(releaseIteration(parts[3], actor))
          }
          if (method === 'POST' && parts[4] === 'close') {
            return ok({ iteration: closeIteration(parts[3], actor).iteration })
          }
          if (method === 'POST' && parts[4] === 'assign') {
            return ok({ detail: assignRequirement(parts[3], body.requirementId, actor) })
          }
        }
      }

      if (parts[2] === 'requirements') {
        if (method === 'GET' && parts.length === 3) {
          return ok(requirementRows(project.id, {
            status: query.status || undefined,
            keyword: query.keyword || undefined,
            iterationId: query.iterationId || undefined,
            level: query.level || undefined,
            ownerId: query.ownerId || undefined,
            limit: Number(query.limit) || 200,
            offset: Number(query.offset) || 0,
          }))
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
      if (method === 'GET' && parts[2] === 'dossier') {
        return ok(requirementDossier(requirement.id, actor.role))
      }
      if (method === 'GET' && parts[2] === 'events') {
        return ok({ events: viewEvents(requirement.id) })
      }
      if ((method === 'PATCH' || method === 'PUT') && parts[2] === 'people') {
        return ok({ people: setRequirementPeople(requirement, body || {}, actor) })
      }
      if ((method === 'PATCH' || method === 'PUT') && parts[2] === 'milestones') {
        return ok({ milestones: setRequirementMilestones(requirement, body || {}, actor) })
      }
      if (parts[2] === 'outputs') {
        if (method === 'GET' && parts.length === 3) {
          return ok({ outputs: listOutputs(requirement.id), sessionId: sessionIdOf(requirement.id) })
        }
        if (method === 'POST' && parts[3] === 'sync') {
          const outputs = syncRequirementOutputs(requirement.id)
          return ok({ outputs, sessionId: sessionIdOf(requirement.id) })
        }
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

      if (parts[2] === 'iteration' && method === 'POST') {
        if (body.iterationId) {
          assignRequirement(body.iterationId, requirement.id, actor)
          return ok({ requirement: getRequirement(requirement.id) })
        }
        if (!requirement.iteration_id) return fail(409, '需求未分配迭代')
        unassignRequirement(requirement.iteration_id, requirement.id, actor)
        return ok({ requirement: getRequirement(requirement.id) })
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

    if (parts[0] === 'iteration-specs' && parts.length >= 2) {
      if (method === 'GET' && parts[2] === 'html') {
        const content = iterationSpecContent(parts[1])
        return {
          status: 200,
          raw: 'text/html; charset=utf-8',
          headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'" },
          body: content.html,
        }
      }
      if (method === 'GET' && parts[2] === 'markdown') {
        const content = iterationSpecContent(parts[1])
        return { status: 200, raw: 'text/markdown; charset=utf-8', body: content.markdown }
      }
      if (method === 'POST' && parts[2] === 'publish') {
        return ok({ spec: publishIterationSpec(parts[1], actor) })
      }
      if (method === 'GET' && parts.length === 2) {
        return ok({ spec: specView(get('SELECT * FROM iteration_specs WHERE id = ?', parts[1])) })
      }
    }

    if (parts[0] === 'flowcharts' && parts.length === 3 && parts[2] === 'html' && method === 'GET') {
      const content = flowchartContent(parts[1])
      return {
        status: 200,
        raw: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'" },
        body: content.html || '<!doctype html><html><body><p>流程图内容为空</p></body></html>',
      }
    }

    if (parts[0] === 'prototypes' && parts.length === 3 && parts[2] === 'html' && method === 'GET') {
      const row = get('SELECT * FROM prototypes WHERE id = ?', parts[1])
      if (!row) return { status: 404, body: { error: '原型不存在' } }
      const rendered = renderPrototypePage({ pages: parseJsonSafe(row.pages_json, []) }, Number((query && query.page) || 0))
      if (rendered.status !== 200) return { status: rendered.status, body: { error: rendered.body, code: rendered.code } }
      return {
        status: 200,
        raw: rendered.raw,
        headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'" },
        body: rendered.body,
      }
    }

    if (parts[0] === 'exports' && parts.length === 3 && parts[2] === 'download' && method === 'GET') {
      const file = downloadExport(parts[1], null)
      return {
        status: 200,
        raw: file.headers['content-type'],
        headers: {
          'content-disposition': file.headers['content-disposition'],
          'x-checksum-sha256': file.headers['x-checksum-sha256'],
        },
        body: file.body,
      }
    }

    if (parts[0] === 'reviews' && parts.length === 3 && parts[2] === 'conclude' && method === 'POST') {
      return ok(reviewConclude(parts[1], body, actor))
    }

    if (parts[0] === 'changes' && parts.length === 3 && parts[2] === 'handle' && method === 'POST') {
      return ok(changeHandle(parts[1], body, actor))
    }

    if (parts[0] === 'outputs' && parts.length === 2) {
      const row = getOutput(parts[1])
      if (!row) return fail(404, '产物文件不存在', { code: 'OUTPUT_MISSING' })
      if (method === 'GET') {
        const doc = readOutput(row.id)
        if (!doc) return fail(404, '产物文件不存在', { code: 'OUTPUT_MISSING' })
        return ok({ output: doc })
      }
      if (method === 'PUT' || method === 'PATCH') {
        if (actor.role !== 'pm' && actor.role !== 'admin') {
          return fail(403, '当前角色无权修改产物文件', { code: 'OUTPUT_FORBIDDEN' })
        }
        const result = saveOutput(row.id, body && body.content, actor, { baseUpdatedAt: body && body.baseUpdatedAt })
        if (!result.ok) {
          const status = result.code === 'OUTPUT_CONFLICT' ? 409 : 400
          return fail(status, result.message, { code: result.code, output: result.output })
        }
        logEvent({
          projectId: row.project_id,
          requirementId: row.requirement_id || undefined,
          type: 'output-edit',
          message: '手动编辑产物：' + (row.label || row.rel_path),
          payload: { outputId: row.id, relPath: row.rel_path, bytes: Buffer.byteLength(String(body.content || ''), 'utf8') },
          actorId: actor.id,
        })
        recordAudit(
          { projectId: row.project_id, user: actor },
          'output.edit',
          'output',
          row.id,
          { updatedAt: row.updated_at, bytes: null },
          { updatedAt: result.output.updatedAt, bytes: Buffer.byteLength(String(body.content || ''), 'utf8') },
        )
        return ok({ output: result.output })
      }
    }

    if (parts[0] === 'proposals' && parts.length === 3) {
      const row = getProposal(parts[1])
      if (!row) return fail(404, '提案不存在')
      if (method === 'GET' && parts[2] === 'view') return ok({ proposal: proposalView(row) })
      if (method === 'POST' && parts[2] === 'apply') return ok(applyProposal({ proposalId: row.id, user: actor, role: actor.role }))
      if (method === 'POST' && parts[2] === 'discard') return ok(discardProposal({ proposalId: row.id, user: actor, role: actor.role }))
    }

    if (method === 'GET' && parts[0] === 'users' && parts.length === 1) {
      const users = all('SELECT id, name, role, title FROM users ORDER BY id')
      return ok({ users, roles: ROLES, roleLabels: ROLE_LABELS, permissions: ROLE_ACTIONS })
    }

    if (method === 'GET' && parts[0] === 'projects' && parts[2] === 'audits') {
      const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200)
      const action = query.action ? String(query.action) : ''
      const rows = action
        ? all('SELECT * FROM audits WHERE project_id = ? AND action = ? ORDER BY created_at DESC LIMIT ?', parts[1], action, limit)
        : all('SELECT * FROM audits WHERE project_id = ? ORDER BY created_at DESC LIMIT ?', parts[1], limit)
      return ok({
        audits: rows.map((row) => ({
          id: row.id,
          action: row.action,
          objectType: row.object_type,
          objectId: row.object_id,
          userId: row.user_id,
          before: parseJsonSafe(row.before_json, null),
          after: parseJsonSafe(row.after_json, null),
          createdAt: row.created_at,
        })),
      })
    }

    if (method === 'GET' && parts[0] === 'requirements' && parts.length === 1) {
      return ok({ requirements: [] })
    }

    // Routes added by the 2026-11-29 project/requirement model change. They only see
    // requests that no earlier branch claimed, so existing semantics keep priority.
    const v2 = await handleV2({ method, parts, query, body, actor, role })
    if (v2) return v2

    return fail(404, '接口不存在')
  } catch (error) {
    const status = Number(error.statusCode) || 500
    if (status >= 500 && !error.statusCode) throw error
    return fail(status, error.message, { code: error.code || null, details: error.details || null })
  }
}

export { API_PREFIX, normalizeRole, gapsOf }

