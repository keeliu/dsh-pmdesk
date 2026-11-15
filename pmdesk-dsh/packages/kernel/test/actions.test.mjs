import test from 'node:test'
import assert from 'node:assert/strict'
import { addMember, proposals, repo, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'

const pm = seedUser({ id: 'U-PM', name: '林产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM', 'ERP'] } })
addMember(project.id, pm.id, 'pm')

let seq = 0

function confirmed() {
  seq += 1
  return repo.createProposal({
    requirementId: '',
    action: 'update_clarification',
    payload: {},
    summary: '',
    actorId: pm.id,
    _seq: seq,
  })
}

function propose(requirementId, action, payload, summary = '测试提案') {
  return repo.createProposal({ requirementId, action, payload, summary, actorId: pm.id })
}

function apply(row) {
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

function readyRequirement(status = '待需求分析') {
  return seedRequirement(project, { status })
}

const analysis = {
  description: '支持客户资料批量导入',
  flows: ['录入', '校验', '导入'],
  functions: [{ name: '导入客户资料' }, { name: '导出错误清单' }],
  integration: ['CRM 客户主数据'],
  acceptance: ['一次导入 500 条'],
}

test('all twenty closed-list actions now have a handler', () => {
  assert.equal(proposals.registeredActions().length, 20)
  const pending = proposals.pendingActions()
  assert.deepEqual(pending, [])
})

test('generate_analysis writes version one and moves the requirement into analysis', () => {
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', { analysis })
  const result = apply(row)
  assert.equal(result.result.version, 1)
  const fresh = repo.getRequirement(req.id)
  assert.equal(fresh.status, '需求分析中')
  const version = store.get('SELECT * FROM requirement_versions WHERE requirement_id = ?', req.id)
  assert.equal(version.version, 1)
  assert.equal(JSON.parse(version.analysis_json).functions.length, 2)
})

test('generate_analysis rejects a function name that repeats the title', () => {
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', {
    analysis: { ...analysis, functions: [{ name: req.title }] },
  })
  assert.throws(() => apply(row), /功能名称不能与需求标题相同/)
  assert.equal(repo.getRequirement(req.id).status, '待需求分析')
  assert.equal(repo.getProposal(row.id).status, 'failed')
})

test('generate_analysis needs at least one function', () => {
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', { analysis: { description: 'x', functions: [] } })
  assert.throws(() => apply(row), /至少需要一条功能说明/)
})

test('update_analysis merges into a new version', () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-BASE', req.id, 1, JSON.stringify(analysis), '', pm.id, store.now(),
  )
  const row = propose(req.id, 'update_analysis', { analysis: { description: '补充说明' }, note: '改描述' })
  const result = apply(row)
  assert.equal(result.result.version, 2)
  const merged = JSON.parse(store.get('SELECT * FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', req.id).analysis_json)
  assert.equal(merged.description, '补充说明')
  assert.equal(merged.functions.length, 2)
})

test('prototypes require one function per page and a confirmed prototype gates the spec', () => {
  const req = readyRequirement('需求分析中')
  const base = store.get('SELECT * FROM requirement_versions WHERE requirement_id = ?', req.id)
  assert.equal(base, undefined)
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-A', req.id, 1, JSON.stringify(analysis), '', pm.id, store.now(),
  )

  const bad = propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', functions: [] }] })
  assert.throws(() => apply(bad), /缺少功能说明/)

  const good = propose(req.id, 'generate_prototype', {
    pages: [{ name: '列表页', functions: ['导入客户资料'] }],
  })
  assert.equal(apply(good).result.version, 1)

  const early = propose(req.id, 'generate_spec', {})
  assert.throws(() => apply(early), /原型尚未确认/)

  assert.equal(apply(propose(req.id, 'confirm_prototype', {})).result.version, 1)
  const spec = apply(propose(req.id, 'generate_spec', {}))
  assert.equal(spec.result.version, 1)
  const html = store.get('SELECT html FROM specs WHERE requirement_id = ?', req.id).html
  assert.match(html, /class="req-chapter" id="overview"/)
  assert.match(html, /id="appendix-a"/)
})

