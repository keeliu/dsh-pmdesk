/**
 * Fact-level memory: candidate validation, truth rules, dedupe/conflict
 * grouping, confirm/reject with permissions, user-scope isolation, machine
 * zone rendering with manual zone preservation, external modification
 * detection, and the baseline -> feature index hook.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
process.env.PMDESK_SKIP_SEED = '1'
const { api, store } = await import('./helpers.mjs')
const memoryFacts = await import('../src/server/services/memory-facts.mjs')
const featureIndex = await import('../src/server/services/feature-index.mjs')
const harvest = await import('../src/server/services/memory-harvest.mjs')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })
const { run } = store

let projectSeq = 0
async function fixtureProject() {
  projectSeq += 1
  const created = await call('POST', '/projects', { name: `记忆项目 ${projectSeq}`, code: `MEMDEMO${projectSeq}` }, 'admin')
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.project.id
  const workspace = store.get('SELECT workspace_path FROM projects WHERE id = ?', id).workspace_path
  return { id, workspace }
}

async function fixtureApplication(project, overrides = {}) {
  const created = await call('POST', `/projects/${project.id}/applications`, { name: overrides.name || '订单中心', ...overrides })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.application
}

function proposeBody(facts) {
  return { facts }
}

/** A session source bound to the project but without host log rows: kept, unverified. */
function sessionSource(project, tag, quote) {
  return {
    type: 'session',
    sessionId: `pmdesk-project-${project.id}-ws-00000000`,
    messageId: `M-${tag}`,
    quote,
  }
}

test('candidate validation rejects bad scope, kind, fact type and missing statement', async () => {
  const project = await fixtureProject()
  const base = { kind: 'profile', factType: 'decided', statement: '项目采用双周迭代', source: { type: 'document', relPath: '产品基线.md', quote: '项目采用双周迭代' } }

  const badScope = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{ ...base, scope: 'team' }]))
  assert.equal(badScope.status, 400)
  assert.equal(badScope.body.code, 'FACT_SCOPE_INVALID')

  const badKind = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{ ...base, kind: 'mood' }]))
  assert.equal(badKind.status, 400)
  assert.equal(badKind.body.code, 'FACT_KIND_INVALID')

  const badType = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{ ...base, factType: 'wish' }]))
  assert.equal(badType.status, 400)
  assert.equal(badType.body.code, 'FACT_FACT_TYPE_INVALID')

  const empty = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{ ...base, statement: '  ' }]))
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'FACT_STATEMENT_REQUIRED')

  const noUrl = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{ ...base, source: { type: 'url' } }]))
  assert.equal(noUrl.status, 400)
  assert.equal(noUrl.body.code, 'FACT_SOURCE_URL_REQUIRED')

  const noPath = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{ ...base, source: { type: 'document' } }]))
  assert.equal(noPath.status, 400)
  assert.equal(noPath.body.code, 'FACT_SOURCE_PATH_REQUIRED')
})

test('truth rules: implemented needs evidence, no source forces pending', async () => {
  const project = await fixtureProject()

  const noEvidence = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'baseline', factType: 'implemented', statement: '订单中心已上线',
    source: { type: 'document', relPath: '产品基线.md', quote: '订单中心上线' },
  }]))
  assert.equal(noEvidence.status, 400)
  assert.equal(noEvidence.body.code, 'FACT_IMPLEMENTED_EVIDENCE')

  const noSource = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '没有来源的决策',
  }]))
  assert.equal(noSource.status, 400)
  assert.equal(noSource.body.code, 'FACT_SOURCE_REQUIRED')

  const pendingOk = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'pending', statement: '听说要做会员体系，待核实',
  }]))
  assert.equal(pendingOk.status, 201)
  assert.equal(pendingOk.body.inserted, 1)

  const withEvidence = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'baseline', factType: 'implemented', statement: '订单中心已上线',
    source: { type: 'document', relPath: '产品基线/产品基线.md', quote: '订单中心上线', evidence: 'baseline' },
  }]))
  assert.equal(withEvidence.status, 201)
  assert.equal(withEvidence.body.inserted, 1)
})

