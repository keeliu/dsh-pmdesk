/**
 * Read-only HTML rendering of one analysis version.
 *
 * The analysis JSON is produced by the prd-analysis skill and stored verbatim.
 * This renderer turns it into a self-contained page so the knowledge list can
 * open a readable document in the browser instead of a JSON dump.
 */

import { groupByModule } from './spec-contract.mjs'

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPES[ch])
}

function text(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('、')
  return value.name || value.text || value.title || value.rule || value.detail || ''
}

function list(items, renderItem) {
  const rows = (Array.isArray(items) ? items : []).map(renderItem).filter(Boolean)
  return rows.length ? `<ul>${rows.map((row) => `<li>${row}</li>`).join('')}</ul>` : ''
}

function section(title, body) {
  return body ? `<section><h2>${esc(title)}</h2>${body}</section>` : ''
}

function functionDetail(fn) {
  if (!fn || typeof fn !== 'object') return ''
  const fields = Array.isArray(fn.fields) ? fn.fields : []
  const states = Array.isArray(fn.states) ? fn.states : []
  const interactions = Array.isArray(fn.interactions) ? fn.interactions : []
  const fieldRows = fields.map((field) => `<tr><td>${esc(text(field.name))}</td><td>${esc(text(field.type || '文本'))}</td><td>${field.required ? '必填' : '可选'}</td><td>${esc(text(field.note))}</td></tr>`).join('')
  const parts = [
    fieldRows ? `<table class="fields"><thead><tr><th>字段</th><th>类型</th><th>必填</th><th>说明</th></tr></thead><tbody>${fieldRows}</tbody></table>` : '',
    states.length ? `<div class="chips">${states.map((state) => `<span class="chip">${esc(text(state.name))}${state.description ? '：' + esc(text(state.description)) : ''}</span>`).join('')}</div>` : '',
    interactions.length ? `<div class="muted">交互：${esc(interactions.map(text).filter(Boolean).join('；'))}</div>` : '',
  ].filter(Boolean)
  return parts.length ? `<div class="fn-detail">${parts.join('')}</div>` : ''
}

function functionList(functions) {
  return list(functions, (fn) => {
    if (typeof fn === 'string') return esc(fn)
    const name = esc(text(fn.name))
    if (!name) return ''
    const detail = text(fn.description || fn.detail)
    const acceptance = text(fn.acceptance)
    const head = `<strong>${name}</strong>${detail ? `<span class="muted">：${esc(detail)}</span>` : ''}${acceptance ? `<span class="acceptance">（验收：${esc(acceptance)}）</span>` : ''}`
    return head + functionDetail(fn)
  })
}

function ruleList(rules) {
  return list(rules, (rule) => (typeof rule === 'string' ? esc(rule) : esc(text(rule.name || rule.rule || rule.text))))
}

function nameOf(item) {
  return typeof item === 'string' ? item : text(item && (item.name || item.rule || item.text))
}

function moduleBlocks(design) {
  return groupByModule(design).map((group) => {
    const parts = [
      group.functions.length ? `<div class="sub"><h4>功能说明</h4>${functionList(group.functions)}</div>` : '',
      group.rules.length ? `<div class="sub"><h4>业务规则说明</h4>${ruleList(group.rules)}</div>` : '',
      group.support.length
        ? `<div class="sub"><h4>支撑功能说明</h4><p>${esc(group.support.map(nameOf).join('、'))}</p></div>` : '',
    ].filter(Boolean).join('')
    return `<div class="module"><h4 class="module-head">${esc(group.label)}</h4>${parts}</div>`
  }).join('')
}

function appBlock(design) {
  const name = esc(text(design && design.name))
  if (!name) return ''
  const summary = design.summary ? `<span class="muted"> · ${esc(text(design.summary))}</span>` : ''
  return `<article class="app"><h3>${name}${summary}</h3>${moduleBlocks(design)}</article>`
}

