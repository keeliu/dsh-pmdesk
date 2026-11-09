import test from 'node:test'
import assert from 'node:assert/strict'
import { store, repo, identity, api } from './helpers.mjs'

function projectId() {
  identity.ensureBootstrap()
  return store.get('SELECT id FROM projects ORDER BY created_at LIMIT 1').id
}

async function call(method, pathname, body, role) {
  return api.handleApi({ method, pathname, body: body || {}, role: role || 'pm' })
}

test('the session binding is exposed as a plain id, not a row', async () => {
  const created = await call('POST', `/projects/${projectId()}/requirements`, { title: '库存预警看板' })
  const id = created.body.requirement.id
  const before = await call('GET', `/requirements/${id}`)
  assert.equal(before.body.sessionId, null)

  repo.bindSession(id, 'pmdesk-' + id, 'U-LOCAL')
  const after = await call('GET', `/requirements/${id}`)
  assert.equal(after.body.sessionId, 'pmdesk-' + id)
  assert.equal(repo.sessionIdOf(id), 'pmdesk-' + id)
})

test('the session list carries the requirement label', async () => {
  const created = await call('POST', `/projects/${projectId()}/requirements`, { title: '合同到期提醒' })
  const id = created.body.requirement.id
  repo.bindSession(id, 'pmdesk-' + id, 'U-LOCAL')
  const rows = repo.listSessions()
  const row = rows.find((item) => item.requirement_id === id)
  assert.ok(row)
  assert.equal(row.session_id, 'pmdesk-' + id)
  assert.equal(row.title, '合同到期提醒')
})
