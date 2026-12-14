// Materialize requirement artifacts as real files inside the Session workspace.
//
// Why: the DSH right Sidebar previews files by `dsh-resource://file/session/<sid>/<path>`
// addresses, and the Host reads them through the Session's workspace root. So every
// HTML/Markdown artifact we want previewable must exist on disk, under the directory we
// handed the Agent as its cwd (`<dataRoot>/projects/<projectId>`), with a
// workspace-relative path we can turn into an address.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { all, get, now, run, uid, logEvent } from '../db.mjs'
import { renderPrototypePage } from './prototype-html.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import { registerKnowledgeSource } from './knowledge-base.mjs'
import { writeAnnotatedCopy, annotatedFileName } from './page-annotation.mjs'

/** The workspace root this project's Sessions run in; outputs/ lives under it. */
export function projectWorkspace(projectId) {
  return projectWorkspaceRoot(projectId)
}

/** Filesystem-safe single path segment. */
function safeName(value, fallback) {
  const cleaned = String(value == null ? '' : value)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return cleaned || fallback
}

function writeFile(absPath, content) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true })
  fs.writeFileSync(absPath, content, Buffer.isBuffer(content) ? undefined : 'utf8')
}

/** HTML artifact kinds that get a review-ready `.annotated.html` sibling. */
const ANNOTATABLE_KINDS = new Set(['spec', 'prototype', 'flowchart', 'iteration-spec'])

/** Best-effort annotation copy; a failure never breaks the artifact write. */
function writeAnnotatedSibling({ projectId, requirementId, kind, relPath, absPath, content }) {
  if (!ANNOTATABLE_KINDS.has(kind)) return
  if (!/\.html?$/i.test(relPath)) return
  try {
    writeAnnotatedCopy(absPath, Buffer.isBuffer(content) ? content.toString('utf8') : String(content), relPath)
  } catch (error) {
    logEvent({
      projectId,
      requirementId: requirementId || null,
      type: 'page-annotation-failed',
      message: `标注副本写入失败：${error && error.message ? error.message : error}`,
      payload: { relPath },
    })
  }
}

/**
 * Write one artifact file and record it. Same (kind, refId, relPath) updates in place so
 * regenerating a version does not pile up duplicate rows.
 */
export function writeOutput({ projectId, requirementId, kind, refId, version, label, relPath, content, generatedFrom, functionId }) {
  const root = projectWorkspace(projectId)
  const absPath = path.join(root, relPath.split('/').join(path.sep))
  const hash = crypto.createHash('sha256').update(Buffer.isBuffer(content) ? content : String(content)).digest('hex')
  const existing = get('SELECT * FROM output_files WHERE kind = ? AND ref_id = ? AND rel_path = ?', kind, String(refId), relPath)
  const diskHash = (() => {
    try {
      return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex')
    } catch {
      return null
    }
  })()
  if (existing && existing.content_hash === hash && diskHash === hash) {
    run('UPDATE output_files SET label = ?, version = ?, requirement_id = ? WHERE id = ?',
      label || '', version == null ? null : Number(version), requirementId || null, existing.id)
    const annAbs = annotatedFileName(absPath)
    if (!fs.existsSync(annAbs)) {
      writeAnnotatedSibling({ projectId, requirementId, kind, relPath, absPath, content })
    }
    return { id: existing.id, kind, label: label || '', relPath, absPath, version: version == null ? null : Number(version), skipped: true, sessionId: sessionIdOfRequirement(requirementId) }
  }
  if (existing && existing.edited_at) {
    const historyDir = path.join(root, '.history')
    fs.mkdirSync(historyDir, { recursive: true })
    const stamp = now().replace(/[:.]/g, '-')
    try {
      fs.copyFileSync(absPath, path.join(historyDir, `${stamp}-${path.basename(absPath)}`))
    } catch {
      // the file may already be gone; the new write still wins
    }
  }
  writeFile(absPath, content)
  writeAnnotatedSibling({ projectId, requirementId, kind, relPath, absPath, content })
  const at = now()
  if (existing) {
    run(`UPDATE output_files SET updated_at = ?, abs_path = ?, label = ?, version = ?, requirement_id = ?,
      content_hash = ?, generated_from = ?, function_id = COALESCE(?, function_id) WHERE id = ?`,
    at, absPath, label || '', version == null ? null : Number(version), requirementId || null,
    hash, generatedFrom || null, functionId || null, existing.id)
    registerOutputSource(projectId, relPath, hash)
    return { id: existing.id, kind, label: label || '', relPath, absPath, version: version == null ? null : Number(version), sessionId: sessionIdOfRequirement(requirementId) }
  }
  const id = uid('OUT-')
  run('INSERT INTO output_files (id, project_id, requirement_id, kind, ref_id, version, label, rel_path, abs_path, session_id, created_at, updated_at, content_hash, generated_from, function_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, projectId, requirementId || null, kind, String(refId), version == null ? null : Number(version), label || '', relPath, absPath, sessionIdOfRequirement(requirementId), at, at, hash, generatedFrom || null, functionId || null)
  registerOutputSource(projectId, relPath, hash)
  return { id, kind, label: label || '', relPath, absPath, sessionId: sessionIdOfRequirement(requirementId), version: version == null ? null : Number(version) }
}

/** Best-effort knowledge registration; a failure never breaks artifact writes. */
function registerOutputSource(projectId, relPath, hash) {
  try {
    registerKnowledgeSource(projectId, {
      origin: 'output',
      relPath,
      title: String(relPath).split('/').pop() || '',
      ext: path.extname(relPath).toLowerCase(),
      contentHash: hash,
    })
  } catch (error) {
    logEvent({ projectId, requirementId: null, type: 'knowledge-register-failed', message: `产物登记失败：${error.message}` })
  }
}

function sessionIdOfRequirement(requirementId) {
  if (!requirementId) return null
  const row = get('SELECT session_id FROM requirement_sessions WHERE requirement_id = ?', requirementId)
  return row ? row.session_id : null
}

/** Everything recorded for one requirement, newest first. */
export function listOutputs(requirementId) {
  return all('SELECT * FROM output_files WHERE requirement_id = ? ORDER BY updated_at DESC', requirementId).map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    relPath: row.rel_path,
    absPath: row.abs_path,
    sessionId: row.session_id || null,
    version: row.version,
    updatedAt: row.updated_at,
    editedAt: row.edited_at || null,
    edited: Boolean(row.edited_at),
  }))
}

