/**
 * Deterministic handlers for the remaining closed action list.
 *
 * Each handler runs only after a human confirms the proposal. They write the
 * artifact tables (analysis versions, prototypes, specs, reviews, suggestions,
 * changes), never call a model, and reject state that the OpenSpec baselines do
 * not allow.
 */
import { now, parseJson, logEvent, run, get, all, uid } from '../db.mjs'
import { recordAudit, requireAction } from '../core.mjs'
import { ProposalError, registerAction } from './proposals.mjs'
import { transitionRequirement } from './status.mjs'
import { renderSpecTemplate, assertSpecSafety, assertSpecStructure, DEFAULT_SPEC_TEMPLATE } from './spec-template.mjs'
import { chapterTitle, groupByModule, textOf, nameOf } from './spec-contract.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { createProject } from './projects.mjs'
import { createIteration, assignRequirement } from './iterations.mjs'
import { exportDeliverable } from './deliverables.mjs'
import { resolveRequirementDocs, resolveDesignSpecSource, applicationsOfRequirement } from './project-docs.mjs'
import { writeMemoryDoc, MEMORY_KINDS } from './memory.mjs'
import { purgeMemoryKnowledgeSources, getWikiPage } from './knowledge-base.mjs'
import { factView, isCitableFact, proposeFacts } from './memory-facts.mjs'
import { getFeature, listFeatures } from './feature-index.mjs'
import { fileHash } from './doc-digest.mjs'
import { listApplications, createApplication } from './applications.mjs'
import { normalizeFlowchartSteps, renderFlowchartHtml } from './flowchart-html.mjs'
import { latestSkillEvidence, saveSpecQuality, latestSpecQuality } from '../repo.mjs'
import { evaluateSpecQuality, mergeFindings } from './spec-quality.mjs'
import { annotatedFileName, validateAnnotatedPage } from './page-annotation.mjs'
import crypto from 'node:crypto'

const ANALYSIS_STATUSES = ['待需求分析', '需求分析中']
const REVIEW_STATUSES = ['需求评审中']
const CHANGE_STATUSES = ['需求评审中', '待开发', '开发中']

function requireStatus(req, allowed, message) {
  if (!allowed.includes(req.status)) {
    throw new ProposalError(message || `当前状态「${req.status}」不支持该动作`, { code: 'STATUS_NOT_ALLOWED' })
  }
}

function nonEmpty(value, message, code = 'FIELD_REQUIRED') {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new ProposalError(message, { code })
  }
  return String(value).trim()
}

function nextVersion(table, requirementId) {
  const row = get(`SELECT MAX(version) AS v FROM ${table} WHERE requirement_id = ?`, requirementId)
  return Number(row?.v || 0) + 1
}

function latest(table, requirementId) {
  return get(`SELECT * FROM ${table} WHERE requirement_id = ? ORDER BY version DESC LIMIT 1`, requirementId)
}

const ANALYSIS_ALIASES = {
  description: 'description', 业务描述: 'description', 描述: 'description',
  flows: 'flows', 业务流程: 'flows', 流程: 'flows',
  functions: 'functions', 功能清单: 'functions', 功能: 'functions',
  rules: 'rules', 业务规则: 'rules', 规则: 'rules',
  supportFunctions: 'supportFunctions', 支撑功能: 'supportFunctions',
  integration: 'integration', 集成: 'integration', 集成与接口: 'integration',
  applicationDesigns: 'applicationDesigns', 应用功能设计: 'applicationDesigns', 按应用功能设计: 'applicationDesigns', 应用设计: 'applicationDesigns',
  integrationSystems: 'integrationSystems', 集成系统: 'integrationSystems', 外部系统集成: 'integrationSystems', 集成说明: 'integrationSystems',
  acceptance: 'acceptance', 验收: 'acceptance', 验收口径: 'acceptance',
  diagramPlan: 'diagramPlan', diagram_plan: 'diagramPlan', 图表计划: 'diagramPlan', 图表清单: 'diagramPlan',
  impact: 'impact', 影响面: 'impact',
}

function asFunctionList(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(/\n|、|;|；/).map(line => line.replace(/^[-*\d.\s]+/, '').trim()).filter(Boolean)
  }
  return []
}

const FIELD_TYPES = {
  text: '文本', string: '文本', 文本: '文本', 字符串: '文本',
  number: '数字', 数字: '数字', 数值: '数字',
  date: '日期', datetime: '日期', 日期: '日期', 时间: '日期',
  enum: '枚举', select: '枚举', 枚举: '枚举', 下拉: '枚举',
  money: '金额', amount: '金额', 金额: '金额',
  file: '附件', upload: '附件', 附件: '附件',
  boolean: '布尔', bool: '布尔', 布尔: '布尔', 开关: '布尔',
}

function normalizeFields(raw) {
  const list = Array.isArray(raw) ? raw : []
  return list.map((item) => {
    const source = typeof item === 'string' ? { name: item } : (item || {})
    const required = source.required === true || source.required === '是' || source.required === '必填'
    return {
      name: String(source.name || source.label || source.field || '').trim(),
      type: FIELD_TYPES[String(source.type || source.dataType || '').trim().toLowerCase()] || '文本',
      required,
      note: String(source.note || source.description || source.remark || '').trim(),
    }
  }).filter((field) => field.name)
}

function normalizeStates(raw) {
  const list = Array.isArray(raw) ? raw : []
  return list.map((item) => {
    const source = typeof item === 'string' ? { name: item } : (item || {})
    return {
      name: String(source.name || source.state || '').trim(),
      description: String(source.description || source.note || '').trim(),
    }
  }).filter((state) => state.name)
}

/** Delivery fields the prototype and spec renderers consume. */
function normalizeFunctionEntry(item) {
  const source = typeof item === 'string' ? { name: item } : (item || {})
  return {
    ...source,
    name: String(source.name || source.title || '').trim(),
    description: String(source.description || source.desc || source.summary || '').trim(),
    acceptance: String(source.acceptance || '').trim(),
    fields: normalizeFields(source.fields),
    states: normalizeStates(source.states),
    interactions: asFunctionList(source.interactions || source.interaction),
  }
}

function asFunctionObjects(raw) {
  return asFunctionList(raw).map(normalizeFunctionEntry).filter((item) => item && (item.name || Object.keys(item).length))
}

const DIAGRAM_PLAN_TYPES = {
  business: 'business', 业务: 'business', 业务流程: 'business', 业务流程图: 'business',
  function: 'function', 功能: 'function', 功能流程: 'function', 功能流程图: 'function',
  dataflow: 'dataflow', 数据: 'dataflow', 数据流程: 'dataflow', 数据流程图: 'dataflow',
  architecture: 'architecture', 架构: 'architecture', 技术架构: 'architecture', 系统架构: 'architecture',
  sequence: 'sequence', 时序: 'sequence', 时序图: 'sequence',
}

function normalizeDiagramPlan(raw) {
  const list = Array.isArray(raw) ? raw : []
  return list.map((item) => {
    const source = typeof item === 'string' ? { title: item } : (item || {})
    const type = DIAGRAM_PLAN_TYPES[String(source.type || source.diagramType || '').trim()] || ''
    return {
      type,
      title: String(source.title || source.name || '').trim(),
      scenario: String(source.scenario || source.description || '').trim(),
      refs: (Array.isArray(source.refs) ? source.refs : asFunctionList(source.refs))
        .map((ref) => String(ref || '').trim()).filter(Boolean),
    }
  }).filter((plan) => plan.type && plan.title)
}

function designName(item) {
  return String((item && (item.name || item.app || item.application || item.title)) || '').trim()
}

/** Per-application design entries; each keeps its own functions/rules/support. */
function normalizeApplicationDesigns(raw) {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => {
    const source = typeof item === 'string' ? { name: item } : (item || {})
    return {
      ...source,
      name: designName(source),
      summary: String(source.summary || source.description || '').trim(),
      functions: asFunctionObjects(source.functions),
      rules: asFunctionList(source.rules),
      supportFunctions: asFunctionList(source.supportFunctions || source.支撑功能),
    }
  })
}

/** Out-of-scope systems and their integration points. */
function normalizeIntegrationSystems(raw) {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => {
    const source = typeof item === 'string' ? { system: item } : (item || {})
    const points = Array.isArray(source.items || source.points) ? (source.items || source.points) : asFunctionList(source.items)
    return {
      ...source,
      system: String(source.system || source.name || source.app || source.application || '').trim(),
      direction: String(source.direction || '').trim(),
      description: String(source.description || '').trim(),
      items: points.map((point) => (typeof point === 'string'
        ? { name: point, detail: '' }
        : { ...point, name: String(point?.name || point?.title || '').trim(), detail: String(point?.detail || '').trim() })),
    }
  })
}

function docsForAnalysis(req, project) {
  return resolveRequirementDocs(project.id, parseJson(req.involved_apps_json, []) || [])
}

function normalizeAnalysis(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProposalError('分析内容必须是对象', { code: 'ANALYSIS_INVALID' })
  }
  const normalized = {}
  for (const [key, raw] of Object.entries(value)) {
    const field = ANALYSIS_ALIASES[key] || (key in ANALYSIS_ALIASES ? key : null)
    if (!field) {
      normalized[key] = raw
      continue
    }
    normalized[field] = raw
  }
  const functions = asFunctionObjects(normalized.functions)
  const applicationDesigns = normalizeApplicationDesigns(normalized.applicationDesigns)
  const integrationSystems = normalizeIntegrationSystems(normalized.integrationSystems)
  // Keep the flat lists working for older renderers, tests and the spec
  // template: when a proposal only describes per-application designs, derive
  // the flat lists instead of demanding duplicates.
  const collect = (field) => {
    const seen = new Set()
    const merged = []
    for (const design of applicationDesigns) {
      for (const item of design[field]) {
        const key = typeof item === 'string' ? item : item.name
        if (!key || seen.has(key)) continue
        seen.add(key)
        merged.push(item)
      }
    }
    return merged
  }
  const rules = asFunctionList(normalized.rules)
  const supportFunctions = asFunctionList(normalized.supportFunctions)
  const mergedFunctions = functions.length ? functions : collect('functions')
  if (mergedFunctions.length === 0) {
    throw new ProposalError('分析至少需要一条功能说明（applicationDesigns[].functions 或「功能清单」）', { code: 'ANALYSIS_INCOMPLETE' })
  }
  const impact = normalizeImpact(normalized.impact)
  return {
    ...normalized,
    ...(impact !== undefined ? { impact } : {}),
    functions: mergedFunctions,
    rules: rules.length ? rules : collect('rules'),
    supportFunctions: supportFunctions.length ? supportFunctions : collect('supportFunctions'),
    applicationDesigns,
    integrationSystems,
    diagramPlan: normalizeDiagramPlan(normalized.diagramPlan),
    contextRefs: normalizeContextRefs(normalized.contextRefs),
  }
}

/**
 * A submission with no contextRefs keeps the legacy docGaps flow untouched;
 * one that carries refs gets the five sub-lists completed so validation and
 * snapshotting can rely on their shape.
 */
function normalizeContextRefs(raw) {
  if (raw === undefined || raw === null) return raw
  const source = typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const clean = (list) => (Array.isArray(list) ? list.filter((item) => item && typeof item === 'object') : [])
  return {
    docs: clean(source.docs),
    facts: clean(source.facts),
    features: clean(source.features),
    pages: clean(source.pages),
    citations: Array.isArray(source.citations) ? source.citations : [],
  }
}

function refIssueCounts(details = {}) {
  return {
    docs: Array.isArray(details.docs) ? details.docs.length : 0,
    facts: Array.isArray(details.facts) ? details.facts.length : 0,
    features: Array.isArray(details.features) ? details.features.length : 0,
    pages: Array.isArray(details.pages) ? details.pages.length : 0,
  }
}

function validateRefsWithEvent(analysis, project, req, user) {
  try {
    return validateAnalysisRefs(analysis, project, req)
  } catch (error) {
    logEvent({
      projectId: project.id,
      requirementId: req.id,
      type: 'analysis-ref-invalid',
      message: '分析引用校验失败',
      payload: { code: error.code || '', counts: refIssueCounts(error.details) },
      actorId: user.id,
    })
    throw error
  }
}

function checkImpactWithEvent(analysis, project, req, user) {
  try {
    return checkAnalysisImpact(analysis, project, req)
  } catch (error) {
    logEvent({
      projectId: project.id,
      requirementId: req.id,
      type: 'analysis-impact-invalid',
      message: '分析影响面校验失败',
      payload: { code: error.code || '' },
      actorId: user.id,
    })
    throw error
  }
}

/**
 * Re-validate every memory ref against the current store before a new analysis
 * version is written. On success the refs come back enriched with the resolved
 * version/hash/timestamps so the saved snapshot stays self-describing; on
 * failure a stable error code blocks the write and the status transition.
 */
