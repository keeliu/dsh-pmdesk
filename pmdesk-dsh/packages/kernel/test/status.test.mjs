import test from 'node:test'
import assert from 'node:assert/strict'
import { seedProject, seedRequirement, seedUser, statusService, store, eventsOf } from './helpers.mjs'

const { run, now, uid } = store

function baseScenario(overrides = {}) {
  const project = seedProject()
  return { project, req: seedRequirement(project, overrides) }
}

test('legal mainline transition writes status and an append-only event', () => {
  const { project, req } = baseScenario({ status: '待需求分析' })
  const result = statusService.transitionRequirement({ req, to: '需求分析中', actorId: 'U-PM' })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.from, '待需求分析')
  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  assert.equal(fresh.status, '需求分析中')
  const events = eventsOf(req.id)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'status')
  assert.equal(events[0].project_id, project.id)
})

test('a stage may not jump over the transition table', () => {
  const { req } = baseScenario({ status: '需求调研中' })
  const result = statusService.transitionRequirement({ req, to: '开发中' })
  assert.equal(result.ok, false)
  assert.match(result.reason, /非法状态流转/)
  assert.equal(store.get('SELECT status FROM requirements WHERE id = ?', req.id).status, '需求调研中')
})

test('entering review blocks on an unconfirmed prototype and unscheduled requirement', () => {
  const { req } = baseScenario({ status: '需求分析中' })
  const result = statusService.transitionRequirement({ req, to: '需求评审中' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.issues, ['原型未确认，无法进入需求评审', '需求未排入迭代，无法进入需求评审'])
})

test('entering review blocks when the iteration has no spec yet', () => {
  const { req } = baseScenario({ status: '需求分析中' })
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, created_at) VALUES (?,?,?,?,?,?)',
    uid('PT-'), req.id, 1, JSON.stringify([{ name: '结算页' }]), 'confirmed', now(),
  )
  run('UPDATE requirements SET iteration_id = ? WHERE id = ?', 'IT-GATE-1', req.id)
  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  const result = statusService.transitionRequirement({ req: fresh, to: '需求评审中' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.issues, ['迭代说明书未生成，无法进入需求评审'])
})

test('entering review is allowed once the iteration has a draft spec', () => {
  const { req } = baseScenario({ status: '需求分析中' })
  run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, created_at) VALUES (?,?,?,?,?,?)',
    uid('PT-'), req.id, 1, JSON.stringify([{ name: '结算页' }]), 'confirmed', now(),
  )
  run('UPDATE requirements SET iteration_id = ? WHERE id = ?', 'IT-GATE-2', req.id)
  run(
    'INSERT INTO iteration_specs (id, project_id, iteration_id, version, mode, status, requirement_count, stale, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uid('ISP-'), req.project_id, 'IT-GATE-2', 1, 'draft', 'draft', 1, 0, now(),
  )
  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  const result = statusService.transitionRequirement({ req: fresh, to: '需求评审中' })
  assert.equal(result.ok, true, result.reason)
  assert.equal(store.get('SELECT status FROM requirements WHERE id = ?', req.id).status, '需求评审中')
})

test('entering development requires the review to pass with every suggestion closed', () => {
  const { req } = baseScenario({ status: '需求评审中' })
  run(
    "INSERT INTO suggestions (id, review_id, requirement_id, seq, title, status, created_at) VALUES (?,?,?,?,?,?,?)",
    uid('SG-'),
    'RV-1',
    req.id,
    1,
    '补充异常流程',
    '待处理',
    now(),
  )
  const blocked = statusService.transitionRequirement({ req, to: '待开发' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.issues.length, 2)
  assert.match(blocked.issues[0], /仍有 1 条建议未闭环/)
  assert.match(blocked.issues[1], /评审尚未通过/)

  run("UPDATE suggestions SET status = '已消除' WHERE requirement_id = ?", req.id)
  run(
    "INSERT INTO reviews (id, requirement_id, spec_id, round, status, conclusion, created_at) VALUES (?,?,?,?,?,?,?)",
    uid('RV-'),
    req.id,
    'SPEC-1',
    1,
    'done',
    '通过',
    now(),
  )
  run("UPDATE requirements SET leads_json = ? WHERE id = ?", JSON.stringify({ tech: '王研发' }), req.id)
  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  const passed = statusService.transitionRequirement({ req: fresh, to: '待开发' })
  assert.equal(passed.ok, true, passed.reason)
  assert.deepEqual(passed.milestones.applied, ['reviewedAt'])
})

test('the lead gate refuses a stage without its owner', () => {
  const { req } = baseScenario({ status: '待开发' })
  const result = statusService.transitionRequirement({ req, to: '开发中' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.issues, ['缺少技术负责人，不能进入「开发中」'])
})

test('suspend requires a reason and resume restores the previous stage', () => {
  const { req } = baseScenario({ status: '需求分析中' })
  const noNote = statusService.transitionRequirement({ req, to: '挂起' })
  assert.equal(noNote.ok, false)
  assert.equal(noNote.reason, '挂起需填写原因')

  const suspended = statusService.transitionRequirement({ req, to: '挂起', note: '等待业务方补充材料' })
  assert.equal(suspended.ok, true, suspended.reason)
  const parked = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  assert.equal(parked.status, '挂起')
  assert.equal(parked.suspended_from, '需求分析中')

  const resumed = statusService.transitionRequirement({ req: parked, to: '恢复' })
  assert.equal(resumed.ok, true, resumed.reason)
  assert.equal(resumed.to, '需求分析中')
})

test('effective time may not be in the future or before the current stage', () => {
  const { req } = baseScenario({ status: '待需求分析' })
  const future = statusService.transitionRequirement({ req, to: '需求分析中', effectiveAt: new Date(Date.now() + 60_000).toISOString() })
  assert.equal(future.ok, false)
  assert.equal(future.reason, '生效时间不能晚于当前时间')

  const old = statusService.transitionRequirement({ req, to: '需求分析中', effectiveAt: new Date(Date.parse(req.stall_since) - 60_000).toISOString() })
  assert.equal(old.ok, false)
  assert.match(old.reason, /生效时间不能早于进入/)
})

test('a closed requirement only accepts notes', () => {
  const { req } = baseScenario({ status: '已关闭' })
  const result = statusService.transitionRequirement({ req, to: '需求分析中' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, '需求已处于「已关闭」，仅允许追加说明')
})

test('roles see only their allowed targets', () => {
  assert.equal(statusService.canRoleTransition('pm', '待开发'), true)
  assert.equal(statusService.canRoleTransition('developer', '待测试验证'), true)
  assert.equal(statusService.canRoleTransition('developer', '待开发'), false)
  assert.equal(statusService.canRoleTransition('admin', '已关闭'), true)
  assert.deepEqual(statusService.nextStatuses('需求调研中'), ['待需求分析', '已丢弃', '挂起'])
})
