/**
 * Deterministic annotation layer for kernel-generated HTML artifacts.
 *
 * Ports the page-annotator skill's inject/validate scripts into the kernel so
 * every HTML artifact gets a `<name>.annotated.html` sibling without spawning
 * external processes. The skill stays registered for the model: it teaches the
 * data contract and how to read annotations back, while the mechanical
 * injection is owned here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RUNTIME = fs.readFileSync(path.join(__dirname, '../assets/annotation-runtime.js'), 'utf8')
if (RUNTIME.indexOf('</script') !== -1) {
  throw new Error('annotation-runtime.js 包含 </script 片段，无法安全内联')
}

export const ANNOTATION_START = '<!-- page-annotator:start -->'
export const ANNOTATION_END = '<!-- page-annotator:end -->'

/** `x.html` → `x.annotated.html`; the extension itself never changes. */
export function annotatedFileName(name) {
  return String(name).replace(/\.html?$/i, '.annotated.html')
}

function escapeAttr(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
  ))
}

const RUNTIME_RE = /<script[^>]*\bid=["']__ANNOT_RUNTIME__["']/i
const JSON_BLOCK_RE = /<script[^>]*\bid=["']__ANNOTATIONS__["'][^>]*>([\s\S]*?)<\/script>/i

/** Find the real `</body>` insertion point, skipping `</body>` inside JS strings. */
function safeInsertIndex(html) {
  const lower = html.toLowerCase()
  let index = lower.lastIndexOf('</body>')
  let guard = 0
  while (index !== -1 && guard < 50) {
    guard += 1
    const openScript = lower.lastIndexOf('<script', index)
    const closeScript = lower.lastIndexOf('</script', index)
    if (openScript > closeScript) {
      index = lower.lastIndexOf('</body>', index - 1)
      continue
    }
    return { index, tag: '</body>' }
  }
  index = lower.lastIndexOf('</html>')
  if (index !== -1) return { index, tag: '</html>' }
  return { index: -1, tag: '' }
}

function parseAnnotations(text, warnings) {
  if (!text) return { annotations: [], state: null }
  const match = JSON_BLOCK_RE.exec(text)
  if (!match) return { annotations: [], state: null }
  try {
    const parsed = JSON.parse(match[1])
    return { annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [], state: parsed }
  } catch {
    warnings.push('已有 __ANNOTATIONS__ 块无法解析，已忽略其内容')
    return { annotations: [], state: null }
  }
}

/**
 * Append the annotation layer to an HTML document. Idempotent: an already
 * injected document is returned untouched unless `force` is set, in which case
 * existing annotations (from the document itself, then from `prevAnnotated`
 * when given) are preserved.
 */
export function injectAnnotation(html, { pageId, force = false, prevAnnotated = null } = {}) {
  const warnings = []
  const hasRuntime = RUNTIME_RE.test(html)
  if (hasRuntime && !force) {
    return { html, injected: false, preserved: false, pageId: null, warnings }
  }

  let annotations = []
  let prevState = null
  const own = parseAnnotations(html, warnings)
  annotations = own.annotations
  prevState = own.state
  if (prevAnnotated) {
    const prev = parseAnnotations(String(prevAnnotated), warnings)
    if (prev.state) {
      annotations = prev.annotations.length ? prev.annotations : annotations
      prevState = prev.state
    }
  }

  let cleaned = html
    .replace(/<!--\s*page-annotator:start\s*-->[\s\S]*?<!--\s*page-annotator:end\s*-->/gi, '')
    .replace(JSON_BLOCK_RE, '')
  if (hasRuntime) {
    cleaned = cleaned.replace(/<script[^>]*\bid=["']__ANNOT_RUNTIME__["'][^>]*>[\s\S]*?<\/script>/i, '')
  }

  const existingId = cleaned.match(/<html\b[^>]*\bdata-anno-page-id\s*=\s*["']([^"']+)["']/i)
  const resolvedPageId = pageId || (existingId && existingId[1]) || (prevState && prevState.pageId) || 'page'

  let htmlTagFound = false
  cleaned = cleaned.replace(/<html\b([^>]*)>/i, (match, attrs) => {
    htmlTagFound = true
    let next = attrs
    if (!/\bdata-anno-page-id\s*=/.test(next)) next += ` data-anno-page-id="${escapeAttr(resolvedPageId)}"`
    next = next.replace(/\bdata-anno-source-mode\s*=\s*["'][^"']*["']/i, '')
    next += ' data-anno-source-mode="existing"'
    return `<html${next}>`
  })
  if (!htmlTagFound) warnings.push('未找到 <html> 标签，无法写入页面标识')
  if (/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy/i.test(cleaned)) {
    warnings.push('页面存在 CSP meta；若 script-src 不允许内联脚本，标注运行时会加载失败')
  }

  const state = {
    schemaVersion: '1.0',
    pageId: resolvedPageId,
    sourceMode: 'existing',
    generatedAt: new Date().toISOString(),
    annotations,
  }
  const jsonText = JSON.stringify(state, null, 2).replace(/<\//g, '<\\/')
  const injection =
    '\n' + ANNOTATION_START + '\n' +
    '<script type="application/json" id="__ANNOTATIONS__">' + jsonText + '</script>\n' +
    '<script id="__ANNOT_RUNTIME__">\n' + RUNTIME + '\n</script>\n' +
    ANNOTATION_END + '\n'

  const slot = safeInsertIndex(cleaned)
  let injected = cleaned
  if (slot.index !== -1) {
    if (slot.tag !== '</body>') warnings.push(`未找到 </body>，已插到 ${slot.tag} 前`)
    injected = cleaned.slice(0, slot.index) + injection + cleaned.slice(slot.index)
  } else {
    injected += injection
    warnings.push('未找到 </body> 或 </html>，已追加到文件末尾')
  }

  return {
    html: injected,
    injected: true,
    preserved: annotations.length,
    pageId: resolvedPageId,
    warnings,
  }
}

/** Structural self-check of an annotated page (port of validate-page.mjs). */
export function validateAnnotatedPage(html) {
  const text = String(html || '')
  const errors = []
  const warnings = []
  const info = {}

  const hasRuntime = RUNTIME_RE.test(text)
  if (!hasRuntime) {
    errors.push('缺少标注运行时脚本（#__ANNOT_RUNTIME__）')
  } else if (text.indexOf('__ANNO_RUNTIME_LOADED__') === -1) {
    errors.push('运行时脚本内容疑似不完整（缺少初始化标记）')
  } else {
    info.runtime = 'present'
  }

  const match = JSON_BLOCK_RE.exec(text)
  if (!match) {
    errors.push('缺少标注数据块（#__ANNOTATIONS__）')
  } else {
    try {
      const obj = JSON.parse(match[1])
      info.schemaVersion = obj.schemaVersion || '(缺失)'
      info.pageId = obj.pageId || '(缺失)'
      info.sourceMode = obj.sourceMode || '(缺失)'
      info.annotationCount = Array.isArray(obj.annotations) ? obj.annotations.length : 0
      if (!obj.schemaVersion) warnings.push('标注数据缺少 schemaVersion')
      if (!obj.pageId) warnings.push('标注数据缺少 pageId')
      if (!Array.isArray(obj.annotations)) {
        errors.push('annotations 不是数组')
      } else {
        obj.annotations.forEach((annotation, index) => {
          const tag = `annotations[${index}]`
          if (!annotation.id) errors.push(`${tag} 缺少 id`)
          if (!annotation.category) warnings.push(`${tag} 缺少 category`)
          if (!annotation.comment) warnings.push(`${tag} 缺少 comment`)
          if (!annotation.target || (!annotation.target.annoId && !annotation.target.selector)) {
            errors.push(`${tag} 缺少 target 定位信息`)
          }
        })
      }
    } catch (error) {
      errors.push(`标注数据块 JSON 解析失败：${error.message}`)
    }
  }

  const pageIdMatch = text.match(/<html\b[^>]*\bdata-anno-page-id=["']([^"']+)["']/i)
  if (!pageIdMatch) warnings.push('未在 <html> 上找到 data-anno-page-id')
  else if (info.pageId && pageIdMatch[1] !== info.pageId) warnings.push('html 的 pageId 与 JSON 块的 pageId 不一致')

  if (!/<\/body>/i.test(text)) warnings.push('缺少 </body> 闭合标签')
  if (text.charCodeAt(0) === 0xfeff) warnings.push('文件带 UTF-8 BOM')

  const extScripts = (text.match(/<script\b[^>]*\bsrc=/gi) || []).length
  const extLinks = (text.match(/<link\b[^>]*\bhref=["']https?:/gi) || []).length
  if (extScripts) warnings.push(`存在 ${extScripts} 个外部脚本引用，离线打开可能缺失`)
  if (extLinks) warnings.push(`存在 ${extLinks} 个外部样式/资源链接，离线打开可能缺失`)

  return { ok: errors.length === 0, info, errors, warnings }
}

/**
 * Write `<absPath>.annotated.html` next to an artifact. Annotations reviewers
 * already made in an existing copy survive regeneration via `prevAnnotated`.
 */
export function writeAnnotatedCopy(absPath, html, pageId, { prevAnnotated = null } = {}) {
  const target = annotatedFileName(absPath)
  let previous = prevAnnotated
  if (previous === null) {
    try {
      previous = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
    } catch {
      previous = null
    }
  }
  const result = injectAnnotation(String(html), { pageId, prevAnnotated: previous })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, result.html, 'utf8')
  return { absPath: target, preserved: result.preserved, warnings: result.warnings }
}