export function validateAnalysisRefs(analysis, project, req) {
  const refs = analysis.contextRefs
  if (!refs) return null
  const involved = applicationsOfRequirement(project.id, parseJson(req.involved_apps_json, []) || [])
  const involvedIds = new Set(involved.map((app) => app.id))
  const involvedNames = new Map(involved.map((app) => [app.id, app.name]))
  const docIssues = []
  const docSnapshots = []
  for (const entry of refs.docs || []) {
    const relPath = String(entry.relPath || '').trim()
    const row = relPath
      ? get('SELECT * FROM project_memory_docs WHERE project_id = ? AND rel_path = ?', project.id, relPath)
      : null
    const refVersion = entry.version === undefined || entry.version === null ? null : Number(entry.version)
    const refHash = entry.hash ? String(entry.hash) : ''
    const currentHash = row ? (row.content_hash || fileHash(project.id, row.rel_path) || '') : ''
    const status = !row ? 'missing' : (currentHash ? row.status : 'missing-file')
    let reason = null
    if (!row) reason = '文档不存在或已删除'
    else if (status !== 'active') reason = `文档状态为 ${status}`
    else if (refVersion !== null && refVersion !== Number(row.version)) reason = `引用版本 ${refVersion} 与当前版本 ${row.version} 不一致`
    else if (refHash && refHash !== currentHash) reason = '内容哈希与当前文件不一致'
    if (reason) {
      docIssues.push({
        relPath: relPath || String(entry.relPath || ''),
        refVersion,
        refHash,
        version: row ? Number(row.version) : null,
        hash: currentHash,
        status,
        reason,
      })
    } else {
      docSnapshots.push({ ...entry, relPath, version: Number(row.version), hash: currentHash, status, updatedAt: row.updated_at })
    }
  }
  if (docIssues.length) {
    throw new ProposalError('分析引用的记忆文档已失效', { statusCode: 409, code: 'ANALYSIS_MEMORY_STALE', details: { docs: docIssues } })
  }
  const factIssues = []
  const factSnapshots = []
  for (const entry of refs.facts || []) {
    const factId = String(entry.factId || entry.id || '').trim()
    const row = factId ? get('SELECT * FROM memory_facts WHERE id = ?', factId) : null
    let reason = null
    if (!row || row.project_id !== project.id) reason = '事实不存在或属于其他项目'
    else if (row.status !== 'confirmed') reason = `事实状态为 ${row.status}，不是已确认`
    else if (!isCitableFact(factView(row))) reason = '事实已失效、新鲜度过期或缺少有效来源'
    if (reason) {
      factIssues.push({ factId: factId || String(entry.factId || entry.id || ''), reason })
    } else {
      factSnapshots.push({ ...entry, factId, status: row.status, freshness: row.freshness, updatedAt: row.updated_at })
    }
  }
  if (factIssues.length) {
    throw new ProposalError('分析引用的事实无效', { code: 'ANALYSIS_REF_INVALID', details: { facts: factIssues } })
  }
  const featureIssues = []
  const featureSnapshots = []
  for (const entry of refs.features || []) {
    const featureId = String(entry.featureId || entry.id || '').trim()
    let view = null
    try {
      view = featureId ? getFeature(project.id, featureId) : null
    } catch {
      view = null
    }
    const appRow = view ? get('SELECT name FROM applications WHERE id = ?', view.applicationId) : null
    const applicationName = appRow ? appRow.name : ''
    let reason = null
    if (!view) reason = '功能不存在或属于其他项目'
    else if (!involvedIds.has(view.applicationId)) reason = `功能属于产品「${applicationName || view.applicationId}」，不在需求涉及产品内`
    else if (view.status !== 'implemented') reason = `功能状态为 ${view.status}，不是已实现`
    if (reason) {
      featureIssues.push({
        featureId: featureId || String(entry.featureId || entry.id || ''),
        applicationId: view ? view.applicationId : null,
        applicationName: applicationName || null,
        reason,
      })
    } else {
      featureSnapshots.push({ ...entry, featureId, applicationId: view.applicationId, status: view.status, updatedAt: view.updatedAt })
    }
  }
  if (featureIssues.length) {
    throw new ProposalError('分析引用的功能条目无效', { code: 'ANALYSIS_FEATURE_INVALID', details: { features: featureIssues } })
  }
  const pageIssues = []
  const pageSnapshots = []
  for (const entry of refs.pages || []) {
    const pageId = String(entry.pageId || entry.id || '').trim()
    let page = null
    try {
      page = pageId ? getWikiPage(project.id, pageId) : null
    } catch {
      page = null
    }
    const refVersion = entry.version === undefined || entry.version === null ? null : Number(entry.version)
    let reason = null
    if (!page) reason = '页面不存在或不属于当前项目'
    else if (page.status !== 'published') reason = `页面状态为 ${page.status}，未发布或已归档`
    else if (refVersion !== null && refVersion !== Number(page.version)) reason = `引用版本 ${refVersion} 与当前版本 ${page.version} 不一致`
    if (reason) {
      pageIssues.push({
        pageId: pageId || String(entry.pageId || entry.id || ''),
        refVersion,
        version: page ? Number(page.version) : null,
        status: page ? page.status : null,
        reason,
      })
    } else {
      pageSnapshots.push({ ...entry, pageId, version: Number(page.version), updatedAt: page.updatedAt })
    }
  }
  if (pageIssues.length) {
    throw new ProposalError('分析引用的页面失效或越权', { code: 'ANALYSIS_REF_INVALID', details: { pages: pageIssues } })
  }
  return { docs: docSnapshots, facts: factSnapshots, features: featureSnapshots, pages: pageSnapshots, citations: refs.citations || [] }
}

const IMPACT_CHANGE_TYPES = ['new', 'modify', 'reuse', 'deprecate']

function normalizeImpactEvidence(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      ...item,
      type: String(item.type || '').trim().toLowerCase(),
      ref: String(item.ref || '').trim(),
      version: item.version === undefined || item.version === null ? null : Number(item.version),
      quote: String(item.quote || '').trim(),
    }))
}

function normalizeImpactChange(entry, appLabel) {
  const source = typeof entry === 'object' && entry ? entry : {}
  const changeType = String(source.changeType || '').trim().toLowerCase()
  if (!changeType || !IMPACT_CHANGE_TYPES.includes(changeType)) {
    throw new ProposalError(`影响面变更类型无效：${source.changeType || '（空）'}`, {
      code: 'ANALYSIS_IMPACT_CHANGE_TYPE',
      details: { allowed: IMPACT_CHANGE_TYPES, application: appLabel, functionName: String(source.functionName || '') },
    })
  }
  return {
    ...source,
    module: String(source.module || '').trim(),
    functionName: String(source.functionName || source.name || '').trim(),
    changeType,
    description: String(source.description || '').trim(),
    featureId: source.featureId ? String(source.featureId).trim() : '',
    evidence: normalizeImpactEvidence(source.evidence),
    status: source.status === 'confirmed' ? 'confirmed' : 'pending',
  }
}

function normalizeImpact(raw) {
  if (raw === undefined || raw === null) return raw
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProposalError('影响面必须是对象', { code: 'ANALYSIS_IMPACT_INVALID' })
  }
  const applications = Array.isArray(raw.applications)
    ? raw.applications
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => {
          const appLabel = String(entry.applicationId || entry.applicationName || '')
          return {
            ...entry,
            applicationId: String(entry.applicationId || '').trim(),
            applicationName: String(entry.applicationName || entry.name || '').trim(),
            changes: Array.isArray(entry.changes)
              ? entry.changes.map((change) => normalizeImpactChange(change, appLabel))
              : [],
            externalSystems: Array.isArray(entry.externalSystems)
              ? entry.externalSystems
                  .filter((system) => system && typeof system === 'object')
                  .map((system) => {
                    const changeType = String(system.changeType || '').trim().toLowerCase()
                    if (changeType && !IMPACT_CHANGE_TYPES.includes(changeType)) {
                      throw new ProposalError(`外部系统变更类型无效：${system.changeType}`, {
                        code: 'ANALYSIS_IMPACT_CHANGE_TYPE',
                        details: { allowed: IMPACT_CHANGE_TYPES, application: appLabel, system: String(system.name || '') },
                      })
                    }
                    return {
                      ...system,
                      name: String(system.name || '').trim(),
                      direction: String(system.direction || '').trim(),
                      changeType,
                      description: String(system.description || '').trim(),
                      evidence: normalizeImpactEvidence(system.evidence),
                      status: system.status === 'confirmed' ? 'confirmed' : 'pending',
                    }
                  })
              : [],
            noImpactReason: entry.noImpactReason == null ? '' : String(entry.noImpactReason).trim(),
            evidence: normalizeImpactEvidence(entry.evidence),
          }
        })
    : []
  const risks = Array.isArray(raw.risks)
    ? raw.risks
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({ ...entry, description: String(entry.description || '').trim() }))
        .filter((entry) => entry.description)
    : []
  const pending = Array.isArray(raw.pending)
    ? raw.pending
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({
          ...entry,
          description: String(entry.description || '').trim(),
          reason: String(entry.reason || '').trim(),
          applicationId: entry.applicationId ? String(entry.applicationId).trim() : '',
        }))
    : []
  return { ...raw, applications, risks, pending }
}

function stripRefPrefix(ref) {
  return String(ref || '').replace(/^(feature|fact|wiki|page|source|memory-doc|memory-fact|doc):/, '')
}

function resolveFeatureEvidence(ref, { project, app }) {
  const featureId = stripRefPrefix(ref)
  if (!featureId) return { ok: false, reason: '缺少功能 id' }
  let view = null
  try { view = getFeature(project.id, featureId) } catch { view = null }
  if (!view) return { ok: false, reason: '功能不存在或属于其他项目' }
  if (app && view.applicationId !== app.id) return { ok: false, reason: '功能不属于该产品' }
  return { ok: true, detail: { featureId: view.id, status: view.status } }
}

function resolveFactEvidence(ref, { project }) {
  const factId = stripRefPrefix(ref)
  if (!factId) return { ok: false, reason: '缺少事实 id' }
  const row = get('SELECT * FROM memory_facts WHERE id = ?', factId)
  if (!row || row.project_id !== project.id) return { ok: false, reason: '事实不存在或属于其他项目' }
  if (row.status !== 'confirmed') return { ok: false, reason: `事实状态为 ${row.status}，不是已确认` }
  if (!isCitableFact(factView(row))) return { ok: false, reason: '事实已失效、新鲜度过期或缺少有效来源' }
  return { ok: true, detail: { factId: row.id, updatedAt: row.updated_at } }
}

function resolveWikiEvidence(ref, item, { project }) {
  const versionMatch = /@v(\d+)$/.exec(String(ref || ''))
  const pageId = stripRefPrefix(ref).replace(/@v\d+$/, '')
  const refVersion = versionMatch ? Number(versionMatch[1]) : (item.version === undefined || item.version === null ? null : Number(item.version))
  if (!pageId) return { ok: false, reason: '缺少页面 id' }
  let page = null
  try { page = getWikiPage(project.id, pageId) } catch { page = null }
  if (!page) return { ok: false, reason: '页面不存在或不属于当前项目' }
  if (page.status !== 'published') return { ok: false, reason: `页面状态为 ${page.status}，未发布或已归档` }
  if (refVersion !== null && refVersion !== Number(page.version)) return { ok: false, reason: `引用版本 ${refVersion} 与当前版本 ${page.version} 不一致` }
  return { ok: true, detail: { pageId: page.id, version: Number(page.version) } }
}

function resolveDocEvidence(ref, item, { project }) {
  const relPath = String(ref || '').replace(/^doc:/, '').trim()
  if (!relPath) return { ok: false, reason: '缺少文档路径' }
  const row = get('SELECT * FROM project_memory_docs WHERE project_id = ? AND rel_path = ?', project.id, relPath)
  const refVersion = item.version === undefined || item.version === null ? null : Number(item.version)
  const refHash = item.hash ? String(item.hash) : ''
  const currentHash = row ? (row.content_hash || fileHash(project.id, row.rel_path) || '') : ''
  if (!row) return { ok: false, reason: '文档不存在或已删除' }
  const status = currentHash ? row.status : 'missing-file'
  if (status !== 'active') return { ok: false, reason: `文档状态为 ${status}` }
  if (refVersion !== null && refVersion !== Number(row.version)) return { ok: false, reason: `引用版本 ${refVersion} 与当前版本 ${row.version} 不一致` }
  if (refHash && refHash !== currentHash) return { ok: false, reason: '内容哈希与当前文件不一致' }
  return { ok: true, detail: { relPath, version: Number(row.version), hash: currentHash } }
}

