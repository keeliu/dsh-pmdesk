/**
 * Knowledge hub: every uploaded document plus the documents of requirements
 * that already shipped. The project knowledge session reads this snapshot and
 * proposes a product baseline; the baseline only lands on disk after the user
 * confirms the proposal.
 */
import fs from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { unzipSync, strFromU8 } from 'fflate'
import { all, get, parseJson, logEvent } from '../db.mjs'
import { recordAudit, requireAction } from '../core.mjs'
import { normalizeMilestones } from './milestones.mjs'
import { listUploadedDocs, saveProjectDoc } from './project-docs.mjs'

const SHIPPED_STATUSES = ['全国推广中', '已关闭']
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json', '.csv'])
const EXTRACTABLE_EXT = new Set([...TEXT_EXT, '.docx', '.xlsx', '.pdf'])
const FILE_TEXT_LIMIT = 70000
const TOTAL_TEXT_LIMIT = 200000
export const BASELINE_PREFIX = '产品基线-'

/** Whether a document body can be turned into plain text at all. */
export function canExtractText(ext) {
  return EXTRACTABLE_EXT.has(String(ext || '').toLowerCase())
}

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function decodeEntities(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&')
}

function xmlText(xml) {
  return decodeEntities(String(xml).replace(/<[^>]*>/g, ' ')).replace(/[ \t]{2,}/g, ' ').trim()
}

