/**
 * Deterministic quality checks for a requirement specification.
 *
 * The kernel can verify structure, coverage and leaks from its own data; the
 * model adds semantic findings through prd-quality and submits them with
 * `run_spec_quality`. Both are merged here with a stable finding shape so the
 * UI, publish gate and iteration spec read the same report.
 */
import { parseJson } from '../db.mjs'
import { assertSpecContract, specSections } from './spec-contract.mjs'
import { injectAnnotation, validateAnnotatedPage } from './page-annotation.mjs'

export const FINDING_ACTIONS = ['update_analysis', 'generate_flowchart', 'generate_prototype', 'regenerate_spec']
export const MAX_BLOCKERS = 5
const BODY_IDS = ['overview', 'flow', 'requirements', 'functions', 'integration', 'appendix-a']

const TERM_PATTERNS = [
  [/\/api\//i, '接口路径'],
  [/\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i, 'SQL 语句'],
  [/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:json|id|at|dir|hash)\b/i, '表名或字段名'],
]

function finding(id, level, location, issue, action) {
  return { id, level, location, issue, action }
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function designName(design) {
  return String((design && (design.name || design.title)) || '').trim()
}

export function capBlockers(findings) {
  const blockers = findings.filter((item) => item.level === 'blocker')
  if (blockers.length <= MAX_BLOCKERS) return findings
  const overflow = new Set(blockers.slice(MAX_BLOCKERS))
  return findings.map((item) => (overflow.has(item)
    ? { ...item, level: 'suggestion', issue: `（超出阻断上限，转为建议）${item.issue}` }
    : item))
}

export function mergeFindings(deterministic, model = []) {
  const merged = new Map()
  const add = (item) => {
    if (!item || typeof item !== 'object') return
    const id = String(item.id || '').trim()
    const issue = String(item.issue || '').trim()
    if (!id || !issue) return
    const level = item.level === 'suggestion' ? 'suggestion' : 'blocker'
    const action = FINDING_ACTIONS.includes(item.action) ? item.action : 'regenerate_spec'
    const location = String(item.location || '').trim()
    const key = `${id}|${location}`
    if (!merged.has(key)) merged.set(key, { id, level, location, issue, action })
  }
  for (const item of deterministic) add(item)
  for (const item of Array.isArray(model) ? model : []) add(item)
  const capped = capBlockers([...merged.values()])
  return capped
}

function functionNames(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => String(typeof item === 'string' ? item : (item && (item.name || item.title)) || '').trim())
    .filter(Boolean)
}