test('product facts bind to an application of the project; user scope rejects project binding', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project)

  const ok = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    scope: 'product', applicationId: app.id, kind: 'baseline', factType: 'implemented',
    statement: '订单中心支持订单导出', source: { type: 'document', relPath: '产品基线.md', evidence: 'baseline' },
  }]))
  assert.equal(ok.status, 201, JSON.stringify(ok.body))
  assert.equal(ok.body.inserted, 1)

  const foreign = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    scope: 'product', applicationId: 'APPX-NOPE', kind: 'baseline', factType: 'pending', statement: 'x',
  }]))
  assert.equal(foreign.status, 404)
  assert.equal(foreign.body.code, 'FACT_APPLICATION_NOT_FOUND')

  for (const binding of [{ projectId: project.id }, { applicationId: app.id }]) {
    try {
      memoryFacts.proposeFacts(project.id, 'U-LOCAL', 'pm', [{
        scope: 'user', ...binding, kind: 'preference', factType: 'preference',
        statement: '泄漏项目数据', source: { type: 'document', relPath: '产品基线.md' },
      }])
      assert.fail('expected FACT_USER_SCOPE_LEAK')
    } catch (error) {
      assert.equal(error.code, 'FACT_USER_SCOPE_LEAK')
    }
  }
})

test('duplicate candidates are deduped, rival statements form a conflict group', async () => {
  const project = await fixtureProject()
  const candidate = {
    kind: 'decision', factType: 'decided', subject: '迭代节奏', predicate: '采用',
    statement: '项目采用双周迭代', source: sessionSource(project, 'S1', '项目采用双周迭代'),
  }
  const first = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([candidate]))
  assert.equal(first.status, 201)
  assert.equal(first.body.inserted, 1)

  const again = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([candidate]))
  assert.equal(again.status, 201)
  assert.equal(again.body.inserted, 0)
  assert.equal(again.body.duplicates, 1)

  const rival = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'decision', factType: 'decided', subject: '迭代节奏', predicate: '采用',
    statement: '项目采用四周迭代', source: sessionSource(project, 'S2', '项目采用四周迭代'),
  }]))
  assert.equal(rival.status, 201)
  assert.equal(rival.body.inserted, 1)
  assert.ok(rival.body.conflicts.length >= 1)

  const conflicts = await call('GET', `/projects/${project.id}/memory/facts/conflicts`)
  assert.equal(conflicts.status, 200)
  const group = conflicts.body.conflicts.find((item) => item.items.some((row) => row.statement === '项目采用双周迭代'))
  assert.ok(group, 'conflict group should contain both statements')
  assert.equal(group.items.length, 2)
})

test('adopt and reject require project.edit; user facts require ownership', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'decision', factType: 'decided', statement: '网关走统一鉴权', source: sessionSource(project, 'S1', '网关走统一鉴权'),
  }]))
  const id = proposed.body.items[0].id

  const forbidden = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'viewer')
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.body.code, 'FORBIDDEN')

  const adopted = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'pm')
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body))
  assert.equal(adopted.body.confirmed, 1)
  const row = store.get('SELECT * FROM memory_facts WHERE id = ?', id)
  assert.equal(row.status, 'confirmed')
  assert.equal(row.confirmed_by, 'U-LOCAL')

  const history = store.all('SELECT * FROM memory_fact_history WHERE fact_id = ? ORDER BY created_at', id)
  assert.equal(history[0].field, 'status')
  assert.equal(history[0].after, 'confirmed')

  const rejectTarget = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'decision', factType: 'assumption', statement: '假设采购模块明年才上', source: sessionSource(project, 'S1', '假设采购模块明年才上'),
  }]))
  const rejectId = rejectTarget.body.items[0].id
  const rejected = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [rejectId], decision: 'reject' }, 'pm')
  assert.equal(rejected.status, 200)
  assert.equal(rejected.body.rejected, 1)
  assert.equal(store.get('SELECT status FROM memory_facts WHERE id = ?', rejectId).status, 'rejected')
})

