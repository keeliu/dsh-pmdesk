/**
 * Transport-neutral HTTP handlers for `/pmdesk/api/*`.
 *
 * The DSH host bundle only adapts Node's `IncomingMessage` to this shape, so
 * every route stays testable with `node --test` and no sockets.
 */
import { get, all, dataRoot, logEvent } from './db.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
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
  rebindSession,
  projectCost,
  createRequirement,
  createProposal,
  getProposal,
  listIterations,
  listSessions,
  requirementOfSession,
  specQualitySummary,
  latestSpecQuality,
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
  batchMilestones,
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
  deliverableWord,
  downloadExport,
  flowchartContent,
} from './services/deliverables.mjs'
import {
  listSkills,
  importSkillPack,
  saveProjectSkills,
  projectBindings,
  materializeProject,
  materializeBoundProjects,
  ensureSeedSkills,
  skillPackSummary,
  sessionSkillFiles,
  projectRoot,
  legacyProjectRoot,
  skillImportHistory,
  toggleSkill,
  STAGE_KEYS,
  STAGE_LABELS,
} from './services/skills.mjs'
import { ACTION_NAMES, applyProposal, discardProposal, registeredActions, normalizeClarifyValues, clarifyFieldsWithChanges } from './services/proposals.mjs'
import { projectRequester } from './services/requester.mjs'
import { sessionIdForRequirement } from './services/workspace.mjs'
import { artifactThumbnail } from './services/thumbnails.mjs'
import { renderPrototypePage } from './services/prototype-html.mjs'
import { renderAnalysisHtml } from './services/analysis-html.mjs'
import { renderFilePreview } from './services/preview-render.mjs'
import { injectAnnotation } from './services/page-annotation.mjs'
import { listOutputs, listProjectOutputs, syncRequirementOutputs, readOutput, saveOutput, getOutput } from './services/outputs.mjs'
// Importing the module registers the remaining closed-list handlers.
import './services/actions.mjs'
import { nextStatuses, gateIssues } from './services/status.mjs'
import { milestoneView } from './services/milestones.mjs'
import { listProjectDocs, readProjectDoc, readProjectDocFile, registerDocLink, resolveRequirementDocs, saveProjectDoc, listDocProducts, replaceDocProducts } from './services/project-docs.mjs'
import { knowledgeSnapshot, readDocPage, canExtractText } from './services/knowledge.mjs'
import {
  listKnowledgeSources, rescanKnowledgeSources, searchKnowledge, listWikiPages, getWikiPage,
  wikiThemeTree, wikiPageDiff, saveWikiDraft, publishWikiPage, archiveWikiPage, rollbackWikiPage,
  createWikiJob, listWikiJobs, getWikiJob, startWikiJob, retryWikiJob, cancelWikiJob, publishWikiJobPages,
  askKnowledge, qaFeedback, listQaHistory, listGaps, createGapJob, knowledgeGraph, knowledgeCoverage,
  listAskConversations, getAskConversation, listOntology,
  shareWikiPage, listPageShares, decidePageShare,
} from './services/knowledge-base.mjs'
import { API_VERSION } from './api-version.mjs'
import { listMemory, readMemory, reviseMemoryDoc, memoryRefreshPrompt, memorySnapshot, materialsFor } from './services/memory.mjs'
import { listMemoryProposals, decideMemoryProposals } from './services/memory-proposals.mjs'
import {
  proposeFacts, listFacts, decideFacts, listConflicts, supersedeFact,
  factDocStatus, importExternalFactsDoc, importManualFactsDoc, factHistory, checkFactIndexConsistency,
  listUserFacts, deleteUserFact, exportUserFacts, FACT_SCOPES, FACT_TYPES, FACT_KINDS,
} from './services/memory-facts.mjs'
import { generateLaunchWriteback, listWritebacks, decideWriteback } from './services/memory-writeback.mjs'
import { publishOrgFacts, listOrgPublishes, listOrgFacts, decideOrgPublish, withdrawOrgPublishes, orgPublishSuggestions } from './services/memory-org.mjs'
import { memoryMetrics } from './services/memory-metrics.mjs'
import { remoteVersionInfo, versionInfo } from './services/version.mjs'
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

/**
 * Artifact HTML stays script-free either way; only the embed route lets the
 * same-origin workbench frame it instead of opening a top-level tab.
 */
function htmlCsp(query) {
  const embed = String((query && query.embed) || '') === '1'
  return `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors ${embed ? "'self'" : "'none'"}`
}

/**
 * Prototype pages run inline scripts, so their CSP additionally allows
 * script-src 'unsafe-inline'; every external request stays blocked and the
 * page always opens top-level (never framed).
 */
function prototypeCsp() {
  return `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'`
}

/** One response shape for every unified preview page. */
function previewResponse(rendered, query) {
  const headers = { 'cache-control': 'no-store' }
  if (/^text\/html/i.test(rendered.mime)) {
    headers['content-security-policy'] = rendered.csp === 'prototype' ? prototypeCsp() : htmlCsp(query || {})
  }
  return { status: 200, raw: rendered.mime, headers, body: rendered.body }
}

function previewNotFound(message) {
  return fail(404, message, { code: 'PREVIEW_NOT_FOUND' })
}

/**
 * Canonical annotation pageId for an artifact: the workspace relPath when the
 * file is materialized (matches the `.annotated.html` sibling), falling back to
 * `kind:id` for artifacts without a synced output row.
 */
function artifactAnnoPageId(kind, id, pageIndex) {
  const refId = kind === 'spec' ? `${id}:html`
    : kind === 'prototype' ? `${id}:${pageIndex == null ? 0 : pageIndex}`
      : String(id)
  const row = get('SELECT rel_path FROM output_files WHERE kind = ? AND ref_id = ? LIMIT 1', kind, refId)
  return row && row.rel_path ? row.rel_path : `${kind}:${id}`
}

/**
 * Render one artifact kind for `/previews/artifact/:kind/:id`. `?annotated=1`
 * adds the annotation layer; annotated pages need inline scripts, so they are
 * served with the prototype CSP regardless of the underlying kind.
 */