function resolveKbEvidence(ref, item, { project }) {
  const raw = String(ref || '').trim()
  const match = /^(page|source|memory-doc|memory-fact):(.+)$/.exec(raw)
  if (!match) return { ok: false, reason: '问答证据引用不可解析，需 page:/source:/memory-doc:/memory-fact: 前缀' }
  const [, kind, target] = match
  if (kind === 'page') return resolveWikiEvidence(target, item, { project })
  if (kind === 'memory-fact') return resolveFactEvidence(target, { project })
  if (kind === 'memory-doc') return resolveDocEvidence(target, item, { project })
  const sourceId = target.trim()
  if (!sourceId) return { ok: false, reason: '缺少源文档 id' }
  const row = get('SELECT * FROM knowledge_sources WHERE id = ? AND project_id = ?', sourceId, project.id)
  if (!row) return { ok: false, reason: '源文档不存在或属于其他项目' }
  return { ok: true, detail: { sourceId: row.id } }
}

function resolveImpactEvidence(evidenceList, { project, app }) {
  const valid = []
  const invalid = []
  const warnings = []
  for (const item of evidenceList || []) {
    const type = item.type
    const resolved =
      type === 'feature' ? resolveFeatureEvidence(item.ref, { project, app })
      : type === 'fact' ? resolveFactEvidence(item.ref, { project })
      : type === 'wiki' ? resolveWikiEvidence(item.ref, item, { project })
      : type === 'doc' ? resolveDocEvidence(item.ref, item, { project })
      : type === 'kb' || type === 'qa' ? resolveKbEvidence(item.ref, item, { project })
      : { ok: false, reason: `证据类型「${type || '（空）'}」不可解析` }
    if (type === 'qa' && resolved.ok) {
      const confidence = Number(item.confidence)
      if (!(confidence >= 0.6)) {
        warnings.push('低置信度问答证据已降级为待确认，不作为确定证据')
        invalid.push({ type, ref: item.ref, reason: `问答证据置信度 ${item.confidence} 低于 0.6` })
        continue
      }
    }
    if (resolved.ok) valid.push({ type, ref: item.ref, ...resolved.detail })
    else invalid.push({ type, ref: item.ref, reason: resolved.reason })
  }
  return { valid, invalid, warnings }
}

/**
 * Validate the normalized impact against the current store. Blocking problems
 * throw a stable code; soft findings come back as warnings so the response can
 * surface them without rewriting the submitted structure.
 */
export function checkAnalysisImpact(analysis, project, req) {
  const impact = analysis.impact
  if (!impact || typeof impact !== 'object' || Array.isArray(impact)) return null
  const warnings = []
  const involved = applicationsOfRequirement(project.id, parseJson(req.involved_apps_json, []) || [])
  const apps = [...involved]
  const seen = new Set(apps.map((app) => app.id))
  const byName = new Map()
  for (const row of all('SELECT * FROM applications WHERE project_id = ?', project.id)) {
    byName.set(String(row.name || '').toLowerCase(), row)
  }
  for (const design of analysis.applicationDesigns || []) {
    const name = String((design && design.name) || '').toLowerCase()
    const row = name ? byName.get(name) : null
    if (row && !seen.has(row.id)) { seen.add(row.id); apps.push(row) }
  }

  const entries = impact.applications || []
  const byAppId = new Map()
  const byAppName = new Map()
  for (const entry of entries) {
    if (entry.applicationId) byAppId.set(entry.applicationId, entry)
    if (entry.applicationName) byAppName.set(String(entry.applicationName).toLowerCase(), entry)
  }

  const coverageIssues = []
  for (const app of apps) {
    const entry = byAppId.get(app.id) || byAppName.get(String(app.name || '').toLowerCase()) || null
    if (!entry) {
      coverageIssues.push({ applicationId: app.id, applicationName: app.name, reason: '涉及产品在影响面中没有条目' })
      continue
    }
    if ((entry.changes || []).length === 0 && !entry.noImpactReason) {
      coverageIssues.push({ applicationId: app.id, applicationName: app.name, reason: '条目既无变更也无无影响说明' })
      continue
    }
    if (entry.noImpactReason && (entry.evidence || []).length === 0) {
      warnings.push(`产品「${app.name}」的无影响声明缺少证据，按待确认处理，请补充依据`)
    }
  }
  if (coverageIssues.length) {
    throw new ProposalError('影响面未覆盖全部涉及产品', { statusCode: 409, code: 'ANALYSIS_IMPACT_COVERAGE', details: { applications: coverageIssues } })
  }

  const featureIssues = []
  const shapeIssues = []
  const evidenceRequired = []
  const evidenceInvalid = []
  for (const app of apps) {
    const entry = byAppId.get(app.id) || byAppName.get(String(app.name || '').toLowerCase()) || null
    if (!entry) continue
    const implementedNames = listFeatures(project.id, { applicationId: app.id, status: 'implemented' })
    for (const change of entry.changes || []) {
      const label = [change.module, change.functionName].filter(Boolean).join('·')
      if (change.changeType === 'new') {
        const missing = []
        if (!change.functionName) missing.push('functionName')
        if (!change.module) missing.push('module')
        if (!change.description) missing.push('description')
        if (missing.length) {
          shapeIssues.push({ applicationId: app.id, applicationName: app.name, changeType: 'new', missing })
          continue
        }
        if (change.featureId) {
          let view = null
          try { view = getFeature(project.id, change.featureId) } catch { view = null }
          if (!view || view.applicationId !== app.id) {
            featureIssues.push({ applicationId: app.id, applicationName: app.name, featureId: change.featureId, changeType: 'new', reason: '新增变更引用的功能不匹配该产品' })
            continue
          }
        }
        for (const existing of implementedNames) {
          const a = change.functionName.toLowerCase()
          const b = String(existing.name || '').toLowerCase()
          if (!b) continue
          if (a === b || (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)))) {
            warnings.push(`新增功能「${change.functionName}」与已实现功能「${existing.name}」高度相似，请确认是否复用`)
            break
          }
        }
      } else {
        if (!change.featureId) {
          featureIssues.push({ applicationId: app.id, applicationName: app.name, functionName: change.functionName || label, changeType: change.changeType, reason: '复用/改造/下线变更必须引用 featureId' })
          continue
        }
        let view = null
        try { view = getFeature(project.id, change.featureId) } catch { view = null }
        if (!view || view.applicationId !== app.id) {
          featureIssues.push({ applicationId: app.id, applicationName: app.name, featureId: change.featureId, functionName: change.functionName || label, changeType: change.changeType, reason: '功能不存在或不属于该产品' })
          continue
        }
        if (view.status !== 'implemented') {
          featureIssues.push({ applicationId: app.id, applicationName: app.name, featureId: change.featureId, functionName: change.functionName || label, changeType: change.changeType, reason: `功能状态为 ${view.status}，不是已实现` })
          continue
        }
      }
      if (change.status === 'confirmed') {
        const resolved = resolveImpactEvidence(change.evidence, { project, app })
        warnings.push(...resolved.warnings)
        if (resolved.valid.length === 0) {
          if ((change.evidence || []).length === 0) {
            evidenceRequired.push({ applicationId: app.id, applicationName: app.name, changeType: change.changeType, functionName: change.functionName || label })
          } else {
            evidenceInvalid.push({ applicationId: app.id, applicationName: app.name, changeType: change.changeType, functionName: change.functionName || label, issues: resolved.invalid })
          }
        }
      } else if ((change.evidence || []).length === 0 && !change.reason) {
        warnings.push(`待确认变更「${change.functionName || label}」缺少原因说明`)
      }
    }
    for (const system of entry.externalSystems || []) {
      if (system.status !== 'confirmed') continue
      const resolved = resolveImpactEvidence(system.evidence, { project, app })
      warnings.push(...resolved.warnings)
      if (resolved.valid.length === 0) {
        if ((system.evidence || []).length === 0) {
          evidenceRequired.push({ applicationId: app.id, applicationName: app.name, externalSystem: system.name })
        } else {
          evidenceInvalid.push({ applicationId: app.id, applicationName: app.name, externalSystem: system.name, issues: resolved.invalid })
        }
      }
    }
    if (entry.noImpactReason && (entry.evidence || []).length) {
      const resolved = resolveImpactEvidence(entry.evidence, { project, app })
      warnings.push(...resolved.warnings)
      if (resolved.valid.length === 0) {
        evidenceInvalid.push({ applicationId: app.id, applicationName: app.name, noImpact: true, issues: resolved.invalid })
      }
    }
  }
  if (shapeIssues.length) {
    throw new ProposalError('新增影响变更缺少必要字段', { code: 'ANALYSIS_IMPACT_CHANGE_INVALID', details: { changes: shapeIssues } })
  }
  if (featureIssues.length) {
    throw new ProposalError('影响面引用的功能无效', { code: 'ANALYSIS_FEATURE_INVALID', details: { changes: featureIssues } })
  }
  if (evidenceRequired.length) {
    throw new ProposalError('已确认影响缺少证据', { statusCode: 409, code: 'ANALYSIS_IMPACT_EVIDENCE_REQUIRED', details: { changes: evidenceRequired } })
  }
  if (evidenceInvalid.length) {
    throw new ProposalError('已确认影响证据无效', { statusCode: 409, code: 'ANALYSIS_IMPACT_EVIDENCE_INVALID', details: { changes: evidenceInvalid } })
  }
  return { warnings }
}

/** Names of the applications registered for the project. */
function registeredApplicationNames(projectId) {
  try {
    return listApplications(projectId, { includeDisabled: true }).map((app) => app.name)
  } catch {
    return []
  }
}

/**
 * An analysis may name an application the project has not registered yet.
 * Register it by name only (type / description are filled in settings later);
 * a failure never blocks the analysis, it only keeps the name in the warning.
 */
function registerAnalysisApplications(analysis, project, user) {
  const registered = new Set(registeredApplicationNames(project.id).map((name) => name.toLowerCase()))
  const created = []
  const failed = []
  for (const design of analysis.applicationDesigns) {
    if (registered.has(design.name.toLowerCase())) continue
    try {
      const detail = createApplication(project.id, { name: design.name }, user)
      registered.add(design.name.toLowerCase())
      created.push({ id: detail.application.id, code: detail.application.code, name: detail.application.name, type: detail.application.type })
    } catch (error) {
      failed.push({ name: design.name, message: String((error && error.message) || error) })
    }
  }
  return { created, failed }
}

/**
 * Validate the per-application / per-system structure. Blocking problems throw;
 * naming drift (unknown app) only warns so an unregistered application can be
 * analysed before it is registered.
 */
function checkAnalysisScope(analysis, project) {
  const designNames = []
  for (const design of analysis.applicationDesigns) {
    if (!design.name) throw new ProposalError('应用功能设计缺少应用名称', { code: 'APPLICATION_DESIGN_NAME' })
    if (design.functions.length === 0) {
      throw new ProposalError(`应用「${design.name}」缺少功能清单`, { code: 'APPLICATION_DESIGN_INCOMPLETE' })
    }
    if (designNames.some((name) => name.toLowerCase() === design.name.toLowerCase())) {
      throw new ProposalError(`应用「${design.name}」重复出现`, { code: 'APPLICATION_DESIGN_DUPLICATE' })
    }
    designNames.push(design.name)
  }
  const systemNames = []
  for (const system of analysis.integrationSystems) {
    if (!system.system) throw new ProposalError('集成系统缺少系统名称', { code: 'INTEGRATION_SYSTEM_NAME' })
    if (designNames.some((name) => name.toLowerCase() === system.system.toLowerCase())) {
      throw new ProposalError(`应用「${system.system}」同时出现在范围内应用与集成系统中，请二选一`, { code: 'ANALYSIS_SCOPE_CONFLICT' })
    }
    systemNames.push(system.system)
  }
  const registered = new Set(registeredApplicationNames(project.id).map((name) => name.toLowerCase()))
  const unknownApplications = registered.size
    ? designNames.filter((name) => !registered.has(name.toLowerCase()))
    : []
  const scope = parseJson(project.system_scope_json, {}) || {}
  const inScope = new Set([...(scope.platforms || []), ...(scope.applications || [])].map((name) => String(name).toLowerCase()))
  const outOfScopeSolutions = systemNames.filter((name) => inScope.has(name.toLowerCase()) && !designNames.some((d) => d.toLowerCase() === name.toLowerCase()))
  return { unknownApplications, inScopeIntegrations: outOfScopeSolutions }
}

/** Function names must read as "verb + object" and must not repeat the title. */
function checkFunctionNames(functions, title) {
  for (const item of functions) {
    const name = String((item && (item.name || item.title)) || '').trim()
    if (!name) throw new ProposalError('功能名称不能为空', { code: 'FUNCTION_NAME_REQUIRED' })
    if (name === title) throw new ProposalError(`功能名称不能与需求标题相同：${name}`, { code: 'FUNCTION_NAME_DUPLICATE' })
    if (name.length < 2) throw new ProposalError(`功能名称过短：${name}`, { code: 'FUNCTION_NAME_TOO_SHORT' })
  }
}