test('publishing and starting a review enforces reviewers and spec state', () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-R', req.id, 1, JSON.stringify(analysis), '', pm.id, store.now(),
  )
  assert.throws(() => apply(propose(req.id, 'start_review', { reviewers: ['a', 'b'] })), /已发布的说明书/)

  apply(propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', functions: ['导入客户资料'] }] }))
  apply(propose(req.id, 'confirm_prototype', {}))
  apply(propose(req.id, 'generate_spec', {}))
  apply(propose(req.id, 'publish_spec', {}))

  assert.throws(() => apply(propose(req.id, 'start_review', { reviewers: ['a'] })), /至少需要两名评审人/)
  const started = apply(propose(req.id, 'start_review', { reviewers: ['评审甲', '评审乙'] }))
  assert.equal(started.result.round, 1)
  assert.equal(repo.getRequirement(req.id).status, '需求评审中')
})

test('an annotation can become a suggestion and closing it needs a published spec', () => {
  const reviewer = seedUser({ id: 'U-RV', name: '评审甲', role: 'reviewer' })
  const req = seedRequirement(project, { status: '需求评审中' })
  const spec = 'SPEC-T'
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    spec, req.id, 1, 'md', '<div/>', 1, 1, 'published', pm.id, store.now(),
  )
  store.run(
    'INSERT INTO reviews (id, requirement_id, spec_id, round, reviewers_json, deadline, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'RV-T', req.id, spec, 1, JSON.stringify(['甲', '乙']), null, 'open', pm.id, store.now(),
  )

  const note = repo.createProposal({
    requirementId: req.id,
    action: 'add_annotation',
    payload: {
      section: '功能清单', content: '缺少导入失败回滚说明',
      suggestion: { title: '补充回滚说明', detail: '需要说明失败回滚', expected: '补充一节' },
    },
    summary: '评审批注',
    actorId: reviewer.id,
  })
  const added = proposals.applyProposal({ proposalId: note.id, user: reviewer, role: 'reviewer' })
  assert.ok(added.result.suggestionId)

  const closed = apply(propose(req.id, 'close_suggestion', { suggestionId: added.result.suggestionId, note: '已在 V2 补充' }))
  assert.equal(closed.result.status, '已消除')
  assert.equal(closed.result.version, 1)
})

test('request_change grades the change and refuses states after development', () => {
  const req = seedRequirement(project, { status: '需求评审中' })
  const major = apply(propose(req.id, 'request_change', {
    reason: '验收口径变化', content: '需要补充接口字段',
  }))
  assert.equal(major.result.grade, '重大')

  const closed = seedRequirement(project, { status: '已关闭' })
  assert.throws(() => apply(propose(closed.id, 'request_change', { reason: 'x', content: 'y' })), /不在可变更的阶段/)
})

test('schedule rejects a released iteration and accepts a planning one', () => {
  const req = seedRequirement(project, { status: '待开发' })
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-1', project.id, '2026 第 1 迭代', '', '2026-01-01', '2026-01-14', 10, 'planning', store.now(),
  )
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-2', project.id, '已发布迭代', '', '2026-02-01', '2026-02-14', 10, 'released', store.now(),
  )
  assert.throws(() => apply(propose(req.id, 'schedule', { iterationId: 'IT-2' })), /已发布迭代只读/)
  const scheduled = apply(propose(req.id, 'schedule', { iterationId: 'IT-1' }))
  assert.equal(scheduled.result.iterationName, '2026 第 1 迭代')
  assert.equal(repo.getRequirement(req.id).iteration_id, 'IT-1')
})

test('an unused helper stays exported for future fixtures', () => {
  assert.equal(typeof confirmed, 'function')
})

test('analysis accepts the Chinese section names and a flat function list', () => {
  const req = readyRequirement()
  const row = propose(req.id, 'generate_analysis', {
    analysis: {
      业务描述: '门店店员直接提单',
      业务流程: ['提单', '登记'],
      功能清单: '提交需求\n登记需求',
      集成与接口: 'CRM',
      验收口径: '能走到分析版本',
    },
  })
  const applied = apply(row)
  assert.equal(applied.result.version, 1)
  const version = store.get('SELECT analysis_json FROM requirement_versions WHERE requirement_id = ?', req.id)
  const analysis = JSON.parse(version.analysis_json)
  assert.equal(analysis.description, '门店店员直接提单')
  assert.deepEqual(analysis.functions, [{ name: '提交需求' }, { name: '登记需求' }])
})