/** One artifact row by id (404 handled by the caller). */
export function getOutput(id) {
  return get('SELECT * FROM output_files WHERE id = ?', id) || null
}

/** Markdown artifacts are the only ones a human may edit in the right pane. */
export function editableOutput(row) {
  return Boolean(row) && String(row.rel_path || '').toLowerCase().endsWith('.md')
}

/**
 * Read one artifact back as text. Returns `null` when the row or the file is
 * gone, so the API can answer 404 instead of an empty document.
 */
export function readOutput(id) {
  const row = getOutput(id)
  if (!row) return null
  let content
  try {
    content = fs.readFileSync(row.abs_path, 'utf8')
  } catch {
    return null
  }
  return {
    id: row.id,
    kind: row.kind,
    label: row.label || '',
    relPath: row.rel_path,
    version: row.version,
    updatedAt: row.updated_at,
    editedAt: row.edited_at || null,
    edited: Boolean(row.edited_at),
    editable: editableOutput(row),
    content,
  }
}

/**
 * Save a human edit straight to the artifact file. This deliberately does NOT
 * touch `requirements` or `requirement_versions`: business facts keep going
 * through the proposal gate, only the rendered document changes.
 */
export function saveOutput(id, content, actor, options = {}) {
  const row = getOutput(id)
  if (!row) return { ok: false, code: 'OUTPUT_MISSING', message: '产物文件不存在' }
  const baseUpdatedAt = options && options.baseUpdatedAt ? String(options.baseUpdatedAt) : null
  if (baseUpdatedAt && baseUpdatedAt !== row.updated_at) {
    let current = ''
    try { current = fs.existsSync(row.abs_path) ? fs.readFileSync(row.abs_path, 'utf8') : '' } catch { current = '' }
    if (current !== (typeof content === 'string' ? content : '')) {
      return {
        ok: false,
        code: 'OUTPUT_CONFLICT',
        message: '这份文档已经被更新过，请先载入最新内容再保存',
        output: { id: row.id, updatedAt: row.updated_at, content: current },
      }
    }
  }
  if (!editableOutput(row)) return { ok: false, code: 'OUTPUT_READONLY', message: '只有 Markdown 产物可以编辑' }
  const root = projectWorkspace(row.project_id)
  const relative = path.relative(root, row.abs_path)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return { ok: false, code: 'OUTPUT_UNSAFE', message: '产物路径不在项目工作区内' }
  }
  const text = typeof content === 'string' ? content : ''
  if (Buffer.byteLength(text, 'utf8') > 512 * 1024) {
    return { ok: false, code: 'OUTPUT_TOO_LARGE', message: '文档超过 512KB，请在会话中处理' }
  }
  fs.mkdirSync(path.dirname(row.abs_path), { recursive: true })
  fs.writeFileSync(row.abs_path, text, 'utf8')
  const at = now()
  run('UPDATE output_files SET updated_at = ?, edited_at = ?, edited_by = ? WHERE id = ?', at, at, actor && actor.id ? actor.id : null, id)
  return {
    ok: true,
    output: {
      id: row.id,
      kind: row.kind,
      label: row.label || '',
      relPath: row.rel_path,
      version: row.version,
      updatedAt: at,
      editedAt: at,
      edited: true,
      editable: true,
    },
  }
}