test('batch decide is atomic: one stale id rejects the whole batch', async () => {
  const project = await fixtureProject()
  const first = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([
    { kind: 'profile', factType: 'decided', statement: '甲', source: sessionSource(project, 'A', '这是甲事实') },
    { kind: 'profile', factType: 'decided', statement: '乙', source: sessionSource(project, 'B', '这是乙事实') },
  ]))
  const [a, b] = first.body.items.map((item) => item.id)
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [a], decision: 'adopt' }, 'pm')

  const mixed = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [a, b], decision: 'adopt' }, 'pm')
  assert.equal(mixed.status, 409)
  assert.equal(mixed.body.code, 'FACT_NOT_PROPOSED')
  assert.equal(store.get('SELECT status FROM memory_facts WHERE id = ?', b).status, 'proposed', 'nothing in the batch may change')
})

test('adopt with edits records field-level history and re-renders', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'decision', factType: 'decided', subject: '发布窗口', statement: '每周三发布', source: sessionSource(project, 'S1', '每周三发布'),
  }]))
  const id = proposed.body.items[0].id

  const edited = await call('POST', `/projects/${project.id}/memory/facts/decide`, {
    ids: [id], decision: 'adopt', edits: { [id]: { statement: '每周四发布' } },
  }, 'pm')
  assert.equal(edited.status, 200)
  const row = store.get('SELECT * FROM memory_facts WHERE id = ?', id)
  assert.equal(row.statement, '每周四发布')
  assert.equal(row.status, 'confirmed')
  const change = store.all("SELECT * FROM memory_fact_history WHERE fact_id = ? AND field = 'statement'", id)
  assert.equal(change.length, 1)
  assert.equal(change[0].after, '每周四发布')
})

test('user scope: own facts only, delete and export formats', async () => {
  const proposed = await call('POST', '/memory/user', { facts: [{
    scope: 'user', kind: 'preference', factType: 'preference',
    statement: '偏好：需求文档用 Markdown 交付',
    source: { type: 'session', sessionId: 'S-1', messageId: 'M-1', quote: '需求文档用 Markdown 交付' },
  }] }, 'pm')
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body))
  const id = proposed.body.items[0].id

  const listed = await call('GET', '/memory/user')
  assert.equal(listed.status, 200)
  assert.equal(listed.body.facts.total, 1)
  assert.equal(listed.body.facts.items[0].id, id)

  const project = await fixtureProject()
  const viaProject = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'pm')
  assert.equal(viaProject.status, 404, 'project route must not reach user facts')

  const adopted = await call('POST', '/memory/user/decide', { ids: [id], decision: 'adopt' }, 'pm')
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body))
  assert.equal(adopted.body.confirmed, 1)

  assert.equal(memoryFacts.listUserFacts('U-OTHER').total, 0, 'other users see nothing')

  const json = await call('GET', '/memory/user/export')
  assert.equal(json.status, 200)
  assert.equal(json.body.format, 'json')
  assert.equal(json.body.count, 1)
  assert.ok(JSON.parse(json.body.content).some((item) => item.id === id))

  const md = await call('GET', '/memory/user/export', {}, 'pm', { format: 'md' })
  assert.equal(md.status, 200)
  assert.match(md.body.content, /偏好：需求文档用 Markdown 交付/)

  const removed = await call('DELETE', `/memory/user/${id}`)
  assert.equal(removed.status, 200)
  const row = store.get('SELECT * FROM memory_facts WHERE id = ?', id)
  assert.equal(row.status, 'superseded')
  assert.equal(memoryFacts.listUserFacts('U-LOCAL').total, 0)

  const missing = await call('DELETE', `/memory/user/${id}`)
  assert.equal(missing.status, 404)
})

