import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addMember, proposals, repo, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'

const knowledge = await import('../src/server/services/knowledge.mjs')
const iterations = await import('../src/server/services/iterations.mjs')
const docs = await import('../src/server/services/project-docs.mjs')

const pm = seedUser({ id: 'U-PM', name: '林产品', role: 'pm' })
const project = seedProject()
addMember(project.id, pm.id, 'pm')
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-workspace-'))
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace, project.id)

function upload(name, text, section = 'functions') {
  return docs.saveProjectDoc(project.id, {
    section,
    name,
    contentBase64: Buffer.from(text, 'utf8').toString('base64'),
  })
}

test('knowledge snapshot lists uploads, shipped requirements and the latest baseline', () => {
  upload('功能清单.md', '# 功能清单\n- 客户资料导入\n- 合同审批留痕')
  const shipped = seedRequirement(project, { status: '全国推广中', title: '客户资料导入' })
  seedRequirement(project, { status: '开发中', title: '还没上线的需求' })

  const snapshot = knowledge.knowledgeSnapshot(project.id)
  assert.equal(snapshot.stats.uploads, 1)
  assert.equal(snapshot.stats.shipped, 1)
  assert.equal(snapshot.shipped[0].id, shipped.id)
  assert.equal(snapshot.baseline, null)
  assert.equal(snapshot.pending.length, 0)

  const withText = knowledge.knowledgeSnapshot(project.id, { text: true })
  assert.match(withText.uploads[0].text, /客户资料导入/)
})

test('publish_baseline only lands on disk after the proposal is confirmed', () => {
  const row = repo.createProposal({
    requirementId: '',
    action: 'publish_baseline',
    payload: {
      projectId: project.id,
      name: '产品基线-2026-11-30.md',
      content: '# 产品基线\n\n## 系统现状\n客户资料导入已上线。',
      basis: ['功能清单.md'],
    },
    summary: '生成产品基线',
    actorId: pm.id,
  })

  const pending = knowledge.knowledgeSnapshot(project.id)
  assert.equal(pending.pending.length, 1)
  assert.equal(pending.pending[0].id, row.id)
  assert.equal(pending.baseline, null)
  assert.ok(!fs.existsSync(path.join(workspace, '产品基线', '产品基线-2026-11-30.md')))

  const applied = proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.equal(applied.result.relPath, '产品基线/产品基线-2026-11-30.md')

  const after = knowledge.knowledgeSnapshot(project.id)
  assert.equal(after.pending.length, 0)
  assert.equal(after.baseline.name, '产品基线-2026-11-30.md')
  assert.ok(fs.existsSync(path.join(workspace, after.baseline.relPath)))
})

test('uploads accept files above 5 MB and refuse anything beyond 50 MB', () => {
  const sixMb = Buffer.alloc(6 * 1024 * 1024, 0x61)
  const saved = docs.saveProjectDoc(project.id, {
    section: 'manual',
    name: '操作手册.txt',
    contentBase64: sixMb.toString('base64'),
  })
  assert.equal(saved.bytes, sixMb.length)

  const tooBig = Buffer.alloc(50 * 1024 * 1024 + 1, 0x61)
  assert.throws(
    () => docs.saveProjectDoc(project.id, { section: 'manual', name: '超大手册.txt', contentBase64: tooBig.toString('base64') }),
    (error) => error.code === 'DOC_TOO_LARGE',
  )
})

test('iteration detail aggregates metrics, coverage, status distribution and blockers', () => {
  const created = iterations.createIteration(project.id, {
    name: '2026 第 9 迭代', startDate: '2026-11-01', endDate: '2026-11-14', capacityDays: 10,
  }, pm)
  const iteration = created.iteration
  const req = seedRequirement(project, {
    status: '开发中',
    title: '迭代看板需求',
    milestones_json: JSON.stringify({ plan: { testedAt: '2026-11-01' } }),
  })
  iterations.assignRequirement(iteration.id, req.id, pm)

  const detail = iterations.iterationDetail(iteration.id)
  assert.equal(detail.metrics.total, 1)
  assert.equal(detail.metrics.capacityDays, 10)
  assert.equal(detail.coverage.analysis.total, 1)
  assert.equal(detail.coverage.analysis.done, 0)
  assert.equal(detail.coverage.spec.published, false)
  assert.ok(detail.statusDistribution.some((item) => item.status === '开发中' && item.count === 1))
  assert.ok(detail.milestones.some((item) => item.field === 'testedAt' && item.state === 'overdue'))
  assert.ok(detail.blockerItems.some((item) => item.type === 'milestone' && item.level === 'mid'))
  assert.equal(detail.requirements[0].productManager, '')
  assert.equal(detail.requirements[0].milestone.state, 'overdue')
})

test('batch milestones writes one date per selected requirement and reports failures', () => {
  const created = iterations.createIteration(project.id, {
    name: '批量进展迭代', startDate: '2026-11-01', endDate: '2026-11-30', capacityDays: 20,
  }, pm)
  const iteration = created.iteration
  const inside = seedRequirement(project, { status: '开发中', title: '迭代内需求' })
  const outside = seedRequirement(project, { status: '开发中', title: '迭代外需求' })
  iterations.assignRequirement(iteration.id, inside.id, pm)

  const result = iterations.batchMilestones(
    iteration.id,
    { requirementIds: [inside.id, outside.id], field: 'testedAt', date: '2026-11-20' },
    pm,
  )
  assert.equal(result.succeeded, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.results.find((item) => item.id === outside.id).ok, false)

  const stored = JSON.parse(store.get('SELECT milestones_json FROM requirements WHERE id = ?', inside.id).milestones_json)
  assert.equal(stored.testedAt, '2026-11-20')

  assert.throws(
    () => iterations.batchMilestones(iteration.id, { requirementIds: [inside.id], field: 'nope', date: '2026-11-20' }, pm),
    /里程碑字段不合法/,
  )
})

test('the menu is renamed to 知识库 and the upload hint advertises 50 MB', () => {
  const client = fs.readFileSync(new URL('../../../bundles/pmdesk-workbench/client.js', import.meta.url), 'utf8')
  assert.match(client, /key: 'deliverables', label: '知识库'/)
  assert.match(client, /50 \* 1024 \* 1024/)
  assert.doesNotMatch(client, /label: '输出物'/)
})
