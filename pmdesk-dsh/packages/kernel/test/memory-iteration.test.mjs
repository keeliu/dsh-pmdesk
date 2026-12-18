/**
 * P2 of the project-memory sub-change: iteration memory (kind=iteration bound
 * to an iteration) and launch write-backs carrying iterationId + change reason.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
process.env.PMDESK_SKIP_SEED = '1'
const { api, store } = await import('./helpers.mjs')
const { transitionRequirement } = await import('../src/server/services/status.mjs')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })
const { get, run } = store

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 10))

let projectSeq = 0
async function fixtureProject() {
  projectSeq += 1
  const created = await call('POST', '/projects', { name: `迭代记忆项目 ${projectSeq}`, code: `ITER${projectSeq}` }, 'admin')
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return { id: created.body.project.id }
}

async function fixtureApplication(projectId, name = '报表中心') {
  const created = await call('POST', `/projects/${projectId}/applications`, { name })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.application
}

let iterationSeq = 0
async function fixtureIteration(projectId, name = '迭代一') {
  iterationSeq += 1
  const id = `IT-${Date.now()}-${iterationSeq}`
  run('INSERT INTO iterations (id, project_id, name, goal, status, created_at) VALUES (?,?,?,?,?,?)',
    id, projectId, name, '验证迭代记忆', 'active', new Date().toISOString())
  return get('SELECT * FROM iterations WHERE id = ?', id)
}

async function fixtureRequirement(projectId, { appId = null, functions = [], iterationId = null } = {}) {
  const created = await call('POST', `/projects/${projectId}/requirements`, { title: '迭代回写需求' })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.requirement.id
  run('UPDATE requirements SET analysis_fields_json = ?, involved_apps_json = ?, iteration_id = ? WHERE id = ?',
    JSON.stringify({ functions }), JSON.stringify(appId ? [appId] : []), iterationId, id)
  run('INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    `RV-${id}`, id, 3, '{}', '测试分析版本', null, new Date().toISOString())
  return get('SELECT * FROM requirements WHERE id = ?', id)
}

function iterationFact(project, iteration, statement) {
  return {
    kind: 'iteration', factType: 'decided', subject: '迭代调整', predicate: '为', object: '延期',
    statement, iterationId: iteration.id,
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: `M-${statement.slice(0, 4)}`, quote: statement },
  }
}

// --- P2: iteration memory -----------------------------------------------------

test('iteration facts bind to an iteration and filter by iterationId', async () => {
  const project = await fixtureProject()
  const iterationA = await fixtureIteration(project.id, '迭代一')
  const iterationB = await fixtureIteration(project.id, '迭代二')

  const statement = `本轮迭代延期一周-${project.id}`
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [iterationFact(project, iterationA, statement)] })
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body))
  assert.equal(proposed.body.items[0].iterationId, iterationA.id)
  const row = get('SELECT * FROM memory_facts WHERE id = ?', proposed.body.items[0].id)
  assert.equal(row.iteration_id, iterationA.id)
  assert.equal(row.kind, 'iteration')

  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [proposed.body.items[0].id], decision: 'adopt' })
  const filtered = await call('GET', `/projects/${project.id}/memory/facts`, {}, 'pm', { iterationId: iterationA.id, status: 'confirmed' })
  assert.equal(filtered.status, 200, JSON.stringify(filtered.body))
  assert.ok(filtered.body.items.some((item) => item.id === proposed.body.items[0].id))
  const other = await call('GET', `/projects/${project.id}/memory/facts`, {}, 'pm', { iterationId: iterationB.id })
  assert.ok(!other.body.items.some((item) => item.id === proposed.body.items[0].id))

  // non-iteration facts may carry an iterationId as source context
  const decision = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'decision', factType: 'decided', statement: `迭代一范围调整决策-${project.id}`, iterationId: iterationA.id,
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-DEC', quote: `迭代一范围调整决策-${project.id}` },
  }] })
  assert.equal(decision.status, 201, JSON.stringify(decision.body))
  assert.equal(decision.body.items[0].iterationId, iterationA.id)
})

test('iteration facts reject product/user scope, missing and foreign iterations', async () => {
  const project = await fixtureProject()
  const other = await fixtureProject()
  const iteration = await fixtureIteration(project.id)
  const foreign = await fixtureIteration(other.id)

  const before = get("SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ? AND kind = 'iteration'", project.id).c

  const productScoped = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    scope: 'product', kind: 'iteration', factType: 'decided', statement: `产品级迭代事实-${project.id}`,
    iterationId: iteration.id, applicationId: 'APP-X',
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-P', quote: `产品级迭代事实-${project.id}` },
  }] })
  assert.equal(productScoped.status, 400, JSON.stringify(productScoped.body))
  assert.equal(productScoped.body.code, 'FACT_ITERATION_SCOPE_INVALID')

  const userScoped = await call('POST', '/memory/user', { facts: [{
    scope: 'user', kind: 'iteration', factType: 'decided', statement: `用户级迭代事实-${project.id}`,
    iterationId: iteration.id,
    source: { type: 'session', sessionId: 'S-USER-ITER', messageId: 'M-U', quote: `用户级迭代事实-${project.id}` },
  }] })
  assert.equal(userScoped.status, 400, JSON.stringify(userScoped.body))
  assert.equal(userScoped.body.code, 'FACT_ITERATION_SCOPE_INVALID')

  const missingId = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'iteration', factType: 'decided', statement: `缺迭代编号-${project.id}`,
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-N', quote: `缺迭代编号-${project.id}` },
  }] })
  assert.equal(missingId.status, 400, JSON.stringify(missingId.body))
  assert.equal(missingId.body.code, 'FACT_ITERATION_REQUIRED')

  const foreignId = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'iteration', factType: 'decided', statement: `外部迭代事实-${project.id}`, iterationId: foreign.id,
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-F', quote: `外部迭代事实-${project.id}` },
  }] })
  assert.equal(foreignId.status, 404, JSON.stringify(foreignId.body))
  assert.equal(foreignId.body.code, 'FACT_ITERATION_NOT_FOUND')

  const after = get("SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ? AND kind = 'iteration'", project.id).c
  assert.equal(after, before, 'rejected candidates never touch the facts table')
})

// --- P2: launch write-back with iteration binding ------------------------------

test('release write-back carries iterationId; list filters by iteration', async () => {
  const project = await fixtureProject()
  const iteration = await fixtureIteration(project.id, '迭代三')
  const app = await fixtureApplication(project.id)
  const req = await fixtureRequirement(project.id, {
    appId: app.id,
    functions: [{ id: 'FUN-I1', name: '迭代报表', appId: app.id }],
    iterationId: iteration.id,
  })
  run('UPDATE requirements SET status = ? WHERE id = ?', '待上线发版', req.id)
  const moved = transitionRequirement({ req: get('SELECT * FROM requirements WHERE id = ?', req.id), to: '全国推广中', actorId: 'U-LOCAL' })
  assert.equal(moved.ok, true, JSON.stringify(moved))
  await flushMicrotasks()

  const listed = await call('GET', `/projects/${project.id}/memory/writebacks`, {}, 'pm', { requirementId: req.id })
  assert.equal(listed.status, 200, JSON.stringify(listed.body))
  assert.equal(listed.body.writebacks.length, 1)
  const proposal = listed.body.writebacks[0]
  assert.equal(proposal.iterationId, iteration.id)
  assert.equal(proposal.version, 3)
  assert.ok(proposal.facts.every((fact) => fact.iterationId === iteration.id))
  const factRow = get('SELECT * FROM memory_facts WHERE id = ?', proposal.facts[0].id)
  assert.equal(factRow.iteration_id, iteration.id)

  const byIteration = await call('GET', `/projects/${project.id}/memory/writebacks`, {}, 'pm', { iterationId: iteration.id })
  assert.ok(byIteration.body.writebacks.some((item) => item.id === proposal.id))
  const wrongIteration = await call('GET', `/projects/${project.id}/memory/writebacks`, {}, 'pm', { iterationId: 'IT-NOPE' })
  assert.ok(!wrongIteration.body.writebacks.some((item) => item.id === proposal.id))

  // confirming keeps the facts iteration-bound and updates the feature index
  const confirmed = await call('POST', `/projects/${project.id}/memory/writebacks/${proposal.id}/decide`, { decision: 'confirm' })
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
  assert.equal(get('SELECT iteration_id FROM memory_facts WHERE id = ?', proposal.facts[0].id).iteration_id, iteration.id)
  assert.ok(get("SELECT id FROM application_features WHERE application_id = ? AND name = '迭代报表'", app.id))
})

test('explicit write-back records the change reason; orphan iteration falls back safely', async () => {
  const project = await fixtureProject()
  const iteration = await fixtureIteration(project.id, '迭代四')
  const app = await fixtureApplication(project.id)
  const req = await fixtureRequirement(project.id, {
    appId: app.id,
    functions: [{ id: 'FUN-I2', name: '原因报表', appId: app.id }],
    iterationId: iteration.id,
  })
  // status set directly: the release-transition hook is not involved here
  run('UPDATE requirements SET status = ? WHERE id = ?', '全国推广中', req.id)
  const generated = await call('POST', `/projects/${project.id}/memory/writebacks`, { requirementId: req.id, reason: '迭代范围调整后上线' })
  assert.equal(generated.status, 200, JSON.stringify(generated.body))
  assert.equal(generated.body.writeback.iterationId, iteration.id)
  assert.equal(generated.body.writeback.reason, '迭代范围调整后上线')
  assert.equal(generated.body.writeback.requirementCode, req.code || req.id)

  // orphan iteration_id: proposal still generates without iteration binding
  const orphanReq = await fixtureRequirement(project.id, {
    appId: app.id,
    functions: [{ id: 'FUN-I3', name: '孤儿报表', appId: app.id }],
    iterationId: 'IT-MISSING',
  })
  run('UPDATE requirements SET status = ? WHERE id = ?', '全国推广中', orphanReq.id)
  const orphaned = await call('POST', `/projects/${project.id}/memory/writebacks`, { requirementId: orphanReq.id })
  assert.equal(orphaned.status, 200, JSON.stringify(orphaned.body))
  assert.equal(orphaned.body.writeback.iterationId, null)
  assert.ok(orphaned.body.writeback.facts.every((fact) => fact.iterationId === null))
})