/** Everything recorded for one project, newest first (Knowledge / 输出物 views). */
export function listProjectOutputs(projectId) {
  return all(
    `SELECT o.*, r.code AS req_code, r.title AS req_title, r.iteration_id AS iteration_id, i.name AS iteration_name,
            s.session_id AS bound_session
       FROM output_files o
       LEFT JOIN requirements r ON r.id = o.requirement_id
       LEFT JOIN iterations i ON i.id = r.iteration_id
       LEFT JOIN requirement_sessions s ON s.requirement_id = o.requirement_id
      WHERE o.project_id = ?
      ORDER BY o.updated_at DESC
      LIMIT 200`,
    projectId,
  ).map((row) => ({
    id: row.id,
    requirementId: row.requirement_id,
    code: row.req_code || null,
    title: row.req_title || null,
    iterationId: row.iteration_id || null,
    iterationName: row.iteration_name || null,
    kind: row.kind,
    refId: row.ref_id || null,
    label: row.label,
    relPath: row.rel_path,
    absPath: row.abs_path,
    version: row.version,
    sessionId: row.bound_session || null,
    updatedAt: row.updated_at,
    missing: !(() => {
      try {
        return fs.existsSync(row.abs_path)
      } catch {
        return false
      }
    })(),
  }))
}

function bullet(value) {
  return typeof value === 'string' ? value : ''
}