function docxText(buffer) {
  const files = unzipSync(new Uint8Array(buffer))
  const raw = files['word/document.xml']
  if (!raw) throw new Error('缺少 word/document.xml')
  const xml = strFromU8(raw)
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
  return decodeEntities(xml.replace(/<[^>]*>/g, ''))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function xlsxText(buffer) {
  const files = unzipSync(new Uint8Array(buffer))
  const shared = []
  const sharedRaw = files['xl/sharedStrings.xml']
  if (sharedRaw) {
    for (const match of strFromU8(sharedRaw).matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(xmlText(match[1]))
  }
  const lines = []
  for (const [name, data] of Object.entries(files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue
    for (const row of strFromU8(data).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = []
      for (const cell of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cell[1] || ''
        const body = cell[2] || ''
        const type = (attrs.match(/\bt="([^"]+)"/) || [])[1]
        const value = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1]
        if (type === 's' && value !== undefined) cells.push(shared[Number(value)] || '')
        else if (type === 'inlineStr') cells.push(xmlText(body))
        else if (value !== undefined) cells.push(decodeEntities(value))
      }
      const line = cells.filter(Boolean).join('\t')
      if (line) lines.push(line)
    }
  }
  return lines.join('\n')
}

/**
 * Minimal PDF text-layer extraction with node builtins: walks content streams,
 * inflates FlateDecode and pulls text from Tj/TJ operators. CID/embedded-font
 * PDFs (typical for Chinese scans) yield nothing useful and are reported as
 * having no text layer; the knowledge base then falls back to its OCR path.
 */
function pdfStreamText(raw, dictHint) {
  if (dictHint && dictHint.includes('/FlateDecode')) {
    try {
      raw = Buffer.from(inflateSync(raw))
    } catch {
      return ''
    }
  }
  const content = raw.toString('latin1')
  const parts = []
  const re = /BT([\s\S]*?)ET/g
  for (const block of content.matchAll(re)) {
    for (const op of block[1].matchAll(/\((?:[^()\\]|\\.)*\)\s*Tj|\[((?:[^\[\]\\]|\\.)*)\]\s*TJ/g)) {
      let piece = op[0]
      if (piece.endsWith('Tj')) {
        piece = piece.slice(0, -2)
      } else {
        const inner = op[1] || ''
        piece = (inner.match(/\((?:[^()\\]|\\.)*\)/g) || []).join('')
      }
      const decoded = piece.replace(/\\([()\\nrtbf])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '' : c === 't' ? '\t' : c)).replace(/[()]/g, '')
      if (decoded.trim()) parts.push(decoded)
    }
  }
  return parts.join(' ')
}

function pdfText(buffer) {
  const view = Buffer.from(buffer)
  const header = view.subarray(0, 5).toString()
  if (header !== '%PDF-') return { text: '', error: '不是有效的 PDF 文件' }
  const chunks = []
  let offset = 0
  while (offset < view.length) {
    const start = view.indexOf('stream', offset)
    if (start === -1) break
    let bodyStart = start + 6
    if (view[bodyStart] === 0x0d) bodyStart += 1
    if (view[bodyStart] === 0x0a) bodyStart += 1
    const end = view.indexOf('endstream', bodyStart)
    if (end === -1) break
    const dictHint = view.subarray(Math.max(0, start - 400), start).toString('latin1')
    chunks.push(pdfStreamText(view.subarray(bodyStart, end), dictHint))
    offset = end + 9
  }
  const text = chunks.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (text.replace(/\s/g, '').length < 40) return { text: '', error: 'PDF 无可提取文本层' }
  return { text, error: null }
}

/** Best-effort plain text for one document; failures are reported, never thrown. */
export function extractDocumentText(absolute, ext, { limit = FILE_TEXT_LIMIT } = {}) {
  try {
    let text = ''
    if (TEXT_EXT.has(ext)) {
      const raw = fs.readFileSync(absolute, 'utf8')
      text = ext === '.html' || ext === '.htm' ? xmlText(raw) : raw
    } else if (ext === '.docx') {
      text = docxText(fs.readFileSync(absolute))
    } else if (ext === '.xlsx') {
      text = xlsxText(fs.readFileSync(absolute))
    } else if (ext === '.pdf') {
      const extracted = pdfText(fs.readFileSync(absolute))
      if (extracted.error) return { text: '', truncated: false, error: extracted.error }
      text = extracted.text
    } else {
      return { text: '', truncated: false, error: '该类型不支持提取正文' }
    }
    return { text: text.slice(0, limit), truncated: text.length > limit, error: null }
  } catch (error) {
    return { text: '', truncated: false, error: String((error && error.message) || error) }
  }
}

function shippedInfo(row) {
  const ms = normalizeMilestones(parseJson(row.milestones_json, {}))
  return { shipped: SHIPPED_STATUSES.includes(row.status) || Boolean(ms.releasedAt), releasedAt: ms.releasedAt || '' }
}

function requirementKnowledge(row, budget) {
  const analysis = get('SELECT version, analysis_json FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', row.id)
  const spec = get('SELECT version, markdown FROM specs WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', row.id)
  const prototype = get('SELECT version, pages_json, status FROM prototypes WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', row.id)
  const iteration = row.iteration_id ? get('SELECT name FROM iterations WHERE id = ?', row.iteration_id) : null
  const pages = prototype ? parseJson(prototype.pages_json, []) || [] : []
  const pageNames = (Array.isArray(pages) ? pages : []).map((page) => page && page.name).filter(Boolean)
  const parts = []
  if (analysis) {
    const analysisJson = parseJson(analysis.analysis_json, {}) || {}
    parts.push('需求分析 v' + analysis.version + '：' + [
      analysisJson.description ? '描述 ' + analysisJson.description : '',
      Array.isArray(analysisJson.functions) ? '功能 ' + analysisJson.functions.map((fn) => (typeof fn === 'string' ? fn : fn && fn.name)).filter(Boolean).join('；') : '',
      Array.isArray(analysisJson.rules) ? '规则 ' + analysisJson.rules.join('；') : '',
      analysisJson.acceptance ? '验收 ' + analysisJson.acceptance : '',
    ].filter(Boolean).join('；'))
  }
  if (spec && spec.markdown) parts.push('需求规格说明书 v' + spec.version + '：' + spec.markdown)
  if (pageNames.length) parts.push('原型 v' + prototype.version + '（' + (prototype.status === 'confirmed' ? '已确认' : '草稿') + '）：' + pageNames.join('、'))
  let text = parts.join('\n')
  if (text.length > budget) text = text.slice(0, budget)
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    status: row.status,
    iterationName: iteration ? iteration.name : '',
    releasedAt: shippedInfo(row).releasedAt,
    hasAnalysis: Boolean(analysis),
    hasSpec: Boolean(spec),
    hasPrototype: Boolean(prototype),
    text,
  }
}