test('machine zone renders with manual zone preserved', async () => {
  const project = await fixtureProject()
  const first = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '项目采用双周迭代', source: sessionSource(project, 'S1', '项目采用双周迭代'),
  }]))
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [first.body.items[0].id], decision: 'adopt' }, 'pm')

  const docPath = path.join(project.workspace, '项目记忆', '项目记忆.md')
  assert.ok(fs.existsSync(docPath), 'fact doc must be rendered')
  let content = fs.readFileSync(docPath, 'utf8')
  assert.match(content, /machine:start/)
  assert.match(content, /项目采用双周迭代/)

  content = content.replace('<!-- machine:end -->', '<!-- machine:end -->\n<!-- manual:start -->\n人工补充：不要删除这一行\n<!-- manual:end -->')
  fs.writeFileSync(docPath, content, 'utf8')
  // an in-app save keeps the stored hash in sync; only outside edits block rendering
  const docRow = store.get("SELECT id FROM project_memory_docs WHERE project_id = ? AND kind = 'facts' ORDER BY version DESC LIMIT 1", project.id)
  run('UPDATE project_memory_docs SET content_hash = ? WHERE id = ?', createHash('sha256').update(content, 'utf8').digest('hex'), docRow.id)

  const second = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'decision', factType: 'decided', statement: '接口联调在每周五', source: sessionSource(project, 'S2', '接口联调在每周五'),
  }]))
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [second.body.items[0].id], decision: 'adopt' }, 'pm')

  const updated = fs.readFileSync(docPath, 'utf8')
  assert.match(updated, /人工补充：不要删除这一行/, 'manual zone survives re-render')
  // decision facts render into the dedicated project doc, not the facts doc
  const decisionDoc = fs.readFileSync(path.join(project.workspace, '决策记录', '决策记录.md'), 'utf8')
  assert.match(decisionDoc, /接口联调在每周五/)
  assert.ok(!updated.includes('接口联调在每周五'))

  const status = await call('GET', `/projects/${project.id}/memory/facts/doc`)
  assert.equal(status.status, 200)
  assert.equal(status.body.externallyModified, false)
  assert.equal(status.body.counts.confirmed, 2)
})

test('external modification blocks overwrite and feeds the import flow', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '先渲染一次', source: sessionSource(project, 'S1', '先渲染一次'),
  }]))
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [proposed.body.items[0].id], decision: 'adopt' }, 'pm')

  const docPath = path.join(project.workspace, '项目记忆', '项目记忆.md')
  fs.writeFileSync(docPath, '系统外直接修改：新增一行事实\n', 'utf8')

  const blocked = memoryFacts.renderFactsDoc(project.id, null, { id: 'U-LOCAL', role: 'pm' })
  assert.equal(blocked.blocked, 'external-modified')

  const status = memoryFacts.factDocStatus(project.id, null)
  assert.equal(status.externallyModified, true)

  const imported = await call('POST', `/projects/${project.id}/memory/facts/doc/import-external`, {})
  assert.equal(imported.status, 200, JSON.stringify(imported.body))
  assert.ok(imported.body.imported >= 1)
  const pending = store.get(
    "SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ? AND status = 'proposed' AND fact_type = 'pending'",
    project.id,
  )
  assert.ok(pending.c >= 1, 'external lines become pending candidates')
})

test('baseline confirmation rebuilds the feature index', async () => {
  assert.equal(featureIndex.normalizeFeatureStatus('已实现'), 'implemented')
  assert.equal(featureIndex.normalizeFeatureStatus('implemented'), 'implemented')
  assert.equal(featureIndex.normalizeFeatureStatus('待核实'), 'pending')
  assert.equal(featureIndex.normalizeFeatureStatus('规划中'), 'planned')

  const project = await fixtureProject()
  const app = await fixtureApplication(project)
  fs.writeFileSync(path.join(app.workspacePath, '产品基线', '产品基线.md'), '# 订单中心基线\n')

  const draft = await call('POST', `/applications/${app.id}/baselines`, {
    contentPath: `应用管理/${app.code}/产品基线/产品基线.md`,
    features: [
      { name: '创建订单', status: 'implemented' },
      { name: '会员体系', status: '规划中' },
    ],
  })
  assert.equal(draft.status, 201, JSON.stringify(draft.body))
  const baselineId = draft.body.baselines[0].id

  const confirmed = await call('POST', `/applications/${app.id}/baselines/${baselineId}/confirm`)
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))

  const features = store.all('SELECT * FROM application_features WHERE application_id = ? ORDER BY name', app.id)
  assert.equal(features.length, 2)
  const byName = Object.fromEntries(features.map((row) => [row.name, row]))
  assert.equal(byName['创建订单'].status, 'implemented')
  assert.equal(byName['会员体系'].status, 'planned')
  assert.ok(features.every((row) => row.source_ref.includes('#v1') && row.fact_id === null))

  // re-confirming a later draft replaces only the baseline-driven rows
  const redraft = await call('POST', `/applications/${app.id}/baselines`, {
    contentPath: `应用管理/${app.code}/产品基线/产品基线.md`,
    features: [{ name: '创建订单', status: 'implemented' }],
  })
  const redraftId = redraft.body.baselines[0].id
  await call('POST', `/applications/${app.id}/baselines/${redraftId}/confirm`)
  const after = store.all('SELECT * FROM application_features WHERE application_id = ? ORDER BY name', app.id)
  assert.equal(after.length, 1)
  assert.equal(after[0].name, '创建订单')
  assert.ok(after[0].source_ref.includes('#v2'))
})

