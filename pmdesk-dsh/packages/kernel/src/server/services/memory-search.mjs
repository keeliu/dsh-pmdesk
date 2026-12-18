/**
 * Read-only memory bridge for the knowledge base: project memory docs and
 * confirmed facts surface as virtual search hits. Nothing here writes to
 * knowledge_sources / knowledge_chunks; memory docs keep living in
 * project_memory_docs and stay out of every KB registration domain.
 */
import fs from 'node:fs'
import path from 'node:path'
import { all, get } from '../db.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import { MEMORY_KINDS } from './memory.mjs'
import { listFacts, isCitableFact } from './memory-facts.mjs'
import { fileHash } from './doc-digest.mjs'

const MAX_DOC_READ = 200000
const MAX_SECTION_CHARS = 4000
const MEMORY_DOC_STATUSES = new Set(['active', 'stale'])

function readDocText(projectId, relPath) {
  const root = projectWorkspaceRoot(projectId)
  if (!root || !relPath) return ''
  const absolute = path.resolve(root, String(relPath))
  if (!absolute.startsWith(path.resolve(root))) return ''
  try {
    return fs.readFileSync(absolute, 'utf8').slice(0, MAX_DOC_READ)
  } catch {
    return ''
  }
}

/** Markdown heading-split into addressable sections, mirroring docDigest. */
function splitSections(text) {
  const lines = String(text || '').split(/\r?\n/)
  const sections = []
  const stack = []
  let current = null
  const push = () => {
    if (current && current.lines.some((line) => line.trim())) sections.push(current)
  }
  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+)$/)
    if (match) {
      const level = match[1].length
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, title: match[2].trim().slice(0, 120) })
      push()
      current = { heading: stack.map((entry) => entry.title).join(' > '), lines: [] }
      continue
    }
    if (!current) current = { heading: '', lines: [] }
    current.lines.push(line)
  }
  push()
  return sections.map((section) => ({
    heading: section.heading || null,
    text: section.lines.join('\n').trim().slice(0, MAX_SECTION_CHARS),
  }))
}

/** Same sliding-bigram LIKE patterns as the knowledge-base search. */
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

function findSnippet(text, q, radius = 90) {
  const tokens = String(q || '').split(/\s+/).filter((token) => token.length >= 2).sort((a, b) => b.length - a.length)
  const needle = tokens[0]
  const body = String(text || '')
  if (!needle) return body.slice(0, radius * 2)
  const index = body.indexOf(needle)
  if (index === -1) return body.slice(0, radius * 2)
  return body.slice(Math.max(0, index - radius), index + needle.length + radius)
}

function appNames(projectId) {
  const names = new Map()
  for (const row of all('SELECT id, name FROM applications WHERE project_id = ?', projectId)) {
    names.set(row.id, row.name || '')
  }
  return names
}

/**
 * The virtual memory corpus: active/stale memory docs (project level plus
 * application level, with project fallback when an application lacks its own
 * row) sectioned by heading, and citable confirmed facts. Read-only.
 */