/** A readable Markdown rendering of one analysis version (the PRD text the chat produced). */
export function analysisMarkdown(requirement, version, analysis) {
  const data = analysis && typeof analysis === 'object' ? analysis : {}
  const designs = Array.isArray(data.applicationDesigns) ? data.applicationDesigns : []
  const systems = Array.isArray(data.integrationSystems) ? data.integrationSystems : []
  const lines = []
  lines.push('# ' + (requirement.code ? requirement.code + ' ' : '') + (requirement.title || '未命名需求'))
  lines.push('')
  lines.push('> 需求分析 v' + version + ' · 由 pmdesk 生成')
  lines.push('')
  const sections = [
    ['业务描述', [bullet(data.description)]],
    ['业务流程', Array.isArray(data.flows) ? data.flows.map((f) => '- ' + (typeof f === 'string' ? f : f.name || f.title || '')) : []],
    ['功能清单', Array.isArray(data.functions) ? data.functions.map((f) => '- ' + (typeof f === 'string' ? f : f.name || f.title || '')) : []],
    ['业务规则', Array.isArray(data.rules) ? data.rules.map((r) => '- ' + (typeof r === 'string' ? r : r.name || r.title || r.rule || '')) : []],
    ['支撑功能', Array.isArray(data.supportFunctions) ? data.supportFunctions.map((f) => '- ' + (typeof f === 'string' ? f : f.name || '')) : []],
    ['集成与接口', [bullet(data.integration)]],
    ['验收口径', [bullet(data.acceptance)]],
  ]
  for (const [title, body] of sections) {
    const content = body.filter((line) => line && line.trim() && line.trim() !== '- ')
    if (!content.length) continue
    lines.push('## ' + title)
    lines.push('')
    for (const line of content) lines.push(line)
    lines.push('')
  }
  if (designs.length) {
    lines.push('## 应用功能设计')
    lines.push('')
    for (const design of designs) {
      lines.push('### ' + (design.name || '未命名应用'))
      lines.push('')
      if (design.summary) { lines.push(design.summary); lines.push('') }
      for (const fn of design.functions || []) {
        const name = typeof fn === 'string' ? fn : fn.name || fn.title || ''
        const detail = typeof fn === 'string' ? '' : [fn.description, fn.acceptance ? `验收：${fn.acceptance}` : ''].filter(Boolean).join('；')
        lines.push('- ' + name + (detail ? '：' + detail : ''))
      }
      if ((design.rules || []).length) {
        lines.push('')
        lines.push('业务规则：')
        for (const rule of design.rules) lines.push('- ' + (typeof rule === 'string' ? rule : rule.name || rule.rule || ''))
      }
      if ((design.supportFunctions || []).length) {
        lines.push('')
        lines.push('支撑功能：')
        for (const item of design.supportFunctions) lines.push('- ' + (typeof item === 'string' ? item : item.name || ''))
      }
      lines.push('')
    }
  }
  if (systems.length) {
    lines.push('## 应用集成')
    lines.push('')
    for (const system of systems) {
      lines.push('### ' + (system.system || '未命名系统'))
      lines.push('')
      if (system.direction) { lines.push('方向：' + system.direction); lines.push('') }
      if (system.description) { lines.push(system.description); lines.push('') }
      for (const point of system.items || []) {
        const name = typeof point === 'string' ? point : point.name || ''
        const detail = typeof point === 'string' ? '' : point.detail || ''
        lines.push('- ' + name + (detail ? '：' + detail : ''))
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}

/**
 * Regenerate every artifact file for one requirement.
 * Idempotent: the same versions rewrite the same paths.
 */
export function syncRequirementOutputs(requirementId) {
  const requirement = get('SELECT * FROM requirements WHERE id = ?', requirementId)
  if (!requirement) return []
  const projectId = requirement.project_id
  const code = requirement.code || requirement.id
  for (const row of all('SELECT * FROM requirement_versions WHERE requirement_id = ? ORDER BY version', requirementId)) {
    const analysis = row.analysis_json ? JSON.parse(row.analysis_json) : {}
    writeOutput({
      projectId,
      requirementId,
      kind: 'analysis',
      refId: row.id,
      version: row.version,
      label: '需求分析 v' + row.version,
      relPath: '04-analysis/' + safeName(code, requirementId) + '-需求分析-v' + row.version + '.md',
      content: analysisMarkdown(requirement, row.version, analysis),
    })
  }
  for (const row of all('SELECT * FROM specs WHERE requirement_id = ? ORDER BY version', requirementId)) {
    if (row.html) {
      writeOutput({
        projectId,
        requirementId,
        kind: 'spec',
        refId: row.id + ':html',
        version: row.version,
        label: '需求分析说明书 v' + row.version,
        relPath: '07-deliverables/' + safeName(code, requirementId) + '-说明书-v' + row.version + '.html',
        content: row.html,
      })
    }
    if (row.markdown) {
      writeOutput({
        projectId,
        requirementId,
        kind: 'spec-md',
        refId: row.id + ':md',
        version: row.version,
        label: '需求分析说明书 v' + row.version + '（Markdown）',
        relPath: '07-deliverables/' + safeName(code, requirementId) + '-需求分析说明书-v' + row.version + '.md',
        content: row.markdown,
      })
    }
  }
  for (const row of all('SELECT * FROM prototypes WHERE requirement_id = ? ORDER BY version', requirementId)) {
    const pages = row.pages_json ? JSON.parse(row.pages_json) : []
    pages.forEach((page, index) => {
      const rendered = renderPrototypePage({ pages }, index)
      if (!rendered || rendered.status !== 200 || !rendered.body) return
      writeOutput({
        projectId,
        requirementId,
        kind: 'prototype',
        refId: row.id + ':' + index,
        version: row.version,
        label: '界面原型 v' + row.version + ' · ' + (page.name || '页面 ' + (index + 1)),
        relPath: '06-prototypes/pages/' + safeName(page.name, 'page') + '.html',
        content: rendered.body,
      })
    })
  }
  for (const row of all('SELECT * FROM flowcharts WHERE requirement_id = ?', requirementId)) {
    if (!row.html) continue
    writeOutput({
      projectId,
      requirementId,
      kind: 'flowchart',
      refId: row.id,
      version: null,
      label: '流程图 · ' + (row.renderer || 'html'),
      relPath: '05-visuals/rendered/' + safeName(row.id, 'flowchart') + '.html',
      content: row.html,
    })
  }
  return listOutputs(requirementId)
}

/** File body for a download response; null when the row or file is gone. */
export function downloadOutput(id) {
  const row = getOutput(id)
  if (!row) return null
  try {
    return { row, body: fs.readFileSync(row.abs_path, 'utf8') }
  } catch {
    return null
  }
}

/** Contract-relative directory for one artifact kind (see artifact-contracts). */
export const CONTRACT_DIRS = {
  analysis: '04-analysis',
  'analysis-md': '04-analysis',
  spec: '07-deliverables',
  'spec-md': '07-deliverables',
  prototype: '06-prototypes/pages',
  flowchart: '05-visuals/rendered',
  clarify: '01-discovery',
  context: '02-context',
  design: '03-design',
  quality: '08-quality',
  profile: '00-profile',
}

/** Materialize an exported iteration spec into the workspace so the host sidebar can preview it. */
export function materializeIterationSpecFile({ projectId, requirementId, specId, version, name, format, buffer }) {
  const ext = format === 'docx' ? 'docx' : format === 'pdf' ? 'pdf' : format === 'md' ? 'md' : 'html'
  const safe = String(name || '迭代说明书').replace(/[\\/:*?"<>|]/g, '-').slice(0, 80)
  const relPath = '07-deliverables/' + safe + '-迭代说明书-v' + (version || 1) + '.' + ext
  return writeOutput({
    projectId,
    requirementId: requirementId || null,
    kind: 'iteration-spec',
    refId: specId,
    version: version || 1,
    label: safe + ' 迭代说明书 v' + (version || 1),
    relPath,
    content: buffer,
    generatedFrom: 'iteration-spec-export',
  })
}
