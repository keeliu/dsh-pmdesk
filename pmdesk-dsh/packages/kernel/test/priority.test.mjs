import test from 'node:test'
import assert from 'node:assert/strict'
import { priority } from './helpers.mjs'

const values = (overrides = {}) => ({ closure: 'enhance', breadth: 'role', level: 'external', business: 'low', efficiency: 'none', cost: 'none', roi: 'bad', ...overrides })

test('the default rule set lands on P3', () => {
  const result = priority.computePriority({ values: {} })
  assert.equal(result.model, priority.PRIORITY_MODEL)
  assert.equal(result.score, 1)
  assert.equal(result.grade, 'P3')
  assert.equal(result.manual, false)
  assert.equal(result.dimensions.length, 7)
})

test('score bands map to P0 / P1 / P2 exactly at their thresholds', () => {
  const p0 = priority.computePriority({ values: values({ closure: 'block', breadth: 'all', level: 'high', business: 'high', efficiency: 'mid', cost: 'mid', roi: 'flat' }) })
  assert.equal(p0.score, 90)
  assert.equal(p0.grade, 'P0')

  const p1 = priority.computePriority({ values: values({ closure: 'block', breadth: 'multi', level: 'middle', business: 'mid', roi: 'flat' }) })
  assert.equal(p1.score, 64)
  assert.equal(p1.grade, 'P1')

  const p2 = priority.computePriority({ values: values({ closure: 'block', breadth: 'unit', level: 'basic', business: 'low', efficiency: 'mid', roi: 'flat' }) })
  assert.equal(p2.score, 53)
  assert.equal(p2.grade, 'P2')
})

test('a floor rule forces P0 and keeps its reason', () => {
  const result = priority.computePriority({ values: {}, floor: true, floorReason: '合规审计强制要求' })
  assert.equal(result.grade, 'P0')
  assert.equal(result.suggestedGrade, 'P0')
  assert.equal(result.floor, true)
  assert.equal(result.floorReason, '合规审计强制要求')
  assert.ok(result.explanations.includes('P0 底线依据：合规审计强制要求'))
})

test('a senior proposer alone cannot lift a request to P0 or P1', () => {
  const result = priority.computePriority({ values: values({ closure: 'workaround', level: 'high', business: 'low' }) })
  assert.equal(result.score, 28)
  assert.equal(result.grade, 'P3')
  assert.ok(result.explanations.some(text => text.includes('提出人级别')))
})

test('a high proposer level cannot carry a request to P1 on its own', () => {
  const capped = priority.computePriority({
    values: values({ closure: 'workaround', breadth: 'unit', level: 'high', business: 'low', efficiency: 'high', cost: 'high', roi: 'flat' }),
  })
  assert.equal(capped.score, 63)
  assert.equal(capped.suggestedGrade, 'P2')
  assert.ok(capped.explanations.some(text => text.includes('提出人级别')))

  const kept = priority.computePriority({
    values: values({ closure: 'workaround', breadth: 'unit', level: 'high', business: 'high', efficiency: 'high', cost: 'high', roi: 'flat' }),
  })
  assert.equal(kept.score, 73)
  assert.equal(kept.suggestedGrade, 'P1')
  assert.ok(!kept.explanations.some(text => text.includes('提出人级别')))
})

test('a manual override must carry a reason', () => {
  const noReason = priority.computePriority({ values: {}, manualGrade: 'P0' })
  assert.equal(noReason.manual, true)
  assert.equal(noReason.grade, 'P0')
  assert.deepEqual(priority.priorityIssues(noReason), ['人工调整优先级必须填写理由'])

  const withReason = priority.computePriority({ values: {}, manualGrade: 'P0', reason: '客户合同承诺时间' })
  assert.deepEqual(priority.priorityIssues(withReason), [])
  assert.equal(withReason.reason, '客户合同承诺时间')
})

test('a missing or stale model is reported instead of silently scored', () => {
  assert.deepEqual(priority.priorityIssues(null), ['优先级尚未按新模型生成'])
  assert.deepEqual(priority.priorityIssues({ model: 'priority-80-v0' }), ['优先级尚未按新模型生成'])
})

test('ai candidate and rule values are compared field by field', () => {
  const built = priority.buildPriority({
    req: { title: '批量导入客户资料', source_json: '{"excerpt":"全部单位都要用，缺失则流程无法闭环"}' },
    project: { name: '演示项目' },
    text: '全部单位都要用，缺失则流程无法闭环',
    input: { values: { breadth: 'unit' }, estimateDays: 8 },
  })
  assert.equal(built.estimateDays, 8)
  assert.equal(built.aiDiff.breadth.changed, true)
  assert.equal(built.ruleValues.breadth, 'unit')
})