registerAction('generate_analysis', ({ payload, req, user, project }) => {
  requireAction(user.role, 'requirement.analyze')
  requireStatus(req, ANALYSIS_STATUSES, `需求「${req.status}」还不能生成分析，请先确认入池`)
  const docSources = docsForAnalysis(req, project)
  const analysis = { ...normalizeAnalysis(payload.analysis || payload), docSources }
  const scopeCheck = checkAnalysisScope(analysis, project)
  const snapshotRefs = validateRefsWithEvent(analysis, project, req, user)
  if (snapshotRefs) analysis.contextRefs = snapshotRefs
  const autoRegistered = registerAnalysisApplications(analysis, project, user)
  analysis.autoRegisteredApplications = autoRegistered.created
  analysis.unknownApplications = autoRegistered.failed.map((item) => item.name)
  analysis.inScopeIntegrations = scopeCheck.inScopeIntegrations
  const impactCheck = checkImpactWithEvent(analysis, project, req, user)
  checkFunctionNames(analysis.functions, req.title)
  for (const design of analysis.applicationDesigns) checkFunctionNames(design.functions, req.title)
  const version = nextVersion('requirement_versions', req.id)
  run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    uid('AV-'),
    req.id,
    version,
    JSON.stringify(analysis),
    payload.note || '',
    user.id,
    now(),
  )
  let advanced = null
  if (req.status === '待需求分析') {
    const moved = transitionRequirement({ req, to: '需求分析中', note: '生成分析初稿', actorId: user.id })
    if (!moved.ok) throw new ProposalError(moved.reason, { code: 'STATUS_GATE' })
    advanced = moved.to
  }
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'analysis-version',
    message: `生成分析版本 V${version}`,
    payload: {
      version,
      functions: analysis.functions.length,
      docGaps: docSources.gaps,
      autoRegisteredApplications: autoRegistered.created,
      unknownApplications: analysis.unknownApplications,
      impactWarnings: impactCheck ? impactCheck.warnings.length : 0,
    },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'analysis.generate', 'requirement', req.id, null,
    { version, autoRegisteredApplications: autoRegistered.created.map((item) => item.name) })
  return { version, status: advanced || req.status, autoRegisteredApplications: autoRegistered.created, unknownApplications: analysis.unknownApplications, impactWarnings: impactCheck ? impactCheck.warnings : [] }
})

registerAction('update_analysis', ({ payload, req, user, project }) => {
  requireAction(user.role, 'requirement.analyze')
  requireStatus(req, ['需求分析中'], '只有分析中的需求可以更新分析版本')
  const base = latest('requirement_versions', req.id)
  if (!base) throw new ProposalError('还没有分析版本，请先生成分析', { code: 'ANALYSIS_MISSING' })
  const previous = parseJson(base.analysis_json, {}) || {}
  const docSources = docsForAnalysis(req, project)
  const merged = { ...normalizeAnalysis({ ...previous, ...(payload.analysis || {}) }), docSources }
  if (!payload.analysis || typeof payload.analysis !== 'object') {
    throw new ProposalError('更新分析需要提供 analysis 对象', { code: 'ANALYSIS_INVALID' })
  }
  const scopeCheck = checkAnalysisScope(merged, project)
  const snapshotRefs = validateRefsWithEvent(merged, project, req, user)
  if (snapshotRefs) merged.contextRefs = snapshotRefs
  const autoRegistered = registerAnalysisApplications(merged, project, user)
  merged.autoRegisteredApplications = autoRegistered.created
  merged.unknownApplications = autoRegistered.failed.map((item) => item.name)
  merged.inScopeIntegrations = scopeCheck.inScopeIntegrations
  const impactCheck = checkImpactWithEvent(merged, project, req, user)
  checkFunctionNames(merged.functions, req.title)
  for (const design of merged.applicationDesigns) checkFunctionNames(design.functions, req.title)
  const version = nextVersion('requirement_versions', req.id)
  run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    uid('AV-'),
    req.id,
    version,
    JSON.stringify(merged),
    payload.note || payload.instruction || '',
    user.id,
    now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'analysis-version',
    message: `更新分析版本 V${version}`,
    payload: {
      version,
      note: payload.note || '',
      autoRegisteredApplications: autoRegistered.created,
      unknownApplications: merged.unknownApplications,
      impactWarnings: impactCheck ? impactCheck.warnings.length : 0,
    },
    actorId: user.id,
  })
  return { version, autoRegisteredApplications: autoRegistered.created, unknownApplications: merged.unknownApplications, impactWarnings: impactCheck ? impactCheck.warnings : [] }
})

function flowchartSkill(projectId, requested) {
  const rows = all(
    `SELECT s.slug, s.version FROM project_skills ps JOIN skills s ON s.id = ps.skill_id
      WHERE ps.project_id = ? AND ps.enabled = 1 AND s.slug IN ('archify', 'prd-visuals')`,
    projectId,
  )
  const bound = new Map(rows.map((row) => [row.slug, row]))
  const slug = ['archify', 'prd-visuals'].find((name) => (name === requested && bound.has(name)) || bound.has(name)) || ''
  return slug ? { slug, version: bound.get(slug).version } : null
}

const DIAGRAM_TYPES = {
  business: '业务流程图',
  architecture: '系统架构图',
  function: '功能流程图',
  dataflow: '数据流程图',
  sequence: '时序图',
}

const DIAGRAM_ALIASES = {
  business: 'business', 业务流程: 'business', 业务流程图: 'business',
  architecture: 'architecture', 系统架构: 'architecture', 系统架构图: 'architecture', 架构图: 'architecture',
  function: 'function', 功能流程: 'function', 功能流程图: 'function', 流程: 'function',
  dataflow: 'dataflow', data_flow: 'dataflow', 数据流: 'dataflow', 数据流程图: 'dataflow', 数据流图: 'dataflow',
  sequence: 'sequence', 时序: 'sequence', 时序图: 'sequence', 序列图: 'sequence',
}

function normalizeDiagramType(value) {
  const key = String(value || '').trim()
  if (!key) return 'function'
  const type = DIAGRAM_ALIASES[key]
  if (!type) {
    throw new ProposalError(`不支持的图类型：${key}`, {
      code: 'FLOWCHART_DIAGRAM_TYPE_INVALID',
      details: { diagramTypes: Object.keys(DIAGRAM_TYPES) },
    })
  }
  return type
}

/** 时序图用参与方消息表达，其它图类型用节点与边。 */
function flowchartStepsOf(payload) {
  if (Array.isArray(payload.steps) || Array.isArray(payload.nodes)) return payload.steps || payload.nodes
  if (Array.isArray(payload.messages)) {
    return payload.messages.map((message) => {
      const source = message && typeof message === 'object' ? message : { text: message }
      const from = String(source.from || source.source || '').trim()
      const to = String(source.to || source.target || '').trim()
      const text = String(source.text || source.name || source.message || '').trim()
      return { name: [from, to].filter(Boolean).join(' → ') + (text ? '：' + text : '') }
    })
  }
  return []
}

/**
 * Why the chart looks the way it does: the skill must state the business
 * scenario and which analysis fields it read before a chart is accepted.
 */
function flowchartBasis(payload) {
  const source = payload && typeof payload.basis === 'object' && payload.basis ? payload.basis : null
  if (!source) {
    throw new ProposalError('生成流程图前需先说明业务场景与引用的分析内容（basis）', {
      code: 'FLOWCHART_BASIS_REQUIRED',
      details: { fields: ['scenario', 'refs'] },
    })
  }
  const scenario = String(source.scenario || '').trim()
  const refs = (Array.isArray(source.refs) ? source.refs : [])
    .map((ref) => String(ref || '').trim())
    .filter(Boolean)
  if (scenario.length < 10) {
    throw new ProposalError('流程图生成依据中的业务场景说明过短（至少 10 字）', { code: 'FLOWCHART_BASIS_EMPTY' })
  }
  if (refs.length === 0) {
    throw new ProposalError('流程图生成依据需要至少引用一条分析内容（flows、功能设计、集成等）', { code: 'FLOWCHART_BASIS_EMPTY' })
  }
  return { scenario, refs }
}

function namesOf(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => String(typeof item === 'string' ? item : (item && (item.name || item.title || item.system)) || '').trim())
    .filter(Boolean)
}

/** Everything a chart may legitimately cite from the confirmed analysis. */
function analysisRefIndex(analysis) {
  const designs = Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
  const systems = Array.isArray(analysis.integrationSystems) ? analysis.integrationSystems : []
  return {
    flows: namesOf(analysis.flows),
    functions: [...namesOf(analysis.functions), ...designs.flatMap((design) => namesOf(design.functions))],
    rules: [...namesOf(analysis.rules), ...designs.flatMap((design) => namesOf(design.rules))],
    integrations: [
      ...namesOf(analysis.integration || analysis.integrations),
      ...systems.map((system) => system.system),
      ...systems.flatMap((system) => namesOf(system.items)),
    ],
  }
}

const REF_PREFIXES = {
  flows: 'flows', flow: 'flows', 流程: 'flows',
  functions: 'functions', function: 'functions', 功能: 'functions',
  rules: 'rules', rule: 'rules', 规则: 'rules',
  integrations: 'integrations', integration: 'integrations', systems: 'integrations', 集成: 'integrations',
}

/** True when a ref names (or quotes) an analysis item; loose enough for arrows. */
function refResolvable(ref, index) {
  const text = String(ref || '').trim()
  if (!text) return false
  const split = text.indexOf(':')
  const prefix = split > 0 ? REF_PREFIXES[text.slice(0, split).trim().toLowerCase()] : ''
  const value = split > 0 ? text.slice(split + 1).trim() : text
  const pools = prefix ? [index[prefix]] : Object.values(index)
  return pools.some((pool) => (pool || []).some((name) => (
    value === name || value.includes(name) || name.includes(value)
  )))
}

function assertAnalysisVersion(payload, analysis) {
  const declared = payload && payload.analysisVersion != null ? payload.analysisVersion : payload && payload.analysis_version
  if (declared == null || String(declared).trim() === '') return
  if (Number(declared) !== Number(analysis.version)) {
    throw new ProposalError(`提案依据的分析版本 V${declared} 已过期，当前为 V${analysis.version}，请重新读取分析`, {
      code: 'ANALYSIS_VERSION_STALE',
      details: { declared: Number(declared), current: Number(analysis.version) },
    })
  }
}

const FLOWCHART_HTML_LIMIT = 2 * 1024 * 1024
const PROTOTYPE_HTML_LIMIT = 200 * 1024

/**
 * Prototype pages are served with inline scripts allowed (see the
 * prototype-preview CSP), so everything that could leave the page — script
 * src, frames, external URLs, event handlers, meta refresh — is stripped;
 * inline scripts, inline styles and data: images stay.
 */
