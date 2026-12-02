/**
 * File-to-HTML rendering for the unified preview pages.
 *
 * Every branch produces HTML that is safe for the CSP used by the preview
 * routes: no scripts, no external resources, and user text is escaped. Office
 * files are read with `fflate` (already a kernel dependency); PDFs and images
 * are streamed as-is because the browser can display them natively.
 */
import { unzipSync, strFromU8 } from 'fflate'
import { createHash } from 'node:crypto'

const HTML_EXT = new Set(['.html', '.htm'])
const MARKDOWN_EXT = new Set(['.md', '.markdown'])
const TEXT_EXT = new Set(['.txt', '.log'])
const JSON_EXT = new Set(['.json'])
const CSV_EXT = new Set(['.csv'])
const DOCX_EXT = new Set(['.docx'])
const XLSX_EXT = new Set(['.xlsx'])
const PDF_EXT = new Set(['.pdf'])
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, '&')
}

export function previewPage(title, bodyHtml, subtitle) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; padding: 28px 20px 48px; background: #f5f6f7; color: #1f2329;
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 14px; line-height: 1.7; }
  main { max-width: 900px; margin: 0 auto; background: #fff; border: 1px solid #dee0e3; border-radius: 10px;
    padding: 28px 32px; box-shadow: 0 1px 3px rgba(31,35,41,.05); overflow-wrap: anywhere; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  h2 { font-size: 18px; margin: 26px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #eef0f2; }
  h3 { font-size: 15px; margin: 20px 0 8px; }
  h4, h5, h6 { font-size: 14px; margin: 16px 0 6px; }
  p { margin: 8px 0; }
  ul, ol { margin: 6px 0; padding-left: 22px; }
  li { margin: 3px 0; }
  blockquote { margin: 10px 0; padding: 6px 12px; border-left: 3px solid #c9cdd4; color: #646a73; background: #f7f8fa; }
  code { background: #f2f3f5; border-radius: 4px; padding: 1px 4px; font-size: 12px; }
  pre { background: #f7f8fa; border: 1px solid #eef0f2; border-radius: 6px; padding: 10px 12px; overflow: auto; }
  pre code { background: none; padding: 0; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 13px; display: block; overflow-x: auto; }
  th, td { border: 1px solid #dee0e3; padding: 6px 10px; text-align: left; vertical-align: top; }
  th { background: #f7f8fa; font-weight: 600; }
  .subtitle { color: #646a73; font-size: 12px; margin-bottom: 18px; }
  .empty { color: #646a73; }
  img { max-width: 100%; }
</style>
</head>
<body>
<main>
${subtitle ? `<div class="subtitle">${escapeHtml(subtitle)}</div>` : ''}
${bodyHtml}
</main>
</body>
</html>`
}

/* ---- Markdown ------------------------------------------------------- */

function inlineMarkdown(text) {
  let html = escapeHtml(text)
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>')
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
  return html
}

function splitTableRow(line) {
  const cells = []
  let current = ''
  for (const char of line.trim().replace(/^\|/, '').replace(/\|$/, '')) {
    if (char === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current.trim())
  return cells
}

export function markdownToHtml(source) {
  const lines = String(source == null ? '' : source).replace(/\r\n/g, '\n').split('\n')
  const out = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (/^```/.test(line)) {
      const code = []
      index += 1
      while (index < lines.length && !/^```/.test(lines[index])) {
        code.push(lines[index])
        index += 1
      }
      index += 1
      out.push('<pre><code>' + escapeHtml(code.join('\n')) + '</code></pre>')
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`)
      index += 1
      continue
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push('<hr>')
      index += 1
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quote = []
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''))
        index += 1
      }
      out.push('<blockquote>' + quote.map(inlineMarkdown).join('<br>') + '</blockquote>')
      continue
    }
    if (/^\s*\|/.test(line) && index + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[index + 1])) {
      const head = splitTableRow(line)
      index += 2
      const rows = []
      while (index < lines.length && /^\s*\|/.test(lines[index])) {
        rows.push(splitTableRow(lines[index]))
        index += 1
      }
      out.push('<table><thead><tr>' + head.map((cell) => '<th>' + inlineMarkdown(cell) + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map((cells) => '<tr>' + cells.map((cell) => '<td>' + inlineMarkdown(cell) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table>')
      continue
    }
    const listMatch = /^\s*([-*+]|\d+\.)\s+/.exec(line)
    if (listMatch) {
      const ordered = /\d+\./.test(listMatch[1])
      const items = []
      while (index < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*([-*+]|\d+\.)\s+/, ''))
        index += 1
      }
      const tag = ordered ? 'ol' : 'ul'
      out.push(`<${tag}>` + items.map((item) => '<li>' + inlineMarkdown(item) + '</li>').join('') + `</${tag}>`)
      continue
    }
    if (!line.trim()) {
      index += 1
      continue
    }
    const paragraph = [line]
    index += 1
    while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+\.\s|\s*>|\s*\|)/.test(lines[index])) {
      paragraph.push(lines[index])
      index += 1
    }
    out.push('<p>' + paragraph.map(inlineMarkdown).join('<br>') + '</p>')
  }
  return out.join('\n')
}

/* ---- Word (docx) ---------------------------------------------------- */

function paragraphText(xml) {
  const pieces = []
  const pattern = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g
  let match
  while ((match = pattern.exec(xml))) {
    if (match[0] === '<w:tab/>' || match[0].startsWith('<w:tab')) pieces.push('\t')
    else if (match[0].startsWith('<w:br')) pieces.push('\n')
    else pieces.push(decodeXml(match[1]))
  }
  return pieces.join('')
}

function headingLevel(paragraphXml) {
  const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(paragraphXml)
  if (!style) return 0
  const value = style[1]
  const heading = /heading\s*(\d)/i.exec(value) || /(?:标题|標題)\s*(\d)/.exec(value)
  if (heading) return Math.min(Number(heading[1]), 6)
  if (/^title$/i.test(value) || /^标题$/i.test(value)) return 1
  return 0
}

function tableHtml(tableXml) {
  const rows = []
  const rowPattern = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g
  let rowMatch
  while ((rowMatch = rowPattern.exec(tableXml))) {
    const cells = []
    const cellPattern = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g
    let cellMatch
    while ((cellMatch = cellPattern.exec(rowMatch[1]))) {
      const paragraphs = []
      const pPattern = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g
      let pMatch
      while ((pMatch = pPattern.exec(cellMatch[1]))) paragraphs.push(paragraphText(pMatch[1]))
      cells.push(paragraphs.join('\n').trim())
    }
    rows.push(cells)
  }
  if (!rows.length) return ''
  const head = rows[0]
  const body = rows.slice(1)
  return '<table><thead><tr>' + head.map((cell) => '<th>' + escapeHtml(cell) + '</th>').join('') + '</tr></thead><tbody>' +
    body.map((cells) => '<tr>' + cells.map((cell) => '<td>' + escapeHtml(cell).replace(/\n/g, '<br>') + '</td>').join('') + '</tr>').join('') +
    '</tbody></table>'
}

export function docxToHtml(buffer) {
  const files = unzipSync(new Uint8Array(buffer))
  const document = files['word/document.xml']
  if (!document) throw Object.assign(new Error('Word 文件缺少正文'), { code: 'PREVIEW_CONVERT_FAILED' })
  const xml = strFromU8(document)
  const body = (/<w:body(?:\s[^>]*)?>([\s\S]*)<\/w:body>/.exec(xml) || [null, xml])[1]
  const tables = []
  const withoutTables = body.replace(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g, (table) => {
    tables.push(table)
    return `\u0000TABLE${tables.length - 1}\u0000`
  })
  const blocks = withoutTables.split(/(\u0000TABLE\d+\u0000|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>)/g)
  const out = []
  let list = []
  const flushList = () => {
    if (list.length) out.push('<ul>' + list.join('') + '</ul>')
    list = []
  }
  for (const block of blocks) {
    if (!block || !block.trim()) continue
    const marker = /^\u0000TABLE(\d+)\u0000$/.exec(block.trim())
    if (marker) {
      flushList()
      out.push(tableHtml(tables[Number(marker[1])]))
      continue
    }
    if (!/^<w:p/.test(block)) continue
    const text = paragraphText(block).trim()
    if (!text) continue
    const level = headingLevel(block)
    const listItem = /<w:numPr>/.test(block)
    if (level) {
      flushList()
      out.push(`<h${level}>${escapeHtml(text)}</h${level}>`)
    } else if (listItem) {
      list.push(`<li>${escapeHtml(text)}</li>`)
    } else {
      flushList()
      out.push(`<p>${escapeHtml(text)}</p>`)
    }
  }
  flushList()
  return out.join('\n')
}

/* ---- Excel (xlsx) --------------------------------------------------- */

function columnIndex(letters) {
  let index = 0
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64)
  return index - 1
}

function sheetRows(xml, shared) {
  const rows = []
  const rowPattern = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g
  let rowMatch
  while ((rowMatch = rowPattern.exec(xml))) {
    const cells = []
    const cellPattern = /<c\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch
    while ((cellMatch = cellPattern.exec(rowMatch[1]))) {
      const attrs = cellMatch[1]
      const inner = cellMatch[2] || ''
      const ref = /r="([A-Z]+)/.exec(attrs)
      if (!ref) continue
      const type = (/t="([^"]+)"/.exec(attrs) || [null, ''])[1]
      let value = ''
      if (type === 's') {
        const raw = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [null, ''])[1]
        value = shared[Number(raw)] || ''
      } else if (type === 'inlineStr') {
        const pieces = []
        const textPattern = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
        let textMatch
        while ((textMatch = textPattern.exec(inner))) pieces.push(decodeXml(textMatch[1]))
        value = pieces.join('')
      } else if (type === 'b') {
        value = (/<v>1<\/v>/.test(inner) ? '是' : '否')
      } else {
        value = decodeXml((/<v>([\s\S]*?)<\/v>/.exec(inner) || [null, ''])[1])
      }
      cells[columnIndex(ref[1])] = value
    }
    rows.push(cells)
  }
  return rows
}