function pendingBaselines(projectId) {
  const rows = all(
    "SELECT * FROM proposals WHERE action = 'publish_baseline' AND status = 'pending' ORDER BY created_at DESC LIMIT 20",
  )
  return rows
    .map((row) => ({ row, payload: parseJson(row.payload_json, {}) || {}, diff: parseJson(row.diff_json, {}) || {} }))
    .filter((item) => item.payload.projectId === projectId)
    .map((item) => ({
      id: item.row.id,
      createdAt: item.row.created_at,
      name: item.payload.name || '',
      summary: item.diff.summary || '',
      basis: Array.isArray(item.payload.basis) ? item.payload.basis : [],
      contentPreview: String(item.payload.content || '').slice(0, 600),
    }))
}

function latestBaseline(projectId) {
  return listUploadedDocs(projectId)
    .filter((item) => item.section === 'baseline' && !item.applicationId && item.name.startsWith(BASELINE_PREFIX))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] || null
}

/**
 * Knowledge snapshot. `text` is only requested by the agent tool: it inlines
 * extracted document bodies up to a global budget, so a single tool result
 * stays usable by the model.
 */
export function knowledgeSnapshot(projectId, { text = false, totalLimit = TOTAL_TEXT_LIMIT } = {}) {
  const workspace = get('SELECT workspace_path FROM projects WHERE id = ?', projectId)?.workspace_path || ''
  const associations = new Map()
  for (const row of all(
    `SELECT dp.rel_path, dp.application_id, a.name FROM doc_products dp
       JOIN applications a ON a.id = dp.application_id WHERE dp.project_id = ? ORDER BY dp.created_at ASC`,
    projectId,
  )) {
    if (!associations.has(row.rel_path)) associations.set(row.rel_path, [])
    associations.get(row.rel_path).push({ id: row.application_id, name: row.name })
  }
  const uploads = (workspace ? listUploadedDocs(projectId) : []).map((item) => {
    const products = associations.get(item.relPath) || []
    return {
      name: item.name,
      relPath: item.relPath,
      section: item.section,
      sectionLabel: item.sectionLabel,
      applicationId: item.applicationId,
      applicationName: item.applicationName,
      productIds: products.map((entry) => entry.id),
      productNames: products.map((entry) => entry.name),
      ext: item.ext,
      bytes: item.bytes,
      updatedAt: item.updatedAt,
      previewable: item.previewable,
      readable: canExtractText(item.ext),
    }
  })
  const uploadedApplications = new Set(uploads.map((item) => item.applicationId).filter(Boolean))
  const rows = all('SELECT * FROM requirements WHERE project_id = ? ORDER BY COALESCE(code, title)', projectId)
  const shippedRows = rows.filter((row) => shippedInfo(row).shipped)
  const baseline = workspace ? latestBaseline(projectId) : null
  const pending = pendingBaselines(projectId)
  let truncated = false

  if (text) {
    let budget = Math.min(Math.max(Number(totalLimit) || TOTAL_TEXT_LIMIT, 10000), TOTAL_TEXT_LIMIT)
    for (const item of uploads) {
      if (budget <= 0) {
        item.extractError = '超出提取预算'
        continue
      }
      if (!canExtractText(item.ext)) {
        item.extractError = '该类型不支持提取正文'
        continue
      }
      const extracted = extractDocumentText(path.join(workspace, item.relPath), item.ext, { limit: Math.min(FILE_TEXT_LIMIT, budget) })
      budget -= extracted.text.length
      item.text = extracted.text
      item.extractError = extracted.error
      if (extracted.truncated) truncated = true
    }
    for (const row of shippedRows) {
      const entry = requirementKnowledge(row, Math.min(12000, Math.max(budget, 0)))
      budget -= entry.text.length
      row.knowledge = entry
    }
    if (baseline && budget > 0) {
      baseline.text = extractDocumentText(path.join(workspace, baseline.relPath), baseline.ext, { limit: Math.min(FILE_TEXT_LIMIT, budget) }).text
    }
    if (budget <= 0) truncated = true
  }

  return {
    projectId,
    capturedAt: new Date().toISOString(),
    uploads,
    shipped: shippedRows.map((row) => row.knowledge || requirementKnowledge(row, 0)),
    baseline,
    pending,
    stats: {
      uploads: uploads.length,
      applications: uploadedApplications.size,
      shipped: shippedRows.length,
      pending: pending.length,
    },
    truncated,
  }
}