function sanitizePrototypeHtml(raw, pageName) {
  const html = String(raw || '').trim()
  if (!html) return ''
  if (Buffer.byteLength(html) > PROTOTYPE_HTML_LIMIT) {
    throw new ProposalError(`原型页面「${pageName}」HTML 超过 200 KB 上限`, {
      code: 'PROTOTYPE_HTML_INVALID',
      details: { page: pageName, issue: 'too-large', limit: PROTOTYPE_HTML_LIMIT, bytes: Buffer.byteLength(html) },
    })
  }
  const cleaned = html
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi, '')
    .replace(/<(iframe|object|embed|base|link)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(iframe|object|embed|base|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\ssrcset\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(xlink:href|href|src|action|poster)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"')
    .replace(/(xlink:href|href|src|action|poster)\s*=\s*javascript:[^\s>]+/gi, '$1="#"')
    .replace(/(xlink:href|href|src|action|poster)\s*=\s*(["'])\s*(?:https?:)?\/\/[^"']*\2/gi, '$1="#"')
    .replace(/(xlink:href|href|src|action|poster)\s*=\s*(?:https?:)?\/\/[^\s>]+/gi, '$1="#"')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/url\(\s*(["']?)\s*(?:https?:)?\/\/[^)'"]*\1\s*\)/gi, 'none')
  const issues = []
  if (/<script\b[^>]*\bsrc\s*=/i.test(cleaned)) issues.push('脚本引用外部资源')
  if (/(?:xlink:href|href|src|action|poster)\s*=\s*(["']?)\s*(?:https?:)?\/\//i.test(cleaned)) issues.push('存在外部资源引用')
  if (/@import\b/i.test(cleaned)) issues.push('样式含 @import')
  if (/<iframe\b|<object\b|<embed\b|<base\b|<link\b/i.test(cleaned)) issues.push('存在嵌入或外链元素')
  if (!/<html\b/i.test(cleaned) && !/<body\b/i.test(cleaned)) issues.push('缺少文档结构')
  if (!/<(div|section|main|article|form|ul|table)\b/i.test(cleaned)) issues.push('缺少页面容器元素')
  if (issues.length) {
    throw new ProposalError(`原型页面「${pageName}」HTML 未通过自包含校验：${issues.join('；')}`, {
      code: 'PROTOTYPE_HTML_INVALID',
      details: { page: pageName, issues },
    })
  }
  return cleaned
}

/**
 * Skill-authored chart HTML is stored and served as-is, so scripts, embedded
 * frames, external styles/scripts and event handlers are stripped first.
 */
function sanitizeSkillHtml(raw) {
  const html = String(raw || '').trim()
  if (!html) return ''
  if (Buffer.byteLength(html) > FLOWCHART_HTML_LIMIT) {
    throw new ProposalError('技能产出的流程图 HTML 超过 2 MB 上限', {
      code: 'FLOWCHART_HTML_TOO_LARGE',
      details: { limit: FLOWCHART_HTML_LIMIT, bytes: Buffer.byteLength(html) },
    })
  }
  return html
    .replace(/<(script|iframe|object|embed|base)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|iframe|object|embed|base|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|xlink:href)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"')
    .replace(/(href|src|xlink:href)\s*=\s*javascript:[^\s>]+/gi, '$1="#"')
    .trim()
}

registerAction('generate_flowchart', ({ payload, req, user, project }) => {
  requireAction(user.role, 'requirement.analyze')
  requireStatus(req, ['需求分析中', '需求评审中'], '只有分析中或评审中的需求可以生成流程图')
  const analysis = latest('requirement_versions', req.id)
  if (!analysis) throw new ProposalError('生成流程图前需要先有分析版本', { code: 'ANALYSIS_MISSING' })
  assertAnalysisVersion(payload, analysis)
  const analysisData = parseJson(analysis.analysis_json, {}) || {}
  const diagramType = normalizeDiagramType(payload.diagramType || payload.diagram_type)
  const basis = flowchartBasis(payload)
  const unresolved = basis.refs.filter((ref) => !refResolvable(ref, analysisRefIndex(analysisData)))
  if (unresolved.length) {
    throw new ProposalError(`流程图依据引用了分析中不存在的内容：${unresolved.join('、')}`, {
      code: 'FLOWCHART_BASIS_UNKNOWN',
      details: { unresolved },
    })
  }
  const steps = normalizeFlowchartSteps(flowchartStepsOf(payload))
  if (steps.length === 0) {
    throw new ProposalError('流程图至少需要一个有效步骤（steps、nodes 或 messages）', { code: 'FLOWCHART_EMPTY' })
  }
  const requested = String(payload.renderer || '').trim()
  const skill = flowchartSkill(project.id, requested)
  if (diagramType !== 'function' && (!skill || skill.slug !== 'archify')) {
    throw new ProposalError(`「${DIAGRAM_TYPES[diagramType]}」需要项目启用 archify 技能后生成`, {
      code: 'FLOWCHART_RENDERER_REQUIRED',
      details: { diagramType },
    })
  }
  if (String(payload.html || '').trim() && !skill) {
    throw new ProposalError('提交技能 HTML 前需先在项目中启用 archify 或 prd-visuals', {
      code: 'FLOWCHART_HTML_NOT_ALLOWED',
      details: { requested },
    })
  }
  const skillHtml = sanitizeSkillHtml(payload.html)
  const renderer = skill ? (requested || skill.slug) : 'builtin'
  const title = nonEmpty(
    payload.title || req.title + ' · ' + DIAGRAM_TYPES[diagramType],
    '流程图缺少标题',
    'FLOWCHART_TITLE_REQUIRED',
  )
  const htmlSource = skillHtml ? 'skill' : 'builtin'
  const html = skillHtml || renderFlowchartHtml({
    title,
    steps,
    renderer,
    skill: skill ? `${skill.slug}@${skill.version}` : '内置确定性渲染器',
  })
  const id = uid('FC-')
  run(
    `INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, skill_slug, skill_version,
      source_json, html, html_size, html_sha256, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, req.id, analysis.version, renderer, skill ? skill.slug : '', skill ? skill.version : '',
    JSON.stringify({ title, diagramType, steps, basis, htmlSource, skillTrace: payload.skillTrace || [] }),
    html, Buffer.byteLength(html),
    crypto.createHash('sha256').update(html).digest('hex'), user.id, now(), now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'flowchart-version',
    message: `生成${DIAGRAM_TYPES[diagramType]} ${id}`,
    payload: { id, renderer, skill: skill ? skill.slug : 'builtin', diagramType, steps: steps.length, htmlSource },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'flowchart.generate', 'requirement', req.id, null,
    { flowchartId: id, renderer, diagramType, htmlSource })
  return { flowchartId: id, renderer, skill: skill ? skill.slug : 'builtin', diagramType, steps: steps.length, htmlSource }
})

const DESIGN_TOKEN_RULES = {
  accent: 'color', text: 'color', muted: 'color', background: 'color', border: 'color',
  radius: 'length', fontSize: 'length', fontFamily: 'text',
}
const DESIGN_TOKEN_KEYS = Object.keys(DESIGN_TOKEN_RULES)
const DESIGN_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const DESIGN_LENGTH = /^\d+(?:\.\d+)?px$/

function normalizeDesignTokens(raw, appName) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const tokens = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!DESIGN_TOKEN_RULES[key]) {
      throw new ProposalError(`设计规范令牌包含未知键：${key}`, {
        code: 'PROTOTYPE_DESIGN_TOKEN_INVALID',
        details: { application: appName, token: key, allowed: DESIGN_TOKEN_KEYS },
      })
    }
    const text = String(value == null ? '' : value).trim()
    if (!text) continue
    if (DESIGN_TOKEN_RULES[key] === 'color' && !DESIGN_COLOR.test(text)) {
      throw new ProposalError(`「${appName}」的颜色令牌「${key}」必须是 #rgb 或 #rrggbb`, {
        code: 'PROTOTYPE_DESIGN_TOKEN_INVALID', details: { application: appName, token: key, value: text },
      })
    }
    if (DESIGN_TOKEN_RULES[key] === 'length' && !DESIGN_LENGTH.test(text)) {
      throw new ProposalError(`「${appName}」的长度令牌「${key}」必须是像素值（如 10px）`, {
        code: 'PROTOTYPE_DESIGN_TOKEN_INVALID', details: { application: appName, token: key, value: text },
      })
    }
    if (text.length > 120) {
      throw new ProposalError(`「${appName}」的令牌「${key}」过长`, {
        code: 'PROTOTYPE_DESIGN_TOKEN_INVALID', details: { application: appName, token: key },
      })
    }
    tokens[key] = text
  }
  return tokens
}

function designSpecEntry(entry, name, project, applicationId) {
  const sources = (Array.isArray(entry.sources) ? entry.sources : [])
    .map((source) => String(source || '').trim())
    .filter(Boolean)
  if (sources.length === 0) {
    throw new ProposalError(`「${name}」的 designSpec 需要至少一条设计规范来源路径`, {
      code: 'PROTOTYPE_DESIGN_SPEC_PATH', details: { application: name },
    })
  }
  const normalized = sources.map((relPath) => {
    try {
      return resolveDesignSpecSource(project.id, applicationId || null, relPath)
    } catch (error) {
      throw new ProposalError(error.message || '设计规范来源不合法', {
        code: 'PROTOTYPE_DESIGN_SPEC_PATH', details: { application: name, path: relPath },
      })
    }
  })
  return { name, applicationId: applicationId || null, sources: normalized, tokens: normalizeDesignTokens(entry.tokens, name) }
}

/**
 * Apps with a design spec must declare which files and tokens the prototype
 * follows; an app without one may still submit its spec, nothing is invented.
 */
function normalizeDesignSpec(payload, req, project) {
  const source = payload && payload.designSpec && typeof payload.designSpec === 'object' ? payload.designSpec : null
  const provided = source && Array.isArray(source.applications) ? source.applications : []
  const byName = new Map()
  for (const entry of provided) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ProposalError('designSpec.applications 的每一项必须是对象', { code: 'PROTOTYPE_DESIGN_SPEC_INVALID' })
    }
    const name = String(entry.name || '').trim()
    if (!name) throw new ProposalError('designSpec 应用条目缺少 name', { code: 'PROTOTYPE_DESIGN_SPEC_INVALID' })
    if (byName.has(name)) throw new ProposalError(`designSpec 重复登记应用：${name}`, { code: 'PROTOTYPE_DESIGN_SPEC_INVALID' })
    byName.set(name, entry)
  }
  const apps = listApplications(project.id, { includeDisabled: true })
  const appIdOf = (name) => (apps.find((app) => app.name === name) || {}).id || null
  const designDocs = docsForAnalysis(req, project).docs.filter((doc) => doc.kind === 'design')
  const applications = []
  const covered = new Set()
  for (const doc of designDocs) {
    const name = doc.applicationName || ''
    if (!name) continue
    const entry = byName.get(name)
    if (!entry) {
      if (doc.scope === 'missing') continue
      throw new ProposalError(`「${name}」已配置设计规范，生成原型前需在 designSpec 中提交来源与令牌`, {
        code: 'PROTOTYPE_DESIGN_SPEC_REQUIRED',
        details: { application: name, source: doc.relPath },
      })
    }
    applications.push(designSpecEntry(entry, name, project, doc.applicationId || appIdOf(name)))
    covered.add(name)
  }
  for (const [name, entry] of byName) {
    if (covered.has(name)) continue
    applications.push(designSpecEntry(entry, name, project, appIdOf(name)))
  }
  return applications.length ? { applications } : null
}

/** Every function the current analysis can back, with its owning application. */
function analysisFunctionIndex(analysisData) {
  const index = new Map()
  const designs = Array.isArray(analysisData.applicationDesigns) ? analysisData.applicationDesigns : []
  for (const design of designs) {
    for (const item of Array.isArray(design.functions) ? design.functions : []) {
      const fn = normalizeFunctionEntry(item)
      if (fn.name && !index.has(fn.name)) index.set(fn.name, { ...fn, app: design.name || '' })
    }
  }
  for (const item of Array.isArray(analysisData.functions) ? analysisData.functions : []) {
    const fn = normalizeFunctionEntry(item)
    if (fn.name && !index.has(fn.name)) index.set(fn.name, { ...fn, app: '' })
  }
  return index
}

/** Page functions inherit description/fields/states/interactions from analysis. */
function enrichPrototypePages(pages, analysisData) {
  const index = analysisFunctionIndex(analysisData)
  return pages.map((page) => {
    const functions = page.functions.map((raw) => {
      const provided = typeof raw === 'string' ? { name: raw } : (raw || {})
      const name = String(provided.name || provided.title || '').trim()
      const base = index.get(name)
      if (!base) {
        throw new ProposalError(`原型页面「${page.name}」引用了分析中不存在的功能：${name || '（空）'}`, {
          code: 'PROTOTYPE_FUNCTION_UNKNOWN',
          details: { page: page.name, function: name },
        })
      }
      return {
        ...base,
        ...provided,
        name,
        app: String(provided.app || page.app || base.app || '').trim(),
        module: String(provided.module || page.module || base.module || '').trim(),
        description: String(provided.description || base.description || '').trim(),
        acceptance: String(provided.acceptance || base.acceptance || '').trim(),
        fields: provided.fields && provided.fields.length ? normalizeFields(provided.fields) : base.fields,
        states: provided.states && provided.states.length ? normalizeStates(provided.states) : base.states,
        interactions: asFunctionList(provided.interactions || provided.interaction).length
          ? asFunctionList(provided.interactions || provided.interaction)
          : base.interactions,
      }
    })
    const app = String(page.app || functions.find((fn) => fn.app)?.app || '').trim()
    const module = String(page.module || functions.find((fn) => fn.module)?.module || '').trim()
    return {
      ...page,
      app,
      module,
      functions,
      states: normalizeStates(page.states),
      interactions: asFunctionList(page.interactions || page.interaction),
    }
  })
}

function normalizePrototypePages(raw, { requireModule = true, analysis: analysisData = null } = {}) {
  let pages = (Array.isArray(raw) ? raw : []).map((page) => ({
    ...page,
    name: nonEmpty(page?.name, '原型页面缺少名称', 'PROTOTYPE_PAGE_NAME'),
    app: String((page && (page.app || page.application)) || '').trim(),
    module: String((page && page.module) || '').trim(),
    functions: Array.isArray(page?.functions) ? page.functions : [],
  }))
  if (pages.length === 0) throw new ProposalError('原型至少需要一页', { code: 'PROTOTYPE_EMPTY' })
  if (analysisData) pages = enrichPrototypePages(pages, analysisData)
  for (const page of pages) {
    if (page.functions.length === 0) {
      throw new ProposalError(`原型页面「${page.name}」缺少功能说明`, { code: 'PROTOTYPE_FUNCTION_MISSING' })
    }
    if (requireModule && !page.module) {
      throw new ProposalError(`原型页面「${page.name}」缺少所属模块（module）`, { code: 'PROTOTYPE_MODULE_REQUIRED' })
    }
    if (typeof page.html === 'string' && page.html.trim()) {
      page.html = sanitizePrototypeHtml(page.html, page.name)
    }
  }
  return pages
}

registerAction('generate_prototype', ({ payload, req, user, project }) => {
  requireAction(user.role, 'prototype.generate')
  requireStatus(req, ['需求分析中', '需求评审中'], '只有分析中或评审中的需求可以生成原型')
  const analysis = latest('requirement_versions', req.id)
  if (!analysis) throw new ProposalError('生成原型前需要先有分析版本', { code: 'ANALYSIS_MISSING' })
  assertAnalysisVersion(payload, analysis)
  const pages = normalizePrototypePages(payload.pages, { analysis: parseJson(analysis.analysis_json, {}) || {} })
  const designSpec = normalizeDesignSpec(payload, req, project)
  const version = nextVersion('prototypes', req.id)
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, skill_trace_json, design_spec_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    uid('PT-'),
    req.id,
    version,
    JSON.stringify(pages),
    'draft',
    analysis.version,
    Array.isArray(payload.skillTrace) ? JSON.stringify(payload.skillTrace) : null,
    designSpec ? JSON.stringify(designSpec) : null,
    user.id,
    now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'prototype-version',
    message: `生成原型 V${version}`,
    payload: {
      version,
      pages: pages.length,
      designSpec: designSpec ? designSpec.applications.length : 0,
    },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'prototype.generate', 'requirement', req.id, null, { version })
  return { version }
})

registerAction('revise_prototype', ({ payload, req, user, project }) => {
  requireAction(user.role, 'prototype.generate')
  const base = latest('prototypes', req.id)
  if (!base) throw new ProposalError('还没有原型版本，请先生成原型', { code: 'PROTOTYPE_MISSING' })
  const instruction = nonEmpty(payload.instruction, '改稿需要说明修改意图', 'PROTOTYPE_INSTRUCTION_REQUIRED')
  const pages = normalizePrototypePages(payload.pages || parseJson(base.pages_json, []), { requireModule: false })
  const version = nextVersion('prototypes', req.id)
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, design_spec_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uid('PT-'),
    req.id,
    version,
    JSON.stringify(pages),
    'draft',
    base.analysis_version,
    base.design_spec_json || null,
    user.id,
    now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'prototype-version',
    message: `原型改稿 V${version}：${instruction}`,
    payload: { version, instruction },
    actorId: user.id,
  })
  return { version }
})