export function memoryCorpus(projectId, { applicationId = '' } = {}) {
  const names = appNames(projectId)
  const docs = []
  const facts = []
  if (applicationId && !names.has(applicationId)) return { docs, facts }

  const rows = all(
    `SELECT * FROM project_memory_docs WHERE project_id = ? AND status IN ('active','stale') AND kind IN (${Object.keys(MEMORY_KINDS).map(() => '?').join(',')}) ORDER BY kind, version DESC`,
    projectId, ...Object.keys(MEMORY_KINDS),
  )
  const byKind = new Map()
  for (const row of rows) {
    if (MEMORY_DOC_STATUSES.has(row.status)) {
      const key = `${row.kind}:${row.application_id || ''}`
      if (!byKind.has(key)) byKind.set(key, row)
    }
  }
  const rowsFor = (row, fallback) => {
    if (!row) return []
    const sections = splitSections(readDocText(projectId, row.rel_path))
    const hash = row.content_hash || fileHash(projectId, row.rel_path)
    return sections.map((section, index) => ({
      type: 'memory-doc',
      key: `memory-doc:${row.id}:${index}`,
      ref: { relPath: row.rel_path, kind: row.kind, version: row.version, hash, heading: section.heading },
      text: section.text,
      status: row.status,
      stale: row.status === 'stale',
      applicationId: row.application_id || null,
      applicationName: row.application_id ? names.get(row.application_id) || '' : '',
      title: row.title || row.rel_path.split('/').pop() || row.kind,
      fallback: Boolean(fallback),
    }))
  }
  if (applicationId) {
    for (const kind of Object.keys(MEMORY_KINDS)) {
      const own = byKind.get(`${kind}:${applicationId}`)
      if (own) docs.push(...rowsFor(own, false))
      else {
        const project = byKind.get(`${kind}:`)
        if (project) docs.push(...rowsFor(project, true))
      }
    }
  } else {
    for (const row of byKind.values()) docs.push(...rowsFor(row, false))
  }

  const confirmed = listFacts(projectId, { status: 'confirmed', limit: 500, offset: 0 }).items
    .filter(isCitableFact)
  for (const fact of confirmed) {
    if (applicationId && fact.applicationId && fact.applicationId !== applicationId) continue
    facts.push({
      type: 'memory-fact',
      key: `memory-fact:${fact.id}`,
      ref: { factId: fact.id, kind: fact.kind, factType: fact.factType, updatedAt: fact.updatedAt, source: fact.source },
      text: fact.statement,
      status: 'fresh',
      stale: false,
      applicationId: fact.applicationId || null,
      applicationName: fact.applicationId ? names.get(fact.applicationId) || '' : '',
    })
  }
  return { docs, facts }
}

/** Virtual memory hits for a question: never persisted, never indexed. */
export function memorySearch(projectId, { q = '', applicationId = '', limit = 20 } = {}) {
  const question = String(q || '').trim()
  if (!question) return []
  const cap = Math.min(Math.max(Number(limit) || 20, 1), 50)
  const patterns = likePatterns(question)
  if (!patterns.length) return []
  const matches = (text) => patterns.some((pattern) => text.includes(pattern))
  const { docs, facts } = memoryCorpus(projectId, { applicationId })
  const hits = []
  for (const doc of docs) {
    if (!matches(`${doc.ref.heading || ''} ${doc.text}`)) continue
    hits.push({
      virtual: true,
      origin: 'memory',
      type: 'memory-doc',
      key: doc.key,
      relPath: doc.ref.relPath,
      kind: doc.ref.kind,
      version: doc.ref.version,
      hash: doc.ref.hash,
      heading: doc.ref.heading,
      title: doc.title,
      snippet: findSnippet(doc.text, question),
      status: doc.status,
      stale: doc.stale,
      applicationId: doc.applicationId,
      applicationName: doc.applicationName,
      fallback: doc.fallback,
    })
    if (hits.length >= cap) return hits
  }
  for (const fact of facts) {
    if (!matches(fact.text)) continue
    hits.push({
      virtual: true,
      origin: 'memory',
      type: 'memory-fact',
      key: fact.key,
      factId: fact.ref.factId,
      kind: fact.ref.kind,
      factType: fact.ref.factType,
      statement: findSnippet(fact.text, question),
      snippet: findSnippet(fact.text, question),
      updatedAt: fact.ref.updatedAt,
      source: fact.ref.source,
      status: fact.status,
      stale: fact.stale,
      applicationId: fact.applicationId,
      applicationName: fact.applicationName,
    })
    if (hits.length >= cap) return hits
  }
  return hits
}

/** Compile-job guard: a memory doc path can never be a compile source. */
export function isMemoryDocPath(projectId, relPath) {
  return Boolean(get(
    'SELECT id FROM project_memory_docs WHERE project_id = ? AND rel_path = ? LIMIT 1',
    projectId, String(relPath || ''),
  ))
}
