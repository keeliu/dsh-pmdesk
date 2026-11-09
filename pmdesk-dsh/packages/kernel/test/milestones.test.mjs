import test from 'node:test'
import assert from 'node:assert/strict'
import { milestones } from './helpers.mjs'

test('the six backfill rules map a completion stage to exactly one date field', () => {
  assert.deepEqual(Object.keys(milestones.BACKFILL_RULES), ['待开发', '待测试验证', '待UAT', '待试点', '待上线发版', '全国推广中'])
  const at = '2026-11-08T02:00:00.000Z'
  const first = milestones.autoBackfill(milestones.emptyMilestones(), { to: '待开发', effectiveAt: at })
  assert.deepEqual(first.applied, ['reviewedAt'])
  assert.equal(first.milestones.reviewedAt, at)
  assert.equal(first.milestones.auto.reviewedAt, true)
  assert.equal(first.milestones.history.length, 1)
  assert.equal(first.milestones.history[0].action, 'backfill')

  const kept = milestones.autoBackfill(first.milestones, { to: '待开发', effectiveAt: '2027-01-01T00:00:00.000Z' })
  assert.deepEqual(kept.applied, [])
  assert.deepEqual(kept.kept, ['reviewedAt'])
  assert.equal(kept.milestones.reviewedAt, at)
})

test('rollback clears system dates and flags human dates for review', () => {
  const ms = milestones.normalizeMilestones({
    reviewedAt: '2026-02-01T00:00:00.000Z',
    submittedAt: '2026-03-01T00:00:00.000Z',
    auto: { reviewedAt: true, submittedAt: false },
  })
  const result = milestones.applyRollback(ms, 2, '需求分析中')
  assert.deepEqual(result.cleared, ['reviewedAt'])
  assert.deepEqual(result.flagged, ['submittedAt'])
  assert.equal(result.milestones.reviewedAt, '')
  assert.equal(result.milestones.submittedAt, '2026-03-01T00:00:00.000Z')
  assert.equal(result.milestones.needsReview.submittedAt, true)
})

test('dates must be monotonic in both the actual and the plan series', () => {
  const bad = milestones.normalizeMilestones({
    reviewedAt: '2026-03-01T00:00:00.000Z',
    submittedAt: '2026-02-01T00:00:00.000Z',
  })
  const issues = milestones.milestoneOrderIssues(bad)
  assert.equal(issues.length, 1)
  assert.deepEqual(issues[0].fields, ['reviewedAt', 'submittedAt'])
  assert.match(issues[0].message, /开发完成不能早于评审完成/)

  const planIssues = milestones.milestoneOrderIssues(
    milestones.normalizeMilestones({ plan: { reviewedAt: '2026-03-01T00:00:00.000Z', submittedAt: '2026-02-01T00:00:00.000Z' } }),
  )
  assert.equal(planIssues.length, 1)
  assert.match(planIssues[0].message, /计划开发完成不能早于计划评审完成/)
})

test('an edit that breaks the order is rejected and leaves the record untouched', () => {
  const current = milestones.normalizeMilestones({ reviewedAt: '2026-02-01T00:00:00.000Z' })
  const result = milestones.applyMilestones(current, { submittedAt: '2026-01-01T00:00:00.000Z' }, { by: '林产品' })
  assert.equal(result.ok, false)
  assert.equal(result.issues.length, 1)
  assert.equal(result.milestones.submittedAt, '')
})

test('a valid edit records one history entry per changed field', () => {
  const current = milestones.normalizeMilestones({})
  const result = milestones.applyMilestones(current, { reviewedAt: '2026-02-01T00:00:00.000Z', plan: { releasedAt: '2026-06-01T00:00:00.000Z' } }, { by: '林产品' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.changed.map((entry) => entry.field), ['reviewedAt', 'plan.releasedAt'])
  assert.equal(result.milestones.history.at(-1).by, '林产品')
})

test('milestoneGate reports order conflicts, future dates and a missing release date', () => {
  const disorder = milestones.milestoneGate({
    milestones_json: JSON.stringify({ reviewedAt: '2026-03-01T00:00:00.000Z', submittedAt: '2026-02-01T00:00:00.000Z' }),
  })
  assert.equal(disorder.length, 1)
  assert.match(disorder[0], /里程碑顺序冲突：开发完成不能早于评审完成/)

  const future = new Date(Date.now() + 72 * 3600 * 1000).toISOString()
  const futureIssues = milestones.milestoneGate({ milestones_json: JSON.stringify({ reviewedAt: future }) })
  assert.equal(futureIssues.length, 1)
  assert.match(futureIssues[0], /晚于当前时间/)

  const closeIssues = milestones.milestoneGate({ milestones_json: null }, '已关闭')
  assert.deepEqual(closeIssues, ['尚未回填上线推广日期，不能关闭需求'])

  const ready = milestones.milestoneGate({
    milestones_json: JSON.stringify({
      reviewedAt: '2026-02-01T00:00:00.000Z',
      submittedAt: '2026-03-01T00:00:00.000Z',
      testedAt: '2026-04-01T00:00:00.000Z',
      uatAt: '2026-05-01T00:00:00.000Z',
      pilotAt: '2026-06-01T00:00:00.000Z',
      releasedAt: '2026-07-01T00:00:00.000Z',
    }),
  }, '已关闭')
  assert.deepEqual(ready, [])
})

test('milestoneView exposes per-field state for the read-only panel', () => {
  const view = milestones.milestoneView({ reviewedAt: '2026-02-01T00:00:00.000Z', plan: { submittedAt: '2026-01-01T00:00:00.000Z' } })
  assert.equal(view.fields.length, 6)
  assert.equal(view.fields[0].actual, '2026-02-01T00:00:00.000Z')
  assert.equal(view.overdue.length, 1)
  assert.equal(view.overdue[0].field, 'submittedAt')
})
