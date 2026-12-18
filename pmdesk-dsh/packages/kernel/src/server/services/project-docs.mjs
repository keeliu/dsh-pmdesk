/**
 * Product baseline and design spec documents, at two levels: an application's
 * own folder first, then the project-level folder. Files stay plain files in
 * the workspace so a session can write them with its file tools.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { all, get, now, run, uid, logEvent } from '../db.mjs'
import { APPLICATIONS_DIR } from './applications.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import { registerKnowledgeSource } from './knowledge-base.mjs'
import { docDigest, fileHash } from './doc-digest.mjs'

export const DOC_SECTIONS = {
  baseline: '产品基线',
  design: '设计规范',
}

/** Uploaded reference documents: display-only, never fed to requirement analysis. */
export const UPLOAD_SECTIONS = {
  functions: '功能清单',
  manual: '操作手册',
  spec: '需求规格说明书',
  materials: '需求原始材料',
}

const ALL_DOC_SECTIONS = { ...DOC_SECTIONS, ...UPLOAD_SECTIONS }

const PREFERRED_FILES = {
  baseline: ['产品基线.md'],
  design: ['设计规范.md'],
}

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json', '.csv'])

/** Raster images only: a top-level SVG can run scripts, so it is never accepted. */
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp'])

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

export function workspaceOf(projectId) {
  const row = get('SELECT id FROM projects WHERE id = ?', projectId)
  if (!row) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  return projectWorkspaceRoot(projectId)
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
    const ext = path.extname(entry.name).toLowerCase()
    out.push({
      name: entry.name,
      relPath,
      ext,
      bytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
      previewable: TEXT_EXT.has(ext) || IMAGE_EXT.has(ext),
      readable: TEXT_EXT.has(ext),
    })
  }
}

function sectionItems(workspace, base) {
  const items = []
  walk(base, workspace, items)
  items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  return items.filter((item) => !item.relPath.includes('/assets/'))
}

/** Directories for one scope: an application, or the project-level global scope. */
export function docDirs(projectId, applicationId) {
  const workspace = workspaceOf(projectId)
  if (!applicationId) {
    return {
      workspace,
      scope: 'global',
      application: null,
      base: workspace,
      dirs: {
        baseline: path.join(workspace, DOC_SECTIONS.baseline),
        design: path.join(workspace, DOC_SECTIONS.design),
        functions: path.join(workspace, UPLOAD_SECTIONS.functions),
        manual: path.join(workspace, UPLOAD_SECTIONS.manual),
        spec: path.join(workspace, UPLOAD_SECTIONS.spec),
        materials: path.join(workspace, UPLOAD_SECTIONS.materials),
      },
    }
  }
  const app = get('SELECT * FROM applications WHERE id = ? AND project_id = ?', applicationId, projectId)
  if (!app) fail(404, '应用不存在', 'APPLICATION_NOT_FOUND')
  const base = path.join(workspace, APPLICATIONS_DIR, app.code)
  return {
    workspace,
    scope: 'application',
    application: { id: app.id, code: app.code, name: app.name },
    base,
    dirs: {
      baseline: path.join(base, DOC_SECTIONS.baseline),
      design: path.join(base, DOC_SECTIONS.design),
      functions: path.join(base, UPLOAD_SECTIONS.functions),
      manual: path.join(base, UPLOAD_SECTIONS.manual),
      spec: path.join(base, UPLOAD_SECTIONS.spec),
      materials: path.join(base, UPLOAD_SECTIONS.materials),
    },
  }
}

export function listProjectDocs(projectId, { applicationId } = {}) {
  const resolved = docDirs(projectId, applicationId)
  const sections = {}
  for (const [key, folder] of Object.entries(ALL_DOC_SECTIONS)) {
    const base = resolved.dirs[key]
    sections[key] = {
      folder,
      path: base,
      exists: fs.existsSync(base),
      items: sectionItems(resolved.workspace, base),
    }
  }
  return {
    workspace: resolved.workspace,
    scope: resolved.scope,
    application: resolved.application,
    sections,
  }
}

