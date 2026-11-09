import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmCore, seedProject, seedRequirement, seedUser, store, eventsOf } from './helpers.mjs'

const user = seedUser()
const project = seedProject({ id: 'P-DEMO', code: 'DEMO' })

const requester = {
  enterprise: '示例集团',
  department: '销售管理部',
  name: '张三',
  level: 'middle',
  position: '销售总监',
  external: false,
}

const clar = { answers: { goal: { value: '批量导入客户资料' }, acceptance: { value: '一次导入 500 条成功' } } }

test('confirmation allocates the first sequential code inside one transaction', () => {
  const req = seedRequirement(project)
  const result = confirmCore.confirmRequirement({ req, project, user, body: {}, requester, apps: ['CRM'], clar, scopeAll: true })
  assert.equal(result.code, 'REQ-DEMO-0001')
  assert.equal(result.seq, 1)
  assert.equal(result.fresh.status, '待需求分析')
  assert.equal(result.fresh.confirmed_by, user.id)
  assert.equal(result.snapshot.confirmedBy, user.name)
  assert.equal(result.snapshot.priority.model, 'priority-100-v1')
  const events = eventsOf(req.id)
  assert.equal(events.at(-1).type, 'confirm')
  assert.match(events.at(-1).message, /REQ-DEMO-0001/)
})

test('the counter never reuses a code', () => {
  const second = seedRequirement(project)
  const result = confirmCore.confirmRequirement({ req: second, project, user, body: {}, requester, apps: [], clar, scopeAll: false })
  assert.equal(result.code, 'REQ-DEMO-0002')
  const third = seedRequirement(project)
  const again = confirmCore.confirmRequirement({ req: third, project, user, body: {}, requester, apps: [], clar, scopeAll: false })
  assert.equal(again.code, 'REQ-DEMO-0003')
})

test('a manual priority without a reason aborts before writing anything', () => {
  const req = seedRequirement(project)
  assert.throws(
    () => confirmCore.confirmRequirement({ req, project, user, body: { priority: { grade: 'P0' } }, requester, apps: [], clar, scopeAll: false }),
    /人工调整优先级必须填写理由/,
  )
  assert.equal(store.get('SELECT code FROM requirements WHERE id = ?', req.id).code, null)
})

test('an out-of-order milestone plan aborts confirmation', () => {
  const req = seedRequirement(project)
  assert.throws(
    () => confirmCore.confirmRequirement({
      req, project, user, body: { plan: { reviewedAt: '2026-05-01', releasedAt: '2026-04-01' } }, requester, apps: [], clar, scopeAll: false,
    }),
    /里程碑时间顺序冲突/,
  )
  assert.equal(store.get('SELECT status FROM requirements WHERE id = ?', req.id).status, '需求调研中')
})

test('confirmation records the requester snapshot and the priority breakdown', () => {
  const req = seedRequirement(project)
  const result = confirmCore.confirmRequirement({ req, project, user, body: {}, requester, apps: ['CRM', 'ERP'], clar, scopeAll: true })
  assert.equal(result.snapshot.requester.name, '张三')
  assert.deepEqual(result.snapshot.involvedApps, ['CRM', 'ERP'])
  assert.equal(result.snapshot.projectRange, true)
  assert.equal(result.priority.dimensions.length, 7)
})
