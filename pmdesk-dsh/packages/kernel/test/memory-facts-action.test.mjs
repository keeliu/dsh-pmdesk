/**
 * Closed action propose_memory_facts: closed-list membership, pmdesk-memory
 * skill gating, agent-only source, the inserted/duplicates/conflicts/items
 * result contract on apply, and the proposed-only bookkeeping guarantee.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
process.env.PMDESK_SKIP_SEED = '1'
const { addMember, identity, proposals, repo, seedProject, seedUser, store } = await import('./helpers.mjs')
const { ACTION_NAMES } = await import('../src/server/services/actions-list.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')

const pm = seedUser()
const project = seedProject()
addMember(project.id, pm.id, 'pm')
const actor = identity.resolveActor('pm')

function loadSkill(slug) {
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    'EV-MFA-' + Math.random().toString(36).slice(2), project.id, null, 'skill-loaded', `加载技能 ${slug}`,
    JSON.stringify({ slug, version: '1.5.0', pack: 'test@1.5.0' }), new Date().toISOString(),
  )
}

const candidate = () => ({
  kind: 'decision',
  factType: 'decided',
  statement: '项目采用双周迭代',
  source: { type: 'document', relPath: '产品基线.md', quote: '项目采用双周迭代' },
})

function propose(facts) {
  return repo.createProposal({
    action: 'propose_memory_facts',
    payload: { projectId: project.id, facts },
    summary: '沉淀会话事实',
    actorId: actor.id,
    source: 'agent',
  })
}

const apply = (proposalId) => proposals.applyProposal({ proposalId, user: actor, role: 'pm' })

test('propose_memory_facts is in the closed action list', () => {
  assert.ok(ACTION_NAMES.includes('propose_memory_facts'))
})

test('the action is agent-only: page source is rejected with SKILL_REQUIRED', () => {
  assert.throws(
    () => repo.createProposal({
      action: 'propose_memory_facts',
      payload: { projectId: project.id, facts: [candidate()] },
      actorId: actor.id,
      source: 'page',
    }),
    (error) => error.code === 'SKILL_REQUIRED' && error.statusCode === 409,
  )
})

test('the action requires pmdesk-memory skill evidence in the session', () => {
  assert.throws(
    () => propose([candidate()]),
    (error) => error.code === 'SKILL_NOT_LOADED' && error.statusCode === 409,
  )
})

test('applying a proposal inserts candidate facts that stay proposed', () => {
  loadSkill('pmdesk-memory')
  const prop = propose([candidate()])
  assert.equal(prop.status, 'pending')

  const { proposal, result } = apply(prop.id)
  assert.equal(proposal.status, 'applied')
  assert.equal(result.projectId, project.id)
  assert.equal(result.inserted, 1)
  assert.equal(result.duplicates, 0)
  assert.equal(result.conflicts.length, 0)
  assert.equal(result.items.length, 1)

  const item = result.items[0]
  assert.equal(item.statement, '项目采用双周迭代')
  assert.ok(item.id, 'inserted items carry their fact id')

  const row = store.get('SELECT status FROM memory_facts WHERE id = ?', item.id)
  assert.equal(row.status, 'proposed', 'the action never confirms facts')
  const partition = memoryFacts.factPartition(project.id, {})
  assert.ok(partition.pendingCount >= 1)
  assert.ok(!partition.citable.some((fact) => fact.id === item.id), 'proposed facts are not citable')
})

test('resubmitting an identical fact is reported as a duplicate', () => {
  loadSkill('pmdesk-memory')
  const first = propose([candidate()])
  apply(first.id)
  const again = propose([candidate()])
  const { result } = apply(again.id)
  assert.equal(result.inserted, 0)
  assert.equal(result.duplicates, 1)
  assert.equal(result.items.length, 0)
})

test('facts without a statement fail the apply and write nothing', () => {
  loadSkill('pmdesk-memory')
  const before = store.get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ?', project.id).c
  const bad = propose([{ kind: 'decision', factType: 'decided', statement: '  ' }])
  assert.throws(
    () => apply(bad.id),
    (error) => error.code === 'FACT_STATEMENT_REQUIRED',
  )
  const after = store.get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ?', project.id).c
  assert.equal(after, before, 'invalid facts must not be written')
})
