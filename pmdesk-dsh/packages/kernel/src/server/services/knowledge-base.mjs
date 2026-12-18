/**
 * Knowledge base (sub-change 2026-12-11-mem-knowledge-base): every uploaded
 * document, generated output, registered link and screenshot is registered as
 * a knowledge source. Sources are extracted and chunked into a FTS5-trigram
 * index; Wiki pages are compiled from sources by agent jobs, validated by the
 * kernel, kept as drafts and only published by a human. QA answers prefer
 * published pages, fall back to source chunks and record gaps when nothing
 * supports an answer. The knowledge graph, gap ledger and cross-project
 * shares all live in the same SQLite database. Memory-generated documents
 * stay out of the knowledge base entirely (sub-change 2026-12-15).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { all, get, now, run, tx, uid, parseJson, logEvent } from '../db.mjs'
import { recordAudit } from '../core.mjs'
import { extractDocumentText } from './knowledge.mjs'
import { listUploadedDocs, workspaceOf } from './project-docs.mjs'
import { memorySearch, isMemoryDocPath } from './memory-search.mjs'
import { listFeatures } from './feature-index.mjs'
import { listFacts, isCitableFact } from './memory-facts.mjs'

export const SOURCE_ORIGINS = [
  { value: 'upload', label: '上传资料' },
  { value: 'output', label: '过程产物' },
  { value: 'memory', label: '记忆文档' },
  { value: 'link', label: '登记链接' },
  { value: 'screenshot', label: '截图' },
]

export const WIKI_PAGE_TYPES = [
  { value: 'overview', label: '产品总览' },
  { value: 'module', label: '模块' },
  { value: 'feature', label: '功能' },
  { value: 'process', label: '业务流程' },
  { value: 'rule', label: '规则' },
  { value: 'integration', label: '集成' },
  { value: 'term', label: '术语' },
  { value: 'role', label: '角色权限' },
  { value: 'design-spec', label: '设计规范摘要' },
  { value: 'faq', label: 'FAQ' },
  { value: 'decision', label: '决策记录' },
  { value: 'unverified', label: '待核实清单' },
]
const PAGE_TYPE_VALUES = new Set(WIKI_PAGE_TYPES.map((item) => item.value))

export const WIKI_PAGE_STATUSES = [
  { value: 'draft', label: '草稿' },
  { value: 'published', label: '已发布' },
  { value: 'stale', label: '待更新' },
  { value: 'archived', label: '已归档' },
]
export const JOB_TRIGGERS = ['manual', 'source-change', 'daily', 'gap']
export const JOB_STATUSES = [
  { value: 'queued', label: '排队' },
  { value: 'running', label: '运行' },
  { value: 'review', label: '草稿' },
  { value: 'published', label: '已发布' },
  { value: 'failed', label: '失败' },
]

const MAX_CHUNK_CHARS = 1400
const MAX_CHUNKS_PER_SOURCE = 300
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const PAGE_STATUSES_SET = new Set(WIKI_PAGE_STATUSES.map((item) => item.value))
const NODE_TYPES = new Set(['product', 'module', 'feature', 'term', 'rule', 'role', 'system', 'document', 'page', 'requirement', 'fact'])
const EDGE_RELATIONS = new Set(['contains', 'depends_on', 'integrates_with', 'implements', 'mentions', 'defines', 'conflicts_with', 'derived_from', 'related_to'])
const STRUCTURAL_RELATIONS = new Set(['contains', 'depends_on', 'integrates_with', 'implements'])
// Bump when extraction/chunking rules change; sources indexed by an older
// extractor are re-extracted on the next knowledge-base touch.
export const EXTRACTOR_VERSION = 2

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function originLabel(origin) {
  const found = SOURCE_ORIGINS.find((item) => item.value === origin)
  return found ? found.label : origin
}

function pageTypeLabel(value) {
  const found = WIKI_PAGE_TYPES.find((item) => item.value === value)
  return found ? found.label : value
}

function statusLabel(value) {
  const found = WIKI_PAGE_STATUSES.find((item) => item.value === value)
  return found ? found.label : value
}

function jobStatusLabel(value) {
  const found = JOB_STATUSES.find((item) => item.value === value)
  return found ? found.label : value
}

function safeJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback
  } catch {
    return fallback
  }
}

function workspaceRoot(projectId) {
  return workspaceOf(projectId)
}

function resolveSourceFile(projectId, relPath) {
  const workspace = workspaceRoot(projectId)
  const absolute = path.resolve(workspace, String(relPath || ''))
  const relative = path.relative(workspace, absolute)
  if (!workspace || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return absolute
}

/* ------------------------------------------------------------------ */
/* Source registration                                                 */
/* ------------------------------------------------------------------ */

/** Pages (published) whose source_hashes_json references the given rel path. */
function pagesCitingRelPath(projectId, relPath) {
  const rows = all(
    "SELECT id, status, source_hashes_json FROM wiki_pages WHERE project_id = ? AND status IN ('published','stale') AND source_hashes_json != '{}'",
    projectId,
  )
  return rows.filter((row) => {
    const hashes = safeJson(row.source_hashes_json, {})
    return Object.prototype.hasOwnProperty.call(hashes, relPath)
  })
}

function markPagesStale(projectId, relPath) {
  const pages = pagesCitingRelPath(projectId, relPath)
  const stamp = now()
  for (const page of pages) {
    if (page.status === 'stale') continue
    run("UPDATE wiki_pages SET status = 'stale', updated_at = ? WHERE id = ?", stamp, page.id)
  }
  return pages.map((page) => page.id)
}

function createSourceChangeJob(projectId, sourceId, pageIds) {
  const open = get(
    "SELECT id FROM wiki_jobs WHERE project_id = ? AND trigger = 'source-change' AND status IN ('queued','running','review') AND source_ids_json LIKE ? LIMIT 1",
    projectId, `%"${sourceId}"%`,
  )
  if (open) return open.id
  return createWikiJob(projectId, { trigger: 'source-change', sourceIds: [sourceId], pageIds }, null)
}

/**
 * Register one knowledge source (idempotent by project + rel path). When the
 * content hash changes, the index is reset, citing pages turn stale and a
 * source-change job is queued. Registration never moves files.
 */
