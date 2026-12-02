import test from 'node:test'
import assert from 'node:assert/strict'
import { api, identity, repo, store as db } from './helpers.mjs'

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })

test('health bootstraps the local operator and one demo project', async () => {
  const res = await call('GET', '/health')
  assert.equal(res.status, 200)
  assert.equal(res.body.user.id, identity.LOCAL_USER_ID)
  assert.equal(res.body.user.role, 'pm')

  const projects = await call('GET', '/projects')
  assert.equal(projects.status, 200)
  assert.ok(projects.body.projects.some((project) => project.id === 'P-DEMO'))
})

test('meta exposes the fourteen stages and the closed action list', async () => {
  const res = await call('GET', '/meta')
  assert.equal(res.body.stages.length, 14)
  assert.equal(res.body.actions.length, 24)
  assert.ok(res.body.actions.includes('generate_flowchart'))
  assert.ok(res.body.migratedActions.includes('update_clarification'))
  assert.equal(res.body.transitions['需求调研中']['待需求分析'], 'confirm')
})

test('a requirement is registered through the page and returned as a detail bundle', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '客户资料批量导入', sourceText: '销售管理部需要批量导入客户资料' })
  assert.equal(created.status, 201)
  assert.equal(created.body.requirement.status, '需求调研中')
  assert.match(created.body.requirement.id, /^R-/)

  const detail = await call('GET', `/requirements/${created.body.requirement.id}`)
  assert.equal(detail.status, 200)
  assert.ok(detail.body.gaps.includes('goal'))
  assert.equal(detail.body.requirement.statusLabel, '0-需求调研中')
  assert.ok(detail.body.transitions.some((item) => item.to === '待需求分析' && item.allowed))
  assert.ok(detail.body.events.some((event) => event.type === 'intake'))
})

test('the page can propose and immediately confirm a clarification update', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '合同审批留痕' })
  const id = created.body.requirement.id

  const proposal = await call('POST', `/requirements/${id}/proposals`, {
    action: 'update_clarification',
    payload: { values: { goal: '审批动作必须留痕可追溯' } },
    summary: '补充目标',
  })
  assert.equal(proposal.status, 201)
  assert.equal(proposal.body.proposal.status, 'pending')

  const applied = await call('POST', `/proposals/${proposal.body.proposal.id}/apply`)
  assert.equal(applied.status, 200)
  assert.equal(applied.body.result.gaps.includes('goal'), false)
  assert.equal(applied.body.proposal.status, 'applied')
})

test('an unknown action is refused instead of being written', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '未知动作' })
  const res = await call('POST', `/requirements/${created.body.requirement.id}/actions`, { action: 'delete_everything' })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /动作不在封闭清单中/)
})

test('every action in the closed list reports as migrated', async () => {
  const meta = await call('GET', '/meta')
  assert.deepEqual(meta.body.actions.slice().sort(), meta.body.migratedActions.slice().sort())
  assert.equal(meta.body.migratedActions.length, 24)
  assert.ok(meta.body.actions.includes('publish_baseline'))
  assert.ok(meta.body.actions.includes('generate_memory_doc'))
})

test('confirmation still enforces the role even on the local operator', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '角色校验' })
  const id = created.body.requirement.id
  await call('POST', `/requirements/${id}/actions`, {
    action: 'update_clarification',
    payload: {
      values: {
        roles: '销售管理部',
        goal: '批量导入',
        scope: '全部单位',
        boundary: '不含历史数据',
        acceptance: '一次 500 条',
      },
    },
  })
  await call('POST', `/requirements/${id}/actions`, {
    action: 'update_clarification',
    payload: { values: { requester: { enterprise: '示例集团', department: '销售部', name: '张三', level: 'middle' } } },
  })
  await call('POST', `/requirements/${id}/actions`, {
    action: 'update_clarification',
    payload: { values: { involvedApps: ['CRM'] } },
  })
  const asReviewer = await call('POST', `/requirements/${id}/proposals`, { action: 'confirm_requirement', payload: {} }, 'reviewer')
  const applied = await call('POST', `/proposals/${asReviewer.body.proposal.id}/apply`, {}, 'reviewer')
  assert.equal(applied.status, 403)

  const asPm = await call('POST', `/requirements/${id}/proposals`, { action: 'confirm_requirement', payload: {} }, 'pm')
  const confirmed = await call('POST', `/proposals/${asPm.body.proposal.id}/apply`, {}, 'pm')
  assert.equal(confirmed.status, 200)
  const row = repo.getRequirement(id)
  assert.match(row.code, /^REQ-DEMO-0001$/)
})