function resolveDocPath(projectId, relPath, { applicationId } = {}) {
  if (!relPath || typeof relPath !== 'string') fail(400, '缺少文件路径', 'DOC_PATH_REQUIRED')
  let resolved = docDirs(projectId, applicationId)
  const absolute = path.resolve(resolved.workspace, relPath)
  const relative = path.relative(resolved.workspace, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) fail(400, '文件路径超出项目工作区', 'DOC_PATH_UNSAFE')
  const normalized = relative.split(path.sep).join('/')
  if (!applicationId && normalized.startsWith(`${APPLICATIONS_DIR}/`)) {
    const code = normalized.split('/')[1]
    if (code) {
      const app = get('SELECT id FROM applications WHERE code = ? AND project_id = ?', code, projectId)
      if (app) resolved = docDirs(projectId, app.id)
    }
  }
  const allowed = Object.values(resolved.dirs).map((dir) => path.relative(resolved.workspace, dir).split(path.sep).join('/'))
  const inside = allowed.some((dir) => normalized === dir || normalized.startsWith(dir + '/'))
  if (!inside) fail(400, '只允许读取当前范围的产品基线或设计规范目录下的文件', 'DOC_PATH_NOT_ALLOWED')
  if (!fs.existsSync(absolute)) fail(404, '文件不存在', 'DOC_MISSING')
  return { absolute, normalized, ext: path.extname(absolute).toLowerCase() }
}

export function readProjectDoc(projectId, relPath, options = {}) {
  const { absolute, normalized, ext } = resolveDocPath(projectId, relPath, options)
  if (!TEXT_EXT.has(ext)) {
    return { relPath: normalized, ext, previewable: false, content: '' }
  }
  const content = fs.readFileSync(absolute, 'utf8')
  return { relPath: normalized, ext, previewable: true, content: content.slice(0, 400000) }
}

const FILE_MIME = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

/** Raw file for the sidebar/download path: Word and PDF cannot be read as text. */
export function readProjectDocFile(projectId, relPath, options = {}) {
  const { absolute, normalized, ext } = resolveDocPath(projectId, relPath, options)
  return {
    relPath: normalized,
    name: path.basename(absolute),
    mime: FILE_MIME[ext] || 'application/octet-stream',
    body: fs.readFileSync(absolute),
  }
}

function pickDoc(workspace, base, kind) {
  for (const name of PREFERRED_FILES[kind] || []) {
    const candidate = path.join(base, name)
    if (fs.existsSync(candidate)) {
      const stat = fs.statSync(candidate)
      return {
        relPath: path.relative(workspace, candidate).split(path.sep).join('/'),
        title: name.replace(/\.[^.]+$/, ''),
        updatedAt: stat.mtime.toISOString(),
      }
    }
  }
  const items = sectionItems(workspace, base).filter((item) => item.readable)
  return items[0] ? { relPath: items[0].relPath, title: items[0].name, updatedAt: items[0].updatedAt } : null
}

function readContent(workspace, relPath, max = 200000) {
  const absolute = path.join(workspace, relPath)
  if (!fs.existsSync(absolute)) return null
  return fs.readFileSync(absolute, 'utf8').slice(0, max)
}

function appDoc(projectId, app, kind) {
  const workspace = workspaceOf(projectId)
  if (kind === 'baseline') {
    const versions = all('SELECT * FROM application_baselines WHERE application_id = ?', app.id)
    // Once an application has versioned baselines, only a confirmed version is
    // referenceable; a draft must not leak in through its raw file.
    if (versions.length) {
      const row = versions
        .filter((item) => item.status === 'confirmed')
        .sort((a, b) => b.version - a.version)[0]
      if (!row) return null
      const content = readContent(workspace, row.content_path)
      if (content === null) return null
      return {
        scope: 'application', kind, applicationId: app.id, applicationName: app.name, applicationCode: app.code,
        relPath: row.content_path, version: row.version, title: `产品基线 V${row.version}`, content,
        hash: fileHash(projectId, row.content_path), status: 'active', freshness: 'fresh',
        updatedAt: row.confirmed_at, headings: docDigest(projectId, row.content_path).headings, error: null,
      }
    }
  }
  const base = path.join(workspace, APPLICATIONS_DIR, app.code, DOC_SECTIONS[kind])
  const found = pickDoc(workspace, base, kind)
  if (!found) return null
  const content = readContent(workspace, found.relPath)
  if (content === null) return null
  return {
    scope: 'application', kind, applicationId: app.id, applicationName: app.name, applicationCode: app.code,
    relPath: found.relPath, version: null, title: found.title, updatedAt: found.updatedAt, content,
    hash: fileHash(projectId, found.relPath), status: 'active', freshness: 'fresh',
    headings: docDigest(projectId, found.relPath).headings, error: null,
  }
}