export function registerKnowledgeSource(projectId, input = {}) {
  const relPath = String(input.relPath || '').trim()
  const origin = String(input.origin || 'upload')
  if (!relPath) fail(400, '源文档缺少路径', 'KB_SOURCE_PATH_REQUIRED')
  if (!SOURCE_ORIGINS.some((item) => item.value === origin)) {
    fail(400, `来源类型不在允许范围：${origin}`, 'KB_SOURCE_ORIGIN_INVALID', { origins: SOURCE_ORIGINS.map((item) => item.value) })
  }
  const absolute = resolveSourceFile(projectId, relPath)
  let contentHash = input.contentHash || null
  if (!contentHash && absolute) {
    try {
      contentHash = sha256(fs.readFileSync(absolute))
    } catch {
      contentHash = null
    }
  }
  if (!contentHash) fail(400, '源文档文件不存在或无法读取', 'KB_SOURCE_FILE_MISSING', { relPath })

  const existing = get('SELECT * FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', projectId, relPath)
  const stamp = now()
  if (!existing) {
    const id = uid('KBS-')
    run(
      `INSERT INTO knowledge_sources
        (id, project_id, application_id, origin, section, rel_path, title, ext, bytes, content_hash, extract_status, extract_error, indexed_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, projectId, input.applicationId || null, origin, input.section || '', relPath,
      String(input.title || '').slice(0, 200), String(input.ext || path.extname(relPath).toLowerCase()), Number(input.bytes) || 0,
      contentHash, 'pending', null, null, stamp, stamp,
    )
    try { indexKnowledgeSource(projectId, id) } catch (error) {
      logEvent({ projectId, requirementId: null, type: 'knowledge-index-failed', message: `索引失败：${error.message}` })
    }
    return { id, created: true, changed: true }
  }
  if (existing.content_hash === contentHash) {
    if (existing.origin !== origin || (input.applicationId || null) !== existing.application_id) {
      run('UPDATE knowledge_sources SET origin = ?, application_id = ?, updated_at = ? WHERE id = ?',
        origin, input.applicationId || null, stamp, existing.id)
      return { id: existing.id, created: false, changed: true }
    }
    return { id: existing.id, created: false, changed: false }
  }
  run(
    `UPDATE knowledge_sources SET content_hash = ?, bytes = ?, origin = ?, application_id = ?,
       extract_status = 'pending', extract_error = NULL, indexed_at = NULL, updated_at = ? WHERE id = ?`,
    contentHash, Number(input.bytes) || existing.bytes, origin, input.applicationId || existing.application_id, stamp, existing.id,
  )
  run('DELETE FROM knowledge_chunks WHERE source_id = ?', existing.id)
  run('DELETE FROM knowledge_chunks_fts WHERE source_id = ?', existing.id)
  const stalePageIds = markPagesStale(projectId, relPath)
  let jobId = null
  if (stalePageIds.length) jobId = createSourceChangeJob(projectId, existing.id, stalePageIds)
  try { indexKnowledgeSource(projectId, existing.id) } catch (error) {
    logEvent({ projectId, requirementId: null, type: 'knowledge-index-failed', message: `索引失败：${error.message}` })
  }
  return { id: existing.id, created: false, changed: true, stalePageIds, jobId }
}

/* ------------------------------------------------------------------ */
/* Extraction and chunking                                             */
/* ------------------------------------------------------------------ */

function chunkMarkdown(text, headingPathSeed = '') {
  const lines = String(text || '').split(/\r?\n/)
  const blocks = []
  const stack = []
  let current = null
  const push = () => {
    if (current && current.lines.some((line) => line.trim())) blocks.push(current)
  }
  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+)$/)
    if (match) {
      const level = match[1].length
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, title: match[2].trim().slice(0, 120) })
      push()
      current = { heading: [headingPathSeed, ...stack.map((entry) => entry.title)].filter(Boolean).join(' > '), lines: [line] }
      continue
    }
    if (!current) current = { heading: headingPathSeed, lines: [] }
    current.lines.push(line)
  }
  push()

  const chunks = []
  for (const block of blocks) {
    let buffer = []
    let size = 0
    const flush = () => {
      if (!buffer.length) return
      chunks.push({ heading: block.heading || null, text: buffer.join('\n').trim() })
      buffer = []
      size = 0
    }
    for (const line of block.lines) {
      if (size + line.length > MAX_CHUNK_CHARS && buffer.length) flush()
      buffer.push(line)
      size += line.length + 1
    }
    flush()
    if (chunks.length >= MAX_CHUNKS_PER_SOURCE) break
  }
  return chunks
}

function htmlToMarkdownish(text) {
  return String(text || '')
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, body) => `${'#'.repeat(Number(level))} ${body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()}`)
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))).replace(/&amp;/g, '&')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
}

function chunkPlain(text) {
  const paragraphs = String(text || '').split(/\n{2,}/).map((item) => item.trim()).filter(Boolean)
  const chunks = []
  let buffer = []
  let size = 0
  const push = (paragraph) => {
    chunks.push({ heading: null, text: paragraph })
  }
  const flush = () => {
    if (!buffer.length) return
    chunks.push({ heading: null, text: buffer.join('\n\n') })
    buffer = []
    size = 0
  }
  for (const paragraph of paragraphs) {
    if (size + paragraph.length > MAX_CHUNK_CHARS && buffer.length) flush()
    if (paragraph.length > MAX_CHUNK_CHARS) {
      flush()
      for (const part of splitLongParagraph(paragraph, MAX_CHUNK_CHARS)) {
        push(part)
        if (chunks.length >= MAX_CHUNKS_PER_SOURCE) return chunks
      }
      continue
    }
    buffer.push(paragraph)
    size += paragraph.length + 2
    if (chunks.length >= MAX_CHUNKS_PER_SOURCE) break
  }
  flush()
  return chunks.slice(0, MAX_CHUNKS_PER_SOURCE)
}

/** Cut an oversized paragraph at the last sentence boundary before the limit. */
function splitLongParagraph(paragraph, limit) {
  const parts = []
  let rest = paragraph
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    const boundaries = [...window.matchAll(/[。；;！？!?.\n]/g)]
    const cut = boundaries.length ? boundaries[boundaries.length - 1].index + 1 : limit
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim()) parts.push(rest)
  return parts
}

/** Reindex one source: extract, chunk, fill FTS. Never throws; status lands in the row. */
export function indexKnowledgeSource(projectId, sourceId) {
  const source = get('SELECT * FROM knowledge_sources WHERE id = ? AND project_id = ?', sourceId, projectId)
  if (!source) fail(404, '源文档不存在', 'KB_SOURCE_NOT_FOUND')
  if (source.extract_status === 'indexed') return { id: sourceId, status: 'indexed', chunks: countChunks(sourceId), skipped: true }
  const stamp = now()
  if (source.origin === 'link') {
    run("UPDATE knowledge_sources SET extract_status = 'unsupported', extract_error = '登记链接仅作引用，不抽取正文', indexed_at = NULL, updated_at = ? WHERE id = ?", stamp, sourceId)
    return { id: sourceId, status: 'unsupported', error: '登记链接仅作引用，不抽取正文', chunks: 0 }
  }
  const absolute = resolveSourceFile(projectId, source.rel_path)
  if (!absolute || !fs.existsSync(absolute)) {
    run("UPDATE knowledge_sources SET extract_status = 'failed', extract_error = '文件不存在', updated_at = ? WHERE id = ?", stamp, sourceId)
    return { id: sourceId, status: 'failed', error: '文件不存在', chunks: 0 }
  }
  const ext = String(source.ext || path.extname(source.rel_path)).toLowerCase()
  if (IMAGE_EXTS.has(ext)) {
    run("UPDATE knowledge_sources SET extract_status = 'unsupported', extract_error = '截图/图片以区域引用使用，OCR 能力不可用时不做正文抽取', indexed_at = NULL, updated_at = ? WHERE id = ?", stamp, sourceId)
    return { id: sourceId, status: 'unsupported', error: '截图/图片不做正文抽取', chunks: 0 }
  }
  const extracted = extractDocumentText(absolute, ext)
  if (extracted.error) {
    const unsupported = extracted.error.includes('不支持') || extracted.error.includes('无可提取文本层')
    run('UPDATE knowledge_sources SET extract_status = ?, extract_error = ?, indexed_at = NULL, updated_at = ? WHERE id = ?',
      unsupported ? 'unsupported' : 'failed', extracted.error.slice(0, 300), stamp, sourceId)
    return { id: sourceId, status: unsupported ? 'unsupported' : 'failed', error: extracted.error, chunks: 0 }
  }
  if (!extracted.text.trim()) {
    run("UPDATE knowledge_sources SET extract_status = 'unsupported', extract_error = '未抽取到可索引文本，未生成空块', indexed_at = NULL, updated_at = ? WHERE id = ?", stamp, sourceId)
    return { id: sourceId, status: 'unsupported', error: '未抽取到可索引文本', chunks: 0 }
  }

  let chunks
  if (ext === '.html' || ext === '.htm') chunks = chunkMarkdown(htmlToMarkdownish(extracted.text))
  else if (ext === '.md' || ext === '.markdown') chunks = chunkMarkdown(extracted.text)
  else if (ext === '.docx' && /^#{1,6}\s+/m.test(extracted.text)) chunks = chunkMarkdown(extracted.text)
  else chunks = chunkPlain(extracted.text)
  if (!chunks.length) {
    run("UPDATE knowledge_sources SET extract_status = 'unsupported', extract_error = '未抽取到可索引文本，未生成空块', indexed_at = NULL, updated_at = ? WHERE id = ?", stamp, sourceId)
    return { id: sourceId, status: 'unsupported', error: '未抽取到可索引文本', chunks: 0 }
  }

  run('DELETE FROM knowledge_chunks WHERE source_id = ?', sourceId)
  run('DELETE FROM knowledge_chunks_fts WHERE source_id = ?', sourceId)
  tx(() => {
    chunks.forEach((chunk, index) => {
      const id = uid('KBC-')
      run(
        'INSERT INTO knowledge_chunks (id, source_id, ord, heading, text, tokens, content_hash) VALUES (?,?,?,?,?,?,?)',
        id, sourceId, index, chunk.heading || null, chunk.text, chunk.text.length, source.content_hash,
      )
      run('INSERT INTO knowledge_chunks_fts (text, heading, source_id, chunk_id) VALUES (?,?,?,?)',
        chunk.text, chunk.heading || '', sourceId, id)
    })
  })
  run("UPDATE knowledge_sources SET extract_status = 'indexed', extract_error = NULL, indexed_at = ?, extractor_version = ? WHERE id = ?", stamp, EXTRACTOR_VERSION, sourceId)
  return { id: sourceId, status: 'indexed', chunks: chunks.length }
}

function countChunks(sourceId) {
  return get('SELECT COUNT(*) AS n FROM knowledge_chunks WHERE source_id = ?', sourceId)?.n || 0
}

function sourceView(row) {
  if (!row) return null
  const application = row.application_id ? get('SELECT name FROM applications WHERE id = ?', row.application_id) : null
  return {
    id: row.id,
    projectId: row.project_id,
    applicationId: row.application_id || null,
    applicationName: application ? application.name : '',
    origin: row.origin,
    originLabel: originLabel(row.origin),
    section: row.section || '',
    title: row.title || '',
    relPath: row.rel_path,
    ext: row.ext || '',
    bytes: row.bytes || 0,
    contentHash: row.content_hash,
    extractStatus: row.extract_status,
    extractError: row.extract_error || '',
    indexedAt: row.indexed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    chunkCount: countChunks(row.id),
  }
}

/** Index pending sources (bounded) then list with filters and paging. */
export function listKnowledgeSources(projectId, { origin = '', applicationId = '', status = '', autoIndex = true, limit = 200, offset = 0 } = {}) {
  if (autoIndex) {
    ensureExtractorReindex(projectId)
    indexPendingSources(projectId, 30)
  }
  const where = ['project_id = ?']
  const args = [projectId]
  if (origin) { where.push('origin = ?'); args.push(origin) }
  if (applicationId) { where.push('application_id = ?'); args.push(applicationId) }
  if (status) { where.push('extract_status = ?'); args.push(status) }
  const total = Number(get(`SELECT COUNT(*) AS n FROM knowledge_sources WHERE ${where.join(' AND ')}`, ...args)?.n || 0)
  const items = all(
    `SELECT * FROM knowledge_sources WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
    ...args, Number(limit) || 200, Number(offset) || 0,
  ).map(sourceView)
  return { items, total, limit: Number(limit) || 200, offset: Number(offset) || 0 }
}

export function indexPendingSources(projectId, limit = 50) {
  const rows = all(
    "SELECT id FROM knowledge_sources WHERE project_id = ? AND extract_status = 'pending' ORDER BY created_at ASC LIMIT ?",
    projectId, Number(limit) || 50,
  )
  const results = []
  for (const row of rows) {
    try {
      results.push(indexKnowledgeSource(projectId, row.id))
    } catch {
      results.push({ id: row.id, status: 'failed' })
    }
  }
  return results
}

/** Queue re-extraction for sources indexed before the current extractor rules. */
export function ensureExtractorReindex(projectId) {
  return run(
    `UPDATE knowledge_sources SET extract_status = 'pending', extract_error = NULL, indexed_at = NULL
     WHERE project_id = ? AND IFNULL(extractor_version, 1) < ? AND extract_status IN ('indexed', 'failed')`,
    projectId, EXTRACTOR_VERSION,
  ).changes || 0
}

/**
 * Rescan every registration domain (uploads, outputs, link files, application
 * screenshots) and register what is missing, then index pending. Memory docs
 * are never registered.
 */
export function rescanKnowledgeSources(projectId, actor) {
  const registered = []
  const workspace = workspaceRoot(projectId)
  const apps = all('SELECT * FROM applications WHERE project_id = ?', projectId)
  const appById = new Map(apps.map((row) => [row.id, row]))
  const uploads = workspace ? listUploadedDocs(projectId) : []
  for (const item of uploads) {
    const origin = IMAGE_EXTS.has(item.ext) ? 'screenshot' : item.section === 'design' && item.relPath.includes('/assets/links.md') ? 'link' : 'upload'
    const app = item.applicationId ? appById.get(item.applicationId) : null
    registered.push(registerKnowledgeSource(projectId, {
      origin, applicationId: item.applicationId || null, section: item.section || '',
      relPath: item.relPath, title: item.name, ext: item.ext, bytes: item.bytes,
    }))
  }
  for (const row of all('SELECT rel_path, project_id, updated_at FROM output_files WHERE project_id = ?', projectId)) {
    registered.push(registerKnowledgeSource(projectId, {
      origin: 'output', relPath: row.rel_path, title: row.rel_path.split('/').pop() || '', ext: path.extname(row.rel_path).toLowerCase(),
    }))
  }
  for (const row of all("SELECT kind, location, title FROM application_sources WHERE application_id IN (SELECT id FROM applications WHERE project_id = ?) AND kind IN ('screenshot','link','document','manual','feature-list')", projectId)) {
    if (!row.location) continue
    const absolute = resolveSourceFile(projectId, row.location)
    if (!absolute || !fs.existsSync(absolute)) continue
    registered.push(registerKnowledgeSource(projectId, {
      origin: row.kind === 'screenshot' ? 'screenshot' : row.kind === 'link' ? 'link' : 'upload',
      relPath: row.location, title: row.title || '', ext: path.extname(row.location).toLowerCase(),
    }))
  }
  const indexed = indexPendingSources(projectId, 100)
  const created = registered.filter((item) => item.created).length
  const changed = registered.filter((item) => item.changed).length
  if (actor) {
    recordAudit({ projectId, user: actor }, 'knowledge.rescan', 'project', projectId, null,
      { registered: registered.length, created, changed, indexed: indexed.length })
  }
  return { registered: registered.length, created, changed, indexed }
}

/**
 * Remove knowledge registrations that belong to memory-generated documents
 * (origin memory, or any rel_path recorded in project_memory_docs), then drop
 * chunks that lost their source. Scoped by project so equal relative paths in
 * other projects are untouched.
 */
export function purgeMemoryKnowledgeSources(projectId) {
  run(
    `DELETE FROM knowledge_sources WHERE project_id = ? AND (
       origin = 'memory' OR rel_path IN (SELECT rel_path FROM project_memory_docs WHERE project_id = ?))`,
    projectId, projectId,
  )
  run('DELETE FROM knowledge_chunks WHERE source_id NOT IN (SELECT id FROM knowledge_sources)')
  run('DELETE FROM knowledge_chunks_fts WHERE source_id NOT IN (SELECT id FROM knowledge_sources)')
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function ftsMatch(q) {
  const tokens = String(q || '').replace(/"/g, '').split(/\s+/).filter((token) => token.length >= 3).slice(0, 5)
  return tokens.map((token) => `"${token}"`).join(' OR ')
}

function findSnippet(text, q, radius = 90) {
  const tokens = String(q || '').split(/\s+/).filter((token) => token.length >= 2).sort((a, b) => b.length - a.length)
  const needle = tokens[0]
  if (!needle) return String(text || '').slice(0, radius * 2)
  const index = String(text).indexOf(needle)
  if (index === -1) return String(text).slice(0, radius * 2)
  return String(text).slice(Math.max(0, index - radius), index + needle.length + radius)
}

/**
 * LIKE patterns for a Chinese query without a dictionary: whole tokens plus
 * sliding two-character bigrams, so 查询接口如何调用 still matches 查询接口使用.
 */
function likePatterns(question) {
  const raw = String(question || '').trim()
  const tokens = raw.split(/[，,。；;：:？?！!\s]+/).filter((token) => token.length >= 2)
  const patterns = new Set()
  for (const token of tokens) {
    patterns.add(token)
    if (/[\u4e00-\u9fff]/.test(token)) {
      for (let i = 0; i + 1 < token.length; i += 1) patterns.add(token.slice(i, i + 2))
    }
  }
  return [...patterns].slice(0, 8)
}

function likeWhere(patterns, column, args) {
  if (!patterns.length) return '1 = 0'
  for (const pattern of patterns) args.push(`%${pattern}%`)
  return patterns.map(() => `${column} LIKE ?`).join(' OR ')
}

/** Shared pages visible to this project through approved cross-project shares. */
function sharedPagesFor(projectId) {
  return all(
    `SELECT p.*, s.source_project_id, s.version AS shared_version
       FROM wiki_page_shares s JOIN wiki_pages p ON p.id = s.page_id
      WHERE s.target_project_id = ? AND s.status = 'approved' AND s.version = p.version AND p.status = 'published'`,
    projectId,
  )
}

/**
 * Full-text search over source chunks and published pages. FTS5 trigram drives
 * ranking; a LIKE pass keeps two-character Chinese queries from returning
 * nothing (spec: 中文短词兜底). Filters never leak rows from other projects.
 * Confirmed memory docs and facts surface as read-only virtual hits in
 * `memoryHits`; `origin='memory'` asks for memory hits only.
 */
export function searchKnowledge(projectId, { q = '', applicationId = '', pageType = '', origin = '', from = '', to = '', limit = 20 } = {}) {
  const question = String(q || '').trim()
  const cap = Math.min(Number(limit) || 20, 50)
  const items = []
  const seen = new Set()
  const memoryHits = memorySearch(projectId, { q: question, applicationId, limit: cap })
  if (origin === 'memory') {
    return { q: question, total: memoryHits.length, items: [], memoryHits }
  }
  if (!question) return { q: question, total: 0, items, memoryHits }

  const appWhere = applicationId ? 'AND s.application_id = ?' : ''
  const appArg = applicationId ? [applicationId] : []
  const pageTypeWhere = pageType ? 'AND p.page_type = ?' : ''
  const pageTypeArg = pageType ? [pageType] : []

  // Pages: published in this project plus approved shares.
  const match = ftsMatch(question)
  if (match) {
    const local = all(
      `SELECT wf.page_id, p.title, p.summary, p.content_md, p.page_type, p.status, p.version, p.application_id, p.updated_at
         FROM wiki_pages_fts wf JOIN wiki_pages p ON p.id = wf.page_id
        WHERE wiki_pages_fts MATCH ? AND p.project_id = ? AND p.status = 'published' ${appWhere ? appWhere.replace(/s\./g, 'p.') : ''} ${pageTypeWhere}
        ORDER BY rank LIMIT ?`,
      match, projectId, ...appArg, ...pageTypeArg, cap,
    )
    for (const row of local) pushItem(items, seen, pageItem(row, question, null))
  }
  for (const row of sharedPagesFor(projectId)) {
    if (applicationId && row.application_id !== applicationId) continue
    if (pageType && row.page_type !== pageType) continue
    const patterns = likePatterns(question)
    if (patterns.some((pattern) => row.title.includes(pattern) || row.summary.includes(pattern) || row.content_md.includes(pattern))) {
      pushItem(items, seen, pageItem(row, question, { projectId: row.source_project_id, version: row.shared_version }))
    }
  }

  // Chunks (always also LIKE, keeps two-character queries alive).
  const patterns = likePatterns(question)
  const likeArgs = [projectId]
  const likeWhere = ['s.project_id = ?', `s.extract_status = 'indexed'`]
  if (!patterns.length) {
    return { q: question, total: 0, items, memoryHits }
  }
  likeWhere.push(`(${patterns.map(() => 'c.text LIKE ?').join(' OR ')})`)
  for (const pattern of patterns) likeArgs.push(`%${pattern}%`)
  if (applicationId) { likeWhere.push('s.application_id = ?'); likeArgs.push(applicationId) }
  if (origin) { likeWhere.push('s.origin = ?'); likeArgs.push(origin) }
  if (from) { likeWhere.push('s.updated_at >= ?'); likeArgs.push(String(from)) }
  if (to) { likeWhere.push('s.updated_at <= ?'); likeArgs.push(String(to)) }
  const chunkRows = all(
    `SELECT c.id AS chunk_id, c.source_id, c.heading, c.text, s.rel_path, s.origin, s.title, s.application_id, s.updated_at
       FROM knowledge_chunks c JOIN knowledge_sources s ON s.id = c.source_id
      WHERE ${likeWhere.join(' AND ')}
      ORDER BY s.updated_at DESC LIMIT ?`,
    ...likeArgs, cap,
  )
  for (const row of chunkRows) pushItem(items, seen, chunkItem(row, question))
  if (items.length < cap && match) {
    const ftsChunkRows = all(
      `SELECT c.id AS chunk_id, c.source_id, c.heading, c.text, s.rel_path, s.origin, s.title, s.application_id, s.updated_at
         FROM knowledge_chunks_fts f JOIN knowledge_sources s ON s.id = f.source_id JOIN knowledge_chunks c ON c.id = f.chunk_id
        WHERE knowledge_chunks_fts MATCH ? AND s.project_id = ? AND s.extract_status = 'indexed' ${appWhere} ${origin ? 'AND s.origin = ?' : ''}
        ORDER BY rank LIMIT ?`,
      match, projectId, ...appArg, ...(origin ? [origin] : []), cap,
    )
    for (const row of ftsChunkRows) pushItem(items, seen, chunkItem(row, question))
  }
  return { q: question, total: items.length, items: items.slice(0, cap), memoryHits }
}

function pushItem(items, seen, item) {
  if (!item || seen.has(item.key)) return
  seen.add(item.key)
  items.push(item)
}

function pageItem(row, q, shared) {
  const application = row.application_id ? get('SELECT name FROM applications WHERE id = ?', row.application_id) : null
  return {
    key: `page:${row.page_id}`,
    type: 'page',
    pageId: row.page_id,
    title: row.title,
    heading: pageTypeLabel(row.page_type),
    snippet: findSnippet(row.summary && row.summary.includes(q) ? row.summary : row.content_md, q),
    pageType: row.page_type,
    pageTypeLabel: pageTypeLabel(row.page_type),
    status: row.status,
    version: row.version,
    applicationId: row.application_id || null,
    applicationName: application ? application.name : '',
    updatedAt: row.updated_at,
    shared: shared || null,
  }
}

function chunkItem(row, q) {
  const application = row.application_id ? get('SELECT name FROM applications WHERE id = ?', row.application_id) : null
  return {
    key: `chunk:${row.chunk_id}`,
    type: 'chunk',
    chunkId: row.chunk_id,
    sourceId: row.source_id,
    title: row.title || String(row.rel_path || '').split('/').pop(),
    heading: row.heading || '',
    snippet: findSnippet(row.text, q),
    relPath: row.rel_path,
    origin: row.origin,
    originLabel: originLabel(row.origin),
    applicationId: row.application_id || null,
    applicationName: application ? application.name : '',
    updatedAt: row.updated_at,
  }
}

/* ------------------------------------------------------------------ */
/* Wiki pages                                                          */
/* ------------------------------------------------------------------ */

function pageView(row, { withContent = false, backlinks = [] } = {}) {
  if (!row) return null
  const application = row.application_id ? get('SELECT name FROM applications WHERE id = ?', row.application_id) : null
  const view = {
    id: row.id,
    projectId: row.project_id,
    applicationId: row.application_id || null,
    applicationName: application ? application.name : '',
    parentId: row.parent_id || null,
    slug: row.slug,
    title: row.title,
    pageType: row.page_type,
    pageTypeLabel: pageTypeLabel(row.page_type),
    module: row.module || '',
    status: row.status,
    statusLabel: statusLabel(row.status),
    version: row.version,
    summary: row.summary || '',
    citations: safeJson(row.citations_json, []),
    sourceHashes: safeJson(row.source_hashes_json, {}),
    compiledBy: row.compiled_by || null,
    compiledAt: row.compiled_at || null,
    publishedBy: row.published_by || null,
    publishedAt: row.published_at || null,
    updatedAt: row.updated_at,
    backlinks,
  }
  if (withContent) view.contentMd = row.content_md
  return view
}

export function listWikiPages(projectId, { status = '', pageType = '', applicationId = '', q = '', includeShared = false } = {}) {
  const where = ['project_id = ?']
  const args = [projectId]
  if (status) { where.push('status = ?'); args.push(status) }
  if (pageType) { where.push('page_type = ?'); args.push(pageType) }
  if (applicationId) { where.push('application_id = ?'); args.push(applicationId) }
  if (q) { where.push('(title LIKE ? OR summary LIKE ?)'); args.push(`%${q}%`, `%${q}%`) }
  const rows = all(`SELECT * FROM wiki_pages WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 300`, ...args)
  const items = rows.map((row) => pageView(row))
  if (includeShared) {
    for (const row of sharedPagesFor(projectId)) {
      items.push({ ...pageView(row), shared: { projectId: row.source_project_id, version: row.shared_version } })
    }
  }
  return items
}

/** Theme tree: product → module → page type, for the 主题 tab. */
export function wikiThemeTree(projectId) {
  const pages = listWikiPages(projectId, { includeShared: true }).filter((page) => page.status !== 'archived')
  const products = []
  const byApp = new Map()
  const order = (item) => (item.status === 'published' ? 0 : item.status === 'stale' ? 1 : item.status === 'draft' ? 2 : 3)
  for (const page of pages) {
    const key = page.applicationId || ''
    if (!byApp.has(key)) {
      byApp.set(key, { applicationId: page.applicationId || null, applicationName: page.applicationName || '未关联产品', modules: new Map() })
      products.push(byApp.get(key))
    }
    const product = byApp.get(key)
    const moduleKey = page.module || ''
    if (!product.modules.has(moduleKey)) product.modules.set(moduleKey, new Map())
    const types = product.modules.get(moduleKey)
    if (!types.has(page.pageType)) types.set(page.pageType, [])
    types.get(page.pageType).push(page)
  }
  return products.map((product) => ({
    applicationId: product.applicationId,
    applicationName: product.applicationName,
    modules: [...product.modules.entries()].map(([module, types]) => ({
      module,
      types: [...types.entries()].map(([type, items]) => ({
        pageType: type,
        pageTypeLabel: pageTypeLabel(type),
        pages: items.sort((a, b) => order(a) - order(b) || String(b.updatedAt).localeCompare(String(a.updatedAt))),
      })),
    })),
  }))
}

export function getWikiPage(projectId, pageId) {
  const row = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
  if (!row) {
    const shared = get(
      `SELECT p.* FROM wiki_page_shares s JOIN wiki_pages p ON p.id = s.page_id
        WHERE s.target_project_id = ? AND s.page_id = ? AND s.status = 'approved' AND s.version = p.version`,
      projectId, pageId,
    )
    if (shared) return { ...pageView(shared, { withContent: true, backlinks: [] }), shared: { projectId: shared.project_id, version: shared.version } }
    fail(404, '页面不存在', 'KB_PAGE_NOT_FOUND')
  }
  const history = all('SELECT * FROM wiki_page_history WHERE page_id = ? ORDER BY version DESC', pageId)
    .map((entry) => ({ id: entry.id, version: entry.version, status: entry.status, statusLabel: statusLabel(entry.status), actorId: entry.actor_id || null, createdAt: entry.created_at, citations: safeJson(entry.citations_json, []), sourceHashes: safeJson(entry.source_hashes_json, {}) }))
  const backlinks = all(
    `SELECT l.from_page_id, p.title, p.status FROM wiki_links l JOIN wiki_pages p ON p.id = l.from_page_id WHERE l.to_page_id = ? AND l.project_id = ?`,
    pageId, projectId,
  ).map((entry) => ({ pageId: entry.from_page_id, title: entry.title, status: entry.status }))
  const view = pageView(row, { withContent: true, backlinks })
  view.history = history
  return view
}

// Word field-code residue that a faithful extraction must never carry into
// page bodies; their presence means raw docx internals leaked into the draft.
const FIELD_CODE_PATTERNS = [
  { re: /TOC\s*\\o/i, label: 'TOC 目录域' },
  { re: /PAGEREF/i, label: 'PAGEREF 交叉引用域' },
  { re: /HYPERLINK/i, label: 'HYPERLINK 超链接域' },
  { re: /_Toc\d+/i, label: '书签域' },
]

function validateDraftPage(projectId, page, { allowPageRefs = new Set() } = {}) {
  const issues = []
  const title = String(page.title || '').trim().slice(0, 200)
  if (!title) issues.push('缺少标题')
  const pageType = String(page.pageType || page.type || '')
  if (!PAGE_TYPE_VALUES.has(pageType)) issues.push(`页面类型不在允许范围：${pageType || '(空)'}`)
  const contentMd = String(page.contentMd || page.content || '').trim()
  if (!contentMd) issues.push('正文为空')
  if (Buffer.byteLength(contentMd, 'utf8') > 200 * 1024) issues.push('正文超过 200KB 上限')
  for (const pattern of FIELD_CODE_PATTERNS) {
    if (pattern.re.test(contentMd)) { issues.push(`正文含 ${pattern.label} 残留`); break }
  }
  // Substance floor: strip headings, blockquotes, list markers, links and
  // citation markers; a page whose remaining text is below this length is a
  // structural shell rather than content. Kept low enough for kernel skeleton
  // drafts citing short chunks (e.g. "手册：账户开户流程。").
  const substantialText = contentMd
    .replace(/^[ \t]*#{1,6}[ \t]+[^\n]*$/gm, '')
    .replace(/^[ \t]*>[ \t]?[^\n]*$/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, '')
  if (substantialText.length < 9) issues.push('正文缺少实质信息，仅有标题或列表骨架')
  const citations = Array.isArray(page.citations) ? page.citations : []
  if (!citations.length) issues.push('缺少引用：每条页面至少一条来源引用')
  const sourceHashes = {}
  const chunkTextBySource = new Map()
  for (const citation of citations.slice(0, 100)) {
    const ref = String(citation && (citation.source || citation.sourceRef || citation.pageId || '')).trim()
    if (!ref) { issues.push('引用缺少来源'); continue }
    if (String(ref).startsWith('page:')) {
      const pageId = ref.slice(5)
      if (!allowPageRefs.has(pageId)) {
        const exists = get('SELECT id FROM wiki_pages WHERE id = ? AND project_id = ? AND status = ?', pageId, projectId, 'published')
          || get('SELECT page_id FROM wiki_page_shares WHERE page_id = ? AND target_project_id = ? AND status = ?', pageId, projectId, 'approved')
        if (!exists) issues.push(`引用页面不存在或未发布：${ref}`)
      }
      continue
    }
    const source = get('SELECT * FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', projectId, ref)
    if (!source) { issues.push(`引用源文档未登记：${ref}`); continue }
    const hash = citation.hash || page.sourceHashes?.[ref] || null
    if (hash && hash !== source.content_hash) issues.push(`引用源文档已变化：${ref}`)
    sourceHashes[ref] = source.content_hash
    const quote = String(citation.quote || '').trim()
    if (!quote) continue
    const quoteNorm = quote.replace(/\s+/g, '')
    const residue = FIELD_CODE_PATTERNS.find((pattern) => pattern.re.test(quote))
    if (residue) { issues.push(`引用片段含 ${residue.label} 残留：${ref}`); continue }
    if (quoteNorm.length >= 2) {
      if (!chunkTextBySource.has(source.id)) {
        const rows = all('SELECT text FROM knowledge_chunks WHERE source_id = ?', source.id)
        chunkTextBySource.set(source.id, rows.map((row) => String(row.text || '').replace(/\s+/g, '')).join(''))
      }
      if (!chunkTextBySource.get(source.id).includes(quoteNorm)) {
        issues.push(`引用片段在源文档分块中未找到：${ref} :: ${quote.slice(0, 40)}`)
      }
    }
  }
  const providedHashes = page.sourceHashes && typeof page.sourceHashes === 'object' ? page.sourceHashes : null
  if (providedHashes) {
    for (const [ref, hash] of Object.entries(providedHashes)) {
      const source = get('SELECT * FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', projectId, ref)
      if (!source) { issues.push(`来源哈希指向未登记文档：${ref}`); continue }
      if (hash !== source.content_hash) issues.push(`来源哈希不一致：${ref}`)
      sourceHashes[ref] = source.content_hash
    }
  }
  return { issues, title, pageType, contentMd, citations, sourceHashes }
}

function slugFor(projectId, title, existingId = null) {
  const base = String(title || 'page')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120) || 'page'
  let slug = base
  let seq = 2
  while (get('SELECT id FROM wiki_pages WHERE project_id = ? AND slug = ? AND id != ?', projectId, slug, existingId || '')) {
    slug = `${base}-${seq}`
    seq += 1
  }
  return slug
}

/**
 * Agent-compiled page drafts. The kernel validates structure, citations and
 * source hashes for the whole batch before saving anything; drafts never enter
 * search, QA or the graph until published (spec: 草稿不进入问答与图谱).
 */
export function saveWikiDraft(projectId, payload = {}, actor) {
  const pages = Array.isArray(payload.pages) ? payload.pages.slice(0, 20) : []
  const jobId = payload.jobId ? String(payload.jobId) : null
  if (!pages.length) fail(400, '没有页面草稿', 'KB_DRAFT_EMPTY')
  if (jobId) {
    const job = get('SELECT * FROM wiki_jobs WHERE id = ? AND project_id = ?', jobId, projectId)
    if (!job) fail(404, '编译任务不存在', 'KB_JOB_NOT_FOUND')
    if (!['queued', 'running'].includes(job.status)) fail(409, '只有排队或运行中的任务可以落盘草稿', 'KB_JOB_NOT_ACTIVE')
  }
  const validated = pages.map((page) => ({ page, result: validateDraftPage(projectId, page) }))
  const problems = validated.flatMap((item) => item.result.issues.map((issue) => `${item.result.title || '(无标题)'}：${issue}`))
  if (problems.length) {
    if (jobId) {
      run("UPDATE wiki_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
        `草稿校验未通过：${problems.slice(0, 6).join('；')}`.slice(0, 500), now(), jobId)
    }
    fail(400, `草稿校验未通过：${problems.slice(0, 4).join('；')}`, 'KB_DRAFT_INVALID', { issues: problems.slice(0, 20) })
  }
  const stamp = now()
  const saved = []
  tx(() => {
    for (const { page, result } of validated) {
      const existing = page.id ? get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', page.id, projectId) : null
      const id = existing ? existing.id : uid('WIK-')
      const slug = page.slug ? String(page.slug).slice(0, 120) : slugFor(projectId, result.title, existing ? existing.id : null)
      const version = existing && existing.status === 'published' ? existing.version : (existing ? existing.version : 1)
      const nowStatus = existing && existing.status === 'published' ? 'draft' : existing && existing.status === 'stale' ? 'draft' : 'draft'
      if (existing) {
        run(
          `UPDATE wiki_pages SET slug = ?, title = ?, page_type = ?, application_id = ?, parent_id = ?, module = ?,
             summary = ?, content_md = ?, citations_json = ?, source_hashes_json = ?, status = ?, compiled_by = ?,
             compiled_at = ?, updated_at = ? WHERE id = ?`,
          slug, result.title, result.pageType, page.applicationId || existing.application_id || null,
          page.parentId || existing.parent_id || null, String(page.module || existing.module || '').slice(0, 100),
          String(page.summary || existing.summary || '').slice(0, 500), result.contentMd,
          JSON.stringify(result.citations), JSON.stringify(result.sourceHashes), nowStatus,
          actor && actor.id ? actor.id : null, stamp, stamp, id,
        )
      } else {
        run(
          `INSERT INTO wiki_pages
            (id, project_id, application_id, parent_id, slug, title, page_type, module, status, version,
             summary, content_md, citations_json, source_hashes_json, compiled_by, compiled_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          id, projectId, page.applicationId || null, page.parentId || null, slug, result.title, result.pageType,
          String(page.module || '').slice(0, 100), 'draft', version,
          String(page.summary || '').slice(0, 500), result.contentMd,
          JSON.stringify(result.citations), JSON.stringify(result.sourceHashes),
          actor && actor.id ? actor.id : null, stamp, stamp,
        )
      }
      saved.push(getWikiPage(projectId, id))
    }
  })
  if (jobId) {
    const job = get('SELECT * FROM wiki_jobs WHERE id = ?', jobId)
    const pageIds = [...new Set([...safeJson(job.page_ids_json, []), ...saved.map((page) => page.id)])]
    run("UPDATE wiki_jobs SET status = 'review', page_ids_json = ?, stats_json = ?, error = NULL, updated_at = ? WHERE id = ?",
      JSON.stringify(pageIds), JSON.stringify({ drafts: saved.length }), stamp, jobId)
  }
  logEvent({
    projectId, requirementId: null, type: 'wiki-draft-saved',
    message: `Wiki 草稿已保存：${saved.map((page) => page.title).join('、')}`,
    payload: { jobId, pages: saved.map((page) => ({ id: page.id, title: page.title, pageType: page.pageType })) },
    actorId: actor && actor.id ? actor.id : null,
  })
  return { pages: saved }
}

function syncGraphForPage(projectId, row) {
  const stamp = now()
  const upsertNode = (type, name, refId, meta = null) => {
    let node = get('SELECT * FROM kg_nodes WHERE project_id = ? AND type = ? AND name = ?', projectId, type, name)
    if (!node) {
      node = { id: uid('KGN-'), project_id: projectId, type, name, ref_id: refId, meta_json: meta ? JSON.stringify(meta) : null }
      run('INSERT INTO kg_nodes (id, project_id, type, name, ref_id, meta_json) VALUES (?,?,?,?,?,?)',
        node.id, projectId, type, name, refId, node.meta_json)
    } else if (refId || meta) {
      run('UPDATE kg_nodes SET ref_id = COALESCE(?, ref_id), meta_json = COALESCE(?, meta_json) WHERE id = ?',
        refId || null, meta ? JSON.stringify(meta) : null, node.id)
    }
    return node
  }
  const upsertEdge = (from, to, relation, evidence, confidence) => {
    let rel = relation
    let ev = evidence ? String(evidence).slice(0, 500) : null
    const known = get("SELECT type FROM ontology_types WHERE kind = 'relation' AND type = ?", rel)
    if (!known) {
      ev = `待归类(原关系: ${rel})${ev ? `；${ev}` : ''}`.slice(0, 500)
      rel = 'related_to'
    }
    if (!STRUCTURAL_RELATIONS.has(rel) && !ev) return
    const existing = get('SELECT id FROM kg_edges WHERE project_id = ? AND from_node = ? AND to_node = ? AND relation = ?',
      projectId, from, to, rel)
    if (existing) return
    run('INSERT INTO kg_edges (id, project_id, from_node, to_node, relation, evidence, confidence, created_at) VALUES (?,?,?,?,?,?,?,?)',
      uid('KGE-'), projectId, from, to, rel, ev, confidence, stamp)
  }
  const pageNode = upsertNode('page', row.title, row.id, { pageType: row.page_type, module: row.module || null })
  if (row.application_id) {
    const app = get('SELECT name FROM applications WHERE id = ?', row.application_id)
    if (app) {
      const productNode = upsertNode('product', app.name, row.application_id)
      upsertEdge(productNode.id, pageNode.id, 'contains', null, 1)
      if (row.module) {
        const moduleNode = upsertNode('module', row.module, `${row.application_id}:${row.module}`, { applicationId: row.application_id })
        upsertEdge(productNode.id, moduleNode.id, 'contains', null, 1)
        upsertEdge(pageNode.id, moduleNode.id, 'mentions', `页面《${row.title}》`, 0.8)
      }
    }
  }
  const citations = safeJson(row.citations_json, [])
  for (const citation of citations) {
    const ref = String(citation && (citation.source || citation.sourceRef || '')).trim()
    if (!ref || ref.startsWith('page:')) continue
    const source = get('SELECT * FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', projectId, ref)
    if (!source) continue
    const docNode = upsertNode('document', source.title || ref, source.id, { relPath: ref, origin: source.origin })
    upsertEdge(docNode.id, pageNode.id, 'derived_from', citation.quote || citation.heading || null, 0.8)
  }
  return pageNode
}

/** Publish a draft page: enters search, QA, graph and the theme tree. */
export function publishWikiPage(projectId, pageId, actor) {
  const row = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
  if (!row) fail(404, '页面不存在', 'KB_PAGE_NOT_FOUND')
  if (row.status === 'archived') fail(409, '已归档页面不能发布', 'KB_PAGE_ARCHIVED')
  const latest = get('SELECT MAX(version) AS v FROM wiki_page_history WHERE page_id = ?', pageId)
  const prev = latest?.v || 0
  const version = row.status === 'published' ? row.version + 1 : Math.max(prev, row.version) + (prev ? 1 : 0)
  const stamp = now()
  tx(() => {
    run(
      `UPDATE wiki_pages SET status = 'published', version = ?, published_by = ?, published_at = ?, updated_at = ? WHERE id = ?`,
      version, actor && actor.id ? actor.id : null, stamp, stamp, pageId,
    )
    run(
      `INSERT INTO wiki_page_history (id, page_id, version, content_md, citations_json, source_hashes_json, status, actor_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      uid('WPH-'), pageId, version, row.content_md, row.citations_json, row.source_hashes_json, 'published',
      actor && actor.id ? actor.id : null, stamp,
    )
  })
  const updated = get('SELECT * FROM wiki_pages WHERE id = ?', pageId)
  run('DELETE FROM wiki_pages_fts WHERE page_id = ?', pageId)
  run('INSERT INTO wiki_pages_fts (title, summary, content_md, page_id) VALUES (?,?,?,?)',
    updated.title, updated.summary || '', updated.content_md, pageId)
  tx(() => {
    run('DELETE FROM wiki_links WHERE project_id = ? AND from_page_id = ?', projectId, pageId)
    const citations = safeJson(updated.citations_json, [])
    const targets = new Map()
    for (const citation of citations) {
      const ref = String(citation && (citation.source || citation.sourceRef || '')).trim()
      if (!ref || !ref.startsWith('page:')) continue
      const targetId = ref.slice(5)
      const target = get('SELECT id FROM wiki_pages WHERE id = ? AND (project_id = ? OR id IN (SELECT page_id FROM wiki_page_shares WHERE target_project_id = ? AND status = ?))', targetId, projectId, projectId, 'approved')
      if (target) targets.set(targetId, citation.kind || 'related')
    }
    for (const [targetId, kind] of targets) {
      run('INSERT INTO wiki_links (id, project_id, from_page_id, to_page_id, kind, created_at) VALUES (?,?,?,?,?,?)',
        uid('WKL-'), projectId, pageId, targetId, kind, stamp)
    }
  })
  syncGraphForPage(projectId, updated)
  closeGapsForPage(projectId, updated)
  inductCq(projectId, updated.title.slice(0, 120), 'page', pageId)
  if (actor) {
    recordAudit({ projectId, user: actor }, 'wiki.page.publish', 'page', pageId, null, { title: updated.title, version })
  }
  logEvent({
    projectId, requirementId: null, type: 'wiki-page-published',
    message: `Wiki 页面已发布：${updated.title}（V${version}）`,
    payload: { pageId, title: updated.title, version },
    actorId: actor && actor.id ? actor.id : null,
  })
  return { ...getWikiPage(projectId, pageId), version }
}

export function archiveWikiPage(projectId, pageId, actor) {
  const row = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
  if (!row) fail(404, '页面不存在', 'KB_PAGE_NOT_FOUND')
  if (row.status === 'archived') return getWikiPage(projectId, pageId)
  run("UPDATE wiki_pages SET status = 'archived', updated_at = ? WHERE id = ?", now(), pageId)
  run('DELETE FROM wiki_pages_fts WHERE page_id = ?', pageId)
  if (actor) recordAudit({ projectId, user: actor }, 'wiki.page.archive', 'page', pageId, null, { title: row.title })
  return getWikiPage(projectId, pageId)
}

/** Roll back to a history version: the old content becomes a new published version. */
export function rollbackWikiPage(projectId, pageId, { version }, actor) {
  const row = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
  if (!row) fail(404, '页面不存在', 'KB_PAGE_NOT_FOUND')
  const target = get('SELECT * FROM wiki_page_history WHERE page_id = ? AND version = ?', pageId, Number(version) || 0)
  if (!target) fail(404, '历史版本不存在', 'KB_PAGE_HISTORY_NOT_FOUND')
  run(
    'UPDATE wiki_pages SET content_md = ?, citations_json = ?, source_hashes_json = ?, status = ?, updated_at = ? WHERE id = ?',
    target.content_md, target.citations_json, target.source_hashes_json, 'draft', now(), pageId,
  )
  publishWikiPage(projectId, pageId, actor)
  if (actor) recordAudit({ projectId, user: actor }, 'wiki.page.rollback', 'page', pageId, null, { title: row.title, fromVersion: target.version })
  return getWikiPage(projectId, pageId)
}

/** Line-based diff of two page versions (added/removed), no dependencies. */
export function wikiPageDiff(projectId, pageId, { from, to }) {
  const page = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
  if (!page) fail(404, '页面不存在', 'KB_PAGE_NOT_FOUND')
  const history = all('SELECT version, content_md FROM wiki_page_history WHERE page_id = ?', pageId)
  const byVersion = new Map(history.map((row) => [row.version, row.content_md]))
  const current = { version: page.version, content_md: page.content_md }
  byVersion.set(current.version, current.content_md)
  const fromRow = byVersion.get(Number(from))
  const toRow = byVersion.get(Number(to))
  if (fromRow == null) fail(404, '起始版本不存在', 'KB_PAGE_VERSION_NOT_FOUND')
  if (toRow == null) fail(404, '目标版本不存在', 'KB_PAGE_VERSION_NOT_FOUND')
  const fromLines = fromRow.split(/\r?\n/)
  const toLines = toRow.split(/\r?\n/)
  const removed = fromLines.filter((line) => !toLines.includes(line)).slice(0, 100)
  const added = toLines.filter((line) => !fromLines.includes(line)).slice(0, 100)
  return {
    pageId, from: Number(from), to: Number(to),
    added, removed,
    stats: { added: added.length, removed: removed.length },
  }
}

/* ------------------------------------------------------------------ */
/* Compile jobs                                                        */
/* ------------------------------------------------------------------ */

function jobView(row) {
  if (!row) return null
  const pageIds = safeJson(row.page_ids_json, [])
  const pages = pageIds.map((id) => {
    const page = get('SELECT * FROM wiki_pages WHERE id = ?', id)
    return page ? { id: page.id, title: page.title, status: page.status, statusLabel: statusLabel(page.status), version: page.version } : { id, title: '(已删除)', status: 'missing' }
  })
  return {
    id: row.id,
    projectId: row.project_id,
    trigger: row.trigger,
    status: row.status,
    statusLabel: jobStatusLabel(row.status),
    sourceIds: safeJson(row.source_ids_json, []),
    applicationId: row.application_id || null,
    pages,
    stats: safeJson(row.stats_json, {}),
    steps: listJobSteps(row.id),
    error: row.error || '',
    sessionId: row.session_id || null,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function listJobSteps(jobId) {
  return all('SELECT * FROM wiki_job_steps WHERE job_id = ? ORDER BY seq ASC', jobId)
    .map((row) => ({ seq: row.seq, name: row.name, status: row.status, detail: row.detail || '', updatedAt: row.updated_at }))
}

function setJobStep(jobId, seq, name, status, detail = null) {
  const stamp = now()
  const existing = get('SELECT id FROM wiki_job_steps WHERE job_id = ? AND seq = ?', jobId, seq)
  if (existing) {
    run('UPDATE wiki_job_steps SET name = ?, status = ?, detail = ?, updated_at = ? WHERE id = ?', name, status, detail, stamp, existing.id)
  } else {
    run('INSERT INTO wiki_job_steps (id, job_id, seq, name, status, detail, updated_at) VALUES (?,?,?,?,?,?,?)',
      uid('KBS-'), jobId, seq, name, status, detail, stamp)
  }
}

export function createWikiJob(projectId, { trigger = 'manual', sourceIds = [], pageIds = [], applicationId = null }, actor) {
  if (!JOB_TRIGGERS.includes(trigger)) fail(400, `任务触发方式不在允许范围：${trigger}`, 'KB_JOB_TRIGGER_INVALID', { triggers: JOB_TRIGGERS })
  const sources = Array.isArray(sourceIds) ? sourceIds.filter(Boolean).slice(0, 100) : []
  const pages = Array.isArray(pageIds) ? pageIds.filter(Boolean).slice(0, 100) : []
  if (trigger === 'manual' && !sources.length && !pages.length && !applicationId) {
    fail(400, '编译任务需要源文档、页面或产品范围', 'KB_JOB_SCOPE_EMPTY')
  }
  if (trigger === 'manual') {
    if (sources.length) {
      for (const id of sources.slice(0, 100)) {
        if (get('SELECT id FROM knowledge_sources WHERE id = ? AND project_id = ?', id, projectId)) continue
        if (isMemoryDocPath(projectId, id)) {
          fail(409, `记忆文档不能作为编译源：${id}`, 'SOURCE_NOT_COMPILABLE', { relPath: id })
        }
        fail(404, `源文档不存在：${id}`, 'KB_SOURCE_NOT_FOUND')
      }
    }
    if (pages.length) {
      for (const id of pages.slice(0, 100)) {
        if (!get('SELECT id FROM wiki_pages WHERE id = ? AND project_id = ?', id, projectId)) {
          fail(404, `页面不存在：${id}`, 'KB_PAGE_NOT_FOUND')
        }
      }
    }
  }
  const id = uid('KBJ-')
  const stamp = now()
  run(
    `INSERT INTO wiki_jobs (id, project_id, trigger, source_ids_json, page_ids_json, application_id, status, stats_json, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, projectId, trigger, JSON.stringify(sources), JSON.stringify(pages), applicationId || null,
    'queued', JSON.stringify({ sources: sources.length, pages: pages.length }), actor && actor.id ? actor.id : null, stamp, stamp,
  )
  if (actor) recordAudit({ projectId, user: actor }, 'wiki.job.create', 'wiki-job', id, null, { trigger, sources: sources.length, pages: pages.length })
  setJobStep(id, 1, '排队', 'done', '任务已创建，等待启动')
  setJobStep(id, 2, '抽取文本', 'pending')
  setJobStep(id, 3, '生成草稿', 'pending')
  setJobStep(id, 4, '待发布', 'pending')
  return jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', id))
}

export function listWikiJobs(projectId, { status = '' } = {}) {
  ensureDailyCheck(projectId)
  const where = ['project_id = ?']
  const args = [projectId]
  if (status) { where.push('status = ?'); args.push(status) }
  return all(`SELECT * FROM wiki_jobs WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 100`, ...args).map(jobView)
}

export function getWikiJob(projectId, jobId) {
  const row = get('SELECT * FROM wiki_jobs WHERE id = ? AND project_id = ?', jobId, projectId)
  if (!row) fail(404, '编译任务不存在', 'KB_JOB_NOT_FOUND')
  return jobView(row)
}

/**
 * Deterministic, LLM-free compilation fallback: one skeleton draft page per
 * indexed source, with the page type mapped from the source section/origin
 * and the body built from chunk heading hierarchy. Every line cites its
 * chunk; drafts never enter search, QA or the graph until published. When a
 * session is attached to the job the agent drafts the pages instead.
 */
function structuredCompile(projectId, job) {
  const pageTypeFor = (source) => {
    const section = source.section || ''
    const title = String(source.title || '').toLowerCase()
    if (section === 'functions') return 'feature'
    if (section === 'manual') return 'process'
    if (section === 'design') return 'design-spec'
    if (section === 'baseline') return 'overview'
    if (section === 'spec') return 'overview'
    if (source.origin === 'output') {
      if (title.includes('说明书')) return 'overview'
      if (title.includes('流程图')) return 'process'
    }
    return 'unverified'
  }
  const sourceIds = safeJson(job.source_ids_json, [])
  const where = ["project_id = ?", "extract_status = 'indexed'"]
  const args = [projectId]
  if (sourceIds.length) {
    where.push(`id IN (${sourceIds.map(() => '?').join(',')})`)
    args.push(...sourceIds)
  } else if (job.application_id) {
    where.push('application_id = ?')
    args.push(job.application_id)
  }
  const sources = all(`SELECT * FROM knowledge_sources WHERE ${where.join(' AND ')} ORDER BY created_at ASC`, ...args)
  const pages = []
  for (const source of sources.slice(0, 20)) {
    const chunks = all('SELECT * FROM knowledge_chunks WHERE source_id = ? ORDER BY ord ASC LIMIT 60', source.id)
    if (!chunks.length) continue
    const citations = []
    const bodyLines = []
    const seenHeadings = new Set()
    for (const chunk of chunks) {
      const quote = String(chunk.text || '').replace(/\s+/g, ' ').trim().slice(0, 500)
      if (!quote) continue
      citations.push({ source: source.rel_path, heading: chunk.heading || '', quote })
      bodyLines.push(`- ${chunk.heading ? `${chunk.heading}：` : ''}${quote}`)
      if (chunk.heading && !seenHeadings.has(chunk.heading)) seenHeadings.add(chunk.heading)
    }
    if (!citations.length) continue
    const headings = [...seenHeadings].slice(0, 8)
    const summary = headings.length ? `要点：${headings.join('、')}` : `由《${source.title || source.rel_path}》结构化编译`
    pages.push({
      title: source.title || source.rel_path.split('/').pop(),
      pageType: pageTypeFor(source),
      applicationId: source.application_id || undefined,
      module: '',
      summary: summary.slice(0, 500),
      contentMd: `> 本页为内核结构化编译的骨架草稿，供人工确认或由 Wiki 会话改写；结论均引用自源文档分块。\n\n${bodyLines.join('\n')}`,
      citations: citations.slice(0, 100),
    })
  }
  return { pages, sourceCount: sources.length }
}

export function startWikiJob(projectId, jobId, sessionId) {
  const row = get('SELECT * FROM wiki_jobs WHERE id = ? AND project_id = ?', jobId, projectId)
  if (!row) fail(404, '编译任务不存在', 'KB_JOB_NOT_FOUND')
  if (!['queued', 'failed'].includes(row.status)) fail(409, '只有排队或失败的任务可以启动', 'KB_JOB_NOT_STARTABLE')
  run("UPDATE wiki_jobs SET status = 'running', session_id = ?, error = NULL, updated_at = ? WHERE id = ?",
    sessionId ? String(sessionId) : null, now(), jobId)
  setJobStep(jobId, 1, '排队', 'done', '任务已启动')
  setJobStep(jobId, 2, '抽取文本', 'running', '读取已索引源文档分块')
  try {
    const job = get('SELECT * FROM wiki_jobs WHERE id = ?', jobId)
    if (sessionId) {
      // The attached agent session drafts pages via the wiki skill (which
      // reads the ontology and source chunks); drafts land through
      // saveWikiDraft and move the job to review. No deterministic draft here.
      setJobStep(jobId, 2, '抽取文本', 'done', '已索引源文档分块可供 Wiki 会话读取')
      setJobStep(jobId, 3, '生成草稿', 'running', '由 Wiki 技能会话按本体与页面模板起草')
      setJobStep(jobId, 4, '待发布', 'pending', '等待草稿提交')
      return jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', jobId))
    }
    const compiled = structuredCompile(projectId, job)
    setJobStep(jobId, 2, '抽取文本', 'done', `已索引源文档 ${compiled.sourceCount} 份`)
    setJobStep(jobId, 3, '生成草稿', 'running', '按标题层级生成骨架草稿')
    let saved = { pages: [] }
    if (compiled.pages.length) {
      saved = saveWikiDraft(projectId, { jobId, pages: compiled.pages }, { id: 'kernel', name: '结构化编译' })
      setJobStep(jobId, 3, '生成草稿', 'done', `生成骨架草稿 ${saved.pages.length} 个`)
      setJobStep(jobId, 4, '待发布', 'done', '草稿待人工确认发布')
    } else {
      const err = new Error('没有可编译的已索引源文档，请先上传或重新扫描')
      err.statusCode = 409
      err.code = 'KB_JOB_NO_SOURCES'
      throw err
    }
    return jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', jobId))
  } catch (error) {
    const message = String(error && error.message || error).slice(0, 300)
    setJobStep(jobId, 2, '抽取文本', 'done', '已索引源文档读取完成')
    setJobStep(jobId, 3, '生成草稿', 'failed', message)
    setJobStep(jobId, 4, '待发布', 'failed', '编译失败')
    run("UPDATE wiki_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", message, now(), jobId)
    if (error.statusCode) throw error
    fail(500, message, 'KB_COMPILE_FAILED')
  }
}

export function retryWikiJob(projectId, jobId) {
  const row = get('SELECT * FROM wiki_jobs WHERE id = ? AND project_id = ?', jobId, projectId)
  if (!row) fail(404, '编译任务不存在', 'KB_JOB_NOT_FOUND')
  if (row.status !== 'failed') fail(409, '只有失败的任务可以重试', 'KB_JOB_NOT_RETRYABLE')
  run("UPDATE wiki_jobs SET status = 'queued', error = NULL, updated_at = ? WHERE id = ?", now(), jobId)
  setJobStep(jobId, 1, '排队', 'done', '任务已创建，等待启动')
  setJobStep(jobId, 2, '抽取文本', 'pending')
  setJobStep(jobId, 3, '生成草稿', 'pending')
  setJobStep(jobId, 4, '待发布', 'pending')
  return jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', jobId))
}

export function cancelWikiJob(projectId, jobId, actor) {
  const row = get('SELECT * FROM wiki_jobs WHERE id = ? AND project_id = ?', jobId, projectId)
  if (!row) fail(404, '编译任务不存在', 'KB_JOB_NOT_FOUND')
  if (row.status !== 'queued') fail(409, '只有未开始（排队）的任务可以取消', 'KB_JOB_NOT_CANCELLABLE')
  run("UPDATE wiki_jobs SET status = 'failed', error = '已取消', updated_at = ? WHERE id = ?", now(), jobId)
  if (actor) recordAudit({ projectId, user: actor }, 'wiki.job.cancel', 'wiki-job', jobId, null, null)
  return jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', jobId))
}

/** Publish every draft page produced by a job; the job then turns published. */
export function publishWikiJobPages(projectId, jobId, actor) {
  const job = get('SELECT * FROM wiki_jobs WHERE id = ? AND project_id = ?', jobId, projectId)
  if (!job) fail(404, '编译任务不存在', 'KB_JOB_NOT_FOUND')
  if (job.status !== 'review') fail(409, '任务没有待发布的草稿', 'KB_JOB_NOT_IN_REVIEW')
  const pageIds = safeJson(job.page_ids_json, [])
  if (!pageIds.length) fail(409, '任务没有页面草稿', 'KB_JOB_NO_DRAFTS')
  const results = []
  for (const pageId of pageIds) {
    const page = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
    if (!page || !['draft', 'stale'].includes(page.status)) continue
    results.push(publishWikiPage(projectId, pageId, actor))
  }
  run("UPDATE wiki_jobs SET status = 'published', stats_json = ?, updated_at = ? WHERE id = ?",
    JSON.stringify({ drafts: pageIds.length, published: results.length }), now(), jobId)
  logEvent({
    projectId, requirementId: null, type: 'wiki-job-published',
    message: `编译任务已发布：${results.length} 个页面`,
    payload: { jobId, pages: results.map((page) => ({ id: page.id, title: page.title })) },
    actorId: actor && actor.id ? actor.id : null,
  })
  return { job: jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', jobId)), pages: results }
}

/** Daily incremental check: at most one daily job per 24h, only when stale pages exist. */
export function ensureDailyCheck(projectId) {
  const recent = get(
    "SELECT id FROM wiki_jobs WHERE project_id = ? AND trigger = 'daily' AND created_at >= datetime('now', '-1 day') LIMIT 1",
    projectId,
  )
  if (recent) return null
  const stale = all("SELECT id FROM wiki_pages WHERE project_id = ? AND status = 'stale'", projectId)
  if (!stale.length) return null
  return createWikiJob(projectId, { trigger: 'daily', pageIds: stale.map((row) => row.id) }, null)
}

/* ------------------------------------------------------------------ */
/* QA and gaps                                                         */
/* ------------------------------------------------------------------ */

function pageSearchRows(projectId, question, applicationId) {
  const rows = []
  const seen = new Set()
  const push = (row) => {
    if (seen.has(row.page_id)) return
    seen.add(row.page_id)
    rows.push(row)
  }
  const match = ftsMatch(question)
  if (match) {
    const local = all(
      `SELECT p.id AS page_id, p.title, p.summary, p.content_md, p.version, p.application_id
         FROM wiki_pages_fts wf JOIN wiki_pages p ON p.id = wf.page_id
        WHERE wiki_pages_fts MATCH ? AND p.project_id = ? AND p.status = 'published' ${applicationId ? 'AND p.application_id = ?' : ''}
        ORDER BY rank LIMIT 5`,
      match, projectId, ...(applicationId ? [applicationId] : []),
    )
    local.forEach((row) => push({ ...row, shared: false }))
  }
  // LIKE pass over local pages keeps Chinese two-character queries alive.
  const patterns = likePatterns(question)
  if (patterns.length) {
    const clauses = patterns.map(() => '(p.title LIKE ? OR p.summary LIKE ? OR p.content_md LIKE ?)')
    const args = patterns.flatMap((pattern) => [`%${pattern}%`, `%${pattern}%`, `%${pattern}%`])
    args.push(projectId)
    if (applicationId) args.push(applicationId)
    const liked = all(
      `SELECT p.id AS page_id, p.title, p.summary, p.content_md, p.version, p.application_id
         FROM wiki_pages p
        WHERE (${clauses.join(' OR ')}) AND p.project_id = ? AND p.status = 'published' ${applicationId ? 'AND p.application_id = ?' : ''}
        ORDER BY p.updated_at DESC LIMIT 5`,
      ...args,
    )
    liked.forEach((row) => push({ ...row, shared: false }))
  }
  for (const row of sharedPagesFor(projectId)) {
    if (applicationId && row.application_id !== applicationId) continue
    if (patterns.some((pattern) => row.title.includes(pattern) || row.summary.includes(pattern) || row.content_md.includes(pattern))) {
      push({ page_id: row.id, title: row.title, summary: row.summary, content_md: row.content_md, version: row.version, application_id: row.application_id, shared: true })
    }
  }
  return rows.slice(0, 6)
}

function graphNeighborPages(projectId, pageId, applicationId) {
  const rows = all(
    `SELECT p.id AS page_id, p.title, p.summary, p.content_md, p.version, p.application_id
       FROM kg_edges e
       JOIN kg_nodes n ON (n.id = e.from_node OR n.id = e.to_node) AND n.ref_id = ?
       JOIN kg_nodes m ON m.id = (CASE WHEN e.from_node = n.id THEN e.to_node ELSE e.from_node END)
       JOIN wiki_pages p ON p.id = m.ref_id AND p.status = 'published'
      WHERE e.project_id = ? AND p.project_id = ? ${applicationId ? 'AND p.application_id = ?' : ''}
      LIMIT 4`,
    pageId, projectId, projectId, ...(applicationId ? [applicationId] : []),
  )
  return rows
}

function chunkRowsForQa(projectId, question, applicationId) {
  const patterns = likePatterns(question)
  if (!patterns.length) return []
  const args = patterns.map((pattern) => `%${pattern}%`)
  args.push(projectId)
  let appWhere = ''
  if (applicationId) { appWhere = 'AND s.application_id = ?'; args.push(applicationId) }
  const likeClauses = patterns.map(() => 'c.text LIKE ?').join(' OR ')
  return all(
    `SELECT c.id AS chunk_id, c.source_id, c.heading, c.text, s.rel_path, s.origin, s.title, s.application_id
       FROM knowledge_chunks c JOIN knowledge_sources s ON s.id = c.source_id
      WHERE (${likeClauses}) AND s.project_id = ? ${appWhere} AND s.extract_status = 'indexed'
      ORDER BY s.updated_at DESC LIMIT 6`,
    ...args,
  )
}

function recordGap(projectId, question, applicationId, qaId) {
  const topic = question.slice(0, 120)
  const existing = get('SELECT * FROM knowledge_gaps WHERE project_id = ? AND topic = ? AND status = ?', projectId, topic, 'open')
  const stamp = now()
  if (existing) {
    run('UPDATE knowledge_gaps SET ask_count = ask_count + 1 WHERE id = ?', existing.id)
    return existing
  }
  const id = uid('KBG-')
  run(
    `INSERT INTO knowledge_gaps (id, project_id, application_id, topic, question, source_qa_id, status, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    id, projectId, applicationId || null, topic, question.slice(0, 500), qaId, 'open', stamp,
  )
  return get('SELECT * FROM knowledge_gaps WHERE id = ?', id)
}

function closeGapsForPage(projectId, page) {
  const haystack = `${page.title} ${page.summary || ''} ${page.content_md.slice(0, 2000)}`
  const open = all("SELECT * FROM knowledge_gaps WHERE project_id = ? AND status = 'open'", projectId)
  const stamp = now()
  const closed = []
  for (const gap of open) {
    const keywords = String(gap.topic || '').split(/\s+/).filter((token) => token.length >= 2).slice(0, 4)
    if (!keywords.length) continue
    if (keywords.every((token) => haystack.includes(token))) {
      run("UPDATE knowledge_gaps SET status = 'closed', closed_by_page_id = ?, closed_at = ? WHERE id = ?", page.id, stamp, gap.id)
      closed.push(gap.id)
    }
  }
  return closed
}

/**
 * QA: published pages first (plus one-hop graph expansion), source chunks as
 * fallback, an explicit 未覆盖 answer when nothing supports a conclusion.
 * Follow-ups join a conversation: recent context is searched when the question
 * alone has no hits. Every run is recorded; uncovered questions become gaps
 * and induct competency questions (CQ).
 */
export function askKnowledge(projectId, { question = '', applicationId = '', conversationId = '' }, actor) {
  const q = String(question || '').trim().slice(0, 500)
  if (!q) fail(400, '问题不能为空', 'KB_QA_EMPTY')
  const stamp = now()
  let conversation = null
  const recentContext = []
  if (conversationId) {
    conversation = get('SELECT * FROM knowledge_ask_conversations WHERE id = ? AND project_id = ?', conversationId, projectId)
    if (!conversation) fail(404, '问答会话不存在', 'KB_CONVERSATION_NOT_FOUND')
    const recent = all('SELECT * FROM knowledge_ask_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 6', conversationId).reverse()
    for (const message of recent) {
      if (message.role === 'user' && message.content !== q) recentContext.push(String(message.content).slice(0, 200))
    }
  } else {
    conversation = {
      id: uid('KBC-'),
      project_id: projectId,
      topic: q.slice(0, 100),
      created_at: stamp,
      updated_at: stamp,
    }
    run('INSERT INTO knowledge_ask_conversations (id, project_id, topic, created_at, updated_at) VALUES (?,?,?,?,?)',
      conversation.id, projectId, conversation.topic, stamp, stamp)
  }
  const citations = []
  const answerParts = []
  let confidence = 0
  const gaps = []
  let usedContext = false
  const pages = pageSearchRows(projectId, q, applicationId)
  if (pages.length) {
    const expanded = []
    for (const page of pages.slice(0, 2)) {
      for (const neighbor of graphNeighborPages(projectId, page.page_id, applicationId)) {
        if (!pages.some((item) => item.page_id === neighbor.page_id) && !expanded.some((item) => item.page_id === neighbor.page_id)) expanded.push(neighbor)
      }
    }
    for (const page of [...pages, ...expanded].slice(0, 5)) {
      const source = page.summary && page.summary.includes(q) ? page.summary : page.content_md
      const quote = findSnippet(source, q, 70)
      citations.push({
        type: 'page',
        pageId: page.page_id,
        title: page.title,
        version: page.version,
        quote,
        shared: page.shared || false,
      })
      answerParts.push(`- 《${page.title}》：${quote.trim()}`)
    }
  }
  // Memory tier: confirmed facts and active memory docs answer as read-only
  // virtual citations; stale hits never become determinate evidence.
  const memoryHits = memorySearch(projectId, { q, applicationId, limit: 5 })
  const freshMemory = memoryHits.filter((hit) => !hit.stale)
  const staleMemory = memoryHits.filter((hit) => hit.stale)
  for (const hit of freshMemory) {
    if (hit.type === 'memory-doc') {
      citations.push({
        type: 'memory-doc',
        relPath: hit.relPath,
        kind: hit.kind,
        version: hit.version,
        hash: hit.hash,
        heading: hit.heading,
        title: hit.title,
        quote: hit.snippet,
      })
      answerParts.push(`- 《${hit.title}》${hit.heading ? `（${hit.heading}）` : ''}：${String(hit.snippet || '').trim()}`)
    } else {
      citations.push({
        type: 'memory-fact',
        factId: hit.factId,
        kind: hit.kind,
        factType: hit.factType,
        updatedAt: hit.updatedAt,
        source: hit.source,
        quote: hit.snippet,
      })
      answerParts.push(`- 已确认事实：${String(hit.snippet || '').trim()}`)
    }
  }
  // Chunk tier: fallback without pages, additional evidence otherwise.
  let chunks = chunkRowsForQa(projectId, q, applicationId)
  if (!chunks.length && recentContext.length) {
    for (const contextQuestion of recentContext) {
      chunks = chunkRowsForQa(projectId, contextQuestion, applicationId)
      if (chunks.length) { usedContext = true; break }
    }
  }
  if (chunks.length) {
    const quoted = new Set(citations.map((citation) => String(citation.quote || '').trim()))
    for (const chunk of chunks.slice(0, 4)) {
      const quote = findSnippet(chunk.text, q, 70)
      if (quoted.has(quote.trim())) continue
      quoted.add(quote.trim())
      citations.push({
        type: 'chunk',
        sourceId: chunk.source_id,
        title: chunk.title || chunk.rel_path.split('/').pop(),
        relPath: chunk.rel_path,
        heading: chunk.heading || '',
        quote,
      })
      answerParts.push(`- ${chunk.title || chunk.rel_path}${chunk.heading ? `（${chunk.heading}）` : ''}：${quote.trim()}`)
    }
  }
  const covered = Boolean(citations.length)
  if (covered) {
    if (pages.length) confidence = pages.length >= 2 ? 0.85 : 0.7
    else if (chunks.length) confidence = usedContext ? 0.5 : 0.55
    else confidence = freshMemory.some((hit) => hit.type === 'memory-fact') ? 0.7 : 0.6
  }
  let answer
  if (covered) {
    const prefix = usedContext
      ? '结合会话上文与知识库内容：\n'
      : (pages.length || chunks.length) ? '根据知识库中的页面与原文片段：\n' : '根据项目记忆中的已确认内容：\n'
    answer = prefix + answerParts.join('\n')
  } else {
    answer = '知识库未覆盖：现有页面与源文档不足以回答该问题。'
    const topics = q.split(/[，,。\s]+/).filter((token) => token.length >= 2).slice(0, 3)
    gaps.push(...topics.map((topic) => ({ topic, suggestion: `建议补充与「${topic}」相关的功能清单、操作手册或需求规格说明书` })))
    for (const hit of staleMemory.slice(0, 2)) {
      const topic = hit.title || hit.factId || q.slice(0, 20)
      if (gaps.some((gap) => gap.topic === topic)) continue
      gaps.push({ topic, suggestion: '记忆中存在相关但已失效（stale）的内容，请确认或重新沉淀后再作为依据' })
    }
  }
  // Stable citation numbering follows the retrieval order (pages, memory, chunks).
  citations.forEach((citation, index) => {
    citation.id = `C${index + 1}`
    citation.stale = false
  })
  const id = uid('KBQ-')
  run(
    `INSERT INTO knowledge_qa (id, project_id, application_id, question, answer, citations_json, confidence, gaps_json, created_by, created_at, conversation_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, projectId, applicationId || null, q, answer, JSON.stringify(citations), confidence,
    JSON.stringify(gaps), actor && actor.id ? actor.id : null, stamp, conversation.id,
  )
  run('INSERT INTO knowledge_ask_messages (id, conversation_id, role, content, qa_id, created_at) VALUES (?,?,?,?,?,?)',
    uid('KBM-'), conversation.id, 'user', q, null, stamp)
  run('INSERT INTO knowledge_ask_messages (id, conversation_id, role, content, qa_id, created_at) VALUES (?,?,?,?,?,?)',
    uid('KBM-'), conversation.id, 'assistant', answer, id, stamp)
  run('UPDATE knowledge_ask_conversations SET updated_at = ? WHERE id = ?', stamp, conversation.id)
  inductCq(projectId, q.slice(0, 120), 'qa', id)
  let gapRows = []
  if (!covered) {
    for (const gap of gaps) {
      const row = recordGap(projectId, gap.topic, applicationId, id)
      inductCq(projectId, gap.topic, 'gap', row.id)
      gapRows.push({ id: row.id, topic: row.topic, status: row.status, askCount: row.ask_count, suggestion: gap.suggestion })
    }
  }
  logEvent({
    projectId, requirementId: null, type: covered ? 'knowledge-qa-answered' : 'knowledge-qa-uncovered',
    message: covered ? `知识问答完成：${q.slice(0, 60)}` : `知识问答未覆盖：${q.slice(0, 60)}`,
    payload: { qaId: id, conversationId: conversation.id, citations: citations.length, confidence, gaps: gapRows.length },
    actorId: actor && actor.id ? actor.id : null,
  })
  const typeCounts = { page: 0, 'memory-doc': 0, 'memory-fact': 0, chunk: 0 }
  for (const citation of citations) {
    if (typeCounts[citation.type] !== undefined) typeCounts[citation.type] += 1
  }
  logEvent({
    projectId, requirementId: null, type: 'kb-citation',
    message: '知识问答引用统计',
    payload: { qaId: id, covered, citationCount: citations.length, typeCounts, staleFiltered: staleMemory.length },
    actorId: actor && actor.id ? actor.id : null,
  })
  const synthesis = {
    allowed: covered,
    citationIds: covered ? citations.map((citation) => citation.id) : [],
    instruction: covered
      ? '仅依据上述引用综合回答，逐句在句末标注引用编号 [C#]（如 [C1]）；引用未覆盖的内容如实说明未覆盖，不要编造。'
      : '知识库未覆盖该问题：如实回复未覆盖与缺口，不要给出无引用的结论。',
  }
  return { id, conversationId: conversation.id, question: q, answer, citations, confidence, covered, gaps: gapRows, usedContext, synthesis }
}

export function listAskConversations(projectId) {
  return all('SELECT * FROM knowledge_ask_conversations WHERE project_id = ? ORDER BY updated_at DESC LIMIT 50', projectId)
    .map((row) => {
      const count = get('SELECT COUNT(*) AS n FROM knowledge_ask_messages WHERE conversation_id = ?', row.id)
      return { id: row.id, topic: row.topic || '', messageCount: count ? count.n : 0, createdAt: row.created_at, updatedAt: row.updated_at }
    })
}

export function getAskConversation(projectId, conversationId) {
  const conversation = get('SELECT * FROM knowledge_ask_conversations WHERE id = ? AND project_id = ?', conversationId, projectId)
  if (!conversation) fail(404, '问答会话不存在', 'KB_CONVERSATION_NOT_FOUND')
  const messages = all('SELECT * FROM knowledge_ask_messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 200', conversationId)
    .map((row) => {
      const qa = row.qa_id ? get('SELECT * FROM knowledge_qa WHERE id = ?', row.qa_id) : null
      return {
        id: row.id,
        role: row.role,
        content: row.content,
        createdAt: row.created_at,
        qa: qa ? {
          id: qa.id,
          citations: safeJson(qa.citations_json, []),
          confidence: qa.confidence,
          gaps: safeJson(qa.gaps_json, []),
          feedback: qa.feedback || '',
        } : null,
      }
    })
  return { id: conversation.id, topic: conversation.topic || '', createdAt: conversation.created_at, updatedAt: conversation.updated_at, messages }
}

export function qaFeedback(projectId, qaId, { helpful }) {
  const row = get('SELECT * FROM knowledge_qa WHERE id = ? AND project_id = ?', qaId, projectId)
  if (!row) fail(404, '问答记录不存在', 'KB_QA_NOT_FOUND')
  const feedback = helpful === true ? 'helpful' : helpful === false ? 'unhelpful' : null
  run('UPDATE knowledge_qa SET feedback = ? WHERE id = ?', feedback, qaId)
  return { id: qaId, feedback }
}

export function listQaHistory(projectId, { limit = 50 } = {}) {
  return all('SELECT * FROM knowledge_qa WHERE project_id = ? ORDER BY created_at DESC LIMIT ?', projectId, Math.min(Number(limit) || 50, 200))
    .map((row) => ({
      id: row.id,
      question: row.question,
      answer: row.answer,
      citations: safeJson(row.citations_json, []),
      confidence: row.confidence,
      gaps: safeJson(row.gaps_json, []),
      feedback: row.feedback || '',
      createdBy: row.created_by || null,
      createdAt: row.created_at,
    }))
}

export function listGaps(projectId, { status = '' } = {}) {
  const where = ['project_id = ?']
  const args = [projectId]
  if (status) { where.push('status = ?'); args.push(status) }
  return all(`SELECT * FROM knowledge_gaps WHERE ${where.join(' AND ')} ORDER BY ask_count DESC, created_at DESC LIMIT 100`, ...args)
    .map((row) => ({
      id: row.id,
      applicationId: row.application_id || null,
      topic: row.topic || '',
      question: row.question,
      status: row.status,
      askCount: row.ask_count,
      closedByPageId: row.closed_by_page_id || null,
      createdAt: row.created_at,
      closedAt: row.closed_at || null,
    }))
}

/** Turn an open gap into a compile job (trigger=gap). */
export function createGapJob(projectId, gapId, actor) {
  const gap = get('SELECT * FROM knowledge_gaps WHERE id = ? AND project_id = ?', gapId, projectId)
  if (!gap) fail(404, '缺口不存在', 'KB_GAP_NOT_FOUND')
  if (gap.status !== 'open') fail(409, '缺口已关闭', 'KB_GAP_CLOSED')
  const job = createWikiJob(projectId, {
    trigger: 'gap',
    applicationId: gap.application_id || null,
    pageIds: gap.closed_by_page_id ? [gap.closed_by_page_id] : [],
  }, actor)
  run('UPDATE wiki_jobs SET stats_json = ? WHERE id = ?', JSON.stringify({ gapId, topic: gap.topic }), job.id)
  return jobView(get('SELECT * FROM wiki_jobs WHERE id = ?', job.id))
}

/* ------------------------------------------------------------------ */
/* Knowledge graph                                                     */
/* ------------------------------------------------------------------ */

/**
 * Read-only virtual nodes merged into graph results: implemented features
 * from the feature index and confirmed citable facts. Nothing here writes
 * kg_nodes / kg_edges; virtual ids are `feature:<featureId>` / `fact:<factId>`.
 */
function virtualGraphNodes(projectId) {
  const nodes = []
  const edges = []
  for (const feature of listFeatures(projectId, { status: 'implemented' })) {
    const nodeId = `feature:${feature.id}`
    nodes.push({
      id: nodeId,
      type: 'feature',
      name: feature.name,
      refId: feature.id,
      meta: {
        module: feature.module || null,
        sourceRef: feature.sourceRef || null,
        baselineVersion: feature.baselineVersion,
        applicationId: feature.applicationId,
        factId: feature.factId,
      },
      virtual: true,
    })
    if (feature.applicationId) {
      const product = get('SELECT id FROM kg_nodes WHERE project_id = ? AND type = ? AND ref_id = ? LIMIT 1', projectId, 'product', feature.applicationId)
      if (product) {
        edges.push({
          id: `virtual:${product.id}:${nodeId}`,
          from: product.id,
          to: nodeId,
          relation: 'contains',
          evidence: feature.sourceRef || null,
          confidence: 1,
          virtual: true,
        })
      }
    }
  }
  const facts = listFacts(projectId, { status: 'confirmed', limit: 500 }).items.filter(isCitableFact)
  for (const fact of facts) {
    const nodeId = `fact:${fact.id}`
    nodes.push({
      id: nodeId,
      type: 'fact',
      name: String(fact.statement || '').split(/\r?\n/)[0].slice(0, 40),
      refId: fact.id,
      meta: {
        kind: fact.kind,
        factType: fact.factType,
        updatedAt: fact.updatedAt,
        source: fact.source,
        applicationId: fact.applicationId || null,
        confidence: fact.confidence,
      },
      virtual: true,
    })
    const relPath = fact.source && fact.source.relPath
    if (relPath) {
      const doc = all('SELECT * FROM kg_nodes WHERE project_id = ? AND type = ?', projectId, 'document')
        .find((node) => safeJson(node.meta_json, {}).relPath === relPath)
      if (doc) {
        edges.push({
          id: `virtual:${nodeId}:${doc.id}`,
          from: nodeId,
          to: doc.id,
          relation: 'derived_from',
          evidence: fact.source.quote || null,
          confidence: fact.confidence,
          virtual: true,
        })
      }
    }
  }
  return { nodes, edges }
}

export function knowledgeGraph(projectId, { seed = '', depth = 1, types = '' } = {}) {
  const rawTypes = String(types || '').split(',').map((item) => item.trim()).filter(Boolean)
  const typeFilter = rawTypes.filter((item) => NODE_TYPES.has(item))
  const virtualRequested = typeFilter.includes('feature') || typeFilter.includes('fact')
  const maxDepth = Math.min(Math.max(Number(depth) || 1, 1), 2)
  let nodes
  let edges
  let virtual = false
  if (!seed) {
    nodes = all('SELECT * FROM kg_nodes WHERE project_id = ? LIMIT 300', projectId)
    edges = all('SELECT * FROM kg_edges WHERE project_id = ? LIMIT 500', projectId)
  } else {
    const seedValue = String(seed)
    const seedNode = get('SELECT * FROM kg_nodes WHERE project_id = ? AND (id = ? OR name = ? OR ref_id = ?)', projectId, seedValue, seedValue, seedValue)
    if (!seedNode) {
      const virtualGraph = virtualGraphNodes(projectId)
      const virtualNode = virtualGraph.nodes.find((node) => node.id === seedValue || node.refId === seedValue)
      if (!virtualNode) return { seed, nodes: [], edges: [], empty: true }
      const ids = new Set([virtualNode.id])
      const seedNodes = [virtualNode]
      const seedEdges = virtualGraph.edges.filter((edge) => edge.from === virtualNode.id || edge.to === virtualNode.id)
      for (const edge of seedEdges) {
        const other = edge.from === virtualNode.id ? edge.to : edge.from
        if (ids.has(other)) continue
        const row = get('SELECT * FROM kg_nodes WHERE id = ?', other)
        if (row) {
          ids.add(other)
          seedNodes.push({ id: row.id, type: row.type, name: row.name, refId: row.ref_id || null, meta: safeJson(row.meta_json, {}) })
        }
      }
      return {
        seed: seedValue,
        nodes: seedNodes.map((node) => ({
          id: node.id, type: node.type, name: node.name, refId: node.refId ?? node.ref_id ?? null,
          meta: node.meta || safeJson(node.meta_json, {}),
          ...(node.virtual ? { virtual: true } : {}),
        })),
        edges: seedEdges.map((edge) => ({
          id: edge.id, from: edge.from, to: edge.to, relation: edge.relation,
          evidence: edge.evidence || '', confidence: edge.confidence, createdAt: null, virtual: true,
        })),
        virtual: true,
      }
    }
    const nodeIds = new Set([seedNode.id])
    let frontier = [seedNode.id]
    for (let step = 0; step < maxDepth; step += 1) {
      if (!frontier.length) break
      const placeholders = frontier.map(() => '?').join(',')
      const next = all(
        `SELECT from_node, to_node FROM kg_edges WHERE project_id = ? AND (from_node IN (${placeholders}) OR to_node IN (${placeholders}))`,
        projectId, ...frontier, ...frontier,
      )
      frontier = []
      for (const edge of next) {
        for (const id of [edge.from_node, edge.to_node]) {
          if (!nodeIds.has(id)) {
            nodeIds.add(id)
            frontier.push(id)
          }
        }
      }
    }
    nodes = all('SELECT * FROM kg_nodes WHERE project_id = ?', projectId).filter((node) => nodeIds.has(node.id))
    edges = all('SELECT * FROM kg_edges WHERE project_id = ?', projectId)
      .filter((edge) => nodeIds.has(edge.from_node) && nodeIds.has(edge.to_node))
  }
  if (typeFilter.length) {
    const allowed = new Set(nodes.filter((node) => typeFilter.includes(node.type)).map((node) => node.id))
    edges = edges.filter((edge) => allowed.has(edge.from_node) && allowed.has(edge.to_node))
    const kept = new Set(edges.flatMap((edge) => [edge.from_node, edge.to_node]))
    nodes = nodes.filter((node) => kept.has(node.id))
  }
  if (virtualRequested) {
    const virtualGraph = virtualGraphNodes(projectId)
    const selected = virtualGraph.nodes.filter((node) => typeFilter.includes(node.type))
    const virtualIds = new Set(selected.map((node) => node.id))
    const present = new Set([...nodes.map((node) => node.id), ...virtualIds])
    const extraPersisted = []
    const selectedEdges = virtualGraph.edges.filter((edge) => {
      if (!virtualIds.has(edge.from) && !virtualIds.has(edge.to)) return false
      for (const endpoint of [edge.from, edge.to]) {
        if (present.has(endpoint)) continue
        const row = get('SELECT * FROM kg_nodes WHERE id = ?', endpoint)
        if (!row) return false
        present.add(endpoint)
        extraPersisted.push({ id: row.id, type: row.type, name: row.name, refId: row.ref_id || null, meta: safeJson(row.meta_json, {}) })
      }
      return true
    })
    nodes = [...nodes, ...extraPersisted, ...selected]
    edges = [...edges, ...selectedEdges]
    virtual = true
  }
  return {
    seed: seed || null,
    nodes: nodes.map((node) => ({
      id: node.id, type: node.type, name: node.name, refId: node.refId ?? node.ref_id ?? null,
      meta: node.meta || safeJson(node.meta_json, {}),
      ...(node.virtual ? { virtual: true } : {}),
    })),
    edges: edges.map((edge) => ({
      id: edge.id, from: edge.from_node || edge.from, to: edge.to_node || edge.to, relation: edge.relation,
      evidence: edge.evidence || '', confidence: edge.confidence, createdAt: edge.created_at || null,
      ...(edge.virtual ? { virtual: true } : {}),
    })),
    ...(virtual ? { virtual: true } : {}),
  }
}

/* ------------------------------------------------------------------ */
/* Coverage                                                            */
/* ------------------------------------------------------------------ */

export function knowledgeCoverage(projectId) {
  const sources = all('SELECT origin, extract_status, application_id FROM knowledge_sources WHERE project_id = ?', projectId)
  const pages = all('SELECT status, page_type, application_id FROM wiki_pages WHERE project_id = ?', projectId)
  const byOrigin = {}
  const byApp = new Map()
  for (const row of sources) {
    if (!byOrigin[row.origin]) byOrigin[row.origin] = { total: 0, indexed: 0, failed: 0, unsupported: 0, pending: 0 }
    byOrigin[row.origin].total += 1
    byOrigin[row.origin][row.extract_status === 'failed' ? 'failed' : row.extract_status === 'unsupported' ? 'unsupported' : row.extract_status === 'indexed' ? 'indexed' : 'pending'] += 1
    if (row.application_id) {
      if (!byApp.has(row.application_id)) byApp.set(row.application_id, { sources: 0, pages: 0, indexedSources: 0 })
      const entry = byApp.get(row.application_id)
      entry.sources += 1
      if (row.extract_status === 'indexed') entry.indexedSources += 1
    }
  }
  for (const row of pages) {
    if (row.application_id) {
      if (!byApp.has(row.application_id)) byApp.set(row.application_id, { sources: 0, pages: 0, indexedSources: 0 })
      byApp.get(row.application_id).pages += 1
    }
  }
  const openGaps = listGaps(projectId, { status: 'open' })
  return {
    sources: {
      total: sources.length,
      byOrigin: Object.entries(byOrigin).map(([origin, stats]) => ({ origin, originLabel: originLabel(origin), ...stats })),
    },
    pages: {
      total: pages.length,
      byStatus: WIKI_PAGE_STATUSES.map((item) => ({ status: item.value, statusLabel: item.label, count: pages.filter((page) => page.status === item.value).length })),
      byType: WIKI_PAGE_TYPES.map((item) => ({ pageType: item.value, pageTypeLabel: item.label, count: pages.filter((page) => page.page_type === item.value).length })),
    },
    applications: [...byApp.entries()].map(([id, stats]) => {
      const app = get('SELECT name FROM applications WHERE id = ?', id)
      return { applicationId: id, applicationName: app ? app.name : '', ...stats }
    }),
    gaps: openGaps,
    uncoveredTopics: openGaps.map((gap) => gap.topic),
  }
}

/* ------------------------------------------------------------------ */
/* Cross-project shares (P2)                                           */
/* ------------------------------------------------------------------ */

export function shareWikiPage(projectId, pageId, { targetProjectId, scope = '' }, actor) {
  const page = get('SELECT * FROM wiki_pages WHERE id = ? AND project_id = ?', pageId, projectId)
  if (!page) fail(404, '页面不存在', 'KB_PAGE_NOT_FOUND')
  if (page.status !== 'published') fail(409, '只有已发布页面可以跨项目发布', 'KB_PAGE_NOT_PUBLISHED')
  const target = get('SELECT * FROM projects WHERE id = ?', targetProjectId)
  if (!target) fail(404, '目标项目不存在', 'KB_SHARE_TARGET_NOT_FOUND')
  if (targetProjectId === projectId) fail(400, '不能发布到本项目', 'KB_SHARE_SAME_PROJECT')
  const open = get("SELECT id FROM wiki_page_shares WHERE page_id = ? AND target_project_id = ? AND status IN ('proposed','approved')", pageId, targetProjectId)
  if (open) return { existing: true, share: shareView(get('SELECT * FROM wiki_page_shares WHERE id = ?', open.id)) }
  const id = uid('KBSH-')
  run(
    `INSERT INTO wiki_page_shares (id, source_project_id, page_id, target_project_id, version, status, scope, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id, projectId, pageId, targetProjectId, page.version, 'proposed', String(scope || '').slice(0, 200), actor && actor.id ? actor.id : null, now(),
  )
  if (actor) recordAudit({ projectId, user: actor }, 'wiki.page.share', 'page', pageId, null, { targetProjectId, version: page.version })
  logEvent({
    projectId, requirementId: null, type: 'wiki-page-share-proposed',
    message: `Wiki 页面已发起跨项目发布：${page.title}`,
    payload: { shareId: id, targetProjectId, version: page.version },
    actorId: actor && actor.id ? actor.id : null,
  })
  return { existing: false, share: shareView(get('SELECT * FROM wiki_page_shares WHERE id = ?', id)) }
}

function shareView(row) {
  if (!row) return null
  const page = get('SELECT * FROM wiki_pages WHERE id = ?', row.page_id)
  return {
    id: row.id,
    sourceProjectId: row.source_project_id,
    targetProjectId: row.target_project_id,
    pageId: row.page_id,
    pageTitle: page ? page.title : '(已删除)',
    version: row.version,
    status: row.status,
    scope: row.scope || '',
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    decidedAt: row.decided_at || null,
  }
}

export function listPageShares(projectId, { direction = '' } = {}) {
  const incoming = all('SELECT * FROM wiki_page_shares WHERE target_project_id = ? ORDER BY created_at DESC LIMIT 100', projectId)
  const outgoing = all('SELECT * FROM wiki_page_shares WHERE source_project_id = ? ORDER BY created_at DESC LIMIT 100', projectId)
  return {
    incoming: incoming.map(shareView),
    outgoing: outgoing.map(shareView),
  }
}

function invalidateSharedCitations(projectId, pageId) {
  const rows = all(
    "SELECT id, status, citations_json FROM wiki_pages WHERE project_id = ? AND status = 'published' AND citations_json LIKE ?",
    projectId, `%${pageId}%`,
  )
  const stamp = now()
  const stale = []
  for (const row of rows) {
    const citations = safeJson(row.citations_json, [])
    const refs = citations.some((citation) => String(citation && (citation.source || citation.sourceRef || '')) === `page:${pageId}`)
    if (!refs) continue
    run("UPDATE wiki_pages SET status = 'stale', updated_at = ? WHERE id = ?", stamp, row.id)
    stale.push(row.id)
  }
  return stale
}

/** Target-project admin approves/rejects; the source admin can withdraw. */
export function decidePageShare(projectId, shareId, { approve, reason = '' }, actor) {
  const share = get('SELECT * FROM wiki_page_shares WHERE id = ? AND (target_project_id = ? OR source_project_id = ?)', shareId, projectId, projectId)
  if (!share) fail(404, '分享记录不存在', 'KB_SHARE_NOT_FOUND')
  const isTarget = share.target_project_id === projectId
  const isSource = share.source_project_id === projectId
  const withdraw = approve === false && isSource
  if (share.status !== 'proposed' && !(withdraw && share.status === 'approved')) fail(409, '该分享已处理', 'KB_SHARE_DECIDED')
  let status
  if (withdraw) status = 'withdrawn'
  else if (approve === true && isTarget) status = 'approved'
  else if (approve === false && isTarget) status = 'rejected'
  else fail(403, '无权处理该分享：目标项目管理员批准/拒绝，来源项目管理员撤回', 'KB_SHARE_FORBIDDEN')
  run('UPDATE wiki_page_shares SET status = ?, decided_at = ? WHERE id = ?', status, now(), shareId)
  // Citations to the shared page live in the target project: rejection or
  // withdrawal invalidates them there, not in the source project.
  const stalePages = status === 'approved' ? [] : invalidateSharedCitations(share.target_project_id, share.page_id)
  if (actor) {
    recordAudit({ projectId, user: actor }, status === 'approved' ? 'wiki.share.approve' : status === 'rejected' ? 'wiki.share.reject' : 'wiki.share.withdraw',
      'share', shareId, null, { pageId: share.page_id, reason: reason ? String(reason).slice(0, 200) : null })
  }
  return { share: shareView(get('SELECT * FROM wiki_page_shares WHERE id = ?', shareId)), stalePages }
}

/**
 * Ontology (sub-change 2026-12-14-kb-ux-qa-ontology): a preset domain ontology
 * (entity types mapped to page types, relation types) constrains graph edges
 * and page typing. Competency questions (CQ) are inducted from QA and gaps so
 * future compiles can be guided by what users actually ask.
 */
export function inductCq(projectId, topic, sourceKind = 'manual', sourceId = null) {
  const t = String(topic || '').trim().slice(0, 200)
  if (!t) return null
  const existing = get('SELECT * FROM ontology_cqs WHERE project_id = ? AND topic = ?', projectId, t)
  if (existing) {
    run("UPDATE ontology_cqs SET status = 'open', updated_at = ? WHERE id = ?", now(), existing.id)
    return existing
  }
  const id = uid('CQ-')
  run('INSERT INTO ontology_cqs (id, project_id, topic, source_kind, source_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, projectId, t, sourceKind, sourceId, 'open', now(), now())
  return get('SELECT * FROM ontology_cqs WHERE id = ?', id)
}

export function listOntology(projectId) {
  const entities = all("SELECT * FROM ontology_types WHERE kind = 'entity' ORDER BY rowid")
    .map((row) => ({ type: row.type, label: row.label, pageType: row.page_type, preset: row.preset ? 1 : 0 }))
  const relations = all("SELECT * FROM ontology_types WHERE kind = 'relation' ORDER BY rowid")
    .map((row) => ({ type: row.type, label: row.label, preset: row.preset ? 1 : 0 }))
  const cqs = all('SELECT * FROM ontology_cqs WHERE project_id = ? ORDER BY updated_at DESC LIMIT 50', projectId)
    .map((row) => ({ id: row.id, topic: row.topic, sourceKind: row.source_kind, sourceId: row.source_id, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at }))
  return { entities, relations, cqs }
}