test('an iteration can be created and listed for scheduling', async () => {
  const created = await call('POST', '/projects/P-DEMO/iterations', {
    name: '2026 第 9 迭代',
    startDate: '2026-09-01',
    endDate: '2026-09-14',
    capacityDays: 10,
  })
  assert.equal(created.status, 201)
  assert.ok(created.body.iteration.id)
  const listed = await call('GET', '/projects/P-DEMO/iterations')
  assert.ok(listed.body.iterations.some((item) => item.name === '2026 第 9 迭代'))
})

test('a requirement can be scheduled into an iteration through the API', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '排期需求' })
  const id = created.body.requirement.id
  const iteration = await call('POST', '/projects/P-DEMO/iterations', { name: '2026 第 10 迭代' })
  const scheduled = await call('POST', `/requirements/${id}/actions`, {
    action: 'schedule',
    payload: { iterationId: iteration.body.iteration.id },
  })
  assert.equal(scheduled.status, 200)
  assert.equal(scheduled.body.proposal.status, 'applied')
  assert.equal(repo.getRequirement(id).iteration_id, iteration.body.iteration.id)
})

test('unknown routes answer 404 instead of throwing', async () => {
  const res = await call('GET', '/nope')
  assert.equal(res.status, 404)
  assert.equal(res.body.error, '接口不存在')
})

test('sessions, cost and batch history are queryable for the console', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '会话与成本' })
  const id = created.body.requirement.id
  repo.bindSession(id, `pmdesk-${id}`, identity.LOCAL_USER_ID)

  const sessions = await call('GET', '/sessions', {}, 'pm', { projectId: 'P-DEMO' })
  assert.equal(sessions.status, 200)
  assert.ok(sessions.body.sessions.some((item) => item.session_id === `pmdesk-${id}`))

  const cost = await call('GET', '/projects/P-DEMO/cost')
  assert.equal(cost.status, 200)
  assert.equal(typeof cost.body.cost.cost, 'number')

  const batches = await call('GET', '/batches', {}, 'pm', { projectId: 'P-DEMO' })
  assert.equal(batches.status, 200)
  assert.ok(Array.isArray(batches.body.batches))
})

test('a batch advance is persisted and listed newest first', async () => {
  const first = await call('POST', '/projects/P-DEMO/requirements', { title: '批量一' })
  const second = await call('POST', '/projects/P-DEMO/requirements', { title: '批量二' })
  const res = await call('POST', '/projects/P-DEMO/advance-batch', {
    ids: [first.body.requirement.id, second.body.requirement.id],
    to: '挂起',
    note: '批量挂起',
  })
  assert.equal(res.status, 200)
  const listed = await call('GET', '/batches', {}, 'pm', { projectId: 'P-DEMO' })
  const newest = listed.body.batches[0]
  assert.equal(newest.to, '挂起')
  assert.equal(newest.total, 2)
  assert.equal(newest.succeeded, 2)
  assert.equal(newest.failed, 0)
})

test('the dossier exposes one requirement end to end', async () => {
  const project = await call('POST', '/projects', { name: '档案项目', code: 'DOS' + Math.floor(Math.random() * 900 + 100) })
  const created = await call('POST', `/projects/${project.body.project.id}/requirements`, { title: '档案页', sourceText: '需要一份完整档案' })
  const id = created.body.requirement.id

  const res = await call('GET', `/requirements/${id}/dossier`)
  assert.equal(res.status, 200)
  assert.equal(res.body.basic.code, null)
  assert.equal(res.body.requirement.id, id)
  assert.equal(res.body.basic.statusLabel, '0-需求调研中')
  assert.ok(Array.isArray(res.body.events))
  assert.ok(res.body.events.some((event) => event.type === 'intake'))
  assert.deepEqual(res.body.prototypes, [])
  assert.ok(res.body.gaps.includes('goal'))
  assert.ok(res.body.gapLabels.length > 0)
  assert.ok(res.body.transitions.some((item) => item.to === '待需求分析' && item.allowed))
  assert.equal(res.body.iteration, null)

  const missing = await call('GET', '/requirements/R-missing/dossier')
  assert.equal(missing.status, 404)
})

