// Deterministic, self-contained prototype page renderer.
//
// Rules (see SPEC-0002 and the prototype-workbench capability):
// - no scripts, no external resources, no inline handlers
// - exactly one page is rendered per request, the caller picks the index
// - content comes from the confirmed analysis (function description, fields,
//   states, interactions); the five page states are always inspectable
const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #f7f7f8; color: #17171a;
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.6; }
  .page { max-width: 1120px; margin: 0 auto; background: #fff; border: 1px solid #e8e8ec; border-radius: 12px; overflow: hidden; }
  .bar { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid #e8e8ec; flex-wrap: wrap; }
  .title { font-size: 15px; font-weight: 600; }
  .meta { color: #6b6b76; font-size: 12px; }
  .body { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
  .note { color: #6b6b76; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
  .card { border: 1px solid #e8e8ec; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .card h3 { margin: 0; font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .tag { font-size: 11px; font-weight: 400; color: #6b6b76; border: 1px solid #e8e8ec; border-radius: 10px; padding: 0 6px; }
  .desc { margin: 0; }
  .sub { margin: 0; font-size: 12px; font-weight: 600; color: #6b6b76; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #e8e8ec; padding: 4px 8px; text-align: left; vertical-align: top; }
  th { background: #fafafb; color: #6b6b76; font-weight: 500; }
  ul { margin: 0; padding-left: 18px; }
  .states { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
  .state { border: 1px dashed #d8d8de; border-radius: 10px; padding: 10px; background: #fafafb; }
  .state h4 { margin: 0 0 6px; font-size: 12px; color: #6b6b76; font-weight: 500; }
  .empty-line { color: #9a9aa4; }
  .skeleton { height: 12px; border-radius: 6px; background: #ededf0; margin-bottom: 8px; }
  .error { color: #b42318; }
  .denied { color: #8a5a00; }
  h2.section { margin: 0; font-size: 13px; font-weight: 600; color: #6b6b76; }
`
const STATE_LABELS = [
  ['default', '默认态'],
  ['empty', '空态'],
  ['loading', '加载中'],
  ['error', '错误态'],
  ['denied', '无权限'],
]

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function asTextList(value) {
  return (Array.isArray(value) ? value : []).map((item) => String(item || '').trim()).filter(Boolean)
}

function normalizeFunction(entry) {
  const source = typeof entry === 'string' ? { name: entry } : (entry || {})
  return {
    name: String(source.name || source.title || '').trim(),
    description: String(source.description || '').trim(),
    module: String(source.module || '').trim(),
    app: String(source.app || '').trim(),
    acceptance: String(source.acceptance || '').trim(),
    fields: Array.isArray(source.fields) ? source.fields.filter((field) => field && field.name) : [],
    states: Array.isArray(source.states) ? source.states.filter((state) => state && state.name) : [],
    interactions: asTextList(source.interactions),
  }
}

function functionsOf(page) {
  return (Array.isArray(page && page.functions) ? page.functions : []).map(normalizeFunction)
}

function stateBlock(kind) {
  if (kind === 'empty') return '<div class="empty-line">暂无数据</div>'
  if (kind === 'loading') return '<div class="skeleton" style="width:80%"></div><div class="skeleton" style="width:60%"></div><div class="skeleton" style="width:40%"></div>'
  if (kind === 'error') return '<div class="error">加载失败，请稍后重试</div>'
  if (kind === 'denied') return '<div class="denied">当前角色无权查看该页面</div>'
  return '<div class="note">默认内容区</div>'
}

function fieldsTable(fields) {
  if (!fields.length) return '<div class="note">分析未提供字段</div>'
  const rows = fields.map((field) => '<tr><td>' + escapeHtml(field.name) + '</td><td>'
    + escapeHtml(field.type || '文本') + '</td><td>' + (field.required ? '必填' : '可选') + '</td><td>'
    + escapeHtml(field.note || '') + '</td></tr>').join('')
  return '<table><thead><tr><th>字段</th><th>类型</th><th>必填</th><th>说明</th></tr></thead><tbody>'
    + rows + '</tbody></table>'
}

function functionCard(fn, page) {
  const tags = [fn.app, fn.module || page.module].filter(Boolean)
    .map((label) => '<span class="tag">' + escapeHtml(label) + '</span>').join('')
  const declared = fn.states.length
    ? '<div class="states">' + fn.states.map((state) => '<div class="state"><h4>'
      + escapeHtml(state.name) + '</h4><div class="note">' + escapeHtml(state.description || '') + '</div></div>').join('') + '</div>'
    : ''
  const interactions = fn.interactions.length
    ? '<ul>' + fn.interactions.map((line) => '<li>' + escapeHtml(line) + '</li>').join('') + '</ul>'
    : '<div class="note">分析未提供交互说明</div>'
  return '<div class="card"><h3>' + escapeHtml(fn.name || '未命名功能') + tags + '</h3>'
    + '<p class="desc">' + escapeHtml(fn.description || '分析未提供说明') + '</p>'
    + '<div class="sub">字段</div>' + fieldsTable(fn.fields)
    + (declared ? '<div class="sub">功能状态</div>' + declared : '')
    + '<div class="sub">关键交互</div>' + interactions
    + (fn.acceptance ? '<div class="sub">验收</div><div class="note">' + escapeHtml(fn.acceptance) + '</div>' : '')
    + '</div>'
}

const TOKEN_VARS = {
  accent: '--page-accent',
  text: '--page-text',
  muted: '--page-muted',
  background: '--page-bg',
  border: '--page-border',
  radius: '--page-radius',
  fontFamily: '--page-font',
  fontSize: '--page-font-size',
}

/** Tokens come from the design spec of the page's app, else the first entry. */
function tokensOf(prototype, page) {
  const spec = prototype && prototype.designSpec
  const apps = spec && Array.isArray(spec.applications) ? spec.applications : []
  if (!apps.length) return {}
  const app = page && page.app
  const hit = (app && apps.find((entry) => entry && entry.name === app)) || apps[0]
  const tokens = hit && hit.tokens
  return tokens && typeof tokens === 'object' ? tokens : {}
}

function tokenCss(prototype, page) {
  const tokens = tokensOf(prototype, page)
  const declarations = Object.entries(tokens)
    .filter(([key, value]) => TOKEN_VARS[key] && typeof value === 'string' && value.trim())
    .map(([key, value]) => TOKEN_VARS[key] + ':' + value.trim())
  if (!declarations.length) return ''
  return ':root{' + declarations.join(';') + '}'
    + 'body{background:var(--page-bg,#f7f7f8);color:var(--page-text,#17171a);'
    + 'font-family:var(--page-font,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif);'
    + 'font-size:var(--page-font-size,13px)}'
    + '.page{border-color:var(--page-border,#e8e8ec);border-radius:var(--page-radius,12px)}'
    + '.bar,.card,.state,th,td{border-color:var(--page-border,#e8e8ec)}'
    + '.meta,.note,.state h4,.sub{color:var(--page-muted,#6b6b76)}'
    + '.title{color:var(--page-text,#17171a)}'
}

/**
 * Render one prototype page as a self-contained HTML document.
 * @param {{ pages?: any[], designSpec?: { applications?: any[] } }} prototype
 * @param {number} index
 */
export function renderPrototypePage(prototype, index = 0) {
  const pages = Array.isArray(prototype && prototype.pages) ? prototype.pages : []
  if (!pages.length) {
    return {
      status: 404,
      body: '该原型还没有页面',
      code: 'PROTOTYPE_PAGES_EMPTY',
    }
  }
  const position = Math.min(Math.max(Number(index) || 0, 0), pages.length - 1)
  const page = pages[position] || {}
  if (typeof page.html === 'string' && page.html.trim()) {
    const authored = page.html.trim()
    return {
      status: 200,
      raw: 'text/html; charset=utf-8',
      body: authored,
      code: 'PROTOTYPE_SKILL_HTML',
    }
  }
  const name = escapeHtml(page.name || '未命名页面')
  const functions = functionsOf(page)
  const cards = functions.length
    ? '<div class="grid">' + functions.map((fn) => functionCard(fn, page)).join('') + '</div>'
    : '<div class="empty-line">该页面尚未标注功能点</div>'
  const pageInteractions = asTextList(page.interactions)
  const interactions = pageInteractions.length
    ? '<h2 class="section">页面交互</h2><ul>' + pageInteractions.map((line) => '<li>' + escapeHtml(line) + '</li>').join('') + '</ul>'
    : ''
  const declaredPageStates = Array.isArray(page.states) ? page.states.filter((state) => state && state.name) : []
  const stateItems = declaredPageStates.length
    ? declaredPageStates.map((state) => '<div class="state"><h4>' + escapeHtml(state.name) + '</h4><div class="note">'
      + escapeHtml(state.description || '') + '</div></div>').join('')
    : STATE_LABELS.map(([kind, label]) =>
      '<div class="state"><h4>' + label + '</h4>' + stateBlock(kind) + '</div>').join('')
  const states = declaredPageStates.length
    ? '<div class="states">' + stateItems + '</div>'
    : '<div class="states">' + stateItems + '</div>'
  const tokens = tokenCss(prototype, page)
  const html = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; frame-ancestors \'none\'">',
    '<title>' + name + '</title><style>' + STYLE + '</style>',
    tokens ? '<style>' + tokens + '</style>' : '',
    '</head><body>',
    '<div class="page">',
    '<div class="bar"><span class="title">' + name + '</span>',
    '<span class="meta">页面 ' + (position + 1) + ' / ' + pages.length + '</span>',
    '<span class="meta">功能点 ' + functions.length + '</span>',
    page.module ? '<span class="meta">模块：' + escapeHtml(page.module) + '</span>' : '',
    page.app ? '<span class="meta">应用：' + escapeHtml(page.app) + '</span>' : '',
    '</div>',
    '<div class="body">',
    '<h2 class="section">功能与内容</h2>',
    cards,
    interactions,
    '<h2 class="section">页面状态</h2>',
    states,
    '</div></div></body></html>',
  ].join('')
  return { status: 200, raw: 'text/html; charset=utf-8', body: html, index: position, pages: pages.length }
}