function artifactPreviewPage(kind, id, query) {
  const annotate = String((query && query.annotated) || '') === '1'
  if (kind === 'spec') {
    const row = get('SELECT * FROM specs WHERE id = ?', id)
    if (!row || !row.html) throw Object.assign(new Error('说明书不存在或正文为空'), { statusCode: 404, code: 'PREVIEW_NOT_FOUND' })
    if (!annotate) return { mime: 'text/html; charset=utf-8', body: row.html }
    return { mime: 'text/html; charset=utf-8', body: injectAnnotation(row.html, { pageId: artifactAnnoPageId(kind, id) }).html, csp: 'prototype' }
  }
  if (kind === 'iteration-spec') {
    const row = get('SELECT * FROM iteration_specs WHERE id = ?', id)
    if (!row || !row.html) throw Object.assign(new Error('迭代说明书不存在或正文为空'), { statusCode: 404, code: 'PREVIEW_NOT_FOUND' })
    if (!annotate) return { mime: 'text/html; charset=utf-8', body: row.html }
    return { mime: 'text/html; charset=utf-8', body: injectAnnotation(row.html, { pageId: artifactAnnoPageId(kind, id) }).html, csp: 'prototype' }
  }
  if (kind === 'flowchart') {
    const row = get('SELECT * FROM flowcharts WHERE id = ?', id)
    if (!row || !row.html) throw Object.assign(new Error('流程图不存在或未渲染'), { statusCode: 404, code: 'PREVIEW_NOT_FOUND' })
    if (!annotate) return { mime: 'text/html; charset=utf-8', body: row.html }
    return { mime: 'text/html; charset=utf-8', body: injectAnnotation(row.html, { pageId: artifactAnnoPageId(kind, id) }).html, csp: 'prototype' }
  }
  if (kind === 'prototype') {
    const row = get('SELECT * FROM prototypes WHERE id = ?', id)
    if (!row) throw Object.assign(new Error('原型不存在'), { statusCode: 404, code: 'PREVIEW_NOT_FOUND' })
    const pages = parseJsonSafe(row.pages_json, []) || []
    const pageIndex = Number((query && query.page) || 0)
    const rendered = renderPrototypePage({
      pages,
      designSpec: parseJsonSafe(row.design_spec_json, null),
    }, pageIndex)
    if (!rendered || rendered.status !== 200 || !rendered.body) {
      throw Object.assign(new Error('原型页面不存在或渲染失败'), { statusCode: 404, code: 'PREVIEW_NOT_FOUND' })
    }
    return {
      mime: 'text/html; charset=utf-8',
      body: annotate ? injectAnnotation(rendered.body, { pageId: artifactAnnoPageId(kind, id, pageIndex) }).html : rendered.body,
      csp: 'prototype',
    }
  }
  if (kind === 'analysis') {
    const row = get(
      'SELECT rv.*, r.code, r.title FROM requirement_versions rv JOIN requirements r ON r.id = rv.requirement_id WHERE rv.id = ?',
      id,
    )
    if (!row) throw Object.assign(new Error('分析版本不存在'), { statusCode: 404, code: 'PREVIEW_NOT_FOUND' })
    const body = renderAnalysisHtml({
      title: row.title + ' · 分析 v' + row.version,
      code: row.code,
      version: row.version,
      createdAt: row.created_at,
      analysis: parseJsonSafe(row.analysis_json, {}),
    })
    return {
      mime: 'text/html; charset=utf-8',
      body: annotate ? injectAnnotation(body, { pageId: artifactAnnoPageId(kind, id) }).html : body,
      csp: annotate ? 'prototype' : undefined,
    }
  }
  throw Object.assign(new Error('该产物类型不支持网页预览：' + kind), {
    statusCode: 400, code: 'PREVIEW_UNSUPPORTED',
  })
}