function globalDoc(projectId, kind) {
  const workspace = workspaceOf(projectId)
  const base = path.join(workspace, DOC_SECTIONS[kind])
  const found = pickDoc(workspace, base, kind)
  if (!found) return null
  const content = readContent(workspace, found.relPath)
  if (content === null) return null
  return {
    scope: 'global', kind, applicationId: null, applicationName: '', applicationCode: '',
    relPath: found.relPath, version: null, title: found.title, updatedAt: found.updatedAt, content,
    hash: fileHash(projectId, found.relPath), status: 'active', freshness: 'fresh',
    headings: docDigest(projectId, found.relPath).headings, error: null,
  }
}

/**
 * Application-specific document → project-level document → missing. The caller
 * sees which level answered, so analysis can record the hit instead of guessing.
 * Every hit carries hash/status/freshness/updatedAt/headings; an unreadable
 * entry keeps the record with `status:'missing'`, `hash:null` and an error.
 */
export function resolveProjectDoc(projectId, applicationId, kind) {
  if (!DOC_SECTIONS[kind]) fail(400, `未知文档类型：${kind}`, 'DOC_KIND_INVALID', { kinds: Object.keys(DOC_SECTIONS) })
  const project = get('SELECT workspace_path FROM projects WHERE id = ?', projectId)
  if (!project) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
  const missing = (error) => ({
    scope: 'missing', kind, applicationId: applicationId || null, applicationName: '', applicationCode: '',
    relPath: null, version: null, title: '', content: null,
    hash: null, status: 'missing', freshness: 'missing', updatedAt: null, headings: [], error,
  })
  if (!project.workspace_path) {
    return missing('workspace-missing')
  }
  if (applicationId) {
    const app = get('SELECT * FROM applications WHERE id = ? AND project_id = ?', applicationId, projectId)
    if (app) {
      const hit = appDoc(projectId, app, kind)
      if (hit) return hit
    }
  }
  const fallback = globalDoc(projectId, kind)
  if (fallback) return fallback
  return missing('missing')
}

/**
 * A prototype may cite only files inside the design-spec folder: the app's own
 * folder or the project-level fallback the resolution already uses.
 */
export function resolveDesignSpecSource(projectId, applicationId, relPath) {
  if (!relPath || typeof relPath !== 'string') fail(400, '缺少设计规范来源路径', 'PROTOTYPE_DESIGN_SPEC_PATH')
  const resolved = docDirs(projectId, applicationId)
  const base = resolved.workspace
  const absolute = path.resolve(base, relPath)
  const relative = path.relative(base, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    fail(400, '设计规范来源超出项目工作区', 'PROTOTYPE_DESIGN_SPEC_PATH')
  }
  const normalized = relative.split(path.sep).join('/')
  const dirs = [resolved.dirs.design, path.join(base, DOC_SECTIONS.design)]
  const inside = dirs.some((dir) => {
    const folder = path.relative(base, dir).split(path.sep).join('/')
    return normalized === folder || normalized.startsWith(folder + '/')
  })
  if (!inside) fail(400, '设计规范来源必须位于设计规范目录', 'PROTOTYPE_DESIGN_SPEC_PATH')
  if (!fs.existsSync(absolute)) fail(404, '设计规范文件不存在', 'PROTOTYPE_DESIGN_SPEC_PATH')
  return normalized
}

/** Files registered under 应用管理, across every application and the global scope. */
export function listUploadedDocs(projectId) {
  const workspace = workspaceOf(projectId)
  const apps = all('SELECT id, code, name FROM applications WHERE project_id = ? ORDER BY created_at ASC', projectId)
  const scopes = apps
    .map((app) => ({ app, base: path.join(workspace, APPLICATIONS_DIR, app.code) }))
    .concat([{ app: null, base: workspace }])
  // memory-generated docs (项目画像/产品基线/设计规范) stay out of the
  // knowledge base; every version keeps a row in project_memory_docs
  const memoryPaths = new Set(
    all('SELECT rel_path FROM project_memory_docs WHERE project_id = ?', projectId).map((row) => row.rel_path),
  )
  const out = []
  for (const { app, base } of scopes) {
    for (const [section, folder] of Object.entries(ALL_DOC_SECTIONS)) {
      const items = []
      walk(path.join(base, folder), workspace, items)
      for (const item of items.filter((entry) => !entry.relPath.includes('/assets/') && !memoryPaths.has(entry.relPath))) {
        out.push({
          ...item,
          section,
          sectionLabel: folder,
          applicationId: app ? app.id : null,
          applicationName: app ? app.name : '',
        })
      }
    }
  }
  return out
}