registerAction('confirm_prototype', ({ req, user, project }) => {
  requireAction(user.role, 'prototype.confirm')
  const base = latest('prototypes', req.id)
  if (!base) throw new ProposalError('还没有原型版本，请先生成原型', { code: 'PROTOTYPE_MISSING' })
  if (base.status === 'confirmed') return { version: base.version, alreadyConfirmed: true }
  run("UPDATE prototypes SET status = 'confirmed' WHERE id = ?", base.id)
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'prototype-confirm',
    message: `确认原型 V${base.version}`,
    payload: { version: base.version },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'prototype.confirm', 'requirement', req.id, { status: 'draft' }, { status: 'confirmed', version: base.version })
  return { version: base.version }
})

function analysisSections(analysis) {
  const list = (value) => (Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item : item.name || item.title || '')).filter(Boolean) : [])
  return {
    description: typeof analysis.description === 'string' ? analysis.description : '',
    flows: list(analysis.flows),
    functions: list(analysis.functions),
    rules: list(analysis.rules),
    supportFunctions: list(analysis.supportFunctions),
    integration: list(analysis.integration || analysis.integrations),
    acceptance: list(analysis.acceptance),
  }
}

function asTextList(value) {
  if (Array.isArray(value)) return value.map((item) => textOf(item)).filter(Boolean)
  if (value == null) return []
  const raw = typeof value === 'object' ? (value.value || value.text || value.label || '') : String(value)
  return String(raw).split(/[\n、;；,，]/).map((item) => item.trim()).filter(Boolean)
}

function clarificationAnswer(answers, key) {
  const raw = answers[key]
  if (raw == null) return ''
  if (typeof raw === 'string') return raw.trim()
  if (typeof raw === 'object' && !Array.isArray(raw)) return String(raw.value || raw.text || raw.label || '').trim()
  return asTextList(raw).join('、')
}

const THUMBNAIL_MAX_BYTES = 300 * 1024

/** Latest cached page thumbnail, inlined only when it is already on disk. */
function inlinePrototypeThumbnail(projectId, prototypeId, page) {
  try {
    const dir = path.join(projectWorkspaceRoot(projectId), 'previews', 'thumbs')
    if (!fs.existsSync(dir)) return null
    const prefix = `prototype-${prototypeId}-${page}-`
    const files = fs.readdirSync(dir).filter((name) => name.startsWith(prefix) && name.endsWith('.png'))
    if (!files.length) return null
    files.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs)
    const file = path.join(dir, files[0])
    if (fs.statSync(file).size > THUMBNAIL_MAX_BYTES) return null
    return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`
  } catch {
    return null
  }
}

/**
 * The spec chapter renderer can only assemble what exists upstream. Gaps are
 * reported together so one round of analysis updates closes them all.
 */
function flowchartSources(reqId) {
  return all('SELECT source_json FROM flowcharts WHERE requirement_id = ?', reqId)
    .map((row) => parseJson(row.source_json, {}) || {})
}

function analysisReadiness(reqId, analysis) {
  const designs = Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
  const functions = []
  for (const design of designs) {
    for (const fn of Array.isArray(design.functions) ? design.functions : []) functions.push(fn)
  }
  if (!functions.length) {
    for (const fn of Array.isArray(analysis.functions) ? analysis.functions : []) functions.push(fn)
  }
  const undocumented = functions
    .map((fn) => (typeof fn === 'string' ? { name: fn } : fn || {}))
    .filter((fn) => fn.name && !String(fn.description || '').trim() && !String(fn.acceptance || '').trim())
    .map((fn) => 'functions:' + fn.name)
  const gaps = [...undocumented]
  if (!designs.length) gaps.push('applicationDesigns')
  const hasCharts = Number(get('SELECT COUNT(*) AS n FROM flowcharts WHERE requirement_id = ?', reqId)?.n || 0) > 0
  const plans = Array.isArray(analysis.diagramPlan) ? analysis.diagramPlan : []
  if (!plans.length && !hasCharts) gaps.push('diagramPlan')
  return gaps
}

function buildSpecContent({ req, analysis, prototype, version, analysisVersion, skill, createdAt }) {
  const parts = analysisSections(analysis)
  const designs = Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
  const systems = Array.isArray(analysis.integrationSystems) ? analysis.integrationSystems : []
  const pages = parseJson(prototype?.pages_json, []) || []
  const clarification = parseJson(req.clarification_json, {}) || {}
  const answers = clarification.answers || clarification
  const chapter = (id, body) => `<section class="req-chapter" id="${id}"><h2>${chapterTitle(id)}</h2>${body}</section>`
  const ul = (items) => (items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p>待补充</p>')
  const answer = (key) => clarificationAnswer(answers, key)

  const involvedApps = parseJson(req.involved_apps_json, []) || []
  const overview = `<p>${escapeHtml(parts.description || req.title)}</p><div class="meta-grid">`
    + `<div><span>目标</span><p>${escapeHtml(answer('goal') || '待补充')}</p></div>`
    + `<div><span>范围</span><p>${escapeHtml(answer('scope') || '待补充')}</p></div>`
    + `<div><span>边界</span><p>${escapeHtml(answer('boundary') || '待补充')}</p></div>`
    + `<div><span>涉及应用</span><p>${escapeHtml(involvedApps.join('、') || '待补充')}</p></div>`
    + '</div>'

  const flowcharts = all(
    'SELECT analysis_version, skill_slug, skill_version, source_json FROM flowcharts WHERE requirement_id = ? ORDER BY created_at ASC',
    req.id,
  ).map((row) => {
    const source = parseJson(row.source_json, {}) || {}
    return { ...row, diagramType: source.diagramType || '', title: source.title || '' }
  })
  const plans = Array.isArray(analysis.diagramPlan) ? analysis.diagramPlan : []
  const planTable = plans.length
    ? `<h3>图表计划</h3><table class="grid"><thead><tr><th>图类型</th><th>图题</th><th>场景</th><th>状态</th></tr></thead><tbody>${
      plans.map((plan) => {
        const done = flowcharts.some((row) => row.diagramType === plan.type)
        return `<tr><td>${escapeHtml(DIAGRAM_TYPES[plan.type] || plan.type)}</td><td>${escapeHtml(plan.title || '待补充')}</td><td>${escapeHtml(plan.scenario || '待补充')}</td><td>${done ? '已生成' : '待生成'}</td></tr>`
      }).join('')
    }</tbody></table>`
    : ''
  const flowBody = planTable
    + (parts.flows.length
      ? `<h3>业务步骤</h3><ol>${parts.flows.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol>`
      : '<p>业务流程待补充</p>')
    + (flowcharts.length
      ? `<h3>流程图产物</h3><ul>${flowcharts.map((row) => `<li>${escapeHtml(DIAGRAM_TYPES[row.diagramType] || '流程图')}${row.title ? `：${escapeHtml(row.title)}` : ''}（分析版本 v${row.analysis_version}${row.skill_slug ? `；技能 ${escapeHtml(row.skill_slug)}@${escapeHtml(row.skill_version || '')}` : ''}）</li>`).join('')}</ul>`
      : '')

  const functionRows = []
  for (const design of designs) {
    for (const fn of design.functions || []) {
      functionRows.push({
        app: design.name,
        module: fn.module || '通用',
        name: fn.name || fn.title || '',
        acceptance: fn.acceptance || '',
      })
    }
  }
  if (!functionRows.length) {
    for (const name of parts.functions) functionRows.push({ app: '通用', module: '通用', name, acceptance: '' })
  }
  const functionTable = functionRows.length
    ? `<table class="grid"><thead><tr><th>应用</th><th>模块</th><th>功能</th><th>验收口径</th></tr></thead><tbody>`
      + functionRows.map((row) => `<tr><td>${escapeHtml(row.app || '待补充')}</td><td>${escapeHtml(row.module)}</td><td>${escapeHtml(row.name || '待补充')}</td><td>${escapeHtml(row.acceptance || '待补充')}</td></tr>`).join('')
      + '</tbody></table>'
    : '<p>功能清单待补充</p>'
  const requirementsBody = `<h3>角色</h3>${ul(asTextList(answer('roles')))}
    <h3>场景</h3>${parts.flows.length ? `<ol>${parts.flows.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol>` : '<p>场景待补充</p>'}
    <h3>功能清单</h3>${functionTable}`

  const functionFields = (fn) => {
    if (!fn || typeof fn !== 'object') return ''
    const fields = Array.isArray(fn.fields) ? fn.fields : []
    const states = Array.isArray(fn.states) ? fn.states : []
    const interactions = Array.isArray(fn.interactions) ? fn.interactions : []
    const rows = fields.map((field) => `<tr><td>${escapeHtml(textOf(field.name))}</td><td>${escapeHtml(textOf(field.type || '文本'))}</td><td>${field.required ? '必填' : '可选'}</td><td>${escapeHtml(textOf(field.note))}</td></tr>`).join('')
    const fieldTable = rows
      ? `<table class="grid"><thead><tr><th>字段</th><th>类型</th><th>必填</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="muted">分析未提供字段</p>'
    const stateLine = states.length
      ? `<p class="muted">状态：${escapeHtml(states.map((state) => textOf(state.name) + (state.description ? '（' + textOf(state.description) + '）' : '')).join('、'))}</p>`
      : ''
    const interactionLine = interactions.length
      ? `<p class="muted">交互：${escapeHtml(interactions.map(textOf).filter(Boolean).join('；'))}</p>`
      : ''
    return fieldTable + stateLine + interactionLine
  }

  const moduleBlocks = (design) => groupByModule(design).map((group) => `<div class="module"><h4>${escapeHtml(group.label)}</h4>`
    + (group.functions.length
      ? `<h5>功能说明</h5><ul>${group.functions.map((fn) => {
        const detail = typeof fn === 'string' ? '' : textOf(fn.description || fn.detail)
        const acceptance = typeof fn === 'string' ? '' : textOf(fn.acceptance)
        return `<li>${escapeHtml(nameOf(fn))}${detail ? `：${escapeHtml(detail)}` : ''}${acceptance ? `（验收：${escapeHtml(acceptance)}）` : ''}${functionFields(fn)}</li>`
      }).join('')}</ul>`
      : '')
    + (group.rules.length ? `<h5>业务规则说明</h5><ul>${group.rules.map((rule) => `<li>${escapeHtml(nameOf(rule))}</li>`).join('')}</ul>` : '')
    + (group.support.length ? `<h5>支撑功能说明</h5><p>${escapeHtml(group.support.map(nameOf).join('、'))}</p>` : '')
    + '</div>').join('')

  const designBlocks = designs.length
    ? designs
    : [{ name: '通用', summary: '', functions: analysis.functions, rules: analysis.rules, supportFunctions: analysis.supportFunctions }]
  const functionChapter = designBlocks.some((design) => (design.functions || []).length || (design.rules || []).length || (design.supportFunctions || []).length)
    ? designBlocks.map((design) => `<article><h3>${escapeHtml(design.name || '未标注应用')}</h3>`
      + (design.summary ? `<p>${escapeHtml(design.summary)}</p>` : '')
      + moduleBlocks(design)
      + '</article>').join('')
    : '<p>功能说明待补充</p>'

  const integrationChapter = (systems.length
    ? systems.map((system) => `<h3>${escapeHtml(system.system || '未命名系统')}</h3>`
      + (system.direction ? `<p>方向：${escapeHtml(system.direction)}</p>` : '')
      + (system.description ? `<p>${escapeHtml(system.description)}</p>` : '')
      + (system.items.length
        ? `<ul>${system.items.map((point) => `<li>${escapeHtml(point.name)}${point.detail ? `：${escapeHtml(point.detail)}` : ''}</li>`).join('')}</ul>`
        : '<p>集成功能点待补充</p>')).join('')
    : ul(parts.integration))
    + `<h3>验收口径</h3>${ul(parts.acceptance)}`

  const grouped = new Map()
  pages.forEach((page, index) => {
    const app = String(page.app || page.application || '').trim() || '未标注应用'
    if (!grouped.has(app)) grouped.set(app, [])
    grouped.get(app).push({ page, index })
  })
  const appendixA = grouped.size
    ? [...grouped.entries()].map(([app, items]) => `<h3>${escapeHtml(app)}</h3><div class="page-grid">${
      items.map(({ page, index }) => {
        const title = page.name || page.title || `页面 ${index + 1}`
        const module = page.module ? String(page.module) : ''
        const image = inlinePrototypeThumbnail(req.project_id, prototype.id, index)
        return `<figure class="page-card">${
          image ? `<img src="${image}" alt="${escapeHtml(title)}">` : '<div class="thumb-missing">暂无缩略图</div>'
        }<figcaption><strong>${escapeHtml(title)}</strong><div class="page-meta">${module ? `<span>模块：${escapeHtml(module)}</span>` : ''}</div><a href="/previews/artifact/prototype/${escapeHtml(prototype.id)}?page=${index}" target="_blank" rel="noopener">打开交互原型</a></figcaption></figure>`
      }).join('')
    }</div>`).join('')
    : '<p>原型页面待补充</p>'

  const round = Number(get('SELECT MAX(round) AS r FROM reviews WHERE requirement_id = ?', req.id)?.r || 0)
  const appendixB = `<table class="grid"><tbody>`
    + `<tr><th>需求</th><td>${escapeHtml(req.code || '未编号')} ${escapeHtml(req.title)}</td></tr>`
    + `<tr><th>分析版本</th><td>V${analysisVersion}</td></tr>`
    + `<tr><th>原型版本</th><td>V${prototype.version}（已确认）</td></tr>`
    + `<tr><th>生成技能</th><td>${escapeHtml(skill ? `${skill.slug}@${skill.version}` : '内核模板')}</td></tr>`
    + `<tr><th>生成时间</th><td>${escapeHtml(createdAt)}</td></tr>`
    + `<tr><th>评审轮次</th><td>${round ? `已发起 ${round} 轮` : '未发起'}</td></tr>`
    + `<tr><th>图计划完成度</th><td>${plans.length
      ? `${plans.filter((plan) => flowcharts.some((row) => row.diagramType === plan.type)).length} / ${plans.length}`
      : flowcharts.length ? `${flowcharts.length} 张（未登记图计划）` : '无图计划'}</td></tr>`
    + `</tbody></table><h3>变更记录</h3><ul><li>V${version}：首次生成（分析 V${analysisVersion}，原型 V${prototype.version}）。</li></ul>`

  return [
    chapter('overview', overview),
    chapter('flow', flowBody),
    chapter('requirements', requirementsBody),
    chapter('functions', functionChapter),
    chapter('integration', integrationChapter),
    chapter('appendix-a', appendixA),
    chapter('appendix-b', appendixB),
  ].join('')
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

registerAction('generate_spec', ({ req, user, project }) => {
  requireAction(user.role, 'spec.publish')
  requireStatus(req, ['需求分析中'], '只有分析中的需求可以生成说明书')
  const analysis = latest('requirement_versions', req.id)
  if (!analysis) throw new ProposalError('生成说明书前需要先有分析版本', { code: 'ANALYSIS_MISSING' })
  const prototype = latest('prototypes', req.id)
  if (!prototype || prototype.status !== 'confirmed') {
    throw new ProposalError('原型尚未确认，不能生成说明书', { code: 'PROTOTYPE_UNCONFIRMED' })
  }
  const analysisData = parseJson(analysis.analysis_json, {}) || {}
  const gaps = analysisReadiness(req.id, analysisData)
  if (gaps.length) {
    throw new ProposalError(`分析版本 V${analysis.version} 缺少说明书所需内容：${gaps.slice(0, 8).join('、')}${gaps.length > 8 ? ' 等' : ''}`, {
      code: 'SPEC_ANALYSIS_INCOMPLETE',
      details: { gaps, analysisVersion: analysis.version },
    })
  }
  const version = nextVersion('specs', req.id)
  const evidence = latestSkillEvidence(req.id, ['prd-assemble'])
  const createdAt = now()
  const content = buildSpecContent({
    req,
    analysis: analysisData,
    prototype,
    version,
    analysisVersion: analysis.version,
    skill: evidence,
    createdAt,
  })
  const html = renderSpecTemplate(DEFAULT_SPEC_TEMPLATE, {
    docTitle: req.title,
    docSubtitle: req.code || '',
    docNav: '需求说明书',
    content,
  })
  assertSpecSafety(html)
  assertSpecStructure(html, { docType: 'requirement', codes: [req.code].filter(Boolean) })
  const markdown = content.replace(/<img\b[^>]*>/gi, '').replace(/<[^>]+>/g, '')
  const specId = uid('SPEC-')
  run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at, skill_slug, skill_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    specId,
    req.id,
    version,
    markdown,
    html,
    analysis.version,
    prototype.version,
    'draft',
    user.id,
    createdAt,
    evidence ? evidence.slug : null,
    evidence ? evidence.version : null,
  )
  const quality = evaluateSpecQuality({ req, analysis: analysisData, prototype, specHtml: html, flowcharts: flowchartSources(req.id) })
  saveSpecQuality({
    requirementId: req.id,
    specId,
    specVersion: version,
    conclusion: quality.conclusion,
    findings: quality.findings,
    checks: quality.checks,
    sources: ['kernel'],
    createdBy: user.id,
  })
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'spec-version',
    message: `生成说明书 V${version}（质检${quality.conclusion === 'pass' ? '通过' : '需修改'}）`,
    payload: {
      version, analysisVersion: analysis.version, prototypeVersion: prototype.version,
      skill: evidence ? `${evidence.slug}@${evidence.version}` : null,
      quality: quality.conclusion,
    },
    actorId: user.id,
  })
  return {
    version,
    specId,
    quality: {
      conclusion: quality.conclusion,
      blockers: quality.findings.filter((item) => item.level === 'blocker').length,
      findings: quality.findings,
    },
  }
})

