/**
 * P1/P2 of the project-memory sub-change: fact version history, manual-zone
 * recompilation, fact/feature-index consistency repair, launch write-back
 * proposals (generate/confirm/reject), and org memory with dual approval.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
process.env.PMDESK_SKIP_SEED = '1'
const { api, store } = await import('./helpers.mjs')
const { transitionRequirement } = await import('../src/server/services/status.mjs')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })
const { get, run } = store

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 10))

let projectSeq = 0
async function fixtureProject() {
  projectSeq += 1
  const created = await call('POST', '/projects', { name: `P1P2 项目 ${projectSeq}`, code: `P1P2${projectSeq}` }, 'admin')
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return { id: created.body.project.id }
}

async function fixtureApplication(projectId, name = '报表中心') {
  const created = await call('POST', `/projects/${projectId}/applications`, { name })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.application
}

async function fixtureRequirement(projectId, { appId = null, functions = [] } = {}) {
  const created = await call('POST', `/projects/${projectId}/requirements`, { title: '上线回写需求' })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.requirement.id
  run('UPDATE requirements SET analysis_fields_json = ?, involved_apps_json = ? WHERE id = ?',
    JSON.stringify({ functions }), JSON.stringify(appId ? [appId] : []), id)
  run('INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    `RV-${id}`, id, 3, '{}', '测试分析版本', null, new Date().toISOString())
  return get('SELECT * FROM requirements WHERE id = ?', id)
}

function hashOf(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

// --- P1: fact version history ------------------------------------------------

test('fact history groups field edits into events and stays scoped', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'decision', factType: 'decided', subject: '迭代节奏', predicate: '为', object: '双周',
    statement: '项目采用双周迭代',
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-1', quote: '项目采用双周迭代' },
  }] }, 'pm')
  const factId = proposed.body.items[0].id

  const adopted = await call('POST', `/projects/${project.id}/memory/facts/decide`, {
    ids: [factId], decision: 'adopt',
    edits: { [factId]: { statement: '项目采用两周一次迭代', confidence: 0.9 } },
  })
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body))

  const history = await call('GET', `/projects/${project.id}/memory/facts/${factId}/history`)
  assert.equal(history.status, 200, JSON.stringify(history.body))
  assert.equal(history.body.fact.status, 'confirmed')
  assert.equal(history.body.fact.statement, '项目采用两周一次迭代')
  const statementChanges = history.body.events.flatMap((event) => event.changes).filter((change) => change.field === 'statement')
  assert.equal(statementChanges.length, 1)
  assert.equal(statementChanges[0].before, '项目采用双周迭代')
  assert.equal(statementChanges[0].after, '项目采用两周一次迭代')
  const statusChanges = history.body.events.flatMap((event) => event.changes).filter((change) => change.field === 'status')
  assert.equal(statusChanges[0].after, 'confirmed')

  const missing = await call('GET', `/projects/${project.id}/memory/facts/MFT-nope/history`)
  assert.equal(missing.status, 404)

  // user facts are not reachable through the project route
  const userProposed = await call('POST', '/memory/user', { facts: [{
    scope: 'user', kind: 'preference', factType: 'preference', subject: '输出语言', predicate: '为', object: '中文',
    statement: '偏好中文输出',
    source: { type: 'session', sessionId: 'S-2', messageId: 'M-2', quote: '偏好中文输出' },
  }] }, 'pm')
  const userFactId = userProposed.body.items[0].id
  await call('POST', '/memory/user/decide', { ids: [userFactId], decision: 'adopt' })
  const userHistory = await call('GET', `/memory/user/${userFactId}/history`)
  assert.equal(userHistory.status, 200, JSON.stringify(userHistory.body))
  assert.equal(userHistory.body.fact.scope, 'user')
  const projectLookup = await call('GET', `/projects/${project.id}/memory/facts/${userFactId}/history`)
  assert.equal(projectLookup.status, 404)
})

// --- P1: manual zone recompilation -------------------------------------------

test('manual zone imports as pending candidates without touching the machine zone', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'profile', factType: 'decided', statement: '项目画像事实',
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-1', quote: '项目画像事实' },
  }] })
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [proposed.body.items[0].id], decision: 'adopt' })

  const doc = get("SELECT * FROM project_memory_docs WHERE project_id = ? AND kind = 'facts' AND application_id IS NULL", project.id)
  assert.ok(doc, 'facts doc must exist')
  const filePath = path.resolve(get('SELECT workspace_path FROM projects WHERE id = ?', project.id).workspace_path, doc.rel_path)
  const content = fs.readFileSync(filePath, 'utf8')
  const withManual = `${content}\n<!-- manual:start -->\n- 人工补充：线下评审会每周三\n<!-- manual:end -->\n`
  fs.writeFileSync(filePath, withManual, 'utf8')
  run('UPDATE project_memory_docs SET content_hash = ? WHERE id = ?', hashOf(withManual), doc.id)

  const imported = await call('POST', `/projects/${project.id}/memory/facts/doc/import-manual`, {})
  assert.equal(imported.status, 200, JSON.stringify(imported.body))
  assert.ok(imported.body.imported >= 1, JSON.stringify(imported.body))
  const pending = await call('GET', `/projects/${project.id}/memory/facts`, {}, 'pm', { status: 'proposed' })
  assert.ok(pending.body.items.some((item) => item.statement.includes('人工补充')))
  const after = fs.readFileSync(filePath, 'utf8')
  assert.ok(after.includes('<!-- manual:start -->'), 'machine zone render keeps the manual zone')
})

// --- P1: fact / feature-index consistency ------------------------------------

test('consistency check detects and repairs fact-feature drift', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project.id)
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    scope: 'product', applicationId: app.id, kind: 'baseline', factType: 'implemented',
    subject: '数据导出', predicate: '已实现', statement: '报表中心支持数据导出',
    source: { type: 'output', evidence: 'baseline' },
  }] })
  const factId = proposed.body.items[0].id
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [factId], decision: 'adopt' })
  const feature = get('SELECT * FROM application_features WHERE fact_id = ?', factId)
  assert.ok(feature, 'adopting an implemented product fact creates a feature row')

  const clean = await call('GET', `/projects/${project.id}/memory/consistency`)
  assert.equal(clean.status, 200, JSON.stringify(clean.body))
  assert.equal(clean.body.total, 0, JSON.stringify(clean.body.items))

  // 1. feature row deleted -> fact_missing_feature, fix re-creates it
  run('DELETE FROM application_features WHERE id = ?', feature.id)
  const drift1 = await call('GET', `/projects/${project.id}/memory/consistency`)
  assert.ok(drift1.body.items.some((item) => item.type === 'fact_missing_feature' && item.factId === factId))
  const fixed1 = await call('POST', `/projects/${project.id}/memory/consistency`, {}, 'pm')
  assert.equal(fixed1.status, 200, JSON.stringify(fixed1.body))
  assert.ok(get('SELECT id FROM application_features WHERE fact_id = ?', factId))

  // 2. feature row pointing at a superseded fact -> feature_fact_superseded
  await call('POST', `/projects/${project.id}/memory/facts/${factId}/supersede`, {})
  run("UPDATE application_features SET fact_id = ?, status = 'implemented' WHERE application_id = ?", factId, app.id)
  const drift2 = await call('GET', `/projects/${project.id}/memory/consistency`)
  assert.ok(drift2.body.items.some((item) => item.type === 'feature_fact_superseded'), JSON.stringify(drift2.body.items))
  const fixed2 = await call('POST', `/projects/${project.id}/memory/consistency`, {}, 'pm')
  assert.equal(fixed2.status, 200, JSON.stringify(fixed2.body))
  const parked = get('SELECT * FROM application_features WHERE application_id = ?', app.id)
  assert.equal(parked.status, 'pending')
  assert.equal(parked.fact_id, null)

  // 3. implemented feature with neither fact nor baseline -> feature_evidence_missing
  run(`INSERT INTO application_features (id, project_id, application_id, name, description, status, source_ref, fact_id, baseline_version, content_hash, created_at, updated_at)
       VALUES ('AFT-NO-EVIDENCE', ?, ?, '无据功能', '', 'implemented', 'test', NULL, NULL, 'x', ?, ?)`,
    project.id, app.id, new Date().toISOString(), new Date().toISOString())
  const drift3 = await call('GET', `/projects/${project.id}/memory/consistency`)
  assert.ok(drift3.body.items.some((item) => item.type === 'feature_evidence_missing' && item.featureId === 'AFT-NO-EVIDENCE'))
  await call('POST', `/projects/${project.id}/memory/consistency`, {}, 'pm')
  assert.equal(get("SELECT status FROM application_features WHERE id = 'AFT-NO-EVIDENCE'").status, 'pending')

  // fixing is pm/admin only
  const denied = await call('POST', `/projects/${project.id}/memory/consistency`, {}, 'developer')
  assert.equal(denied.status, 403)
})

// --- P1: launch write-back ----------------------------------------------------

test('release transition generates a write-back proposal; confirm adopts facts and features', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project.id)
  const req = await fixtureRequirement(project.id, {
    appId: app.id,
    functions: [{ id: 'FUN-1', name: '报表导出', appId: app.id, moduleId: 'MOD-1', ui: '一键导出' }],
  })
  run('UPDATE requirements SET status = ? WHERE id = ?', '待上线发版', req.id)
  const moved = transitionRequirement({ req: get('SELECT * FROM requirements WHERE id = ?', req.id), to: '全国推广中', actorId: 'U-LOCAL' })
  assert.equal(moved.ok, true, JSON.stringify(moved))
  await flushMicrotasks()

  const listed = await call('GET', `/projects/${project.id}/memory/writebacks`, {}, 'pm', { requirementId: req.id })
  assert.equal(listed.status, 200, JSON.stringify(listed.body))
  assert.equal(listed.body.writebacks.length, 1)
  const proposal = listed.body.writebacks[0]
  assert.equal(proposal.status, 'proposed')
  assert.equal(proposal.version, 3)
  assert.ok(proposal.facts.some((fact) => fact.factType === 'pending' && fact.statement.includes('报表导出')))
  assert.ok(proposal.features.some((item) => item.name === '报表导出' && item.changeType === 'new'))

  // regenerating returns the same open proposal instead of duplicating
  const again = await call('POST', `/projects/${project.id}/memory/writebacks`, { requirementId: req.id })
  assert.equal(again.status, 200, JSON.stringify(again.body))
  assert.equal(again.body.existing, true)
  assert.equal(again.body.writeback.id, proposal.id)

  const confirmed = await call('POST', `/projects/${project.id}/memory/writebacks/${proposal.id}/decide`, { decision: 'confirm' })
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
  assert.equal(confirmed.body.writeback.status, 'confirmed')
  const factRow = get('SELECT * FROM memory_facts WHERE id = ?', proposal.facts[0].id)
  assert.equal(factRow.status, 'confirmed')
  assert.equal(factRow.fact_type, 'implemented')
  assert.ok(JSON.parse(factRow.source_json).evidence === 'requirement', 'implemented facts cite the requirement evidence')
  const featureRow = get("SELECT * FROM application_features WHERE application_id = ? AND name = '报表导出'", app.id)
  assert.ok(featureRow, 'confirming the write-back creates the feature index row')
  assert.equal(featureRow.status, 'implemented')

  // generating and confirming is pm/admin only
  const denied = await call('POST', `/projects/${project.id}/memory/writebacks`, { requirementId: req.id }, 'developer')
  assert.equal(denied.status, 403)
})

test('write-back rejection keeps facts out of the index and records the reason', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project.id)
  const req = await fixtureRequirement(project.id, {
    appId: app.id,
    functions: [{ id: 'FUN-2', name: '定时报表', appId: app.id }],
  })
  run('UPDATE requirements SET status = ? WHERE id = ?', '待上线发版', req.id)
  const moved = transitionRequirement({ req: get('SELECT * FROM requirements WHERE id = ?', req.id), to: '全国推广中', actorId: 'U-LOCAL' })
  assert.equal(moved.ok, true, JSON.stringify(moved))
  await flushMicrotasks()

  const listed = await call('GET', `/projects/${project.id}/memory/writebacks`, {}, 'pm', { requirementId: req.id })
  const proposal = listed.body.writebacks[0]
  const rejected = await call('POST', `/projects/${project.id}/memory/writebacks/${proposal.id}/decide`, {
    decision: 'reject', reason: '功能并入现有模块，不单独回写',
  })
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body))
  assert.equal(rejected.body.writeback.status, 'rejected')
  assert.equal(rejected.body.writeback.reason, '功能并入现有模块，不单独回写')
  const factRow = get('SELECT * FROM memory_facts WHERE id = ?', proposal.facts[0].id)
  assert.equal(factRow.status, 'rejected')
  const featureRow = get("SELECT * FROM application_features WHERE name = '定时报表'")
  assert.equal(featureRow, undefined, 'rejected write-backs never touch the feature index')
})

test('release without a confirmed impact surface produces no proposal', async () => {
  const project = await fixtureProject()
  const req = await fixtureRequirement(project.id, { appId: null, functions: [] })
  run('UPDATE requirements SET status = ? WHERE id = ?', '待上线发版', req.id)
  const moved = transitionRequirement({ req: get('SELECT * FROM requirements WHERE id = ?', req.id), to: '全国推广中', actorId: 'U-LOCAL' })
  assert.equal(moved.ok, true, JSON.stringify(moved))
  await flushMicrotasks()
  const listed = await call('GET', `/projects/${project.id}/memory/writebacks`, {}, 'pm', { requirementId: req.id })
  assert.equal(listed.body.writebacks.length, 0)
})

// --- P2: org memory with dual approval ---------------------------------------

async function confirmedProjectFact(project, statement = '项目采用双周迭代') {
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'decision', factType: 'decided', statement,
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-ORG', quote: statement },
  }] })
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [proposed.body.items[0].id], decision: 'adopt' })
  return get('SELECT * FROM memory_facts WHERE id = ?', proposed.body.items[0].id)
}

test('org memory: pm proposes, admin approves, members read, guests denied', async () => {
  const project = await fixtureProject()
  const fact = await confirmedProjectFact(project)

  const published = await call('POST', '/memory/org/publish', { factIds: [fact.id], note: '团队通用规范' }, 'pm')
  assert.equal(published.status, 200, JSON.stringify(published.body))
  assert.equal(published.body.published, 1)
  const publishRow = get('SELECT * FROM memory_org_publishes WHERE fact_id = ?', fact.id)
  assert.equal(publishRow.status, 'proposed')
  assert.equal(publishRow.published_by_role, 'pm')

  // the same fact cannot be published again while open
  const again = await call('POST', '/memory/org/publish', { factIds: [fact.id] }, 'pm')
  assert.equal(again.body.published, 0)
  assert.equal(again.body.skipped[0].reason, '该事实已有待审批或已发布的记录')

  // approval is admin-only: pm cannot approve their own proposal
  const pmApprove = await call('POST', `/memory/org/publishes/${publishRow.id}/decide`, { decision: 'approve' }, 'pm')
  assert.equal(pmApprove.status, 403)

  // guests cannot see org memory at all
  const guestList = await call('GET', '/memory/org', {}, 'guest')
  assert.equal(guestList.status, 403)

  const approved = await call('POST', `/memory/org/publishes/${publishRow.id}/decide`, { decision: 'approve' }, 'admin')
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  assert.equal(approved.body.status, 'approved')
  assert.equal(approved.body.approvedByRole, 'admin')

  const orgFacts = await call('GET', '/memory/org', {}, 'pm')
  assert.equal(orgFacts.status, 200)
  assert.ok(orgFacts.body.facts.some((item) => item.factId === fact.id))
})

test('org memory: dual approval blocks admin self-approval; reject and withdraw keep audit', async () => {
  const project = await fixtureProject()
  const fact = await confirmedProjectFact(project, '管理员发起的组织规范')

  const published = await call('POST', '/memory/org/publish', { factIds: [fact.id] }, 'admin')
  assert.equal(published.status, 200, JSON.stringify(published.body))
  const row = get('SELECT * FROM memory_org_publishes WHERE fact_id = ?', fact.id)
  const selfApprove = await call('POST', `/memory/org/publishes/${row.id}/decide`, { decision: 'approve' }, 'admin')
  assert.equal(selfApprove.status, 409)
  assert.equal(selfApprove.body.code, 'ORG_DUAL_APPROVAL')

  // admin withdraws the stuck record, pm re-proposes, admin rejects
  const withdrawn = await call('POST', '/memory/org/withdraw', { ids: [row.id] }, 'admin')
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body))
  assert.equal(get('SELECT status FROM memory_org_publishes WHERE id = ?', row.id).status, 'withdrawn')

  const republished = await call('POST', '/memory/org/publish', { factIds: [fact.id] }, 'pm')
  assert.equal(republished.body.published, 1)
  const row2 = get("SELECT * FROM memory_org_publishes WHERE fact_id = ? AND status = 'proposed'", fact.id)
  const rejected = await call('POST', `/memory/org/publishes/${row2.id}/decide`, { decision: 'reject', reason: '内容需要更新' }, 'admin')
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body))
  assert.equal(rejected.body.status, 'rejected')
  assert.equal(rejected.body.reason, '内容需要更新')
  const orgFacts = await call('GET', '/memory/org', {}, 'pm')
  assert.ok(!orgFacts.body.facts.some((item) => item.factId === fact.id), 'rejected publishes never become visible')
})

test('org memory: proposals are rejected unless confirmed; suggestions never auto-upgrade', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, { facts: [{
    kind: 'decision', factType: 'decided', statement: '尚未确认的规范',
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-ORG', quote: '尚未确认的规范' },
  }] })
  const pendingFactId = proposed.body.items[0].id
  const attempt = await call('POST', '/memory/org/publish', { factIds: [pendingFactId] }, 'pm')
  assert.equal(attempt.body.published, 0)
  assert.equal(attempt.body.skipped[0].reason, '只有已确认事实可以发布')

  // two similar confirmed user facts -> suggestion group, but zero publishes
  const subject = `输出语言偏好-${project.id}`
  for (const statement of ['输出使用中文', '输出使用简体中文']) {
    const userProposed = await call('POST', '/memory/user', { facts: [{
      scope: 'user', kind: 'preference', factType: 'preference', subject, predicate: '为',
      statement, source: { type: 'session', sessionId: 'S-ORG', messageId: 'M-ORG', quote: statement },
    }] })
    await call('POST', '/memory/user/decide', { ids: [userProposed.body.items[0].id], decision: 'adopt' })
  }
  const suggestions = await call('GET', '/memory/org/suggestions', {}, 'pm')
  assert.equal(suggestions.status, 200, JSON.stringify(suggestions.body))
  assert.ok(suggestions.body.suggestions.some((group) => group.subject === subject && group.count === 2))
  const publishes = await call('GET', '/memory/org/publishes', {}, 'admin')
  assert.ok(!publishes.body.items.some((item) => item.statement.includes('输出使用')), 'suggestions must never auto-upgrade into publishes')
})