export function xlsxToHtml(buffer) {
  const files = unzipSync(new Uint8Array(buffer))
  const shared = []
  if (files['xl/sharedStrings.xml']) {
    const xml = strFromU8(files['xl/sharedStrings.xml'])
    const itemPattern = /<si>([\s\S]*?)<\/si>/g
    let match
    while ((match = itemPattern.exec(xml))) {
      const pieces = []
      const textPattern = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
      let textMatch
      while ((textMatch = textPattern.exec(match[1]))) pieces.push(decodeXml(textMatch[1]))
      shared.push(pieces.join(''))
    }
  }
  const workbook = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : ''
  const rels = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']) : ''
  const relMap = {}
  const relPattern = /<Relationship\s+([^>]*?)\/?>/g
  let relMatch
  while ((relMatch = relPattern.exec(rels))) {
    const id = (/Id="([^"]+)"/.exec(relMatch[1]) || [null, ''])[1]
    const target = (/Target="([^"]+)"/.exec(relMatch[1]) || [null, ''])[1]
    if (id) relMap[id] = target.replace(/^\/?xl\//, '').replace(/^\//, '')
  }
  const sheets = []
  const sheetPattern = /<sheet\s+([^>]*?)\/?>/g
  let sheetMatch
  while ((sheetMatch = sheetPattern.exec(workbook))) {
    const name = (/name="([^"]*)"/.exec(sheetMatch[1]) || [null, ''])[1]
    const rid = (/r:id="([^"]+)"/.exec(sheetMatch[1]) || [null, ''])[1]
    sheets.push({ name, target: relMap[rid] || '' })
  }
  if (!sheets.length) sheets.push({ name: 'Sheet1', target: 'worksheets/sheet1.xml' })
  const sections = []
  for (const sheet of sheets) {
    const path = sheet.target.startsWith('xl/') ? sheet.target : 'xl/' + sheet.target
    const entry = files[path] || files[sheet.target]
    if (!entry) continue
    const rows = sheetRows(strFromU8(entry), shared)
    if (!rows.length) {
      sections.push(`<h2>${escapeHtml(sheet.name)}</h2><p class="empty">工作表为空。</p>`)
      continue
    }
    const width = rows.reduce((max, cells) => Math.max(max, cells.length), 0)
    const limited = rows.slice(0, 500)
    const head = limited[0] || []
    const body = limited.slice(1)
    sections.push(`<h2>${escapeHtml(sheet.name)}</h2><table><thead><tr>` +
      Array.from({ length: width }, (_, index) => '<th>' + escapeHtml(head[index] || '') + '</th>').join('') +
      '</tr></thead><tbody>' +
      body.map((cells) => '<tr>' + Array.from({ length: width }, (_, index) => '<td>' + escapeHtml(cells[index] || '') + '</td>').join('') + '</tr>').join('') +
      '</tbody></table>' + (rows.length > limited.length ? `<p class="empty">仅展示前 ${limited.length} 行，共 ${rows.length} 行。</p>` : ''))
  }
  if (!sections.length) throw Object.assign(new Error('Excel 文件没有可读取的工作表'), { code: 'PREVIEW_CONVERT_FAILED' })
  return sections.join('\n')
}