export function evaluateSpecQuality({ req, analysis, prototype, specHtml, flowcharts = [] }) {
  const findings = []
  const checks = []
  const record = (id, detail) => checks.push({ id, ok: !findings.some((item) => item.id === id && item.level === 'blocker'), detail: detail || '' })
  const sections = specSections(specHtml)
  const bodyText = BODY_IDS
    .map((id) => sections.find((section) => section.id === id))
    .filter(Boolean)
    .map((section) => stripHtml(section.html))
    .join(' ')
  const appendixB = sections.find((section) => section.id === 'appendix-b')

  try {
    assertSpecContract(specHtml, { docType: 'requirement', checkCodes: false })
    record('CH-01')
  } catch (error) {
    findings.push(finding('CH-01', 'blocker', '章节结构', error.message, 'regenerate_spec'))
    record('CH-01', error.code)
  }

  const designs = Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
  const designNames = new Set(designs.map(designName).filter(Boolean))
  const involved = parseJson(req.involved_apps_json, []) || []
  for (const app of involved) {
    if (app && !designNames.has(String(app))) {
      findings.push(finding('APP-01', 'blocker', '四、功能说明', `涉及应用「${app}」缺少功能设计`, 'update_analysis'))
    }
  }
  for (const design of designs) {
    if (!(design.functions || []).length) {
      findings.push(finding('APP-01', 'blocker', '四、功能说明', `应用「${designName(design) || '未命名'}」没有功能点`, 'update_analysis'))
    }
  }
  record('APP-01')

  const systems = Array.isArray(analysis.integrationSystems) ? analysis.integrationSystems : []
  for (const system of systems) {
    if (!(system.items || []).length) {
      findings.push(finding('INT-01', 'blocker', '五、集成与验收', `集成系统「${system.system || '未命名'}」没有功能点`, 'update_analysis'))
    }
  }
  record('INT-01')

  const pages = parseJson(prototype ? prototype.pages_json : '[]', []) || []
  if (!prototype || prototype.status !== 'confirmed') {
    findings.push(finding('PRO-01', 'blocker', '附录 A', '原型尚未确认，说明书缺少原型依据', 'generate_prototype'))
  } else if (!pages.length) {
    findings.push(finding('PRO-01', 'blocker', '附录 A', '原型没有页面', 'generate_prototype'))
  } else {
    pages.forEach((page, index) => {
      const title = String(page.name || page.title || `页面 ${index + 1}`)
      if (!String(page.module || '').trim()) {
        findings.push(finding('PRO-01', 'blocker', `附录 A · ${title}`, '原型页面缺少所属模块', 'generate_prototype'))
      }
      if (appendixAOf(sections) && !appendixAOf(sections).includes(title)) {
        findings.push(finding('PRO-01', 'blocker', `附录 A · ${title}`, '附录 A 未覆盖该原型页面', 'regenerate_spec'))
      }
    })
  }
  record('PRO-01')

  for (const [pattern, label] of TERM_PATTERNS) {
    const match = pattern.exec(bodyText)
    if (match) {
      findings.push(finding('TXT-01', 'blocker', '正文', `正文出现${label}「${match[0]}」，应改为业务用语`, 'update_analysis'))
    }
  }
  record('TXT-01')

  const code = String(req.code || '').trim()
  if (code && bodyText.includes(code)) {
    findings.push(finding('NUM-01', 'blocker', '正文', `需求编号「${code}」只能出现在附录 B`, 'regenerate_spec'))
  }
  record('NUM-01')

  const traceText = appendixB ? stripHtml(appendixB.html) : ''
  if (!appendixB) {
    findings.push(finding('TRC-01', 'blocker', '附录 B', '缺少追踪清单附录', 'regenerate_spec'))
  } else {
    const missing = []
    if (!/分析版本/.test(traceText)) missing.push('分析版本')
    if (!/原型版本/.test(traceText)) missing.push('原型版本')
    if (!/生成技能|技能/.test(traceText)) missing.push('生成技能')
    if (!/生成时间/.test(traceText)) missing.push('生成时间')
    if (!/评审轮次/.test(traceText)) missing.push('评审轮次')
    if (missing.length) {
      findings.push(finding('TRC-01', 'blocker', '附录 B', `追踪清单缺少：${missing.join('、')}`, 'regenerate_spec'))
    }
  }
  record('TRC-01')

  const analysisFunctions = designs.flatMap((design) => (Array.isArray(design.functions) ? design.functions : []))
  if (!analysisFunctions.length) analysisFunctions.push(...(Array.isArray(analysis.functions) ? analysis.functions : []))
  for (const fn of analysisFunctions) {
    const name = typeof fn === 'string' ? fn : String((fn && (fn.name || fn.title)) || '').trim()
    if (!name) continue
    const described = typeof fn === 'object' && (String(fn.description || '').trim() || String(fn.acceptance || '').trim())
    if (!described) {
      findings.push(finding('ANL-01', 'blocker', '四、功能说明', `分析功能「${name}」缺少说明与验收`, 'update_analysis'))
    }
  }
  record('ANL-01')

  const pageFunctionNames = new Set()
  for (const page of pages) {
    for (const name of functionNames(page && page.functions)) pageFunctionNames.add(name)
  }
  if (pages.length && pageFunctionNames.size) {
    for (const fn of analysisFunctions) {
      const name = typeof fn === 'string' ? fn : String((fn && (fn.name || fn.title)) || '').trim()
      if (name && !pageFunctionNames.has(name)) {
        findings.push(finding('PRT-01', 'blocker', '附录 A', `分析功能「${name}」未被任何原型页面覆盖`, 'generate_prototype'))
      }
    }
  }
  record('PRT-01')

  const plans = Array.isArray(analysis.diagramPlan) ? analysis.diagramPlan : []
  const diagramTypes = new Set((Array.isArray(flowcharts) ? flowcharts : [])
    .map((row) => (row && (row.diagramType || (parseJson(row.source_json, {}) || {}).diagramType)) || '')
    .filter(Boolean))
  for (const plan of plans) {
    if (plan && plan.type && !diagramTypes.has(plan.type)) {
      findings.push(finding('DIA-01', 'suggestion', '二、业务流程', `图计划「${plan.title || plan.type}」还没有对应的流程图`, 'generate_flowchart'))
    }
  }
  record('DIA-01')

  // 标注副本契约：对当前说明书正文执行一次内存注入并自检，覆盖运行时、数据块与 pageId 一致性。
  let annDetail = '标注契约：通过'
  try {
    const injected = injectAnnotation(specHtml, { pageId: String(req.code || 'spec') })
    const annCheck = validateAnnotatedPage(injected.html)
    if (!annCheck.ok) {
      annDetail = `标注契约失败：${annCheck.errors.join('；')}`
      findings.push(finding('ANN-01', 'suggestion', '标注副本', `标注副本结构不完整：${annCheck.errors.join('；')}`, 'regenerate_spec'))
    } else {
      const warnings = [...injected.warnings, ...annCheck.warnings]
      if (warnings.length) annDetail = `标注契约警告：${warnings.join('；')}`
    }
  } catch (error) {
    annDetail = `标注注入失败：${error.message}`
    findings.push(finding('ANN-01', 'suggestion', '标注副本', `标注注入失败：${error.message}`, 'regenerate_spec'))
  }
  record('ANN-01', annDetail)

  const capped = capBlockers(findings)
  return {
    conclusion: capped.some((item) => item.level === 'blocker') ? 'blocked' : 'pass',
    findings: capped,
    checks,
  }
}

function appendixAOf(sections) {
  const section = sections.find((item) => item.id === 'appendix-a')
  return section ? section.html : ''
}

export function summarizeQuality(findings) {
  const blockers = findings.filter((item) => item.level === 'blocker')
  return {
    conclusion: blockers.length ? 'blocked' : 'pass',
    blockers: blockers.length,
    suggestions: findings.length - blockers.length,
  }
}
