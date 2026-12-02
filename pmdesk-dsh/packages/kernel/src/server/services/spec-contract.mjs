/**
 * Chapter contract for requirement and iteration specifications.
 *
 * The renderer, the iteration spec and the quality checker all read the same
 * list so a chapter can never drift between them.
 */

export const SPEC_CHAPTERS = [
  { id: 'overview', title: '一、概述', sources: ['description', 'clarification.goal', 'clarification.scope'] },
  { id: 'flow', title: '二、业务流程', sources: ['flows', 'flowcharts'] },
  { id: 'requirements', title: '三、需求说明', sources: ['clarification.roles', 'applicationDesigns'] },
  { id: 'functions', title: '四、功能说明', sources: ['applicationDesigns'] },
  { id: 'integration', title: '五、集成与验收', sources: ['integrationSystems', 'acceptance'] },
  { id: 'appendix-a', title: '附录 A：界面原型', sources: ['prototypes'] },
  { id: 'appendix-b', title: '附录 B：追踪清单与变更记录', sources: ['versions', 'skill', 'reviews'] },
]

export const ITERATION_CHAPTERS = [
  { id: 'overview', title: '一、迭代总览', sources: ['iteration'] },
  { id: 'scope', title: '二、需求范围', sources: ['requirements'] },
  { id: 'requirements', title: '三、需求说明', sources: ['analysis'] },
  { id: 'capacity', title: '四、容量与里程碑', sources: ['capacity', 'missing'] },
  { id: 'quality', title: '五、质量与一致性', sources: ['specQuality'] },
]

const REQ_CODE_PATTERN = /\b(?:REQ|EPI)-(?:[A-Za-z0-9]+-)*[0-9]{1,6}\b/

function contractError(message, code, details) {
  const error = new Error(message)
  error.statusCode = 400
  error.code = code
  error.details = details || null
  return error
}

export function chaptersFor(docType) {
  return docType === 'iteration' ? ITERATION_CHAPTERS : SPEC_CHAPTERS
}

export function chapterTitle(id, docType = 'requirement') {
  const chapter = chaptersFor(docType).find((item) => item.id === id)
  return chapter ? chapter.title : id
}

function collectSections(html) {
  const sections = []
  for (const match of String(html).matchAll(/<section\b[^>]*>/g)) {
    const tag = match[0]
    if (!/class="[^"]*\breq-chapter\b/.test(tag)) continue
    const idMatch = /id="([^"]+)"/.exec(tag)
    sections.push({
      id: idMatch ? idMatch[1] : '',
      start: match.index,
      bodyStart: match.index + tag.length,
    })
  }
  return sections
}

/** Inner HTML of each contract chapter, keyed by chapter id. */
export function specSections(html) {
  const sections = collectSections(html)
  return sections.map((section, index) => ({
    id: section.id,
    html: String(html).slice(section.bodyStart, index + 1 < sections.length ? sections[index + 1].start : undefined),
  }))
}

function chapterAt(sections, index) {
  let found = null
  for (const section of sections) {
    if (section.start <= index) found = section
    else break
  }
  return found
}

/**
 * Reject HTML that does not carry every contract chapter exactly once, in
 * order. Requirement specs additionally must keep the code out of the正文 and
 * 附录 A — the trace appendix is the only place a code may appear.
 */
export function assertSpecContract(html, { docType = 'requirement', codes = [], checkCodes = true } = {}) {
  const expected = chaptersFor(docType)
  const sections = collectSections(html)
  const found = sections.map((section) => section.id)
  const missing = expected.filter((chapter) => !found.includes(chapter.id)).map((chapter) => chapter.id)
  const duplicated = found.filter((id, index) => found.indexOf(id) !== index)
  const ordered = found.length === expected.length && expected.every((chapter, index) => found[index] === chapter.id)
  if (!ordered) {
    throw contractError(
      `说明书章节缺失或顺序不符：缺少 ${missing.length ? missing.join('、') : '无'}；实际顺序 ${found.join(' / ') || '空'}`,
      'SPEC_STRUCTURE_MISSING',
      { expected: expected.map((chapter) => chapter.id), found, missing, duplicated },
    )
  }
  if (docType !== 'iteration' && checkCodes) {
    const appendix = sections.find((section) => section.id === 'appendix-b')
    const body = String(html).slice(0, appendix.start)
    const leaks = []
    for (const code of codes.filter(Boolean)) {
      if (body.includes(code)) leaks.push(code)
    }
    const generic = REQ_CODE_PATTERN.exec(body)
    if (!leaks.length && generic) leaks.push(generic[0])
    if (leaks.length) {
      const location = chapterAt(sections, body.indexOf(leaks[0]))
      throw contractError(
        `需求编号不得出现在正文或附录 A：${leaks.join('、')}`,
        'SPEC_CODE_LEAK',
        { codes: leaks, chapter: location ? location.id : null },
      )
    }
  }
  return { chapters: found }
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeText(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPES[ch])
}

export function textOf(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('、')
  return value.name || value.text || value.title || value.rule || value.detail || ''
}

export function nameOf(item) {
  return typeof item === 'string' ? item : textOf(item && (item.name || item.rule || item.text || item.title))
}

function moduleOf(item) {
  return item && typeof item === 'object' && item.module ? textOf(item.module) : ''
}

/** Group functions, rules and support functions by their module label. */
export function groupByModule(design) {
  const groups = new Map()
  const bucket = (label) => {
    if (!groups.has(label)) groups.set(label, { functions: [], rules: [], support: [] })
    return groups.get(label)
  }
  const collect = (items, field) => (Array.isArray(items) ? items : []).forEach((item) => {
    if (!nameOf(item)) return
    bucket(moduleOf(item) || '通用')[field].push(item)
  })
  collect(design && design.functions, 'functions')
  collect(design && design.rules, 'rules')
  collect(design && design.supportFunctions, 'support')
  if (!groups.size) groups.set('通用', { functions: [], rules: [], support: [] })
  return [...groups.entries()].map(([label, body]) => ({ label, ...body }))
}

export { escapeText }