/* ---- CSV ------------------------------------------------------------ */

function csvToHtml(text) {
  const rows = []
  let cell = ''
  let row = []
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i += 1 }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') { row.push(cell); cell = '' }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else if (char !== '\r') cell += char
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const limited = rows.slice(0, 500)
  const head = limited[0] || []
  const width = limited.reduce((max, cells) => Math.max(max, cells.length), 0)
  return '<table><thead><tr>' + Array.from({ length: width }, (_, i) => '<th>' + escapeHtml(head[i] || '') + '</th>').join('') +
    '</tr></thead><tbody>' + limited.slice(1).map((cells) =>
      '<tr>' + Array.from({ length: width }, (_, i) => '<td>' + escapeHtml(cells[i] || '') + '</td>').join('') + '</tr>').join('') +
    '</tbody></table>'
}

function unsupportedPage(name, ext) {
  return previewPage(name || '文件', `<h1>${escapeHtml(name || '文件')}</h1>
<p class="empty">该文件类型（${escapeHtml(ext || '未知')}）暂不支持在浏览器内预览。</p>
<p>可以回到列表下载原文件，或让会话重新生成 HTML / Markdown 版本。</p>`)
}

const PREVIEW_CACHE_LIMIT = 64
const PREVIEW_CACHE_MAX_BYTES = 2 * 1024 * 1024

