/**
 * Prototype and flowchart generation must read the confirmed analysis: unknown
 * functions or references are refused and the renderers show the analysis
 * fields instead of placeholders.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { addMember, proposals, repo, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'
import { renderPrototypePage } from '../src/server/services/prototype-html.mjs'
import { renderFlowchartHtml, normalizeFlowchartSteps } from '../src/server/services/flowchart-html.mjs'

const pm = seedUser({ id: 'U-GROUND', name: '林产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')

let seq = 0
function propose(requirementId, action, payload) {
  const gate = repo.SKILL_REQUIRED_ACTIONS[action]
  if (gate) {
    seq += 1
    store.run(
      'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
      `EV-GROUND-${seq}`, project.id, requirementId, 'skill-loaded', `加载技能 ${gate.any[0]}`,
      JSON.stringify({ slug: gate.any[0], version: 'test', pack: 'test@1' }), new Date().toISOString(),
    )
  }
  return repo.createProposal({ requirementId, action, payload, summary: '测试', actorId: pm.id, source: 'agent' })
}
function apply(row) {
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

const analysis = {
  description: '门店批量开户',
  flows: ['选择文件', '校验', '写入'],
  applicationDesigns: [{
    name: 'CRM',
    summary: '客户资料录入',
    functions: [{
      name: '导入客户资料',
      module: '客户管理',
      description: '上传模板后校验并写入客户主数据',
      acceptance: '一次 500 条',
      fields: [
        { name: '客户名称', type: '文本', required: true },
        { name: '开户日期', type: '日期' },
      ],
      states: [{ name: '校验失败', description: '错误行高亮' }],
      interactions: ['选择文件后立即校验模板'],
    }],
  }],
  integrationSystems: [],
  diagramPlan: [{ type: 'business', title: '开户业务', scenario: '门店批量开户', refs: ['functions:导入客户资料'] }],
}

function analysisFixture(status = '需求分析中') {
  const req = seedRequirement(project, { status })
  const row = propose(req.id, 'generate_analysis', { analysis })
  apply(row)
  return req
}

test('analysis keeps fields, states, interactions and the diagram plan', () => {
  const req = analysisFixture()
  const row = store.get('SELECT analysis_json FROM requirement_versions WHERE requirement_id = ?', req.id)
  const saved = JSON.parse(row.analysis_json)
  assert.deepEqual(saved.applicationDesigns[0].functions[0].fields.map((field) => field.type), ['文本', '日期'])
  assert.equal(saved.applicationDesigns[0].functions[0].fields[0].required, true)
  assert.equal(saved.applicationDesigns[0].functions[0].states[0].name, '校验失败')
  assert.deepEqual(saved.applicationDesigns[0].functions[0].interactions, ['选择文件后立即校验模板'])
  assert.equal(saved.diagramPlan[0].type, 'business')
  assert.deepEqual(saved.diagramPlan[0].refs, ['functions:导入客户资料'])
})

test('a prototype page inherits analysis content and renders it', () => {
  const req = analysisFixture()
  const applied = apply(propose(req.id, 'generate_prototype', {
    pages: [{ name: '客户资料导入', app: 'CRM', functions: ['导入客户资料'] }],
  }))
  const row = store.get('SELECT pages_json FROM prototypes WHERE requirement_id = ? AND version = ?', req.id, applied.result.version)
  const page = JSON.parse(row.pages_json)[0]
  assert.equal(page.module, '客户管理')
  assert.equal(page.functions[0].description, '上传模板后校验并写入客户主数据')
  assert.equal(page.functions[0].fields.length, 2)
  const rendered = renderPrototypePage({ pages: JSON.parse(row.pages_json) }, 0)
  assert.match(rendered.body, /上传模板后校验并写入客户主数据/)
  assert.match(rendered.body, /开户日期/)
  assert.match(rendered.body, /校验失败/)
  assert.match(rendered.body, /选择文件后立即校验模板/)
  assert.doesNotMatch(rendered.body, /功能说明待补充/)
})

test('a page function that the analysis does not contain is refused', () => {
  const req = analysisFixture()
  assert.throws(
    () => apply(propose(req.id, 'generate_prototype', {
      pages: [{ name: '结算页', module: '结算', functions: ['智能用券'] }],
    })),
    (error) => error.code === 'PROTOTYPE_FUNCTION_UNKNOWN',
  )
})

test('a stale analysisVersion is refused for prototype and flowchart', () => {
  const req = analysisFixture()
  assert.throws(
    () => apply(propose(req.id, 'generate_prototype', {
      analysisVersion: 99,
      pages: [{ name: '客户资料导入', module: '客户管理', functions: ['导入客户资料'] }],
    })),
    (error) => error.code === 'ANALYSIS_VERSION_STALE',
  )
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', {
      analysisVersion: 99,
      basis: { scenario: '门店批量开户的导入流程', refs: ['functions:导入客户资料'] },
      steps: [{ name: '选择文件' }],
    })),
    (error) => error.code === 'ANALYSIS_VERSION_STALE',
  )
})

test('a flowchart basis that cites missing analysis content is refused', () => {
  const req = analysisFixture()
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', {
      basis: { scenario: '门店批量开户的导入流程', refs: ['functions:智能用券'] },
      steps: [{ name: '选择文件' }],
    })),
    (error) => error.code === 'FLOWCHART_BASIS_UNKNOWN' && error.details.unresolved[0] === 'functions:智能用券',
  )
})

test('flowchart steps keep branches and lanes and the renderer draws them', () => {
  const req = analysisFixture()
  const applied = apply(propose(req.id, 'generate_flowchart', {
    analysisVersion: 1,
    title: '开户分支流程',
    basis: { scenario: '门店批量开户的导入流程', refs: ['functions:导入客户资料', 'flows:校验'] },
    steps: [
      { name: '选择文件', kind: 'start', lane: '门店店员' },
      {
        name: '模板校验通过？',
        kind: 'decision',
        lane: '门店店员',
        branches: [
          { label: '通过', steps: [{ name: '写入客户主数据', kind: 'data' }] },
          { label: '不通过', steps: [{ name: '导出错误清单', kind: 'step' }] },
        ],
      },
      { name: '返回结果', kind: 'end', lane: 'CRM 系统' },
    ],
  }))
  const row = store.get('SELECT html FROM flowcharts WHERE id = ?', applied.result.flowchartId)
  assert.match(row.html, /门店店员/)
  assert.match(row.html, /CRM 系统/)
  assert.match(row.html, /class="branches"/)
  assert.match(row.html, /导出错误清单/)
  const parsed = normalizeFlowchartSteps([{ name: '判断', kind: 'decision', branches: [{ label: '是', steps: ['完成'] }] }])
  assert.deepEqual(parsed[0].branches[0].steps, [{ name: '完成', kind: 'step' }])
})

test('a lane change splits the rendered flow into bands', () => {
  const html = renderFlowchartHtml({
    title: '泳道',
    steps: normalizeFlowchartSteps([
      { name: '提单', lane: '业务员' },
      { name: '受理', lane: '受理岗' },
    ]),
  })
  assert.match(html, /lane-band/)
  assert.match(html, /业务员/)
  assert.match(html, /受理岗/)
})
