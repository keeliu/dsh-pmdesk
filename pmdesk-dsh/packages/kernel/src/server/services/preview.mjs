/**
 * One preview entry point for every artifact kind.
 *
 * The DSH right sidebar reads `dsh-resource://file/session/<sid>/<path>`, i.e.
 * a file inside the Session workspace. So a preview request copies/renders the
 * artifact into `<workspace>/previews/` and answers with that relative path;
 * the client hands the address to the sidebar bridge and only falls back to a
 * download when no sidebar is present.
 */
import fs from 'node:fs'
import path from 'node:path'
import { get } from '../db.mjs'
import { projectWorkspace } from './outputs.mjs'
import { sessionIdOf } from '../repo.mjs'
import { renderPrototypePage } from './prototype-html.mjs'
import { exportIterationSpec } from './spec-export.mjs'
import { writeAnnotatedCopy } from './page-annotation.mjs'

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  return error
}

function safeName(value, fallback) {
  const cleaned = String(value == null ? '' : value)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return cleaned || fallback
}

/** Copy or render one artifact into `<workspace>/previews/`. */
function writePreview(projectId, relPath, content) {
  const root = projectWorkspace(projectId)
  const abs = path.join(root, relPath.split('/').join(path.sep))
  const relative = path.relative(root, abs)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw fail(400, '预览路径越界', 'PREVIEW_PATH_UNSAFE')
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, Buffer.isBuffer(content) ? undefined : 'utf8')
  const ext = path.extname(abs).toLowerCase()
  return { absPath: abs, relPath, mime: MIME_BY_EXT[ext] || 'application/octet-stream' }
}

function previewOfOutput(requirement, body) {
  const row = get('SELECT * FROM output_files WHERE id = ? AND requirement_id = ?', String(body.id || ''), requirement.id)
  if (!row) throw fail(404, '产物文件不存在', 'OUTPUT_MISSING')
  let content
  try {
    content = fs.readFileSync(row.abs_path)
  } catch {
    throw fail(404, '产物文件在磁盘上已缺失', 'OUTPUT_FILE_MISSING')
  }
  return {
    ...writePreview(requirement.project_id, 'previews/' + safeName(row.rel_path.replace(/[\\/]+/g, '-'), 'output'), content),
    title: row.label || path.basename(row.rel_path),
  }
}

function previewOfFlowchart(requirement, body) {
  const row = get('SELECT * FROM flowcharts WHERE id = ? AND requirement_id = ?', String(body.id || ''), requirement.id)
  if (!row || !row.html) throw fail(404, '流程图不存在或未渲染', 'FLOWCHART_MISSING')
  return {
    ...writePreview(requirement.project_id, 'previews/flowchart-' + safeName(row.id, 'flowchart') + '.html', row.html),
    title: '流程图 · ' + (row.renderer || 'html'),
  }
}

function previewOfPrototype(requirement, body) {
  const row = get('SELECT * FROM prototypes WHERE id = ? AND requirement_id = ?', String(body.id || ''), requirement.id)
  if (!row) throw fail(404, '原型不存在', 'PROTOTYPE_MISSING')
  let pages = []
  try {
    pages = row.pages_json ? JSON.parse(row.pages_json) : []
  } catch {
    pages = []
  }
  const index = Math.max(Number(body.page) || 0, 0)
  const page = pages[index]
  if (!page) throw fail(404, '原型页面不存在', 'PROTOTYPE_PAGE_MISSING')
  const rendered = renderPrototypePage({ pages }, index)
  if (!rendered || rendered.status !== 200 || !rendered.body) throw fail(500, '原型页面渲染失败', 'PROTOTYPE_RENDER_FAILED')
  return {
    ...writePreview(requirement.project_id, 'previews/prototype-' + safeName(row.id, 'prototype') + '-' + index + '.html', rendered.body),
    title: page.name || '原型页面 ' + (index + 1),
  }
}

function previewOfSpec(requirement, body) {
  const row = get('SELECT * FROM specs WHERE id = ? AND requirement_id = ?', String(body.id || ''), requirement.id)
  if (!row || !row.html) throw fail(404, '说明书不存在', 'SPEC_MISSING')
  return {
    ...writePreview(requirement.project_id, 'previews/spec-' + safeName(row.id, 'spec') + '.html', row.html),
    title: '需求分析说明书 v' + row.version,
  }
}

async function previewOfIterationSpec(requirement, body) {
  const specId = String(body.id || '')
  const spec = get('SELECT * FROM iteration_specs WHERE id = ?', specId)
  if (!spec) throw fail(404, '迭代说明书不存在', 'ITERATION_SPEC_NOT_FOUND')
  const format = String(body.format || 'html').toLowerCase()
  let exported
  try {
    exported = await exportIterationSpec(specId, format)
  } catch (error) {
    throw fail(error.statusCode || 500, error.message, error.code || 'PREVIEW_FORMAT_UNAVAILABLE')
  }
  const ext = '.' + (exported.format || format)
  return {
    ...writePreview(requirement.project_id, 'previews/iteration-spec-' + safeName(specId, 'iteration-spec') + '-' + format + ext, exported.body),
    title: exported.fileName || '迭代说明书',
  }
}

const HANDLERS = {
  output: previewOfOutput,
  flowchart: previewOfFlowchart,
  prototype: previewOfPrototype,
  spec: previewOfSpec,
  'iteration-spec': previewOfIterationSpec,
}

export async function materializePreview(requirement, body = {}) {
  const kind = String(body.kind || '').trim()
  const handler = HANDLERS[kind]
  if (!handler) {
    throw fail(400, '不支持的预览类型：' + (kind || '（空）'), 'PREVIEW_KIND_UNSUPPORTED', { kinds: Object.keys(HANDLERS) })
  }
  if (!body.id) throw fail(400, '预览需要 id', 'PREVIEW_ID_REQUIRED')
  const written = await handler(requirement, body)
  if (!body.annotated || !/^text\/html/i.test(written.mime || '')) {
    return {
      sessionId: sessionIdOf(requirement.id),
      relPath: written.relPath,
      absPath: written.absPath,
      mime: written.mime,
      title: written.title,
    }
  }
  const content = fs.readFileSync(written.absPath, 'utf8')
  const root = projectWorkspace(requirement.project_id)
  const annAbs = path.join(root, written.relPath.replace(/\.html?$/i, '.annotated.html').split('/').join(path.sep))
  const result = writeAnnotatedCopy(annAbs, content, path.basename(written.relPath).replace(/\.html?$/i, ''))
  return {
    sessionId: sessionIdOf(requirement.id),
    relPath: path.relative(root, result.absPath).split(path.sep).join('/'),
    absPath: result.absPath,
    mime: written.mime,
    title: written.title,
    annotated: true,
    warnings: result.warnings,
  }
}

/** Serve a materialized preview file back for the download fallback. */
export function readPreviewFile(requirement, relPath) {
  const wanted = String(relPath || '')
  if (!wanted.startsWith('previews/')) throw fail(400, '只允许读取预览目录', 'PREVIEW_PATH_UNSAFE')
  const root = projectWorkspace(requirement.project_id)
  const abs = path.join(root, wanted.split('/').join(path.sep))
  const relative = path.relative(root, abs)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw fail(400, '预览路径越界', 'PREVIEW_PATH_UNSAFE')
  try {
    return { body: fs.readFileSync(abs), mime: MIME_BY_EXT[path.extname(abs).toLowerCase()] || 'application/octet-stream' }
  } catch {
    throw fail(404, '预览文件不存在，请重新生成', 'PREVIEW_FILE_MISSING')
  }
}