// Keyed by content hash, so a changed source can never reuse an old page. Kept in
// memory instead of the workspace to avoid orphan files that nobody cleans up.
const previewCache = new Map()

function cacheKeyOf({ name, ext, buffer, title }) {
  return createHash('sha1')
    .update(buffer || '')
    .update('|' + (name || '') + '|' + (ext || '') + '|' + (title || ''))
    .digest('hex')
}

/**
 * Render one file for the preview routes.
 * Returns `{ kind: 'html' | 'raw', mime, body }`.
 */
export function renderFilePreview(options) {
  const key = cacheKeyOf(options)
  const cached = previewCache.get(key)
  if (cached) {
    previewCache.delete(key)
    previewCache.set(key, cached)
    return cached
  }
  const rendered = renderUncached(options)
  if (rendered.kind === 'html' && Buffer.byteLength(rendered.body) <= PREVIEW_CACHE_MAX_BYTES) {
    previewCache.set(key, rendered)
    if (previewCache.size > PREVIEW_CACHE_LIMIT) previewCache.delete(previewCache.keys().next().value)
  }
  return rendered
}

function renderUncached({ name, ext, buffer, title }) {
  const raw = String(ext || '').toLowerCase()
  const lower = raw && !raw.startsWith('.') ? '.' + raw : raw
  const label = title || name || '文件'
  if (HTML_EXT.has(lower)) {
    return { kind: 'raw', mime: 'text/html; charset=utf-8', body: buffer }
  }
  if (MARKDOWN_EXT.has(lower)) {
    const text = Buffer.from(buffer).toString('utf8')
    return { kind: 'html', mime: 'text/html; charset=utf-8', body: previewPage(label, markdownToHtml(text), name) }
  }
  if (TEXT_EXT.has(lower)) {
    const text = Buffer.from(buffer).toString('utf8')
    return { kind: 'html', mime: 'text/html; charset=utf-8', body: previewPage(label, '<pre><code>' + escapeHtml(text) + '</code></pre>', name) }
  }
  if (JSON_EXT.has(lower)) {
    let pretty = Buffer.from(buffer).toString('utf8')
    try {
      pretty = JSON.stringify(JSON.parse(pretty), null, 2)
    } catch {
      /* show the raw text when the file is not valid JSON */
    }
    return { kind: 'html', mime: 'text/html; charset=utf-8', body: previewPage(label, '<pre><code>' + escapeHtml(pretty) + '</code></pre>', name) }
  }
  if (CSV_EXT.has(lower)) {
    return { kind: 'html', mime: 'text/html; charset=utf-8', body: previewPage(label, csvToHtml(Buffer.from(buffer).toString('utf8')), name) }
  }
  if (DOCX_EXT.has(lower)) {
    try {
      return { kind: 'html', mime: 'text/html; charset=utf-8', body: previewPage(label, docxToHtml(buffer), name) }
    } catch (error) {
      throw Object.assign(new Error('Word 文件解析失败：' + error.message), { code: 'PREVIEW_CONVERT_FAILED' })
    }
  }
  if (XLSX_EXT.has(lower)) {
    try {
      return { kind: 'html', mime: 'text/html; charset=utf-8', body: previewPage(label, xlsxToHtml(buffer), name) }
    } catch (error) {
      throw Object.assign(new Error('Excel 文件解析失败：' + error.message), { code: 'PREVIEW_CONVERT_FAILED' })
    }
  }
  if (PDF_EXT.has(lower)) {
    return { kind: 'raw', mime: 'application/pdf', body: buffer }
  }
  if (IMAGE_MIME[lower]) {
    return { kind: 'raw', mime: IMAGE_MIME[lower], body: buffer }
  }
  return { kind: 'html', mime: 'text/html; charset=utf-8', body: unsupportedPage(label, lower) }
}