const UPLOAD_EXT = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json', '.csv', '.doc', '.pdf', '.docx', '.xlsx',
  '.ppt', '.pptx', '.png', '.jpg', '.jpeg', '.gif', '.webp'])
export const DOC_UPLOAD_LIMIT = 50 * 1024 * 1024

function safeDocName(value) {
  const raw = String(value || '').split(/[\\/]/).pop() || ''
  const cleaned = raw.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim()
  return cleaned.slice(0, 120) || ''
}

/** Store an uploaded file in one section; an older file with the same name is kept under .history. */
export function saveProjectDoc(projectId, { section, applicationId, name, contentBase64, productIds = [], registerKnowledge = true } = {}) {
  if (!ALL_DOC_SECTIONS[section]) fail(400, `未知文档区：${section}`, 'DOC_SECTION_INVALID', { sections: Object.keys(ALL_DOC_SECTIONS) })
  const resolved = docDirs(projectId, applicationId)
  const fileName = safeDocName(name)
  if (!fileName) fail(400, '文件名为空', 'DOC_NAME_REQUIRED')
  const ext = path.extname(fileName).toLowerCase()
  if (!UPLOAD_EXT.has(ext)) fail(400, `不支持的文件类型：${ext || '(无扩展名)'}`, 'DOC_TYPE_UNSUPPORTED', { extensions: [...UPLOAD_EXT] })
  let body
  try {
    body = Buffer.from(String(contentBase64 || ''), 'base64')
  } catch {
    fail(400, '文件内容不是合法的 Base64', 'DOC_CONTENT_INVALID')
  }
  if (!body.length) fail(400, '文件内容为空', 'DOC_CONTENT_EMPTY')
  if (body.length > DOC_UPLOAD_LIMIT) fail(400, '文件超过 50 MB 上限', 'DOC_TOO_LARGE', { limit: DOC_UPLOAD_LIMIT, bytes: body.length })
  const dir = resolved.dirs[section]
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, fileName)
  let backup = null
  if (fs.existsSync(target)) {
    const history = path.join(dir, '.history')
    fs.mkdirSync(history, { recursive: true })
    backup = path.join(history, `${new Date().toISOString().replace(/[:.]/g, '-')}-${fileName}`)
    fs.copyFileSync(target, backup)
  }
  fs.writeFileSync(target, body)
  const relPath = path.relative(resolved.workspace, target).split(path.sep).join('/')
  const linked = associateDocProducts(projectId, relPath, resolved.application ? [resolved.application.id] : productIds)
  if (registerKnowledge) {
    try {
      registerKnowledgeSource(projectId, {
        origin: 'upload',
        section,
        applicationId: resolved.application ? resolved.application.id : null,
        relPath,
        title: fileName,
        ext,
        bytes: body.length,
        contentHash: crypto.createHash('sha256').update(body).digest('hex'),
      })
    } catch (error) {
      logEvent({ projectId, requirementId: null, type: 'knowledge-register-failed', message: `源文档登记失败：${error.message}` })
    }
  }
  return {
    relPath,
    name: fileName,
    section,
    applicationId: resolved.application ? resolved.application.id : null,
    applicationName: resolved.application ? resolved.application.name : '',
    bytes: body.length,
    productIds: linked,
    backup: backup ? path.relative(resolved.workspace, backup).split(path.sep).join('/') : null,
  }
}

/**
 * Append a design-spec source link to the scope's 设计规范/assets/links.md.
 * assets is excluded from every listing, so the link list never masquerades
 * as the spec itself; sessions read it with their file tools.
 */
export function registerDocLink(projectId, { applicationId, url, title, productIds = [] } = {}) {
  const resolved = docDirs(projectId, applicationId)
  const raw = String(url || '').trim()
  if (!raw || !/^https?:\/\//i.test(raw)) fail(400, '链接必须是 http(s) 地址', 'DOC_LINK_INVALID')
  const dir = path.join(resolved.dirs.design, 'assets')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'links.md')
  const label = String(title || '').trim().slice(0, 120) || raw
  fs.appendFileSync(file, `- ${label}：${raw}（登记于 ${new Date().toISOString().slice(0, 10)}）\n`)
  const relPath = path.relative(resolved.workspace, file).split(path.sep).join('/')
  const linked = associateDocProducts(projectId, relPath, resolved.application ? [resolved.application.id] : productIds)
  try {
    registerKnowledgeSource(projectId, {
      origin: 'link',
      section: 'design',
      applicationId: resolved.application ? resolved.application.id : null,
      relPath,
      title: '登记链接',
      ext: '.md',
      contentHash: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    })
  } catch (error) {
    logEvent({ projectId, requirementId: null, type: 'knowledge-register-failed', message: `链接登记失败：${error.message}` })
  }
  return {
    relPath,
    applicationId: resolved.application ? resolved.application.id : null,
    url: raw,
    title: label,
    productIds: linked,
  }
}