/** Thumbnail URLs carry a content hash so an artifact edit invalidates caches. */
function thumbUrl(requirementId, kind, artifactId, content, page) {
  const hash = createHash('sha1').update(String(content || '')).digest('hex').slice(0, 12)
  const params = new URLSearchParams({ kind, artifactId, v: hash })
  if (page !== undefined && page !== null) params.set('page', String(page))
  return `${API_PREFIX}/requirements/${encodeURIComponent(requirementId)}/thumbnail?${params.toString()}`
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

function requirementDocs(requirementId) {
  return all(
    'SELECT * FROM requirement_docs WHERE requirement_id = ? ORDER BY created_at ASC, id ASC',
    requirementId,
  ).map((row) => ({
    id: row.id,
    name: row.name,
    relPath: row.rel_path,
    section: row.section,
    sectionLabel: '需求原始材料',
    bytes: 0,
    extractable: canExtractText(path.extname(row.name)),
    createdAt: row.created_at,
  }))
}

function requirementDossier(id, role) {
  const detail = requirementDetail(id, role)
  if (!detail) return null
  const requirement = detail.requirement
  const iteration = (() => {
    if (!requirement.iteration_id) return null
    const row = get('SELECT * FROM iterations WHERE id = ?', requirement.iteration_id)
    if (!row) return null
    const spec = get(
      'SELECT * FROM iteration_specs WHERE iteration_id = ? ORDER BY version DESC LIMIT 1',
      row.id,
    )
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      spec: spec
        ? {
            id: spec.id,
            version: spec.version,
            status: spec.status,
            stale: Boolean(spec.stale),
            createdAt: spec.created_at,
          }
        : null,
    }
  })()
  return {
    requirement,
    project: detail.project,
    transitions: detail.transitions,
    gaps: detail.gaps,
    gapLabels: detail.gapLabels,
    pendingClarify: detail.pendingClarify,
    iteration,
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
    submitter: projectRequester(requirement),
    roles: requirement.roles || {},
    functions: requirement.functions || [],
    functionDocs: all('SELECT * FROM function_docs WHERE requirement_id = ? ORDER BY created_at ASC', id),
    clarification: requirement.clarification || {},
    requester: requirement.requester || null,
    involvedApps: requirement.involvedApps || [],
    docSources: resolveRequirementDocs(detail.project.id, requirement.involvedApps || []),
    attachments: requirementDocs(id),
    analysis: detail.versions.length ? { version: detail.versions[0].version, analysis: detail.versions[0].analysis } : null,
    analysisVersions: (detail.versions || []).map((item) => ({
      version: item.version, note: item.note, createdAt: item.createdAt,
    })),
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
  const prototypes = all('SELECT * FROM prototypes WHERE requirement_id = ? ORDER BY version DESC', id).map((row) => {
    const pages = row.pages_json ? JSON.parse(row.pages_json) : []
    const spec = row.design_spec_json ? JSON.parse(row.design_spec_json) : null
    return {
      id: row.id,
      version: row.version,
      status: row.status,
      analysisVersion: row.analysis_version,
      pages: pages.map((page, index) => ({
        ...page,
        index,
        thumbnailUrl: thumbUrl(id, 'prototype', row.id, JSON.stringify(page), index),
      })),
      pageCount: pages.length,
      designSpec: spec && Array.isArray(spec.applications)
        ? { applications: spec.applications.map((app) => ({ name: app.name, sources: (app.sources || []).length })) }
        : null,
      skillTrace: row.skill_trace_json ? JSON.parse(row.skill_trace_json) : [],
      createdAt: row.created_at,
    }
  })
  const specs = all('SELECT * FROM specs WHERE requirement_id = ? ORDER BY version DESC', id).map((row) => ({
    id: row.id,
    version: row.version,
    status: row.status,
    analysisVersion: row.analysis_version,
    prototypeVersion: row.prototype_version,
    skill: row.skill_slug || '',
    skillVersion: row.skill_version || '',
    quality: specQualitySummary(row.id),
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
  const flowcharts = all('SELECT * FROM flowcharts WHERE requirement_id = ? ORDER BY created_at DESC', id).map((row) => {
    const source = parseJsonSafe(row.source_json, {}) || {}
    return {
      id: row.id,
      title: source.title || `分析版本 V${row.analysis_version} 流程图`,
      analysisVersion: row.analysis_version,
      diagramType: source.diagramType || 'function',
      renderer: row.renderer,
      skill: row.skill_slug || '',
      skillVersion: row.skill_version || '',
      thumbnailUrl: thumbUrl(id, 'flowchart', row.id, row.html),
      createdAt: row.created_at,
    }
  })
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
    attachments: requirementDocs(id),
  }
}

export async function handleApi({ method = 'GET', pathname = '/', query = {}, body = {}, role } = {}) {
  const actor = resolveActor(role)
  const parts = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)

  try {
    if (method === 'GET' && parts[0] === 'health') {
      ensureBootstrap()
      return ok({
        ok: true, version: 1, apiVersion: API_VERSION, user: actor, roles: ROLES, roleLabels: ROLE_LABELS,
        dataDir: dataRoot,
        skillCount: get('SELECT COUNT(*) AS n FROM skills')?.n || 0,
        exportCount: get('SELECT COUNT(*) AS n FROM exports')?.n || 0,
      })
    }

    if (method === 'GET' && parts[0] === 'version') {
      const info = versionInfo()
      if (query.checkRemote === '1') return ok({ ...info, remote: await remoteVersionInfo({ force: true }) })
      return ok({ ...info, remote: await remoteVersionInfo() })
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

    if (parts[0] === 'memory' && parts[1] === 'user') {
      // User-scope memory belongs to the current user alone; project data must
      // never leak into it, and no one else (not even admins) reads it.
      if (method === 'GET' && parts.length === 2) {
        return ok({
          facts: listUserFacts(actor.id, {
            status: query.status ? String(query.status) : 'active',
            limit: query.limit, offset: query.offset,
          }),
        })
      }
      if (method === 'GET' && parts.length === 3 && parts[2] === 'export') {
        return ok(exportUserFacts(actor.id, String(query.format || 'json') === 'md' ? 'md' : 'json'))
      }
      if (method === 'POST' && parts.length === 2) {
        try {
          const result = proposeFacts(null, actor.id, actor.role, body.facts || body.items || [])
          return { status: 201, body: result }
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
      if (method === 'POST' && parts.length === 3 && parts[2] === 'decide') {
        try {
          return ok(decideFacts(null, actor, body))
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
      if (method === 'DELETE' && parts.length === 3) {
        try {
          return ok(deleteUserFact(actor.id, parts[2]))
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
      if (method === 'GET' && parts.length === 4 && parts[3] === 'history') {
        try {
          return ok(factHistory(null, actor.id, parts[2]))
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
    }

    if (parts[0] === 'memory' && parts[1] === 'org') {
      // Org memory is explicitly published with dual approval (pm proposes,
      // admin approves); only authorized members see approved facts.
      if (method === 'GET' && parts.length === 2) {
        if (role !== 'admin' && role !== 'pm') return fail(403, '组织记忆仅对授权成员可见', { code: 'FORBIDDEN' })
        return ok({ facts: listOrgFacts() })
      }
      if (method === 'GET' && parts.length === 3 && parts[2] === 'publishes') {
        if (role !== 'admin' && role !== 'pm') return fail(403, '组织记忆发布记录仅对授权成员可见', { code: 'FORBIDDEN' })
        return ok(listOrgPublishes({
          status: query.status ? String(query.status) : '',
          limit: query.limit, offset: query.offset,
        }))
      }
      if (method === 'GET' && parts.length === 3 && parts[2] === 'suggestions') {
        return ok({ suggestions: orgPublishSuggestions(actor.id) })
      }
      if (method === 'POST' && parts.length === 3 && parts[2] === 'publish') {
        if (role !== 'admin' && role !== 'pm') return fail(403, '只有产品经理或管理员可以发起组织记忆发布', { code: 'FORBIDDEN' })
        try {
          return ok(publishOrgFacts(actor, body))
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
      if (method === 'POST' && parts.length === 5 && parts[2] === 'publishes' && parts[4] === 'decide') {
        if (role !== 'admin') return fail(403, '组织记忆审批仅限组织管理员', { code: 'FORBIDDEN' })
        try {
          return ok(decideOrgPublish(actor, parts[3], body))
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
      if (method === 'POST' && parts.length === 3 && parts[2] === 'withdraw') {
        if (role !== 'admin') return fail(403, '组织记忆撤回仅限组织管理员', { code: 'FORBIDDEN' })
        try {
          return ok(withdrawOrgPublishes(actor, body))
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
        }
      }
    }

    if (method === 'GET' && parts[0] === 'previews') {
      try {
        if (parts[1] === 'artifact' && parts.length === 4) {
          return previewResponse(artifactPreviewPage(parts[2], parts[3], query), query)
        }
        if (parts[1] === 'output' && parts.length === 3) {
          const row = getOutput(parts[2])
          if (!row) return previewNotFound('产物文件不存在')
          let buffer
          try {
            buffer = fs.readFileSync(row.abs_path)
          } catch {
            return previewNotFound('产物文件在磁盘上已缺失')
          }
          const ext = path.extname(row.rel_path || row.abs_path || '').toLowerCase()
          const rendered = renderFilePreview({
            name: path.basename(row.rel_path || row.abs_path || ''),
            ext,
            buffer,
            title: row.label || '',
          })
          if (/^text\/html/i.test(rendered.mime) && String(query.annotated) === '1') {
            rendered.body = injectAnnotation(String(rendered.body), { pageId: row.rel_path || `output:${parts[2]}` }).html
            rendered.csp = 'prototype'
          }
          return previewResponse(rendered, query)
        }
        if (parts[1] === 'doc' && parts.length === 2) {
          const projectId = String(query.projectId || '')
          if (!projectId) return fail(400, '缺少 projectId', { code: 'PREVIEW_PROJECT_REQUIRED' })
          const project = get('SELECT id FROM projects WHERE id = ?', projectId)
          if (!project) return fail(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' })
          const file = readProjectDocFile(projectId, String(query.path || ''), { applicationId: query.applicationId || undefined })
          return previewResponse(renderFilePreview({
            name: file.name,
            ext: path.extname(file.relPath).toLowerCase(),
            buffer: file.body,
            title: file.name,
          }), query)
        }
        if (parts[1] === 'memory' && parts.length === 2) {
          const projectId = String(query.projectId || '')
          const kind = String(query.kind || '')
          if (!projectId) return fail(400, '缺少 projectId', { code: 'PREVIEW_PROJECT_REQUIRED' })
          const hit = readMemory(projectId, kind, { applicationId: query.applicationId || undefined })
          if (!hit.doc || hit.content === null) return previewNotFound('记忆文档尚未生成')
          return previewResponse(renderFilePreview({
            name: hit.doc.title + '.md',
            ext: '.md',
            buffer: Buffer.from(hit.content, 'utf8'),
            title: hit.doc.label,
          }), query)
        }
        return fail(404, '预览地址不存在', { code: 'PREVIEW_ROUTE_UNKNOWN' })
      } catch (error) {
        const pathCodes = ['DOC_PATH_UNSAFE', 'DOC_PATH_NOT_ALLOWED', 'DOC_PATH_REQUIRED']
        const code = pathCodes.includes(error.code) ? 'PREVIEW_PATH_INVALID' : (error.code || 'PREVIEW_FAILED')
        return fail(error.statusCode || 400, error.message, { code })
      }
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
      const root = projectRoot(requirement.project_id)
      const legacy = legacyProjectRoot(requirement.project_id)
      const moved = root !== legacy
      const existing = sessionIdOf(requirement.id)
      const boundRow = existing ? get('SELECT cwd FROM requirement_sessions WHERE requirement_id = ?', requirement.id) : null
      let sessionId = existing || sessionIdForRequirement(requirement.project_id, requirement.id)
      if (existing && moved && (!boundRow || !boundRow.cwd || boundRow.cwd !== root)) {
        sessionId = sessionIdForRequirement(requirement.project_id, requirement.id)
        rebindSession(requirement.id, sessionId, actor.id, root)
      } else if (!existing) {
        bindSession(requirement.id, sessionId, actor.id, root)
      }
      return ok({ sessionId, cwd: root, reused: Boolean(existing) && sessionId === existing, requirementId: requirement.id })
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
        pack: skillPackSummary(),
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
      const materialize = result.skills.length ? materializeBoundProjects() : { projects: [], failed: [] }
      return { status: 201, body: { ...result, materializedProjects: materialize.projects, materializeFailed: materialize.failed, pack: skillPackSummary() } }
    }

    if (method === 'POST' && parts[0] === 'skills' && parts[1] === 'sync') {
      const sync = ensureSeedSkills()
      const materialize = sync.materialize || materializeBoundProjects()
      return ok({ sync, materializedProjects: materialize.projects, materializeFailed: materialize.failed, pack: skillPackSummary() })
    }

    if (parts[0] === 'skills' && parts.length === 2 && method === 'PATCH') {
      return ok({ skill: toggleSkill(parts[1], body, actor) })
    }

    if (method === 'GET' && parts[0] === 'session' && parts[1] === 'skills') {
      const requirementId = body?.requirementId || query.requirementId
      if (!requirementId) return fail(400, '缺少 requirementId')
      const requirement = getRequirement(requirementId)
      if (!requirement) return fail(404, '需求不存在')
      return ok({
        requirementId: requirement.id,
        projectId: requirement.project_id,
        cwd: projectRoot(requirement.project_id),
        skills: sessionSkillFiles(requirement.project_id),
      })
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
        const applicationId = query.applicationId || query.appId || null
        if (parts.length === 3) {
          const session = get(
            `SELECT rs.session_id FROM requirement_sessions rs
               JOIN requirements r ON r.id = rs.requirement_id
              WHERE r.project_id = ? ORDER BY rs.created_at DESC LIMIT 1`,
            project.id,
          )
          return ok({ ...listProjectDocs(project.id, { applicationId }), sessionId: session?.session_id || null })
        }
        if (parts[3] === 'content') return ok(readProjectDoc(project.id, query.path, { applicationId }))
        if (parts[3] === 'extract') {
          const parsePageNumber = (name) => {
            if (query[name] === undefined || query[name] === '') return null
            const raw = String(query[name])
            if (!/^\d+$/.test(raw)) return 'invalid'
            return Number(raw)
          }
          const limitRaw = parsePageNumber('limit')
          const offsetRaw = parsePageNumber('offset')
          if (limitRaw === 'invalid' || (limitRaw !== null && limitRaw < 1)) {
            return fail(400, 'limit 必须是正整数', { code: 'DOC_LIMIT_INVALID' })
          }
          if (offsetRaw === 'invalid' || (offsetRaw !== null && offsetRaw < 0)) {
            return fail(400, 'offset 必须是非负整数', { code: 'DOC_OFFSET_INVALID' })
          }
          const limit = Math.min(Math.max(limitRaw === null ? 70000 : limitRaw, 1), 200000)
          const offset = offsetRaw === null ? 0 : Math.min(offsetRaw, 100000000)
          const result = readDocPage(project.id, String(query.path || ''), {
            limit,
            offset,
            heading: query.heading !== undefined ? String(query.heading) : '',
          })
          if (result.error === '路径无效') return fail(400, '文档路径无效', { code: 'DOC_PATH_INVALID' })
          return ok(result)
        }
        if (parts[3] === 'file') {
          try {
            const file = readProjectDocFile(project.id, query.path, { applicationId })
            return {
              status: 200,
              raw: file.mime,
              headers: {
                'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
                'cache-control': 'no-store',
              },
              body: file.body,
            }
          } catch (error) {
            return { status: error.statusCode || 400, body: { error: error.message, code: error.code } }
          }
        }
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

      if (parts[2] === 'knowledge') {
        if (method === 'GET' && parts.length === 3) {
          // Legacy aggregates (items/counts) keep the old knowledge panel working;
          // the snapshot adds uploads, shipped requirements and baseline drafts.
          return ok({ ...knowledge(project.id), ...knowledgeSnapshot(project.id, { text: query.text === '1', totalLimit: Number(query.budget) || undefined }) })
        }
        if (method === 'GET' && parts[3] === 'sources') {
          try {
            const result = listKnowledgeSources(project.id, {
              origin: query.origin ? String(query.origin) : '',
              applicationId: query.applicationId ? String(query.applicationId) : '',
              status: query.status ? String(query.status) : '',
              limit: query.limit,
              offset: query.offset,
            })
            return ok({ sources: result.items, total: result.total, limit: result.limit, offset: result.offset })
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts[3] === 'sources' && parts[4] === 'rescan') {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权扫描知识库', { code: 'FORBIDDEN' })
          try {
            return ok(rescanKnowledgeSources(project.id, actor))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'search') {
          try {
            return ok(searchKnowledge(project.id, {
              q: query.q ? String(query.q) : '',
              applicationId: query.applicationId ? String(query.applicationId) : '',
              pageType: query.pageType ? String(query.pageType) : '',
              origin: query.origin ? String(query.origin) : '',
              from: query.from ? String(query.from) : '',
              to: query.to ? String(query.to) : '',
              limit: query.limit,
            }))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts[3] === 'ask' && parts.length === 4) {
          try {
            return ok(askKnowledge(project.id, { question: body.question, applicationId: body.applicationId || null, conversationId: body.conversationId || null }, actor))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'ask' && parts[4] === 'conversations' && parts.length === 5) {
          return ok({ conversations: listAskConversations(project.id) })
        }
        if (method === 'GET' && parts[3] === 'ask' && parts[4] === 'conversations' && parts.length === 6) {
          try {
            return ok({ conversation: getAskConversation(project.id, parts[5]) })
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'ontology') {
          return ok(listOntology(project.id))
        }
        if (method === 'GET' && parts[3] === 'ask' && parts[4] === 'history') {
          return ok({ history: listQaHistory(project.id, { limit: query.limit }) })
        }
        if (method === 'POST' && parts[3] === 'ask' && parts.length === 6 && parts[5] === 'feedback') {
          try {
            return ok(qaFeedback(project.id, parts[4], { helpful: body.helpful }))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'gaps') {
          return ok({ gaps: listGaps(project.id, { status: query.status ? String(query.status) : '' }) })
        }
        if (method === 'POST' && parts[3] === 'gaps' && parts.length === 6 && parts[5] === 'job') {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权创建编译任务', { code: 'FORBIDDEN' })
          try {
            return ok({ job: createGapJob(project.id, parts[4], actor) })
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'graph') {
          return ok(knowledgeGraph(project.id, {
            seed: query.seed ? String(query.seed) : '',
            depth: query.depth,
            types: query.types ? String(query.types) : '',
          }))
        }
        if (method === 'GET' && parts[3] === 'coverage') {
          return ok(knowledgeCoverage(project.id))
        }
      }

      if (parts[2] === 'wiki') {
        if (method === 'GET' && parts[3] === 'pages' && parts.length === 4) {
          if (query.tree === '1') return ok({ tree: wikiThemeTree(project.id) })
          return ok({ pages: listWikiPages(project.id, {
            status: query.status ? String(query.status) : '',
            pageType: query.pageType ? String(query.pageType) : '',
            applicationId: query.applicationId ? String(query.applicationId) : '',
            q: query.q ? String(query.q) : '',
            includeShared: true,
          }) })
        }
        if (method === 'GET' && parts[3] === 'pages' && parts.length === 5) {
          try {
            return ok({ page: getWikiPage(project.id, parts[4]) })
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'pages' && parts.length === 6 && parts[5] === 'diff') {
          try {
            return ok(wikiPageDiff(project.id, parts[4], { from: query.from, to: query.to }))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts[3] === 'pages' && parts.length === 6) {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权维护 Wiki 页面', { code: 'FORBIDDEN' })
          try {
            if (parts[5] === 'publish') return ok({ page: publishWikiPage(project.id, parts[4], actor) })
            if (parts[5] === 'archive') return ok({ page: archiveWikiPage(project.id, parts[4], actor) })
            if (parts[5] === 'rollback') return ok({ page: rollbackWikiPage(project.id, parts[4], { version: body.version }, actor) })
            if (parts[5] === 'share') {
              if (role !== 'admin') return fail(403, '只有项目管理员可以发起跨项目发布', { code: 'FORBIDDEN' })
              return ok(shareWikiPage(project.id, parts[4], { targetProjectId: body.targetProjectId, scope: body.scope }, actor))
            }
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts[3] === 'drafts') {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权保存页面草稿', { code: 'FORBIDDEN' })
          try {
            return ok(saveWikiDraft(project.id, body, actor))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'shares' && parts.length === 4) {
          return ok(listPageShares(project.id))
        }
        if (method === 'POST' && parts[3] === 'shares' && parts.length === 6 && parts[5] === 'decide') {
          if (role !== 'admin') return fail(403, '只有项目管理员可以处理跨项目发布', { code: 'FORBIDDEN' })
          try {
            return ok(decidePageShare(project.id, parts[4], { approve: body.approve, reason: body.reason }, actor))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts[3] === 'jobs' && parts.length === 4) {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权创建编译任务', { code: 'FORBIDDEN' })
          try {
            return ok({ job: createWikiJob(project.id, {
              trigger: body.trigger || 'manual',
              sourceIds: body.sourceIds,
              pageIds: body.pageIds,
              applicationId: body.applicationId || null,
            }, actor) })
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts[3] === 'jobs' && parts.length === 4) {
          return ok({ jobs: listWikiJobs(project.id, { status: query.status ? String(query.status) : '' }) })
        }
        if (method === 'GET' && parts[3] === 'jobs' && parts.length === 5) {
          try {
            return ok({ job: getWikiJob(project.id, parts[4]) })
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts[3] === 'jobs' && parts.length === 6) {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权操作编译任务', { code: 'FORBIDDEN' })
          try {
            if (parts[5] === 'start') return ok({ job: startWikiJob(project.id, parts[4], body.sessionId || null) })
            if (parts[5] === 'retry') return ok({ job: retryWikiJob(project.id, parts[4]) })
            if (parts[5] === 'cancel') return ok({ job: cancelWikiJob(project.id, parts[4], actor) })
            if (parts[5] === 'publish') return ok(publishWikiJobPages(project.id, parts[4], actor))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
      }

      if (parts[2] === 'memory') {
        const memoryApplicationId = query.applicationId ? String(query.applicationId) : null
        if (method === 'GET' && parts.length === 4 && parts[3] === 'metrics') {
          if (!can(actor.role, 'requirement.view')) return fail(403, '无权查看记忆指标', { code: 'FORBIDDEN' })
          return ok(memoryMetrics(project.id, { from: query.from, to: query.to }))
        }
        if (method === 'GET' && parts.length === 3) {
          const snapshot = memorySnapshot(project.id, { withContent: false, applicationId: memoryApplicationId })
          return ok({
            memory: listMemory(project.id, { applicationId: memoryApplicationId }),
            applicationId: memoryApplicationId,
            stale: snapshot.stale,
            snapshot,
          })
        }
        if (parts.length >= 4 && parts[3] === 'facts') {
          if (method === 'GET' && parts.length === 4) {
            return ok(listFacts(project.id, {
              scope: query.scope ? String(query.scope) : '',
              applicationId: query.applicationId !== undefined ? String(query.applicationId) : memoryApplicationId,
              iterationId: query.iterationId ? String(query.iterationId) : '',
              kind: query.kind ? String(query.kind) : '',
              factType: query.factType ? String(query.factType) : '',
              status: query.status ? String(query.status) : '',
              keyword: query.keyword ? String(query.keyword) : '',
              limit: query.limit, offset: query.offset,
            }))
          }
          if (method === 'POST' && parts.length === 4) {
            try {
              const result = proposeFacts(project.id, actor.id, actor.role, body.facts || body.items || [])
              return { status: 201, body: result }
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
          if (method === 'GET' && parts.length === 5 && parts[4] === 'conflicts') {
            return ok({ conflicts: listConflicts(project.id) })
          }
          if (method === 'POST' && parts.length === 5 && parts[4] === 'decide') {
            if (role !== 'admin' && role !== 'pm') return fail(403, '只有产品经理或管理员可以确认事实', { code: 'FORBIDDEN' })
            try {
              return ok(decideFacts(project.id, actor, body))
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
          if (method === 'POST' && parts.length === 6 && parts[5] === 'supersede') {
            if (role !== 'admin' && role !== 'pm') return fail(403, '只有产品经理或管理员可以使事实失效', { code: 'FORBIDDEN' })
            try {
              return ok(supersedeFact(project.id, actor, parts[4], body && body.supersededBy ? String(body.supersededBy) : null))
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
          if (method === 'GET' && parts.length === 5 && parts[4] === 'doc') {
            try {
              return ok(factDocStatus(project.id, memoryApplicationId))
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
          if (method === 'POST' && parts.length === 6 && parts[4] === 'doc' && parts[5] === 'import-external') {
            try {
              return ok(importExternalFactsDoc(project.id, memoryApplicationId, actor))
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
          if (method === 'POST' && parts.length === 6 && parts[4] === 'doc' && parts[5] === 'import-manual') {
            try {
              return ok(importManualFactsDoc(project.id, memoryApplicationId, actor))
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
          if (method === 'GET' && parts.length === 6 && parts[5] === 'history') {
            try {
              return ok(factHistory(project.id, actor.id, parts[4]))
            } catch (error) {
              return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
            }
          }
        }
        if (method === 'GET' && parts.length === 4 && parts[3] === 'fact-meta') {
          return ok({ scopes: FACT_SCOPES, factTypes: FACT_TYPES, kinds: FACT_KINDS })
        }
        if (method === 'GET' && parts.length === 4 && parts[3] === 'proposals') {
          return ok(listMemoryProposals(project.id, {
            applicationId: memoryApplicationId,
            kind: query.kind ? String(query.kind) : '',
            status: query.status ? String(query.status) : 'pending',
            limit: query.limit,
            offset: query.offset,
          }))
        }
        if (method === 'POST' && parts.length === 5 && parts[3] === 'proposals' && parts[4] === 'decide') {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权确认记忆', { code: 'FORBIDDEN' })
          try {
            return ok(decideMemoryProposals(project.id, body, actor, actor?.role || ''))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code })
          }
        }
        if (parts.length === 4 && parts[3] === 'consistency') {
          if (method === 'GET') {
            return ok(checkFactIndexConsistency(project.id))
          }
          if (method === 'POST') {
            if (role !== 'admin' && role !== 'pm') return fail(403, '只有产品经理或管理员可以修复索引一致性', { code: 'FORBIDDEN' })
            return ok(checkFactIndexConsistency(project.id, { fix: true }))
          }
        }
        if (parts.length === 4 && parts[3] === 'writebacks' && method === 'GET') {
          return ok({
            writebacks: listWritebacks(project.id, {
              requirementId: query.requirementId ? String(query.requirementId) : '',
              status: query.status ? String(query.status) : '',
              iterationId: query.iterationId ? String(query.iterationId) : '',
            }),
          })
        }
        if (parts.length === 4 && parts[3] === 'writebacks' && method === 'POST') {
          if (role !== 'admin' && role !== 'pm') return fail(403, '只有产品经理或管理员可以生成回写提案', { code: 'FORBIDDEN' })
          try {
            return ok(generateLaunchWriteback(project.id, String(body.requirementId || ''), actor, {
              reason: body.reason ? String(body.reason).slice(0, 500) : '',
            }))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (parts.length === 6 && parts[3] === 'writebacks' && parts[5] === 'decide' && method === 'POST') {
          if (role !== 'admin' && role !== 'pm') return fail(403, '只有产品经理或管理员可以确认回写提案', { code: 'FORBIDDEN' })
          try {
            return ok(decideWriteback(project.id, actor, parts[4], body))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'GET' && parts.length === 5 && parts[4] === 'materials') {
          return ok({ materials: materialsFor(project.id, parts[3], memoryApplicationId) })
        }
        if (method === 'GET' && parts.length === 4) {
          return ok(readMemory(project.id, parts[3], { applicationId: memoryApplicationId }))
        }
        if (method === 'POST' && parts.length === 4 && parts[3] !== 'refresh') {
          if (!can(actor.role, 'project.edit')) return fail(403, '无权修订记忆文档', { code: 'FORBIDDEN' })
          try {
            return ok(reviseMemoryDoc(project.id, {
              kind: parts[3],
              applicationId: body.applicationId || memoryApplicationId,
              content: body.content,
              baseHash: body.baseHash,
            }, actor))
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code, details: error.details })
          }
        }
        if (method === 'POST' && parts.length === 4 && parts[3] === 'refresh') {
          const typedApplicationId = body.applicationId || memoryApplicationId
          return ok({
            memory: listMemory(project.id, { applicationId: typedApplicationId }),
            ...memoryRefreshPrompt(project.id, { applicationId: typedApplicationId }),
          })
        }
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

      if (parts[2] === 'docs' && method === 'POST' && parts[3] === 'upload') {
        if (!can(actor.role, 'project.edit')) return fail(403, '无权上传文档', { code: 'FORBIDDEN' })
        try {
          const doc = saveProjectDoc(project.id, {
            section: body.section,
            applicationId: body.applicationId || null,
            name: body.name,
            contentBase64: body.contentBase64,
            productIds: Array.isArray(body.productIds) ? body.productIds : [],
          })
          recordAudit(
            { projectId: project.id, user: actor },
            'project.doc.upload',
            'project',
            project.id,
            null,
            { section: doc.section, relPath: doc.relPath, bytes: doc.bytes, productIds: doc.productIds },
          )
          return { status: 201, body: { doc } }
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code })
        }
      }

      if (parts[2] === 'doc-links' && method === 'POST') {
        if (!can(actor.role, 'project.edit')) return fail(403, '无权登记链接', { code: 'FORBIDDEN' })
        try {
          const link = registerDocLink(project.id, {
            applicationId: body.applicationId || null,
            url: body.url,
            title: body.title,
            productIds: Array.isArray(body.productIds) ? body.productIds : [],
          })
          recordAudit(
            { projectId: project.id, user: actor },
            'project.doc.link',
            'project',
            project.id,
            null,
            { relPath: link.relPath, url: link.url, productIds: link.productIds },
          )
          return { status: 201, body: { link } }
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code })
        }
      }

      if (parts[2] === 'doc-products') {
        if (!can(actor.role, 'project.edit') && method !== 'GET') return fail(403, '无权维护文档关联', { code: 'FORBIDDEN' })
        try {
          if (method === 'GET') {
            return ok(listDocProducts(project.id, query.relPath ? String(query.relPath) : ''))
          }
          if (method === 'PUT') {
            return ok(replaceDocProducts(project.id, { relPath: body.relPath, productIds: body.productIds }, actor))
          }
        } catch (error) {
          return fail(error.statusCode || 400, error.message, { code: error.code })
        }
      }

      if (parts[2] === 'deliverables') {
        if (method === 'GET' && parts.length === 3) {
          return ok(listDeliverables(project.id, {
            kind: query.kind || undefined,
            category: query.category || 'all',
            keyword: query.keyword || undefined,
            pm: query.pm || undefined,
            from: query.from || undefined,
            to: query.to || undefined,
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
        if (method === 'GET' && parts.length === 6 && parts[5] === 'html') {
          const kind = parts[3]
          const id = parts[4]
          let html = ''
          if (kind === 'spec') {
            const row = get(
              'SELECT s.* FROM specs s JOIN requirements r ON r.id = s.requirement_id WHERE s.id = ? AND r.project_id = ?',
              id, project.id,
            )
            if (row) html = row.html || '<!doctype html><html><body><p>说明书正文为空</p></body></html>'
          } else if (kind === 'iteration-spec') {
            const row = get(
              'SELECT s.* FROM iteration_specs s JOIN iterations i ON i.id = s.iteration_id WHERE s.id = ? AND i.project_id = ?',
              id, project.id,
            )
            if (row) {
              try {
                html = iterationSpecContent(id).html
              } catch {
                html = ''
              }
            }
          } else if (kind === 'flowchart') {
            const row = get(
              'SELECT f.* FROM flowcharts f JOIN requirements r ON r.id = f.requirement_id WHERE f.id = ? AND r.project_id = ?',
              id, project.id,
            )
            if (row) html = row.html || '<!doctype html><html><body><p>流程图内容为空</p></body></html>'
          } else if (kind === 'prototype') {
            const row = get(
              'SELECT p.* FROM prototypes p JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ? AND r.project_id = ?',
              id, project.id,
            )
            if (row) {
              const rendered = renderPrototypePage({
                pages: parseJsonSafe(row.pages_json, []),
                designSpec: parseJsonSafe(row.design_spec_json, null),
              }, Number((query && query.page) || 0))
              html = rendered.status === 200 ? rendered.body : ''
            }
          } else if (kind === 'analysis') {
            const row = get(
              'SELECT rv.*, r.code, r.title FROM requirement_versions rv JOIN requirements r ON r.id = rv.requirement_id WHERE rv.id = ? AND r.project_id = ?',
              id, project.id,
            )
            if (row) {
              html = renderAnalysisHtml({
                title: row.title + ' · 分析 v' + row.version,
                code: row.code,
                version: row.version,
                createdAt: row.created_at,
                analysis: parseJsonSafe(row.analysis_json, {}),
              })
            }
          } else {
            return fail(400, '该交付物类型不支持网页预览', { code: 'DELIVERABLE_HTML_UNSUPPORTED', kind })
          }
          if (!html) return fail(404, '交付物不存在或内容为空', { code: 'DELIVERABLE_NOT_FOUND' })
          return {
            status: 200,
            raw: 'text/html; charset=utf-8',
            headers: { 'content-security-policy': kind === 'prototype' ? prototypeCsp() : htmlCsp(query) },
            body: html,
          }
        }
        if (method === 'GET' && parts.length === 6 && parts[5] === 'word') {
          try {
            const file = await deliverableWord(project.id, parts[3], parts[4])
            return {
              status: 200,
              raw: file.contentType,
              headers: { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}` },
              body: file.body,
            }
          } catch (error) {
            return fail(error.statusCode || 400, error.message, { code: error.code })
          }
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
        if (parts.length === 5 && method === 'POST' && parts[4] === 'milestones') {
          return ok(batchMilestones(parts[3], body || {}, actor))
        }
        if (parts.length === 5) {
          if (method === 'GET' && parts[4] === 'candidates') {
            return ok({ candidates: candidates(project.id, parts[3]) })
          }
          if (method === 'GET' && parts[4] === 'spec') {
            return ok({ spec: iterationDetailFull(parts[3]).specs?.[0] || null })
          }
          if (method === 'POST' && parts[4] === 'spec') {
            return { status: 201, body: { spec: await generateIterationSpec(parts[3], actor) } }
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
            app: query.app || undefined,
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
            attachments: Array.isArray(body.attachments) ? body.attachments : [],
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
      if (method === 'GET' && parts[2] === 'thumbnail') {
        const kind = String(query.kind || '')
        const artifactId = String(query.artifactId || '')
        if (!['flowchart', 'prototype'].includes(kind) || !artifactId) {
          return fail(400, '缩略图参数无效：需要 kind=flowchart|prototype 与 artifactId', { code: 'THUMBNAIL_PARAMS' })
        }
        try {
          const { buffer } = await artifactThumbnail(requirement, {
            kind,
            artifactId,
            page: query.page === undefined ? 0 : Number(query.page),
          })
          return {
            status: 200,
            raw: 'image/png',
            headers: {
              'cache-control': 'private, max-age=3600',
              'content-length': String(buffer.length),
            },
            body: buffer,
          }
        } catch (error) {
          return fail(error.statusCode || 500, error.message, { code: error.code || null })
        }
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
        let row
        try {
          row = createProposal({
            requirementId: requirement.id,
            action,
            payload: body.payload || {},
            summary: body.summary || '',
            actorId: actor.id,
            sessionId: body.sessionId || sessionIdOf(requirement.id),
            callId: body.callId || null,
            source: 'page',
          })
        } catch (error) {
          return fail(error.statusCode || 500, error.message, { code: error.code || null, details: error.details || null })
        }
        return { status: 201, body: { proposal: proposalView(row) } }
      }
      if (method === 'POST' && parts[2] === 'actions') {
        const action = body.action
        if (!ACTION_NAMES.includes(action)) {
          return fail(400, `动作不在封闭清单中：${action}`, { actions: ACTION_NAMES })
        }
        let row
        try {
          row = createProposal({
            requirementId: requirement.id,
            action,
            payload: body.payload || {},
            summary: body.summary || '页面直接确认',
            actorId: actor.id,
            sessionId: sessionIdOf(requirement.id),
            source: 'page',
          })
        } catch (error) {
          return fail(error.statusCode || 500, error.message, { code: error.code || null, details: error.details || null })
        }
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
        headers: { 'content-security-policy': htmlCsp(query) },
        body: spec.html || '<!doctype html><html><body><p>说明书正文为空</p></body></html>',
      }
    }

    if (parts[0] === 'iteration-specs' && parts.length >= 2) {
      if (method === 'GET' && parts[2] === 'html') {
        const content = iterationSpecContent(parts[1])
        return {
          status: 200,
          raw: 'text/html; charset=utf-8',
          headers: { 'content-security-policy': htmlCsp(query) },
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
        headers: { 'content-security-policy': htmlCsp(query) },
        body: content.html || '<!doctype html><html><body><p>流程图内容为空</p></body></html>',
      }
    }

    if (parts[0] === 'prototypes' && parts.length === 3 && parts[2] === 'html' && method === 'GET') {
      const row = get('SELECT * FROM prototypes WHERE id = ?', parts[1])
      if (!row) return { status: 404, body: { error: '原型不存在' } }
      const rendered = renderPrototypePage({
        pages: parseJsonSafe(row.pages_json, []),
        designSpec: parseJsonSafe(row.design_spec_json, null),
      }, Number((query && query.page) || 0))
      if (rendered.status !== 200) return { status: rendered.status, body: { error: rendered.body, code: rendered.code } }
      return {
        status: 200,
        raw: rendered.raw,
        headers: { 'content-security-policy': prototypeCsp() },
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
      const offset = Math.min(Math.max(Number(query.offset) || 0, 0), 100000)
      const action = query.action ? String(query.action) : ''
      const total = action
        ? (get('SELECT COUNT(*) AS c FROM audits WHERE project_id = ? AND action = ?', parts[1], action)?.c || 0)
        : (get('SELECT COUNT(*) AS c FROM audits WHERE project_id = ?', parts[1])?.c || 0)
      const rows = action
        ? all('SELECT * FROM audits WHERE project_id = ? AND action = ? ORDER BY created_at DESC LIMIT ? OFFSET ?', parts[1], action, limit, offset)
        : all('SELECT * FROM audits WHERE project_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?', parts[1], limit, offset)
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
        total,
        limit,
        offset,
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

