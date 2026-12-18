/**
 * Shared read-only document metadata: the heading index plus a short summary,
 * and the content hash of the first bytes of a workspace file. Both the
 * context pack builder and the memory snapshot use these so the two surfaces
 * report identical hashes, headings and summaries for the same document.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { projectWorkspaceRoot } from './workspace.mjs'

const HEADING_LIMIT = 100000
const HASH_LIMIT = 200000

function resolve(root, relPath) {
  const absolute = path.resolve(root, relPath || '')
  const relative = path.relative(root, absolute)
  if (!relPath || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return absolute
}

/** Headings index + short summary without pulling the whole body. */
export function docDigest(projectId, relPath) {
  const absolute = resolve(projectWorkspaceRoot(projectId), relPath)
  if (!absolute || !fs.existsSync(absolute)) return { headings: [], summary: '' }
  const content = fs.readFileSync(absolute, 'utf8').slice(0, HEADING_LIMIT)
  const headings = []
  let summary = ''
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    const match = line.match(/^(#{1,6})\s+(.*)$/)
    if (match) {
      headings.push({ level: match[1].length, title: match[2].trim() })
      continue
    }
    if (!summary && line && !line.startsWith('<!--') && !line.startsWith('>') && !line.startsWith('|')) {
      summary = line.replace(/[*_`~]/g, '').slice(0, 160)
    }
  }
  return { headings, summary }
}

/** sha256 over the first bytes of the file; null when unreadable or missing. */
export function fileHash(projectId, relPath) {
  const absolute = resolve(projectWorkspaceRoot(projectId), relPath)
  if (!absolute || !fs.existsSync(absolute)) return null
  return createHash('sha256').update(fs.readFileSync(absolute, 'utf8').slice(0, HASH_LIMIT), 'utf8').digest('hex')
}