test('the dossier reports the scheduled iteration and its latest spec', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '迭代档案' })
  const id = created.body.requirement.id
  const iteration = await call('POST', '/projects/P-DEMO/iterations', { name: '2026 第 11 迭代' })
  await call('POST', `/requirements/${id}/actions`, {
    action: 'schedule',
    payload: { iterationId: iteration.body.iteration.id },
  })

  const unspecced = await call('GET', `/requirements/${id}/dossier`)
  assert.equal(unspecced.status, 200)
  assert.equal(unspecced.body.iteration.id, iteration.body.iteration.id)
  assert.equal(unspecced.body.iteration.name, '2026 第 11 迭代')
  assert.equal(unspecced.body.iteration.spec, null)

  db.run(
    `INSERT INTO iteration_specs
      (id, project_id, iteration_id, version, mode, status, requirement_count, stale, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    'ISPEC-DOSSIER-1',
    'P-DEMO',
    iteration.body.iteration.id,
    1,
    'draft',
    'draft',
    1,
    0,
    identity.LOCAL_USER_ID,
    db.now(),
  )

  const specced = await call('GET', `/requirements/${id}/dossier`)
  assert.equal(specced.status, 200)
  assert.equal(specced.body.iteration.spec.id, 'ISPEC-DOSSIER-1')
  assert.equal(specced.body.iteration.spec.version, 1)
  assert.equal(specced.body.iteration.spec.stale, false)
  assert.ok(specced.body.iteration.spec.createdAt)
})

test('a pending clarification never breaks the detail bundle', async () => {
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '待确认澄清的需求' })
  const id = created.body.requirement.id
  repo.createProposal({
    requirementId: id,
    action: 'update_clarification',
    payload: { values: { goal: '让目标在右栏可见' } },
    actorId: identity.LOCAL_USER_ID,
  })
  const detail = await call('GET', `/requirements/${id}`)
  assert.equal(detail.status, 200)
  assert.ok(detail.body.pendingClarify.proposalId.startsWith('PROP-'))
  assert.deepEqual(detail.body.pendingClarify.fields, ['goal'])
})

test('the unified preview route renders markdown outputs and explains missing artifacts', async () => {
  const out = await import('../src/server/services/outputs.mjs')
  const { seedProject, seedRequirement } = await import('./helpers.mjs')
  seedUserOnce()
  const project = seedProject({ code: 'PVW' })
  const req = seedRequirement(project)
  const written = out.writeOutput({
    projectId: project.id,
    requirementId: req.id,
    kind: 'analysis',
    refId: 'v1',
    version: 1,
    label: '分析 v1',
    relPath: '04-analysis/x-需求分析-v1.md',
    content: '# 分析\n\n- 目标',
  })
  const rendered = await call('GET', `/previews/output/${written.id}`)
  assert.equal(rendered.status, 200)
  assert.match(rendered.raw, /text\/html/)
  assert.match(rendered.headers['content-security-policy'] || '', /default-src 'none'/)
  assert.match(Buffer.from(rendered.body).toString('utf8'), /<h1>分析<\/h1>/)

  const missing = await call('GET', '/previews/output/NOPE')
  assert.equal(missing.status, 404)

  const unsupported = await call('GET', '/previews/artifact/unknown/XYZ')
  assert.equal(unsupported.status, 400)
  assert.equal(unsupported.body.code, 'PREVIEW_UNSUPPORTED')

  const noProject = await call('GET', '/previews/doc', {}, 'pm', { path: 'a.md' })
  assert.equal(noProject.status, 400)

  const escape = await call('GET', '/previews/doc', {}, 'pm', { projectId: project.id, path: '../../outside.md' })
  assert.equal(escape.status, 400)
  assert.equal(escape.body.code, 'PREVIEW_PATH_INVALID')
})

function seedUserOnce() {
  if (!db.get('SELECT id FROM users WHERE id = ?', 'U-PM')) {
    db.run('INSERT INTO users (id, name, title, role) VALUES (?,?,?,?)', 'U-PM', '林产品', '产品经理', 'pm')
  }
}
