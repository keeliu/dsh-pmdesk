import test from 'node:test'
import assert from 'node:assert/strict'
import { store, repo, identity, api, workspace } from './helpers.mjs'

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

test('a session id resolves back to its requirement, and unknown ids 404', async () => {
  const created = await call('POST', `/projects/${projectId()}/requirements`, { title: '客户合并去重' })
  const id = created.body.requirement.id
  repo.bindSession(id, 'pmdesk-' + id, 'U-LOCAL')

  const bound = await call('GET', `/sessions/pmdesk-${id}/requirement`)
  assert.equal(bound.status, 200)
  assert.equal(bound.body.requirementId, id)
  assert.equal(bound.body.title, '客户合并去重')
  assert.equal(bound.body.code, null)
  assert.equal(bound.body.statusLabel, '0-需求调研中')

  const missing = await call('GET', '/sessions/pmdesk-unknown/requirement')
  assert.equal(missing.status, 404)
  assert.equal(repo.requirementOfSession('pmdesk-unknown'), null)
})

test('the workbench route returns the same aggregate as the detail route', async () => {
  const created = await call('POST', `/projects/${projectId()}/requirements`, { title: '报价单导出' })
  const id = created.body.requirement.id
  const detail = await call('GET', `/requirements/${id}`)
  const workbench = await call('GET', `/requirements/${id}/workbench`)
  assert.equal(workbench.status, 200)
  assert.equal(workbench.body.requirement.id, id)
  assert.deepEqual(Object.keys(workbench.body).sort(), Object.keys(detail.body).sort())
  assert.ok(Array.isArray(workbench.body.transitions))
  assert.ok(Array.isArray(workbench.body.versions))
})

test('the kernel session/open fallback binds an idempotent session', async () => {
  const created = await call('POST', `/projects/${projectId()}/requirements`, { title: '发票抬头校验' })
  const id = created.body.requirement.id
  const opened = await call('POST', '/session/open', { requirementId: id })
  assert.equal(opened.status, 200)
  assert.equal(opened.body.sessionId, 'pmdesk-' + id)
  assert.equal(opened.body.reused, false)

  const again = await call('POST', '/session/open', { requirementId: id })
  assert.equal(again.body.sessionId, 'pmdesk-' + id)
  assert.equal(again.body.reused, true)

  const missing = await call('POST', '/session/open', { requirementId: 'R-nope' })
  assert.equal(missing.status, 404)
})

test('a custom workspace hashes into the session id and the bound cwd', async () => {
  const project = projectId()
  const requirement = await call('POST', `/projects/${project}/requirements`, { title: '工作区后缀会话' })
  const requirementId = requirement.body.requirement.id
  const beforeProjectId = workspace.sessionIdForProject(project)
  const beforeRequirementId = workspace.sessionIdForRequirement(project, requirementId)
  const custom = store.dataRoot + '/custom-workspace-session'
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', custom, project)
  try {
    const projectSession = workspace.sessionIdForProject(project)
    const requirementSession = workspace.sessionIdForRequirement(project, requirementId)
    assert.notEqual(projectSession, beforeProjectId)
    assert.notEqual(requirementSession, beforeRequirementId)
    assert.match(projectSession, /-ws-[0-9a-f]{8}$/)
    assert.match(requirementSession, /-ws-[0-9a-f]{8}$/)

    const opened = await call('POST', '/session/open', { requirementId })
    assert.equal(opened.status, 200)
    assert.equal(opened.body.sessionId, requirementSession)
    assert.equal(String(opened.body.cwd).replace(/\\/g, '/'), custom.replace(/\\/g, '/'))
  } finally {
    store.run('UPDATE projects SET workspace_path = NULL WHERE id = ?', project)
  }
})
