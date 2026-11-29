import { Document, Packer, Paragraph, TextRun, HeadingLevel } from 'docx'
import { renderPdf } from './pdf.mjs'
import { get } from '../db.mjs'
import { iterationSpecContent } from './iteration-spec.mjs'
import { materializeIterationSpecFile } from './outputs.mjs'

const FORMATS = ['html', 'md', 'docx', 'pdf']

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  return error
}

/** Split the rendered Markdown into blocks we can hand to Word. */
function blocksOf(markdown) {
  const lines = String(markdown || '').split('\n')
  const blocks = []
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    if (/^###\s+/.test(line)) blocks.push({ kind: 'h3', text: line.replace(/^###\s+/, '') })
    else if (/^##\s+/.test(line)) blocks.push({ kind: 'h2', text: line.replace(/^##\s+/, '') })
    else if (/^#\s+/.test(line)) blocks.push({ kind: 'h1', text: line.replace(/^#\s+/, '') })
    else if (/^[-*]\s+/.test(line)) blocks.push({ kind: 'bullet', text: line.replace(/^[-*]\s+/, '') })
    else if (/^\d+\.\s+/.test(line)) blocks.push({ kind: 'ordered', text: line.replace(/^\d+\.\s+/, '') })
    else blocks.push({ kind: 'p', text: line })
  }
  return blocks
}

async function renderDocx(markdown, title) {
  const children = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: String(title || '迭代说明书'), bold: true })],
    }),
  ]
  for (const block of blocksOf(markdown)) {
    if (block.kind === 'h1') children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(block.text)] }))
    else if (block.kind === 'h2') children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(block.text)] }))
    else if (block.kind === 'h3') children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(block.text)] }))
    else if (block.kind === 'bullet' || block.kind === 'ordered') {
      children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(block.text)] }))
    } else children.push(new Paragraph({ children: [new TextRun(block.text)] }))
  }
  const doc = new Document({ sections: [{ children }] })
  return Packer.toBuffer(doc)
}

/**
 * Export one iteration spec. Markdown and HTML come straight from the stored
 * snapshot; Word is rendered from the Markdown; PDF needs a headless browser.
 */
export async function exportIterationSpec(specId, format, options = {}) {
  const wanted = String(format || 'html').toLowerCase()
  if (!FORMATS.includes(wanted)) {
    throw fail(400, `不支持的导出格式：${wanted}`, 'EXPORT_FORMAT_UNSUPPORTED')
  }
  const row = iterationSpecContent(specId)
  const iteration = get('SELECT name FROM iterations WHERE id = ?', row.iteration_id)
  const iterationName = iteration && iteration.name ? iteration.name : '迭代'
  const base = `${iterationName}-迭代说明书-v${row.version}`
  if (wanted === 'md') {
    return { format: 'md', fileName: base + '.md', contentType: 'text/markdown; charset=utf-8', body: Buffer.from(row.markdown, 'utf8') }
  }
  if (wanted === 'html') {
    return { format: 'html', fileName: base + '.html', contentType: 'text/html; charset=utf-8', body: Buffer.from(row.html, 'utf8') }
  }
  if (wanted === 'docx') {
    const buffer = await renderDocx(row.markdown, iterationName)
    return {
      format: 'docx',
      fileName: base + '.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      body: buffer,
    }
  }
  try {
    const bytes = renderPdf(row.html, { timeoutMs: options.timeoutMs || 60000 })
    return { format: 'pdf', fileName: base + '.pdf', contentType: 'application/pdf', body: bytes }
  } catch (error) {
    throw fail(error.statusCode === 501 ? 501 : 500, error.message, 'EXPORT_PDF_UNAVAILABLE')
  }
}

export async function materializeSpec(specId, wantedFormat, options = {}) {
  const row = get('SELECT * FROM iteration_specs WHERE id = ?', specId)
  if (!row) throw fail(404, '迭代说明书不存在', 'ITERATION_SPEC_NOT_FOUND')
  const iteration = get('SELECT name, project_id FROM iterations WHERE id = ?', row.iteration_id)
  const requirement = get('SELECT id FROM requirements WHERE iteration_id = ? ORDER BY created_at ASC LIMIT 1', row.iteration_id)
  const exported = await exportIterationSpec(specId, wantedFormat, options)
  const written = materializeIterationSpecFile({
    projectId: iteration.project_id,
    requirementId: requirement ? requirement.id : null,
    specId,
    version: row.version,
    name: iteration.name,
    format: exported.format,
    buffer: exported.body,
  })
  return { ...written, fileName: exported.fileName, contentType: exported.contentType }
}

export { FORMATS as EXPORT_FORMATS }