registerAction('run_spec_quality', ({ payload, req, user, project }) => {
  requireAction(user.role, 'spec.publish')
  const spec = payload.specId
    ? get('SELECT * FROM specs WHERE id = ? AND requirement_id = ?', payload.specId, req.id)
    : latest('specs', req.id)
  if (!spec) throw new ProposalError('还没有说明书版本，请先生成说明书', { code: 'SPEC_MISSING' })
  const analysis = get(
    'SELECT * FROM requirement_versions WHERE requirement_id = ? AND version = ?',
    req.id, spec.analysis_version,
  ) || latest('requirement_versions', req.id)
  if (!analysis) throw new ProposalError('说明书缺少分析版本，无法质检', { code: 'ANALYSIS_MISSING' })
  const versionedPrototype = get('SELECT * FROM prototypes WHERE requirement_id = ? AND version = ?', req.id, spec.prototype_version)
  const prototype = versionedPrototype || latest('prototypes', req.id) || {}
  const result = evaluateSpecQuality({
    req,
    analysis: parseJson(analysis.analysis_json, {}),
    prototype,
    specHtml: spec.html || '',
    flowcharts: flowchartSources(req.id),
  })
  const modelFindings = Array.isArray(payload.findings) ? payload.findings : []
  const findings = mergeFindings(result.findings, modelFindings)

  // 标注副本落盘检查：说明书产物已写盘时，同目录必须存在结构完整的标注副本。
  const specOut = get('SELECT abs_path, rel_path FROM output_files WHERE kind = ? AND requirement_id = ? AND ref_id = ?', 'spec', req.id, spec.id + ':html')
  const annCheck = { id: 'ANN-02', ok: true, detail: '标注副本：存在且结构完整' }
  if (!specOut || !fs.existsSync(specOut.abs_path)) {
    annCheck.ok = false
    annCheck.detail = '产物尚未落盘，跳过标注副本检查'
  } else {
    const annAbs = annotatedFileName(specOut.abs_path)
    if (!fs.existsSync(annAbs)) {
      annCheck.ok = false
      annCheck.detail = `标注副本缺失：${specOut.rel_path}`
      findings.push({ id: 'ANN-02', level: 'suggestion', location: '标注副本', issue: '说明书缺少标注副本，请重新生成产物', action: 'regenerate_spec' })
    } else {
      const annValid = validateAnnotatedPage(fs.readFileSync(annAbs, 'utf8'))
      if (!annValid.ok) {
        annCheck.ok = false
        annCheck.detail = `标注副本结构不完整：${annValid.errors.join('；')}`
        findings.push({ id: 'ANN-02', level: 'suggestion', location: '标注副本', issue: `标注副本结构不完整：${annValid.errors.join('；')}`, action: 'regenerate_spec' })
      } else if (annValid.warnings.length) {
        annCheck.detail = `标注副本警告：${annValid.warnings.join('；')}`
      }
    }
  }
  result.checks.push(annCheck)
  result.checks.sort((a, b) => String(a.id).localeCompare(String(b.id)))

  const blockers = findings.filter((item) => item.level === 'blocker')
  const conclusion = blockers.length ? 'blocked' : 'pass'
  const evidence = latestSkillEvidence(req.id, ['prd-quality'])
  const sources = ['kernel']
  if (evidence) sources.push(`${evidence.slug}@${evidence.version}`)
  const report = saveSpecQuality({
    requirementId: req.id,
    specId: spec.id,
    specVersion: spec.version,
    conclusion,
    findings,
    checks: result.checks,
    sources,
    skillSlug: evidence ? evidence.slug : null,
    skillVersion: evidence ? evidence.version : null,
    createdBy: user.id,
  })
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'spec-quality',
    message: `说明书 V${spec.version} 质检${conclusion === 'pass' ? '通过' : '需修改'}`,
    payload: { specId: spec.id, version: spec.version, conclusion, blockers: blockers.length, modelFindings: modelFindings.length },
    actorId: user.id,
  })
  return {
    specId: spec.id,
    version: spec.version,
    reportId: report.id,
    quality: {
      conclusion,
      blockers: blockers.length,
      suggestions: findings.length - blockers.length,
      findings,
    },
  }
})

