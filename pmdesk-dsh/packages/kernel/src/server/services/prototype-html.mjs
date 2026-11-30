// Deterministic, self-contained prototype page renderer.
//
// Rules (see SPEC-0002 and the prototype-workbench capability):
// - no scripts, no external resources, no inline handlers
// - exactly one page is rendered per request, the caller picks the index
// - the default / empty / loading / error / denied states are all present so a
//   reviewer can inspect them without running the prototype
const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #f7f7f8; color: #17171a;
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.6; }
  .page { max-width: 1120px; margin: 0 auto; background: #fff; border: 1px solid #e8e8ec; border-radius: 12px; overflow: hidden; }
  .bar { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid #e8e8ec; }
  .title { font-size: 15px; font-weight: 600; }
  .meta { color: #6b6b76; font-size: 12px; }
  .body { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
  .note { color: #6b6b76; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
  .card { border: 1px solid #e8e8ec; border-radius: 10px; padding: 12px; }
  .card h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; }
  ul { margin: 0; padding-left: 18px; }
  .states { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
  .state { border: 1px dashed #d8d8de; border-radius: 10px; padding: 12px; background: #fafafb; }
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

function functionsOf(page) {
  const list = Array.isArray(page && page.functions) ? page.functions : []
  return list
    .map((entry) => (typeof entry === 'string' ? entry : entry && entry.name))
    .filter((name) => typeof name === 'string' && name.trim())
}

function stateBlock(kind) {
  if (kind === 'empty') return '<div class="empty-line">暂无数据</div>'
  if (kind === 'loading') return '<div class="skeleton" style="width:80%"></div><div class="skeleton" style="width:60%"></div><div class="skeleton" style="width:40%"></div>'
  if (kind === 'error') return '<div class="error">加载失败，请稍后重试</div>'
  if (kind === 'denied') return '<div class="denied">当前角色无权查看该页面</div>'
  return '<div class="note">默认内容区</div>'
}

/**
 * Render one prototype page as a self-contained HTML document.
 * @param {{ pages?: any[] }} prototype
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
    ? '<div class="grid">' + functions.map((fn) => '<div class="card"><h3>' + escapeHtml(fn) + '</h3><div class="note">功能说明待补充</div></div>').join('') + '</div>'
    : '<div class="empty-line">该页面尚未标注功能点</div>'
  const states = STATE_LABELS.map(([kind, label]) =>
    '<div class="state"><h4>' + label + '</h4>' + stateBlock(kind) + '</div>').join('')
  const html = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; frame-ancestors \'none\'">',
    '<title>' + name + '</title><style>' + STYLE + '</style></head><body>',
    '<div class="page">',
    '<div class="bar"><span class="title">' + name + '</span>',
    '<span class="meta">页面 ' + (position + 1) + ' / ' + pages.length + '</span>',
    '<span class="meta">功能点 ' + functions.length + '</span></div>',
    '<div class="body">',
    '<h2 class="section">功能与内容</h2>',
    cards,
    '<h2 class="section">页面状态</h2>',
    '<div class="states">' + states + '</div>',
    '</div></div></body></html>',
  ].join('')
  return { status: 200, raw: 'text/html; charset=utf-8', body: html, index: position, pages: pages.length }
}