/**
 * Read one uploaded document's extracted text. Shared by the workbench memory
 * page and the agent deep-read tool; path stays inside the workspace root.
 */
export function readDocContent(projectId, relPath, { limit = FILE_TEXT_LIMIT } = {}) {
  const workspace = get('SELECT workspace_path FROM projects WHERE id = ?', projectId)?.workspace_path || ''
  const clean = String(relPath || '')
  const absolute = path.resolve(workspace, clean)
  const relative = path.relative(workspace, absolute)
  if (!workspace || !clean || relative.startsWith('..') || path.isAbsolute(relative)) {
    return { relPath: clean, name: '', ext: '', text: '', truncated: false, error: '路径无效' }
  }
  if (!fs.existsSync(absolute)) {
    return { relPath: clean, name: '', ext: '', text: '', truncated: false, error: '文档不存在' }
  }
  const ext = path.extname(absolute).toLowerCase()
  const extracted = extractDocumentText(absolute, ext, { limit })
  return {
    relPath: relative.split(path.sep).join('/'),
    name: path.basename(relative),
    ext,
    text: extracted.text,
    truncated: extracted.truncated,
    error: extracted.error,
  }
}

/** Write a baseline document; same-name history is kept by saveProjectDoc. */
export function writeBaseline(projectId, { name, content, basis, applicationId } = {}, actor) {
  requireAction(actor && actor.role, 'project.edit')
  const text = String(content || '').trim()
  if (!text) fail(400, '基线正文不能为空', 'BASELINE_EMPTY')
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  let fileName = String(name || '').split(/[\\/]/).pop().trim() || ''
  if (!fileName) fileName = `${BASELINE_PREFIX}${today}.md`
  if (!/\.[a-z0-9]+$/i.test(fileName)) fileName += '.md'
  if (!fileName.startsWith(BASELINE_PREFIX)) fileName = BASELINE_PREFIX + fileName
  if (!get('SELECT workspace_path FROM projects WHERE id = ?', projectId)?.workspace_path) {
    fail(400, '项目还没有工作目录，无法写入产品基线', 'PROJECT_WORKSPACE_MISSING')
  }
  const doc = saveProjectDoc(projectId, {
    section: 'baseline',
    applicationId: applicationId || null,
    name: fileName,
    contentBase64: Buffer.from(text, 'utf8').toString('base64'),
  })
  const applicationName = doc.applicationName || ''
  logEvent({
    projectId,
    requirementId: null,
    type: 'baseline-published',
    message: `${applicationName ? `${applicationName} ` : ''}产品基线已更新：${doc.name}`,
    payload: { relPath: doc.relPath, applicationId: applicationId || null, bytes: doc.bytes, basis: Array.isArray(basis) ? basis.slice(0, 50) : [] },
    actorId: actor && actor.id ? actor.id : null,
  })
  recordAudit({ projectId, user: actor }, 'baseline.publish', 'document', doc.relPath, null,
    { name: doc.name, applicationId: applicationId || null, bytes: doc.bytes })
  return { doc }
}