// --- doc-product association -------------------------------------------------

function validProductIds(projectId, productIds) {
  if (!Array.isArray(productIds) || productIds.length === 0) return []
  const seen = new Set()
  const valid = []
  for (const raw of productIds) {
    const id = String(raw).trim()
    if (!id || seen.has(id)) continue
    const row = get('SELECT id FROM applications WHERE project_id = ? AND id = ?', projectId, id)
    if (!row) continue
    seen.add(id)
    valid.push(id)
  }
  return valid
}

/** Add association rows for a doc path; invalid or duplicate product ids are ignored. */
export function associateDocProducts(projectId, relPath, productIds) {
  const ids = validProductIds(projectId, productIds)
  if (!relPath) return []
  for (const applicationId of ids) {
    run(
      'INSERT OR IGNORE INTO doc_products (id, project_id, rel_path, application_id, created_at) VALUES (?,?,?,?,?)',
      uid('DP-'), projectId, relPath, applicationId, now(),
    )
  }
  return ids
}

export function listDocProducts(projectId, relPath) {
  if (!relPath) fail(400, '缺少文档路径', 'DOC_PRODUCTS_PATH_REQUIRED')
  const rows = all(
    `SELECT dp.application_id, a.name FROM doc_products dp
       JOIN applications a ON a.id = dp.application_id
      WHERE dp.project_id = ? AND dp.rel_path = ?
      ORDER BY dp.created_at ASC`,
    projectId, relPath,
  )
  return { relPath, products: rows.map((row) => ({ id: row.application_id, name: row.name })) }
}

export function replaceDocProducts(projectId, { relPath = '', productIds = [] } = {}) {
  if (!relPath) fail(400, '缺少文档路径', 'DOC_PRODUCTS_PATH_REQUIRED')
  const ids = validProductIds(projectId, productIds)
  run('DELETE FROM doc_products WHERE project_id = ? AND rel_path = ?', projectId, relPath)
  for (const applicationId of ids) {
    run(
      'INSERT OR IGNORE INTO doc_products (id, project_id, rel_path, application_id, created_at) VALUES (?,?,?,?,?)',
      uid('DP-'), projectId, relPath, applicationId, now(),
    )
  }
  return listDocProducts(projectId, relPath)
}

/** Matched application rows for a requirement's involved apps (by id, code or name). */
export function applicationsOfRequirement(projectId, involvedApps = []) {
  const rows = []
  const seen = new Set()
  for (const entry of involvedApps) {
    if (!entry) continue
    const name = typeof entry === 'string' ? entry : entry.name
    const code = typeof entry === 'string' ? entry : entry.code
    const id = typeof entry === 'string' ? entry : entry.id
    const row = all(
      'SELECT * FROM applications WHERE project_id = ? AND (id = ? OR code = ? OR name = ?) ORDER BY (id = ?) DESC LIMIT 1',
      projectId, id || '', code || '', name || '', id || '',
    )[0]
    if (row && !seen.has(row.id)) {
      seen.add(row.id)
      rows.push(row)
    }
  }
  return rows
}

/** Doc resolution for a requirement: every matched app, then the global fallback. */
export function resolveRequirementDocs(projectId, involvedApps = []) {
  const apps = applicationsOfRequirement(projectId, involvedApps)
  const targets = apps.length ? apps : [null]
  const docs = []
  const gaps = []
  for (const app of targets) {
    for (const kind of Object.keys(DOC_SECTIONS)) {
      const hit = resolveProjectDoc(projectId, app ? app.id : null, kind)
      const record = {
        kind,
        scope: hit.scope,
        applicationId: hit.applicationId,
        applicationName: hit.applicationName,
        relPath: hit.relPath,
        version: hit.version,
        title: hit.title,
        hash: hit.hash,
        status: hit.status,
        freshness: hit.freshness,
        updatedAt: hit.updatedAt,
        headings: hit.headings,
        error: hit.error,
      }
      docs.push(record)
      if (hit.scope === 'missing') {
        gaps.push(`${app ? `${app.name} ` : ''}缺少${DOC_SECTIONS[kind]}`)
      }
    }
  }
  return { docs, gaps, matchedApplications: apps.map((app) => ({ id: app.id, code: app.code, name: app.name })) }
}
