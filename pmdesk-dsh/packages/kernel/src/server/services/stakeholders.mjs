/**
 * Stakeholder registry: one list per project, deduplicated by name plus contact
 * identity. Registration is additive — an auto-registered name only fills empty
 * fields and never overwrites a confirmed value.
 */
import { get, all, run, now, uid } from '../db.mjs'
import { audit } from '../db.mjs'

export const AFFILIATIONS = ['project_staff', 'business', 'vendor', 'partner']

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

export function normalizeName(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 40)
}

export function normalizeContact(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').trim().slice(0, 80)
}

function samePerson(row, input) {
  if (normalizeName(row.name) !== normalizeName(input.name)) return false
  const email = normalizeContact(input.email || input.contact?.email)
  const phone = normalizeContact(input.phone || input.contact?.phone)
  if (email && normalizeContact(row.email) && email !== normalizeContact(row.email)) return false
  if (phone && normalizeContact(row.phone) && phone !== normalizeContact(row.phone)) return false
  return true
}

export function listStakeholders(projectId) {
  return all('SELECT * FROM stakeholders WHERE project_id = ? ORDER BY confirmed DESC, name ASC', projectId).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    position: row.position || '',
    affiliation: row.affiliation || '',
    orgId: row.org_id || null,
    company: row.company || '',
    contact: { email: row.email || '', phone: row.phone || '', tel: row.tel || '', im: JSON.parse(row.im_json || '[]') },
    responsibility: row.responsibility || '',
    type: row.type || '',
    source: row.source || '',
    sources: JSON.parse(row.sources_json || '[]'),
    aliases: JSON.parse(row.aliases_json || '[]'),
    ambiguous: row.ambiguous === 1,
    confirmed: row.confirmed === 1,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  }))
}

export function getStakeholder(id) {
  return get('SELECT * FROM stakeholders WHERE id = ?', id) || null
}

/**
 * Register (or refresh) a person. Returns `{stakeholder, created, conflict}`.
 */
export function registerStakeholder(projectId, input = {}, { actorId = null, source = 'manual', force = false } = {}) {
  const name = normalizeName(input.name)
  if (!name) fail(400, '干系人姓名不能为空', 'STAKEHOLDER_NAME_REQUIRED')
  const rows = all('SELECT * FROM stakeholders WHERE project_id = ? AND name = ?', projectId, name)
  const email = normalizeContact(input.email || input.contact?.email)
  const phone = normalizeContact(input.phone || input.contact?.phone)
  const match = rows.find((row) => samePerson(row, { name, email, phone }))

  if (match) {
    if (match.confirmed === 1 && !force) {
      run('UPDATE stakeholders SET last_seen_at = ? WHERE id = ?', now(), match.id)
      return { stakeholder: listStakeholders(projectId).find((item) => item.id === match.id), created: false, conflict: false }
    }
    const patch = {}
    if (!match.position && input.position) patch.position = String(input.position).slice(0, 60)
    if (!match.affiliation && input.affiliation) patch.affiliation = String(input.affiliation).slice(0, 30)
    if (!match.company && input.company) patch.company = String(input.company).slice(0, 120)
    if (!match.email && email) patch.email = email
    if (!match.phone && phone) patch.phone = phone
    if (!match.responsibility && input.responsibility) patch.responsibility = String(input.responsibility).slice(0, 200)
    const sources = JSON.parse(match.sources_json || '[]')
    if (!sources.includes(source)) sources.push(source)
    const columns = Object.keys(patch)
    const timestamp = now()
    run(
      `UPDATE stakeholders SET ${columns.map((column) => `${column} = ?`).join(', ')}${columns.length ? ', ' : ''}
        sources_json = ?, last_seen_at = ? WHERE id = ?`,
      ...columns.map((column) => patch[column]), JSON.stringify(sources), timestamp, match.id,
    )
    for (const column of columns) {
      run('INSERT INTO stakeholder_history (id, stakeholder_id, field, before, after, actor_id, created_at) VALUES (?,?,?,?,?,?,?)',
        uid('SH-'), match.id, column, match[column] || null, patch[column], actorId, timestamp)
    }
    return { stakeholder: listStakeholders(projectId).find((item) => item.id === match.id), created: false, conflict: false }
  }

  const timestamp = now()
  const id = uid('STK-')
  run(
    `INSERT INTO stakeholders (id, project_id, name, position, affiliation, org_id, company, email, phone, tel, im_json,
      responsibility, type, source, sources_json, aliases_json, ambiguous, first_seen_at, last_seen_at, confirmed)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,0)`,
    id, projectId, name, String(input.position || '').slice(0, 60), String(input.affiliation || '').slice(0, 30),
    input.orgId || null, String(input.company || '').slice(0, 120), email, phone, normalizeContact(input.tel),
    JSON.stringify(Array.isArray(input.im) ? input.im : []), String(input.responsibility || '').slice(0, 200),
    String(input.type || '').slice(0, 30), source, JSON.stringify([source]), JSON.stringify([]), timestamp, timestamp,
  )
  audit({ projectId, userId: actorId, action: 'stakeholder.create', objectType: 'stakeholder', objectId: id, before: null, after: { name } })
  return { stakeholder: listStakeholders(projectId).find((item) => item.id === id), created: true, conflict: rows.length > 0 }
}

export function confirmStakeholder(projectId, id, { actorId = null } = {}) {
  const row = get('SELECT * FROM stakeholders WHERE id = ? AND project_id = ?', id, projectId)
  if (!row) fail(404, '干系人不存在', 'STAKEHOLDER_NOT_FOUND')
  run('UPDATE stakeholders SET confirmed = 1, ambiguous = 0, last_seen_at = ? WHERE id = ?', now(), id)
  run('INSERT INTO stakeholder_history (id, stakeholder_id, field, before, after, actor_id, created_at) VALUES (?,?,?,?,?,?,?)',
    uid('SH-'), id, 'confirmed', String(row.confirmed), '1', actorId, now())
  return listStakeholders(projectId).find((item) => item.id === id)
}

/**
 * Called from requirement registration, clarification, roles and iteration
 * roles. Never throws: registration must not break the calling flow.
 */
export function rememberPerson(projectId, person, source) {
  try {
    if (!person || !person.name) return null
    const result = registerStakeholder(projectId, {
      name: person.name,
      position: person.position || person.title || '',
      company: person.enterprise || person.company || '',
      phone: person.phone || person.contact?.phone || '',
      email: person.email || person.contact?.email || '',
      affiliation: person.affiliation || 'business',
    }, { source })
    return result.stakeholder?.id || null
  } catch {
    return null
  }
}
