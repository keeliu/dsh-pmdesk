import test from 'node:test'
import assert from 'node:assert/strict'
import { SPEC_CHAPTERS, ITERATION_CHAPTERS, assertSpecContract } from '../src/server/services/spec-contract.mjs'
import { evaluateSpecQuality, mergeFindings, MAX_BLOCKERS } from '../src/server/services/spec-quality.mjs'

const DEFAULT_A = '<figure><figcaption><strong>客户资料导入</strong><span>模块：客户管理</span></figcaption></figure>'
const DEFAULT_B = '<table><tbody>'
  + '<tr><th>分析版本</th><td>V1</td></tr><tr><th>原型版本</th><td>V1</td></tr>'
  + '<tr><th>生成技能</th><td>prd-assemble@1.4.0</td></tr><tr><th>生成时间</th><td>2026-12-01</td></tr>'
  + '<tr><th>评审轮次</th><td>未发起</td></tr></tbody></table>'

function specHtml(overrides = {}) {
  return '<!doctype html><html><body>' + SPEC_CHAPTERS.map((chapter) => {
    const inner = Object.prototype.hasOwnProperty.call(overrides, chapter.id)
      ? overrides[chapter.id]
      : chapter.id === 'appendix-a' ? DEFAULT_A
        : chapter.id === 'appendix-b' ? DEFAULT_B
          : '正文内容'
    return `<section class="req-chapter" id="${chapter.id}"><h2>${chapter.title}</h2>${inner}</section>`
  }).join('') + '</body></html>'
}

const req = { code: 'REQ-T-0001', involved_apps_json: JSON.stringify(['CRM']) }
const analysis = {
  applicationDesigns: [{ name: 'CRM', functions: [{ name: '导入客户资料', module: '客户管理', description: '上传模板后校验并写入' }] }],
  integrationSystems: [],
}
const prototype = { status: 'confirmed', pages_json: JSON.stringify([{ name: '客户资料导入', module: '客户管理', functions: ['导入客户资料'] }]) }

function evaluate(overrides = {}) {
  return evaluateSpecQuality(Object.assign({ req, analysis, prototype, specHtml: specHtml() }, overrides))
}

test('the contract lists the seven requirement chapters and five iteration chapters', () => {
  assert.deepEqual(SPEC_CHAPTERS.map((item) => item.id), ['overview', 'flow', 'requirements', 'functions', 'integration', 'appendix-a', 'appendix-b'])
  assert.deepEqual(SPEC_CHAPTERS.map((item) => item.title), [
    '一、概述', '二、业务流程', '三、需求说明', '四、功能说明', '五、集成与验收', '附录 A：界面原型', '附录 B：追踪清单与变更记录',
  ])
  assert.deepEqual(ITERATION_CHAPTERS.map((item) => item.title), ['一、迭代总览', '二、需求范围', '三、需求说明', '四、容量与里程碑', '五、质量与一致性'])
  assertSpecContract(specHtml(), { docType: 'requirement', codes: ['REQ-T-0001'] })
})

test('a well-formed spec passes every deterministic check', () => {
  const result = evaluate()
  assert.equal(result.conclusion, 'pass')
  assert.equal(result.findings.length, 0)
  assert.deepEqual(result.checks.map((item) => item.id), ['CH-01', 'APP-01', 'INT-01', 'PRO-01', 'TXT-01', 'NUM-01', 'TRC-01', 'ANL-01', 'PRT-01', 'DIA-01', 'ANN-01'])
  assert.ok(result.checks.every((item) => item.ok), JSON.stringify(result.checks))
  assert.equal(result.checks.find((item) => item.id === 'ANN-01').detail, '标注契约：通过')
})

test('ANN-01 stays a suggestion: annotation warnings surface in the check detail without findings', () => {
  const noBodyClose = specHtml().replace('</body>', '')
  const result = evaluate({ specHtml: noBodyClose })
  assert.equal(result.conclusion, 'pass')
  assert.equal(result.findings.filter((item) => item.id === 'ANN-01').length, 0)
  const ann = result.checks.find((item) => item.id === 'ANN-01')
  assert.ok(ann.ok, JSON.stringify(ann))
  assert.ok(/标注契约警告/.test(ann.detail), ann.detail)
})