export function renderAnalysisHtml({ title, code, version, createdAt, skill, analysis }) {
  const data = analysis && typeof analysis === 'object' ? analysis : {}
  const designs = Array.isArray(data.applicationDesigns) ? data.applicationDesigns : []
  const systems = Array.isArray(data.integrationSystems) ? data.integrationSystems : []
  const acceptance = Array.isArray(data.acceptance)
    ? data.acceptance.map((item) => esc(text(item))).filter(Boolean)
    : data.acceptance ? [esc(String(data.acceptance))] : []
  const flows = Array.isArray(data.flows) ? data.flows.map((step) => esc(text(step))).filter(Boolean) : []

  const designBlocks = designs.map(appBlock).filter(Boolean)
  const publicRules = Array.isArray(data.rules) ? data.rules : []
  const publicSupport = Array.isArray(data.supportFunctions) ? data.supportFunctions : []
  const publicBlock = designBlocks.length && (publicRules.length || publicSupport.length)
    ? `<div class="module"><h4 class="module-head">公共规则与支撑</h4>${
        publicRules.length ? `<div class="sub"><h4>业务规则说明</h4>${ruleList(publicRules)}</div>` : ''
      }${
        publicSupport.length ? `<div class="sub"><h4>支撑功能说明</h4><p>${esc(publicSupport.map(nameOf).join('、'))}</p></div>` : ''
      }</div>`
    : ''
  const flatDesign = designBlocks.length
    ? designBlocks.join('') + publicBlock
    : moduleBlocks({ functions: data.functions, rules: publicRules, supportFunctions: publicSupport })

  const systemBlocks = systems.map((system) => {
    const name = esc(text(system.system || system.name))
    if (!name) return ''
    const items = list(system.items, (item) => `${esc(text(item.name || item))}${item && item.detail ? `<span class="muted">：${esc(text(item.detail))}</span>` : ''}`)
    return `<article class="app"><h3>${name}${system.direction ? `<span class="muted"> · 方向 ${esc(text(system.direction))}</span>` : ''}</h3>${system.description ? `<p class="muted">${esc(text(system.description))}</p>` : ''}${items}</article>`
  }).filter(Boolean)

  const diagramPlan = Array.isArray(data.diagramPlan) ? data.diagramPlan : []
  const planBlock = diagramPlan.length
    ? `<table class="fields"><thead><tr><th>图类型</th><th>图题</th><th>场景</th><th>依据</th></tr></thead><tbody>${
      diagramPlan.map((plan) => `<tr><td>${esc(text(plan.type))}</td><td>${esc(text(plan.title))}</td><td>${esc(text(plan.scenario))}</td><td>${esc((plan.refs || []).join('、'))}</td></tr>`).join('')
    }</tbody></table>`
    : ''

  const body = [
    section('需求描述', data.description ? `<p class="prose">${esc(data.description)}</p>` : ''),
    section('图表计划', planBlock),
    section('业务流程', flows.length
      ? `<ol class="flow">${flows.map((step) => `<li>${step}</li>`).join('')}</ol>`
      : data.flows ? `<p class="prose">${esc(text(data.flows))}</p>` : ''),
    section('功能设计', flatDesign || '<p class="muted">暂无功能点</p>'),
    section('集成说明', systemBlocks.length
      ? systemBlocks.join('')
      : data.integration
        ? `<p class="prose">${esc(String(data.integration))}</p>`
        : '<p class="muted">未识别到项目范围外的集成系统</p>'),
    section('验收口径', acceptance.length ? `<ul>${acceptance.map((item) => `<li>${item}</li>`).join('')}</ul>` : ''),
  ].join('')

  const meta = [
    code ? `编号 ${esc(code)}` : '',
    `分析 v${esc(version || '')}`,
    skill ? `生成技能 ${esc(skill)}` : '',
    createdAt ? `生成时间 ${esc(createdAt)}` : '',
  ].filter(Boolean).join(' · ')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title || '需求分析')}</title>
<style>
:root{color-scheme:light}
body{margin:0;background:#f6f7f9;color:#1d2129;font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:960px;margin:0 auto;padding:32px 28px 64px;background:#fff;min-height:100vh;box-sizing:border-box}
header{border-bottom:1px solid #e5e6eb;padding-bottom:14px;margin-bottom:20px}
h1{font-size:22px;margin:0 0 6px}
.meta{font-size:12px;color:#86909c}
section{margin:22px 0}
h2{font-size:16px;margin:0 0 10px;padding-left:8px;border-left:3px solid #165dff}
h3{font-size:14px;margin:12px 0 6px}
h4{font-size:13px;margin:8px 0 4px;color:#4e5969}
.module{border-left:2px solid #e5e6eb;padding-left:10px;margin:8px 0}
.module-head{color:#1d2129;margin:6px 0 2px}
ul,ol{margin:0;padding-left:20px}
li{margin:3px 0}
.app{border:1px solid #e5e6eb;border-radius:8px;padding:10px 14px;margin:8px 0}
.sub{margin-top:8px}
.prose{margin:0;white-space:pre-wrap}
.muted{color:#86909c;font-weight:400}
.acceptance{color:#00b42a;font-size:12px}
.fn-detail{margin:4px 0 8px;padding-left:10px;border-left:2px dashed #e5e6eb}
table.fields{width:100%;border-collapse:collapse;font-size:12px;margin:4px 0}
table.fields th,table.fields td{border:1px solid #e5e6eb;padding:3px 6px;text-align:left}
table.fields th{background:#f7f8fa;color:#4e5969;font-weight:500}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0}
.chip{font-size:12px;border:1px solid #e5e6eb;border-radius:10px;padding:0 6px;background:#f7f8fa}
@media print{body{background:#fff}main{padding:0}}
</style>
</head>
<body><main>
<header><h1>${esc(title || '需求分析')}</h1><div class="meta">${meta}</div></header>
${body || '<p class="muted">该分析版本正文为空。</p>'}
</main></body></html>`
}