test('superseding a fact propagates to the feature index', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project)
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    scope: 'product', applicationId: app.id, kind: 'baseline', factType: 'implemented',
    subject: '订单导出', statement: '订单中心支持按日期区间导出订单',
    source: { type: 'document', relPath: '产品基线.md', quote: '订单导出', evidence: 'baseline' },
  }]))
  const id = proposed.body.items[0].id
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'pm')
  assert.ok(store.get('SELECT * FROM application_features WHERE fact_id = ?', id))

  const forbidden = await call('POST', `/projects/${project.id}/memory/facts/${id}/supersede`, {}, 'viewer')
  assert.equal(forbidden.status, 403)

  const superseded = await call('POST', `/projects/${project.id}/memory/facts/${id}/supersede`, {}, 'pm')
  assert.equal(superseded.status, 200, JSON.stringify(superseded.body))
  assert.equal(superseded.body.status, 'superseded')

  const feature = store.get('SELECT * FROM application_features WHERE name = ? AND application_id = ?', '订单导出', app.id)
  assert.equal(feature.status, 'pending', 'feature returns to pending once its fact is superseded')
  assert.equal(feature.fact_id, null)
  const history = store.all("SELECT * FROM memory_fact_history WHERE fact_id = ? AND field = 'status'", id)
  assert.equal(history[history.length - 1].after, 'superseded')
})

test('missing document sources mark facts source-missing and render the marker', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'decision', factType: 'decided', statement: '来源文件稍后会消失',
    source: { type: 'document', relPath: '产品基线/不存在的文件.md', quote: 'x' },
  }]))
  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [proposed.body.items[0].id], decision: 'adopt' }, 'pm')

  const status = await call('GET', `/projects/${project.id}/memory/facts/doc`)
  assert.equal(status.status, 200)
  const row = store.get('SELECT freshness FROM memory_facts WHERE id = ?', proposed.body.items[0].id)
  assert.equal(row.freshness, 'source-missing')
  const doc = fs.readFileSync(path.join(project.workspace, '决策记录', '决策记录.md'), 'utf8')
  assert.match(doc, /来源失效/)
})

test('confirmed product facts upsert implemented features and render the product doc', async () => {
  const project = await fixtureProject()
  const app = await fixtureApplication(project)

  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    scope: 'product', applicationId: app.id, kind: 'baseline', factType: 'implemented',
    subject: '订单导出', statement: '订单中心支持按日期区间导出订单',
    source: { type: 'document', relPath: '产品基线.md', quote: '订单导出', evidence: 'baseline' },
  }]))
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body))
  const id = proposed.body.items[0].id

  const adopted = await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'pm')
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body))

  const feature = store.get('SELECT * FROM application_features WHERE application_id = ? AND name = ?', app.id, '订单导出')
  assert.ok(feature, 'implemented product fact feeds the feature index')
  assert.equal(feature.status, 'implemented')
  assert.equal(feature.fact_id, id)
  assert.equal(feature.source_ref, `fact:${id}`)

  const docPath = path.join(project.workspace, '应用管理', app.code, '产品记忆.md')
  assert.ok(fs.existsSync(docPath))
  assert.match(fs.readFileSync(docPath, 'utf8'), /订单中心支持按日期区间导出订单/)

  const status = await call('GET', `/projects/${project.id}/memory/facts/doc`, {}, 'pm', { applicationId: app.id })
  assert.equal(status.status, 200)
  assert.equal(status.body.scope, 'product')
  assert.equal(status.body.counts.confirmed, 1)
})

// --- P1: session source verification -----------------------------------------