registerAction('publish_spec', ({ payload, req, user, project }) => {
  requireAction(user.role, 'spec.publish')
  const spec = payload.specId ? get('SELECT * FROM specs WHERE id = ? AND requirement_id = ?', payload.specId, req.id) : latest('specs', req.id)
  if (!spec) throw new ProposalError('还没有说明书版本，请先生成说明书', { code: 'SPEC_MISSING' })
  if (spec.status === 'published') return { version: spec.version, alreadyPublished: true }
  const report = latestSpecQuality(spec.id)
  if (!report) {
    throw new ProposalError('说明书尚未质检，请先重新质检或重新生成', {
      statusCode: 409,
      code: 'SPEC_QUALITY_REQUIRED',
      details: { specId: spec.id, version: spec.version },
    })
  }
  if (report.conclusion !== 'pass') {
    const blockers = report.findings.filter((item) => item.level === 'blocker')
    throw new ProposalError('说明书质检未通过，修复阻断项后才能发布', {
      statusCode: 409,
      code: 'SPEC_QUALITY_BLOCKED',
      details: { specId: spec.id, version: spec.version, reportId: report.id, findings: blockers },
    })
  }
  run("UPDATE specs SET status = 'published' WHERE id = ?", spec.id)
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'spec-publish',
    message: `发布说明书 V${spec.version}`,
    payload: { version: spec.version, qualityReportId: report.id, checkedAt: report.createdAt },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'spec.publish', 'spec', spec.id, { status: 'draft' }, { status: 'published', qualityReportId: report.id })
  return { version: spec.version }
})

registerAction('start_review', ({ payload, req, user, project }) => {
  requireAction(user.role, 'review.start')
  const spec = latest('specs', req.id)
  if (!spec || spec.status !== 'published') {
    throw new ProposalError('发起评审前需要已发布的说明书', { code: 'SPEC_NOT_PUBLISHED' })
  }
  const reviewers = Array.isArray(payload.reviewers) ? payload.reviewers.filter(Boolean) : []
  if (reviewers.length < 2) throw new ProposalError('评审至少需要两名评审人', { code: 'REVIEWERS_REQUIRED' })
  const round = Number(get('SELECT MAX(round) AS r FROM reviews WHERE requirement_id = ?', req.id)?.r || 0) + 1
  const id = uid('RV-')
  run(
    'INSERT INTO reviews (id, requirement_id, spec_id, round, reviewers_json, deadline, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id,
    req.id,
    spec.id,
    round,
    JSON.stringify(reviewers),
    payload.deadline || null,
    'open',
    user.id,
    now(),
  )
  let advanced = null
  if (req.status === '需求分析中') {
    const moved = transitionRequirement({ req, to: '需求评审中', note: `发起第 ${round} 轮评审`, actorId: user.id })
    if (!moved.ok) throw new ProposalError(moved.reason, { code: 'STATUS_GATE' })
    advanced = moved.to
  }
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'review-start',
    message: `发起第 ${round} 轮评审`,
    payload: { reviewId: id, round, reviewers },
    actorId: user.id,
  })
  return { reviewId: id, round, status: advanced || req.status }
})

registerAction('add_annotation', ({ payload, req, user, project }) => {
  requireAction(user.role, 'requirement.annotate')
  requireStatus(req, REVIEW_STATUSES, '只有评审中的需求可以批注')
  const review = get("SELECT * FROM reviews WHERE requirement_id = ? AND status = 'open' ORDER BY round DESC LIMIT 1", req.id)
  if (!review) throw new ProposalError('没有进行中的评审轮次', { code: 'REVIEW_NOT_OPEN' })
  const content = nonEmpty(payload.content, '批注内容不能为空', 'ANNOTATION_EMPTY')
  const annotationId = uid('AN-')
  run(
    'INSERT INTO annotations (id, review_id, section, quote, content, author_id, stale, created_at) VALUES (?,?,?,?,?,?,?,?)',
    annotationId,
    review.id,
    payload.section || '',
    payload.quote || '',
    content,
    0,
    user.id,
    now(),
  )
  let suggestionId = null
  if (payload.suggestion && typeof payload.suggestion === 'object') {
    const title = nonEmpty(payload.suggestion.title, '改进建议需要标题', 'SUGGESTION_TITLE_REQUIRED')
    const seq = Number(get('SELECT MAX(seq) AS s FROM suggestions WHERE review_id = ?', review.id)?.s || 0) + 1
    suggestionId = uid('SG-')
    run(
      'INSERT INTO suggestions (id, review_id, requirement_id, seq, title, detail, expected, status, annotation_ids_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      suggestionId,
      review.id,
      req.id,
      seq,
      title,
      payload.suggestion.detail || '',
      payload.suggestion.expected || '',
      '待处理',
      JSON.stringify([annotationId]),
      user.id,
      now(),
    )
  }
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'annotation',
    message: suggestionId ? '新增批注并转为改进建议' : '新增批注',
    payload: { annotationId, suggestionId, reviewId: review.id },
    actorId: user.id,
  })
  return { annotationId, suggestionId, reviewId: review.id }
})

registerAction('close_suggestion', ({ payload, req, user, project }) => {
  requireAction(user.role, 'suggestion.close')
  const suggestion = payload.suggestionId
    ? get('SELECT * FROM suggestions WHERE id = ? AND requirement_id = ?', payload.suggestionId, req.id)
    : get('SELECT * FROM suggestions WHERE requirement_id = ? ORDER BY seq LIMIT 1', req.id)
  if (!suggestion) throw new ProposalError('改进建议不存在', { statusCode: 404, code: 'SUGGESTION_NOT_FOUND' })
  const published = get("SELECT * FROM specs WHERE requirement_id = ? AND status = 'published' ORDER BY version DESC LIMIT 1", req.id)
  if (!published) throw new ProposalError('关闭建议前需要有已发布的说明书版本', { code: 'SPEC_NOT_PUBLISHED' })
  if (suggestion.resolution_version && Number(suggestion.resolution_version) >= Number(published.version)) {
    return { suggestionId: suggestion.id, status: suggestion.status, unchanged: true }
  }
  run(
    "UPDATE suggestions SET status = '已消除', resolution_version = ?, resolution_note = ? WHERE id = ?",
    published.version,
    payload.note || '',
    suggestion.id,
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'suggestion-close',
    message: `关闭改进建议 ${suggestion.id}`,
    payload: { suggestionId: suggestion.id, version: published.version },
    actorId: user.id,
  })
  return { suggestionId: suggestion.id, status: '已消除', version: published.version }
})

function gradeChange(payload, project) {
  const explicit = String(payload.grade || '')
  if (['一般', '中等', '重大'].includes(explicit)) return explicit
  const text = `${payload.reason || ''}\n${payload.content || ''}`
  const apps = (scopeOf(project).applications || []).filter(Boolean)
  const hitsHigh = /集成|接口|验收口径|数据迁移|权限/.test(text) || apps.some((app) => text.includes(app))
  if (hitsHigh) return '重大'
  if (text.trim().length > 200) return '中等'
  return '一般'
}

function scopeOf(project) {
  const raw = parseJson(project.system_scope_json, {}) || {}
  return raw
}

registerAction('request_change', ({ payload, req, user, project }) => {
  requireAction(user.role, 'change.create')
  requireStatus(req, CHANGE_STATUSES, `需求「${req.status}」不在可变更的阶段`)
  const reason = nonEmpty(payload.reason, '变更需要说明原因', 'CHANGE_REASON_REQUIRED')
  const content = nonEmpty(payload.content, '变更需要说明内容', 'CHANGE_CONTENT_REQUIRED')
  const grade = gradeChange({ reason, content, grade: payload.grade }, project)
  const seq = Number(get('SELECT MAX(seq) AS s FROM changes WHERE requirement_id = ?', req.id)?.s || 0) + 1
  const id = uid('CHG-')
  run(
    'INSERT INTO changes (id, requirement_id, seq, reason, content, grade, impact_json, handling, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    id,
    req.id,
    seq,
    reason,
    content,
    grade,
    JSON.stringify(payload.impact || {}),
    'pending',
    'open',
    user.id,
    now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'change-request',
    message: `发起变更 ${grade}`,
    payload: { changeId: id, grade, seq },
    actorId: user.id,
  })
  return { changeId: id, grade, seq }
})

registerAction('schedule', ({ payload, req, user, project }) => {
  requireAction(user.role, 'planning.schedule')
  const iterationId = nonEmpty(payload.iterationId, '排期需要指定迭代', 'ITERATION_REQUIRED')
  const iteration = get('SELECT * FROM iterations WHERE id = ? AND project_id = ?', iterationId, project.id)
  if (!iteration) throw new ProposalError('迭代不存在', { statusCode: 404, code: 'ITERATION_NOT_FOUND' })
  if (iteration.status === 'released') throw new ProposalError('已发布迭代只读，不能继续排期', { code: 'ITERATION_RELEASED' })
  run('UPDATE requirements SET iteration_id = ?, updated_at = ? WHERE id = ?', iterationId, now(), req.id)
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'schedule',
    message: `排入迭代 ${iteration.name}`,
    payload: { iterationId, iterationName: iteration.name },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'planning.schedule', 'requirement', req.id, { iterationId: req.iteration_id || null }, { iterationId })
  return { iterationId, iterationName: iteration.name }
})

// --- project / iteration / deliverable actions ------------------------------

registerAction('create_project', ({ payload, user, role }) => {
  requireAction(role, 'project.create')
  const created = createProject(payload, user)
  return { projectId: created.project.id, code: created.project.code, name: created.project.name }
})

registerAction('create_iteration', ({ payload, project, user, role }) => {
  requireAction(role, 'iteration.create')
  const projectId = project?.id || payload.projectId
  if (!projectId) throw new ProposalError('创建迭代需要指定项目', { code: 'PROJECT_REQUIRED' })
  const detail = createIteration(projectId, payload, user)
  return { iterationId: detail.iteration.id, code: detail.iteration.code, name: detail.iteration.name }
})

registerAction('assign_iteration', ({ payload, req, user, role }) => {
  requireAction(role, 'iteration.assign')
  if (!req) throw new ProposalError('分配迭代需要需求上下文', { code: 'REQUIREMENT_REQUIRED' })
  const iterationId = nonEmpty(payload.iterationId, '分配迭代需要指定迭代', 'ITERATION_REQUIRED')
  const detail = assignRequirement(iterationId, req.id, user)
  return { iterationId, requirementId: req.id, plannedDays: detail.plannedDays }
})

registerAction('export_deliverable', ({ payload, project, user, role }) => {
  requireAction(role, 'deliverable.export')
  if (!project) throw new ProposalError('导出交付物需要项目上下文', { code: 'PROJECT_REQUIRED' })
  const kind = nonEmpty(payload.kind, '导出需要指定交付物类型', 'DELIVERABLE_KIND_REQUIRED')
  const id = nonEmpty(payload.id, '导出需要指定交付物', 'DELIVERABLE_ID_REQUIRED')
  const exported = exportDeliverable(project.id, kind, id, { format: payload.format || 'markdown' }, user)
  return { exportId: exported.export.id, fileName: exported.export.fileName, sha256: exported.export.sha256 }
})

registerAction('publish_baseline', ({ payload, project, user }) => {
  if (!project) throw new ProposalError('生成产品基线需要项目上下文', { code: 'PROJECT_REQUIRED' })
  // a confirmed baseline is a memory artifact: it lands in the memory card and
  // stays out of the knowledge base, same as baselines from 立即整理
  const written = writeMemoryDoc(project.id, {
    kind: 'baseline',
    name: payload.name,
    content: payload.content,
    basis: payload.basis,
    applicationId: payload.applicationId || null,
  }, user)
  return {
    relPath: written.relPath,
    name: written.title,
    applicationId: written.applicationId || null,
    bytes: Buffer.byteLength(String(payload.content || ''), 'utf8'),
    backup: written.backup || null,
    version: written.version,
    unchanged: written.unchanged,
  }
})

registerAction('propose_memory_facts', ({ payload, project, user, role }) => {
  if (!project) throw new ProposalError('记忆事实提案需要项目上下文', { code: 'PROJECT_REQUIRED' })
  const facts = payload && payload.facts
  const result = proposeFacts(project.id, user.id, role, facts)
  // Candidate facts only enter the tray: confirmation stays on the memory
  // hub and nothing here may confirm or render them as confirmed memory.
  return {
    projectId: project.id,
    inserted: result.inserted,
    duplicates: result.duplicates,
    conflicts: result.conflicts,
    items: result.items,
  }
})

registerAction('generate_memory_doc', ({ payload, project, user }) => {
  if (!project) throw new ProposalError('整理项目记忆需要项目上下文', { code: 'PROJECT_REQUIRED' })
  const kind = String(payload.kind || '').trim()
  if (!MEMORY_KINDS[kind]) {
    throw new ProposalError(`未知记忆类型：${kind || '（空）'}`, {
      code: 'MEMORY_KIND_INVALID', details: { kinds: Object.keys(MEMORY_KINDS) },
    })
  }
  const written = writeMemoryDoc(project.id, { ...payload, kind }, user)
  // Memory docs never enter the knowledge base; sweep any legacy rows that a
  // pre-2026-12-15 rescan may have registered for their paths.
  purgeMemoryKnowledgeSources(project.id)
  return {
    kind: written.kind,
    applicationId: written.applicationId || null,
    version: written.version,
    unchanged: written.unchanged,
    relPath: written.relPath,
    title: written.title,
    summary: written.summary || '',
    backup: written.backup || null,
  }
})
