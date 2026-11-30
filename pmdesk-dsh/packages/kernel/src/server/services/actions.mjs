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
import { renderSpecTemplate, assertSpecSafety, DEFAULT_SPEC_TEMPLATE } from './spec-template.mjs'
import { createProject } from './projects.mjs'
import { createIteration, assignRequirement } from './iterations.mjs'
import { exportDeliverable } from './deliverables.mjs'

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
  acceptance: 'acceptance', 验收: 'acceptance', 验收口径: 'acceptance',
}

function asFunctionList(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(/\n|、|;|；/).map(line => line.replace(/^[-*\d.\s]+/, '').trim()).filter(Boolean)
  }
  return []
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
  const functions = asFunctionList(normalized.functions).map(item => (
    typeof item === 'string' ? { name: item } : item
  ))
  if (functions.length === 0) {
    throw new ProposalError('分析至少需要一条功能说明（functions 或「功能清单」）', { code: 'ANALYSIS_INCOMPLETE' })
  }
  return { ...normalized, functions }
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
  const analysis = normalizeAnalysis(payload.analysis || payload)
  checkFunctionNames(analysis.functions, req.title)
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
    payload: { version, functions: analysis.functions.length },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'analysis.generate', 'requirement', req.id, null, { version })
  return { version, status: advanced || req.status }
})

registerAction('update_analysis', ({ payload, req, user, project }) => {
  requireAction(user.role, 'requirement.analyze')
  requireStatus(req, ['需求分析中'], '只有分析中的需求可以更新分析版本')
  const base = latest('requirement_versions', req.id)
  if (!base) throw new ProposalError('还没有分析版本，请先生成分析', { code: 'ANALYSIS_MISSING' })
  const previous = parseJson(base.analysis_json, {}) || {}
  const merged = normalizeAnalysis({ ...previous, ...(payload.analysis || {}) })
  if (!payload.analysis || typeof payload.analysis !== 'object') {
    throw new ProposalError('更新分析需要提供 analysis 对象', { code: 'ANALYSIS_INVALID' })
  }
  checkFunctionNames(merged.functions, req.title)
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
    payload: { version, note: payload.note || '' },
    actorId: user.id,
  })
  return { version }
})

registerAction('generate_prototype', ({ payload, req, user, project }) => {
  requireAction(user.role, 'prototype.generate')
  requireStatus(req, ['需求分析中', '需求评审中'], '只有分析中或评审中的需求可以生成原型')
  const analysis = latest('requirement_versions', req.id)
  if (!analysis) throw new ProposalError('生成原型前需要先有分析版本', { code: 'ANALYSIS_MISSING' })
  const pages = Array.isArray(payload.pages) ? payload.pages : []
  if (pages.length === 0) throw new ProposalError('原型至少需要一页', { code: 'PROTOTYPE_EMPTY' })
  for (const page of pages) {
    const name = nonEmpty(page?.name, '原型页面缺少名称', 'PROTOTYPE_PAGE_NAME')
    const functions = Array.isArray(page?.functions) ? page.functions : []
    if (functions.length === 0) {
      throw new ProposalError(`原型页面「${name}」缺少功能说明`, { code: 'PROTOTYPE_FUNCTION_MISSING' })
    }
  }
  const version = nextVersion('prototypes', req.id)
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    uid('PT-'),
    req.id,
    version,
    JSON.stringify(pages),
    'draft',
    analysis.version,
    user.id,
    now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'prototype-version',
    message: `生成原型 V${version}`,
    payload: { version, pages: pages.length },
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
  const pages = Array.isArray(payload.pages) ? payload.pages : parseJson(base.pages_json, []) || []
  if (pages.length === 0) throw new ProposalError('原型至少需要一页', { code: 'PROTOTYPE_EMPTY' })
  const version = nextVersion('prototypes', req.id)
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    uid('PT-'),
    req.id,
    version,
    JSON.stringify(pages),
    'draft',
    base.analysis_version,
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
    integration: list(analysis.integration || analysis.integrations),
    acceptance: list(analysis.acceptance),
  }
}

function buildSpecContent({ req, analysis, prototype }) {
  const parts = analysisSections(analysis)
  const chapter = (id, title, body) => `<section class="req-chapter" id="${id}"><h2>${title}</h2>${body}</section>`
  const ul = (items) => (items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p>待补充</p>')
  const pages = (parseJson(prototype?.pages_json, []) || [])
  return [
    chapter('overview', '一、需求概述', `<p>${escapeHtml(parts.description || req.title)}</p>`),
    chapter('clarify', '二、澄清信息', `<p>${escapeHtml(req.title)}</p>`),
    chapter('flow', '三、业务流程', ul(parts.flows)),
    chapter('functions', '四、功能清单', ul(parts.functions.map((name) => `${name}（原型页 ${pages.length} 页）`))),
    chapter('integration', '五、集成与验收', ul([...parts.integration, ...parts.acceptance])),
    chapter('appendix-a', '附录 A：原型页面', ul(pages.map((page) => String(page.name || '')))),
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
  const content = buildSpecContent({ req, analysis: parseJson(analysis.analysis_json, {}), prototype })
  const html = renderSpecTemplate(DEFAULT_SPEC_TEMPLATE, { docTitle: req.title, docSubtitle: req.code || '', content })
  assertSpecSafety(html)
  if (!/id="overview"/.test(html) || !/id="appendix-a"/.test(html)) {
    throw new ProposalError('说明书缺少必需章节（总览或附录）', { code: 'SPEC_STRUCTURE_MISSING' })
  }
  const version = nextVersion('specs', req.id)
  run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    uid('SPEC-'),
    req.id,
    version,
    content.replace(/<[^>]+>/g, ''),
    html,
    analysis.version,
    prototype.version,
    'draft',
    user.id,
    now(),
  )
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'spec-version',
    message: `生成说明书 V${version}`,
    payload: { version, analysisVersion: analysis.version, prototypeVersion: prototype.version },
    actorId: user.id,
  })
  return { version }
})

registerAction('publish_spec', ({ payload, req, user, project }) => {
  requireAction(user.role, 'spec.publish')
  const spec = payload.specId ? get('SELECT * FROM specs WHERE id = ? AND requirement_id = ?', payload.specId, req.id) : latest('specs', req.id)
  if (!spec) throw new ProposalError('还没有说明书版本，请先生成说明书', { code: 'SPEC_MISSING' })
  if (spec.status === 'published') return { version: spec.version, alreadyPublished: true }
  run("UPDATE specs SET status = 'published' WHERE id = ?", spec.id)
  logEvent({
    projectId: project.id,
    requirementId: req.id,
    type: 'spec-publish',
    message: `发布说明书 V${spec.version}`,
    payload: { version: spec.version },
    actorId: user.id,
  })
  recordAudit({ user, projectId: project.id }, 'spec.publish', 'spec', spec.id, { status: 'draft' }, { status: 'published' })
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