test('session sources missing locators are rejected with FACT_SESSION_SOURCE_UNVERIFIED', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '缺少会话定位',
    source: { type: 'session', quote: '缺少会话定位' },
  }]))
  assert.equal(proposed.status, 400)
  assert.equal(proposed.body.code, 'FACT_SESSION_SOURCE_UNVERIFIED')
  assert.ok(proposed.body.details.missing.includes('sessionId'))
  assert.ok(proposed.body.details.missing.includes('messageId 或 turnId'))
  const rows = store.get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ?', project.id)
  assert.equal(rows.c, 0, 'rejected facts must not be written')
})

test('session sources with a too-short quote are rejected with FACT_SESSION_QUOTE_TOO_SHORT', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '原话过短',
    source: { type: 'session', sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-1', quote: '短' },
  }]))
  assert.equal(proposed.status, 400)
  assert.equal(proposed.body.code, 'FACT_SESSION_QUOTE_TOO_SHORT')
  assert.equal(store.get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ?', project.id).c, 0)
})

test('session sources bound to another project are rejected', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '跨项目会话来源',
    source: { type: 'session', sessionId: 'pmdesk-project-OTHERPROJ-ws-00000000', messageId: 'M-1', quote: '跨项目会话来源' },
  }]))
  assert.equal(proposed.status, 400)
  assert.equal(proposed.body.code, 'FACT_SESSION_SOURCE_UNVERIFIED')
  assert.equal(store.get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ?', project.id).c, 0)
})

test('a quote that cannot be located in the host log is rejected', async () => {
  const project = await fixtureProject()
  const sessionId = `pmdesk-project-${project.id}-ws-00000001`
  harvest.persistHarvestMessages(sessionId, project.id, null, [
    { seq: 1, messageId: 'M-Q', role: 'assistant', turn: 1, text: '另一个消息内容而已' },
  ])
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '原话不在日志里',
    source: { type: 'session', sessionId, messageId: 'M-Q', quote: '完全不存在的原文' },
  }]))
  assert.equal(proposed.status, 400)
  assert.equal(proposed.body.code, 'FACT_SESSION_SOURCE_UNVERIFIED')
  assert.equal(store.get('SELECT COUNT(*) AS c FROM memory_facts WHERE project_id = ?', project.id).c, 0)
})

test('session sources verified against the host log are citable after confirmation', async () => {
  const project = await fixtureProject()
  const sessionId = `pmdesk-project-${project.id}-ws-00000002`
  harvest.persistHarvestMessages(sessionId, project.id, null, [
    { seq: 1, messageId: 'M-V', role: 'assistant', turn: 2, text: '客户资料统一由 CRM 维护' },
  ])
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'profile', factType: 'decided', statement: '客户资料统一由 CRM 维护',
    source: { type: 'session', sessionId, messageId: 'M-V', turnId: 2, quote: '客户资料统一由 CRM 维护' },
  }]))
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body))
  const id = proposed.body.items[0].id

  const listed = await call('GET', `/projects/${project.id}/memory/facts`)
  const item = listed.body.items.find((fact) => fact.id === id)
  assert.equal(item.source.verified, true)
  assert.deepEqual(item.sessionRef, { sessionId, messageId: 'M-V', turnId: 2 })

  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'pm')
  const partition = memoryFacts.factPartition(project.id, {})
  assert.ok(partition.citable.some((fact) => fact.id === id), 'verified session facts become citable evidence')
})

test('unverified session facts stay out of the citable set even when confirmed', async () => {
  const project = await fixtureProject()
  const proposed = await call('POST', `/projects/${project.id}/memory/facts`, proposeBody([{
    kind: 'preference', factType: 'preference', statement: '偏好：每周三评审',
    source: sessionSource(project, 'U1', '每周三评审'),
  }]))
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body))
  const id = proposed.body.items[0].id

  const listed = await call('GET', `/projects/${project.id}/memory/facts`)
  const item = listed.body.items.find((fact) => fact.id === id)
  assert.equal(item.source.verified, false, 'no host log rows: kept but unverified')
  assert.deepEqual(item.sessionRef, { sessionId: `pmdesk-project-${project.id}-ws-00000000`, messageId: 'M-U1', turnId: null })

  await call('POST', `/projects/${project.id}/memory/facts/decide`, { ids: [id], decision: 'adopt' }, 'pm')
  const partition = memoryFacts.factPartition(project.id, {})
  assert.ok(!partition.citable.some((fact) => fact.id === id), 'unverified session facts are never evidence')
})
