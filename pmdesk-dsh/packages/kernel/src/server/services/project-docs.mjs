/**
 * Product baseline and design spec documents.
 *
 * Both live as plain files inside the project workspace, so a session can write
 * them with its file tools while the settings page lists and previews them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { get } from '../db.mjs'

export const DOC_SECTIONS = {
  baseline: '产品基线',
  design: '设计规范',
}

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json', '.csv'])

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

export function workspaceOf(projectId) {
  const row = get('SELECT workspace_path FROM projects WHERE id = ?', projectId)
  if (!row) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  return row.workspace_path
}

function walk(dir, base, out, depth = 0) {
  if (depth > 3 || !fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(absolute, base, out, depth + 1)
      continue
    }
    let stat = null
    try {
      stat = fs.statSync(absolute)
    } catch {
      continue
    }
    const relPath = path.relative(base, absolute).split(path.sep).join('/')
    out.push({
      name: entry.name,
      relPath,
      ext: path.extname(entry.name).toLowerCase(),
      bytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
      previewable: TEXT_EXT.has(path.extname(entry.name).toLowerCase()),
    })
  }
}

export function listProjectDocs(projectId) {
  const workspace = workspaceOf(projectId)
  const result = {}
  for (const [key, folder] of Object.entries(DOC_SECTIONS)) {
    const base = path.join(workspace, folder)
    const items = []
    walk(base, workspace, items)
    items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    result[key] = { folder, path: base, exists: fs.existsSync(base), items }
  }
  return { workspace, sections: result }
}

export function readProjectDoc(projectId, relPath) {
  if (!relPath || typeof relPath !== 'string') fail(400, '缺少文件路径', 'DOC_PATH_REQUIRED')
  const workspace = workspaceOf(projectId)
  const absolute = path.resolve(workspace, relPath)
  const relative = path.relative(workspace, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) fail(400, '文件路径超出项目工作区', 'DOC_PATH_UNSAFE')
  const allowed = Object.values(DOC_SECTIONS).some((folder) => relative === folder || relative.startsWith(folder + path.sep))
  if (!allowed) fail(400, '只允许读取产品基线或设计规范目录下的文件', 'DOC_PATH_NOT_ALLOWED')
  if (!fs.existsSync(absolute)) fail(404, '文件不存在', 'DOC_MISSING')
  const ext = path.extname(absolute).toLowerCase()
  if (!TEXT_EXT.has(ext)) {
    return { relPath: relative.split(path.sep).join('/'), ext, previewable: false, content: '' }
  }
  const content = fs.readFileSync(absolute, 'utf8')
  return { relPath: relative.split(path.sep).join('/'), ext, previewable: true, content: content.slice(0, 400000) }
}
