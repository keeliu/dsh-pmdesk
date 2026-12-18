/**
 * Session harvest state for the DSH host: watermarks and the raw message log
 * backing the distill step. The agent plugin persists collected messages and
 * advances the watermark only after a successful distill + propose, so a
 * failed harvest retries the same event range. Everything here is
 * deterministic — no model calls, no HTTP, no host services.
 */
import { get, run, now } from '../db.mjs'
import { requirementOfSession } from '../repo.mjs'

export const PROJECT_SESSION_PREFIX = 'pmdesk-project-'
export const MIN_QUOTE_LENGTH = 4

/** Normalize session text for quote matching: trim and unify newlines. */
export function normalizeQuoteText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').trim()
}

/** Collapsed form used for the minimum-length check. */
export function compactQuote(text) {
  return normalizeQuoteText(text).replace(/\s+/g, '')
}

/**
 * Verify a session quote: collapsed length >= 4 and a contiguous substring of
 * the normalized message text. Returns { ok, reason }.
 */
export function verifySessionQuote(quote, messageText) {
  const collapsed = compactQuote(quote)
  if (collapsed.length < MIN_QUOTE_LENGTH) return { ok: false, reason: 'quote-too-short' }
  if (!normalizeQuoteText(messageText).includes(normalizeQuoteText(quote))) return { ok: false, reason: 'quote-not-found' }
  return { ok: true }
}

/** Project + requirement a session belongs to, or null when unbound. */
export function sessionBinding(sessionId) {
  const text = String(sessionId || '').trim()
  if (!text) return null
  const bound = requirementOfSession(text)
  if (bound) return { projectId: bound.projectId, requirementId: bound.requirementId }
  if (text.startsWith(PROJECT_SESSION_PREFIX)) {
    const projectId = text.slice(PROJECT_SESSION_PREFIX.length).replace(/-ws-[0-9a-f]{8}$/i, '')
    if (projectId) return { projectId, requirementId: null }
  }
  return null
}

/** Current harvest watermark for a session, or null. */
export function harvestWatermark(sessionId) {
  const row = get('SELECT * FROM session_harvest_state WHERE session_id = ?', String(sessionId))
  if (!row) return null
  return {
    sessionId: row.session_id,
    projectId: row.project_id,
    requirementId: row.requirement_id || null,
    lastHarvestedSeq: row.last_harvested_seq,
    updatedAt: row.updated_at,
  }
}

/**
 * Persist collected messages (idempotent per (session, seq)) and make sure a
 * state row exists. The watermark is NOT moved here — only a successful
 * harvest may advance it.
 */
export function persistHarvestMessages(sessionId, projectId, requirementId, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return
  const stamp = now()
  for (const entry of entries) {
    run(
      `INSERT INTO session_message_log (session_id, seq, message_id, turn, role, text, created_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(session_id, seq) DO NOTHING`,
      String(sessionId),
      Number(entry.seq),
      entry.messageId || null,
      Number.isInteger(entry.turn) ? entry.turn : null,
      String(entry.role),
      entry.text || '',
      stamp,
    )
  }
  run(
    `INSERT OR IGNORE INTO session_harvest_state (session_id, project_id, requirement_id, last_harvested_seq, updated_at)
     VALUES (?,?,?,?,?)`,
    String(sessionId),
    projectId,
    requirementId || null,
    -1,
    stamp,
  )
}

/** Move the watermark forward; it never moves backwards. */
export function advanceHarvestWatermark(sessionId, projectId, requirementId, lastHarvestedSeq) {
  run(
    `INSERT INTO session_harvest_state (session_id, project_id, requirement_id, last_harvested_seq, updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(session_id) DO UPDATE SET
       project_id = excluded.project_id,
       requirement_id = excluded.requirement_id,
       last_harvested_seq = MAX(session_harvest_state.last_harvested_seq, excluded.last_harvested_seq),
       updated_at = excluded.updated_at`,
    String(sessionId),
    projectId,
    requirementId || null,
    Number(lastHarvestedSeq),
    now(),
  )
}
