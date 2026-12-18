/**
 * Session harvest state (ai-orchestration「会话事实采集与蒸馏」P1, kernel part):
 * session binding, quote verification, message persistence and the
 * move-forward-only watermark.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { addMember, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-MHV', name: '采集产品', role: 'pm' })
const project = seedProject({ id: 'PRJ-MHV', code: 'MHV', name: '采集项目' })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const memoryHarvest = await import('../src/server/services/memory-harvest.mjs')

const requirement = seedRequirement(project, { title: '采集需求' })
store.run(
  'INSERT OR REPLACE INTO requirement_sessions (requirement_id, session_id, created_at, created_by) VALUES (?,?,?,?)',
  requirement.id, 'SES-MHV-REQ', store.now(), pm.id,
)

test('verifySessionQuote accepts a contiguous substring after newline normalization', () => {
  const ok = memoryHarvest.verifySessionQuote(' 客户资料\r\n统一由 CRM 维护 ', '客户资料\n统一由 CRM 维护，包括联系方式')
  assert.equal(ok.ok, true)
})

test('verifySessionQuote rejects quotes shorter than 4 collapsed chars', () => {
  const short = memoryHarvest.verifySessionQuote('  是  ', '这是消息正文')
  assert.deepEqual(short, { ok: false, reason: 'quote-too-short' })
})

test('verifySessionQuote rejects quotes that are not contiguous substrings', () => {
  const missing = memoryHarvest.verifySessionQuote('客户资料由 ERP 维护', '客户资料统一由 CRM 维护')
  assert.deepEqual(missing, { ok: false, reason: 'quote-not-found' })
})

test('sessionBinding resolves requirement sessions and project session prefixes', () => {
  const bound = memoryHarvest.sessionBinding('SES-MHV-REQ')
  assert.deepEqual(bound, { projectId: project.id, requirementId: requirement.id })

  const prefixed = memoryHarvest.sessionBinding('pmdesk-project-PRJ-MHV-ws-ab12cd34')
  assert.deepEqual(prefixed, { projectId: 'PRJ-MHV', requirementId: null })

  assert.equal(memoryHarvest.sessionBinding('some-random-session'), null)
  assert.equal(memoryHarvest.sessionBinding(''), null)
})

test('persistHarvestMessages is idempotent per (session, seq) and seeds a -1 watermark row', () => {
  const entries = [
    { seq: 3, messageId: 'M-1', turn: 1, role: 'user', text: '大家好' },
    { seq: 5, messageId: 'M-2', turn: 1, role: 'assistant', text: '收到' },
  ]
  memoryHarvest.persistHarvestMessages('SES-MHV-LOG', project.id, requirement.id, entries)
  memoryHarvest.persistHarvestMessages('SES-MHV-LOG', project.id, requirement.id, entries)
  const rows = store.all('SELECT * FROM session_message_log WHERE session_id = ? ORDER BY seq', 'SES-MHV-LOG')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((row) => row.seq), [3, 5])
  const watermark = memoryHarvest.harvestWatermark('SES-MHV-LOG')
  assert.equal(watermark.lastHarvestedSeq, -1)
})

test('advanceHarvestWatermark moves forward only', () => {
  memoryHarvest.advanceHarvestWatermark('SES-MHV-WM', project.id, requirement.id, 12)
  assert.equal(memoryHarvest.harvestWatermark('SES-MHV-WM').lastHarvestedSeq, 12)
  memoryHarvest.advanceHarvestWatermark('SES-MHV-WM', project.id, requirement.id, 8)
  assert.equal(memoryHarvest.harvestWatermark('SES-MHV-WM').lastHarvestedSeq, 12)
  memoryHarvest.advanceHarvestWatermark('SES-MHV-WM', project.id, requirement.id, 20)
  assert.equal(memoryHarvest.harvestWatermark('SES-MHV-WM').lastHarvestedSeq, 20)
})

test('harvestWatermark returns null for unknown sessions', () => {
  assert.equal(memoryHarvest.harvestWatermark('SES-MHV-NOPE'), null)
})
