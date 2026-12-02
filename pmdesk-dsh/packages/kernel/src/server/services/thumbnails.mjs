/**
 * Card thumbnails for flowcharts and prototype pages.
 *
 * Rendering uses the local Edge/Chrome in headless mode — no extra dependency.
 * The cache key includes the HTML hash, so a regenerated artifact gets a new
 * file and stale images can never be served, while renders stay serial because
 * each one launches a browser process.
 */
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { get, parseJson } from '../db.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import { renderPrototypePage } from './prototype-html.mjs'

const RENDER_TIMEOUT_MS = 15000
const BUSY_LIMIT_MS = 20000
const WINDOW = { width: 1280, height: 900 }

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  return error
}

function browserCandidates() {
  const list = []
  if (process.env.PMDESK_BROWSER_PATH) list.push(process.env.PMDESK_BROWSER_PATH)
  const pf86 = process.env['ProgramFiles(x86)']
  const pf = process.env.ProgramFiles
  const local = process.env.LOCALAPPDATA
  if (pf86) list.push(path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  if (pf) {
    list.push(path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    list.push(path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  if (local) list.push(path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  return [...new Set(list)]
}

export function resolveBrowser() {
  for (const candidate of browserCandidates()) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate
    } catch {
      /* an unreadable candidate is skipped */
    }
  }
  return null
}

function hashOf(text) {
  return crypto.createHash('sha1').update(text).digest('hex')
}

function contentTypeOf(requirement, kind, artifactId, page) {
  if (kind === 'flowchart') {
    const row = get('SELECT * FROM flowcharts WHERE id = ? AND requirement_id = ?', artifactId, requirement.id)
    if (!row) throw fail(404, '流程图不存在', 'THUMBNAIL_ARTIFACT_MISSING')
    return { html: row.html, source: row }
  }
  if (kind === 'prototype') {
    const row = get('SELECT * FROM prototypes WHERE id = ? AND requirement_id = ?', artifactId, requirement.id)
    if (!row) throw fail(404, '原型不存在', 'THUMBNAIL_ARTIFACT_MISSING')
    const rendered = renderPrototypePage({
      pages: parseJson(row.pages_json, []),
      designSpec: parseJson(row.design_spec_json, null),
    }, page)
    if (rendered.status !== 200) throw fail(rendered.status, String(rendered.body), rendered.code || 'THUMBNAIL_RENDER_FAILED')
    return { html: rendered.body, source: row }
  }
  throw fail(400, `不支持的缩略图类型：${kind}`, 'THUMBNAIL_KIND_INVALID')
}

let tail = Promise.resolve()

function serial(task) {
  const started = Date.now()
  const run = tail.then(() => {
    if (Date.now() - started > BUSY_LIMIT_MS) {
      throw fail(503, '缩略图生成排队超时，请稍后重试', 'THUMBNAIL_BUSY')
    }
    return task()
  }, () => {
    if (Date.now() - started > BUSY_LIMIT_MS) {
      throw fail(503, '缩略图生成排队超时，请稍后重试', 'THUMBNAIL_BUSY')
    }
    return task()
  })
  tail = run.catch(() => {})
  return run
}

function renderWithBrowser(browser, htmlPath, pngPath) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-thumb-'))
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--force-device-scale-factor=1',
    `--window-size=${WINDOW.width},${WINDOW.height}`,
    `--user-data-dir=${profile}`,
    `--screenshot=${pngPath}`,
    pathToFileURL(htmlPath).href,
  ]
  return new Promise((resolve, reject) => {
    execFile(browser, args, { timeout: RENDER_TIMEOUT_MS, windowsHide: true }, (error) => {
      try { fs.rmSync(profile, { recursive: true, force: true }) } catch { /* temp profile */ }
      if (error) {
        reject(fail(503, `缩略图渲染失败：${error.message}`, 'THUMBNAIL_RENDER_FAILED'))
        return
      }
      resolve()
    })
  })
}

/**
 * Return the PNG for one artifact (page). 404/400 for bad input, 503 when the
 * host has no headless browser or the render queue is saturated.
 */
export async function artifactThumbnail(requirement, { kind, artifactId, page = 0 } = {}) {
  if (!requirement) throw fail(404, '需求不存在', 'REQUIREMENT_NOT_FOUND')
  if (!artifactId) throw fail(400, '缺少 artifactId', 'THUMBNAIL_ARTIFACT_REQUIRED')
  const { html } = contentTypeOf(requirement, kind, artifactId, Number(page) || 0)
  if (!html || !String(html).trim()) throw fail(404, '产物内容为空', 'THUMBNAIL_EMPTY')
  const hash = hashOf(String(html))
  const dir = path.join(projectWorkspaceRoot(requirement.project_id), 'previews', 'thumbs')
  fs.mkdirSync(dir, { recursive: true })
  const suffix = kind === 'prototype' ? `-${Number(page) || 0}` : ''
  const png = path.join(dir, `${kind}-${artifactId}${suffix}-${hash.slice(0, 12)}.png`)
  if (fs.existsSync(png)) return { buffer: fs.readFileSync(png), hash }

  const browser = resolveBrowser()
  if (!browser) {
    throw fail(503, '本机未找到 Edge 或 Chrome，无法生成预览图', 'THUMBNAIL_RENDERER_MISSING')
  }
  const htmlPath = path.join(dir, `${kind}-${artifactId}${suffix}-${hash.slice(0, 12)}.html`)
  fs.writeFileSync(htmlPath, String(html), 'utf8')
  try {
    await serial(() => renderWithBrowser(browser, htmlPath, png))
  } finally {
    try { fs.rmSync(htmlPath, { force: true }) } catch { /* cache dir cleanup */ }
  }
  if (!fs.existsSync(png)) {
    throw fail(503, '缩略图渲染没有产出文件', 'THUMBNAIL_RENDER_FAILED')
  }
  return { buffer: fs.readFileSync(png), hash }
}

/** Fire-and-forget warm-up; the caller never waits and failures stay silent. */
export function warmThumbnail(requirement, options) {
  try {
    artifactThumbnail(requirement, options).catch(() => {})
  } catch {
    /* warming must never break the artifact write */
  }
}