const cases = [
  ['CH-01', { specHtml: specHtml().replace('id="flow"', 'id="clarify"') }],
  ['APP-01', { analysis: { applicationDesigns: [], integrationSystems: [] } }],
  ['INT-01', { analysis: { applicationDesigns: analysis.applicationDesigns, integrationSystems: [{ system: '财务中台', items: [] }] } }],
  ['PRO-01', { prototype: { status: 'confirmed', pages_json: JSON.stringify([{ name: '客户资料导入' }]) } }],
  ['TXT-01', { specHtml: specHtml({ overview: '<p>导入时调用 /api/customer/import 接口</p>' }) }],
  ['NUM-01', { specHtml: specHtml({ overview: '<p>需求 REQ-T-0001 已确认</p>' }) }],
  ['TRC-01', { specHtml: specHtml({ 'appendix-b': '<table><tbody><tr><th>分析版本</th><td>V1</td></tr></tbody></table>' }) }],
]

for (const [id, overrides] of cases) {
  test(`check ${id} blocks the spec exactly once`, () => {
    const result = evaluate(overrides)
    assert.equal(result.conclusion, 'blocked')
    const hits = result.findings.filter((item) => item.id === id)
    assert.equal(hits.length, 1, JSON.stringify(result.findings))
    assert.equal(hits[0].level, 'blocker')
    assert.ok(hits[0].issue)
    assert.ok(hits[0].action)
  })
}

test('coverage checks: undocumented functions and uncovered prototype functions block, missing charts warn', () => {
  const undocumented = evaluate({
    analysis: { applicationDesigns: [{ name: 'CRM', functions: [{ name: '导入客户资料' }] }], integrationSystems: [] },
  })
  assert.equal(undocumented.conclusion, 'blocked')
  assert.ok(undocumented.findings.some((item) => item.id === 'ANL-01' && item.level === 'blocker'))

  const uncovered = evaluate({
    prototype: { status: 'confirmed', pages_json: JSON.stringify([{ name: '首页', module: '客户管理', functions: ['导出客户'] }]) },
  })
  assert.ok(uncovered.findings.some((item) => item.id === 'PRT-01' && item.level === 'blocker'))

  const planned = evaluate({
    analysis: {
      ...analysis,
      diagramPlan: [{ type: 'business', title: '导入业务', scenario: '批量导入', refs: [] }],
    },
  })
  assert.equal(planned.conclusion, 'pass')
  const warning = planned.findings.find((item) => item.id === 'DIA-01')
  assert.equal(warning.level, 'suggestion')

  const landed = evaluate({
    analysis: { ...analysis, diagramPlan: [{ type: 'business', title: '导入业务', scenario: '批量导入', refs: [] }] },
    flowcharts: [{ diagramType: 'business' }],
  })
  assert.equal(landed.findings.filter((item) => item.id === 'DIA-01').length, 0)
})

test('merged findings dedupe by id and location and cap blockers', () => {
  const deterministic = [
    { id: 'APP-01', level: 'blocker', location: '四、功能说明', issue: '缺少设计', action: 'update_analysis' },
  ]
  const model = [
    { id: 'APP-01', level: 'blocker', location: '四、功能说明', issue: '重复项应被丢弃', action: 'update_analysis' },
    { id: 'M-02', level: 'blocker', location: '三、需求说明', issue: '验收不可观察', action: 'update_analysis' },
  ]
  const merged = mergeFindings(deterministic, model)
  assert.equal(merged.length, 2)

  const many = Array.from({ length: MAX_BLOCKERS + 2 }, (_, index) => ({
    id: `M-${index}`, level: 'blocker', location: `第 ${index} 处`, issue: '问题', action: 'update_analysis',
  }))
  const capped = mergeFindings(many, [])
  assert.equal(capped.filter((item) => item.level === 'blocker').length, MAX_BLOCKERS)
  assert.equal(capped.length, MAX_BLOCKERS + 2)
  assert.ok(capped.slice(MAX_BLOCKERS).every((item) => item.issue.startsWith('（超出阻断上限，转为建议）')))
})
