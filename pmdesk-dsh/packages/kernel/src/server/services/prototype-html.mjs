// Deterministic, self-contained interactive prototype page renderer.
//
// Rules (see SPEC-0002 and the prototype-workbench capability):
// - inline styles and inline scripts only; no external resources, no inline
//   handlers, no javascript: URLs
// - exactly one page is rendered per request, the caller picks the index
// - content comes from the confirmed analysis (function description, fields,
//   states, interactions); pages authored by skills pass through with the
//   design tokens and a script-allowing CSP meta injected
// - design tokens surface as --page-* CSS variables with safe fallbacks
const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: var(--page-bg, #f7f7f8); color: var(--page-text, #17171a);
    font-family: var(--page-font, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif);
    font-size: var(--page-font-size, 13px); line-height: 1.6; }
  .page { max-width: 1120px; margin: 0 auto; background: #fff; border: 1px solid var(--page-border, #e8e8ec); border-radius: var(--page-radius, 12px); overflow: hidden; }
  .topbar { display: flex; align-items: center; gap: 8px; padding: 8px 16px; background: var(--page-bg, #f7f7f8);
    border-bottom: 1px solid var(--page-border, #e8e8ec); color: var(--page-muted, #6b6b76); font-size: 12px; flex-wrap: wrap; }
  .topbar .app { font-weight: 600; color: var(--page-accent, #2b6cff); }
  .bar { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--page-border, #e8e8ec); flex-wrap: wrap; }
  .title { font-size: 15px; font-weight: 600; }
  .switcher { display: flex; gap: 6px; margin-left: auto; flex-wrap: wrap; }
  .switcher button { font: inherit; font-size: 12px; padding: 4px 12px; border-radius: var(--page-radius, 12px);
    border: 1px solid var(--page-border, #e8e8ec); background: #fff; color: var(--page-text, #17171a); cursor: pointer; }
  .switcher button.active { background: var(--page-accent, #2b6cff); border-color: var(--page-accent, #2b6cff); color: #fff; }
  .body { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
  .note { color: var(--page-muted, #6b6b76); margin: 0; }
  .placeholder { color: var(--page-muted, #6b6b76); font-size: 12px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
  .card { border: 1px solid var(--page-border, #e8e8ec); border-radius: var(--page-radius, 12px); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .card h3 { margin: 0; font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .tag { font-size: 11px; font-weight: 400; color: var(--page-muted, #6b6b76); border: 1px solid var(--page-border, #e8e8ec); border-radius: 10px; padding: 0 6px; }
  .desc { margin: 0; }
  .form { display: flex; flex-direction: column; gap: 8px; }
  .field { display: grid; grid-template-columns: 120px 1fr; gap: 8px; align-items: start; }
  .field-label { font-weight: 600; font-size: 12px; padding-top: 6px; }
  .req { color: var(--page-accent, #2b6cff); font-style: normal; margin-left: 4px; }
  .field-note { grid-column: 2; font-size: 11px; color: var(--page-muted, #6b6b76); }
  input, select, textarea { font: inherit; font-size: 12px; padding: 6px 8px; border: 1px solid var(--page-border, #e8e8ec);
    border-radius: var(--page-radius, 12px); background: #fff; color: var(--page-text, #17171a); width: 100%; }
  textarea { min-height: 64px; resize: vertical; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .btn { font: inherit; font-size: 12px; padding: 6px 14px; border-radius: var(--page-radius, 12px);
    border: 1px solid var(--page-accent, #2b6cff); background: var(--page-accent, #2b6cff); color: #fff; cursor: pointer; }
  .btn.secondary { background: #fff; color: var(--page-accent, #2b6cff); }
  h2.section { margin: 0; font-size: 13px; font-weight: 600; color: var(--page-muted, #6b6b76); }
  .panel.hidden { display: none; }
  .empty-line { color: var(--page-muted, #6b6b76); }
  .skeleton { height: 12px; border-radius: 6px; background: #ededf0; margin-bottom: 8px; }
  .error { color: #b42318; }
  .denied { color: #8a5a00; }
  .feedback { border: 1px solid var(--page-accent, #2b6cff); background: var(--page-bg, #f7f7f8); color: var(--page-text, #17171a);
    border-radius: var(--page-radius, 12px); padding: 8px 12px; font-size: 12px; }
  .pager { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--page-border, #e8e8ec); flex-wrap: wrap; }
  .pager a { color: var(--page-accent, #2b6cff); text-decoration: none; border: 1px solid var(--page-border, #e8e8ec);
    border-radius: var(--page-radius, 12px); padding: 2px 10px; font-size: 12px; }
  .pager a.cur { background: var(--page-accent, #2b6cff); color: #fff; border-color: var(--page-accent, #2b6cff); }
  .pager .off { color: var(--page-muted, #6b6b76); padding: 2px 10px; font-size: 12px; }
  .pager .nums { display: flex; gap: 6px; }
  ul { margin: 0; padding-left: 18px; }
`
const STATE_LABELS = [
  ['default', '默认态'],
  ['empty', '空态'],
  ['loading', '加载中'],
  ['error', '错误态'],
  ['denied', '无权限'],
]

const CSP_META = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:; frame-ancestors \'none\'">'

const SCRIPT = `
(function () {
  var switcher = document.getElementById('state-switcher');
  if (switcher) {
    switcher.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-state');
        document.querySelectorAll('.panel').forEach(function (panel) {
          panel.classList.toggle('hidden', panel.getAttribute('data-state') !== target);
        });
        switcher.querySelectorAll('button').forEach(function (item) {
          item.classList.toggle('active', item === btn);
        });
      });
    });
  }
  var feedback = document.getElementById('feedback');
  var timer = null;
  function showFeedback(text) {
    if (!feedback) return;
    feedback.textContent = text;
    feedback.classList.remove('hidden');
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { feedback.classList.add('hidden'); }, 2600);
  }
  document.querySelectorAll('button[data-feedback]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      showFeedback(btn.getAttribute('data-feedback'));
    });
  });
  document.querySelectorAll('input[type="file"]').forEach(function (input) {
    input.addEventListener('change', function () {
      showFeedback(input.files && input.files.length ? '已选择文件：' + input.files[0].name : '');
    });
  });
})();
`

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

function controlOf(field) {
  const type = String(field.type || '文本')
  if (/多行|文本域|textarea/i.test(type)) return '<textarea placeholder="请输入"></textarea>'
  if (/数字|number/i.test(type)) return '<input type="number">'
  if (/日期|date/i.test(type)) return '<input type="date">'
  if (/时间|time/i.test(type)) return '<input type="time">'
  if (/枚举|下拉|select|选项/i.test(type)) return '<select><option value="">请选择</option></select>'
  if (/布尔|开关|checkbox|勾选/i.test(type)) return '<input type="checkbox">'
  if (/文件|上传|file/i.test(type)) return '<input type="file">'
  if (/密码|password/i.test(type)) return '<input type="password">'
  return '<input type="text" placeholder="请输入">'
}

function fieldControl(field) {
  const required = field.required ? '<em class="req">必填</em>' : ''
  const note = field.note ? '<span class="field-note">' + escapeHtml(field.note) + '</span>' : ''
  return '<label class="field"><span class="field-label">' + escapeHtml(field.name) + required + '</span>'
    + controlOf(field) + note + '</label>'
}

function functionBlock(fn, page) {
  const tags = [fn.app, fn.module || page.module].filter(Boolean)
    .map((label) => '<span class="tag">' + escapeHtml(label) + '</span>').join('')
  const fields = fn.fields.length
    ? '<div class="form">' + fn.fields.map(fieldControl).join('') + '</div>'
    : '<div class="placeholder">字段：分析未提供</div>'
  const interactions = fn.interactions.length
    ? '<div class="actions">' + fn.interactions.map((line) =>
      '<button type="button" class="btn' + (line.match(/导出|下载|取消|返回|重置/) ? ' secondary' : '') + '" data-feedback="已触发：' + escapeHtml(line) + '">' + escapeHtml(line) + '</button>').join('') + '</div>'
    : '<div class="placeholder">交互：分析未提供</div>'
  const acceptance = fn.acceptance ? '<div class="note">验收：' + escapeHtml(fn.acceptance) + '</div>' : ''
  return '<section class="card"><h3>' + escapeHtml(fn.name || '未命名功能') + tags + '</h3>'
    + '<p class="desc">' + escapeHtml(fn.description || '分析未提供说明') + '</p>'
    + fields + interactions + acceptance + '</section>'
}

function mainContent(functions, page) {
  const cards = functions.length
    ? '<div class="grid">' + functions.map((fn) => functionBlock(fn, page)).join('') + '</div>'
    : '<div class="empty-line">该页面尚未标注功能点</div>'
  const pageInteractions = asTextList(page.interactions)
  const strip = pageInteractions.length
    ? '<h2 class="section">页面交互</h2><div class="actions">' + pageInteractions.map((line) =>
      '<button type="button" class="btn" data-feedback="已触发：' + escapeHtml(line) + '">' + escapeHtml(line) + '</button>').join('') + '</div>'
    : ''
  return cards + strip
}

function stateKindOf(state) {
  const name = String(state && state.name ? state.name : '')
  if (/空|empty/i.test(name)) return 'empty'
  if (/加载|loading|载入/i.test(name)) return 'loading'
  if (/错误|error|失败/i.test(name)) return 'error'
  if (/无权限|denied|权限/i.test(name)) return 'denied'
  return 'default'
}

function stateEntries(page, functions) {
  const declared = Array.isArray(page && page.states) ? page.states.filter((state) => state && state.name) : []
  let source = declared
  if (!source.length) {
    const names = []
    for (const fn of functions) {
      for (const state of fn.states) {
        if (state && state.name && !names.includes(String(state.name))) names.push(String(state.name))
      }
    }
    source = names.map((name) => ({ name }))
  }
  if (!source.length) {
    return STATE_LABELS.map(([kind, label], index) => ({ key: 's' + index, name: label, description: '', kind }))
  }
  const hasDefault = source.some((state) => /默认|default/i.test(String(state.name)))
  const entries = hasDefault ? source : [{ name: '默认' }, ...source]
  return entries.map((state, index) => ({
    key: 's' + index,
    name: String(state.name),
    description: String(state.description || '').trim(),
    kind: stateKindOf(state),
  }))
}

function statePanelBody(entry) {
  if (entry.kind === 'empty') return '<div class="empty-line">暂无数据</div>'
  if (entry.kind === 'loading') return '<div class="skeleton" style="width:80%"></div><div class="skeleton" style="width:60%"></div><div class="skeleton" style="width:40%"></div>'
  if (entry.kind === 'error') return '<div class="error">加载失败，请稍后重试</div>'
  if (entry.kind === 'denied') return '<div class="denied">当前角色无权查看该页面</div>'
  return '<div class="note">' + (entry.description ? escapeHtml(entry.description) : '默认内容区') + '</div>'
}

function statePanels(page, functions) {
  const entries = stateEntries(page, functions)
  return entries.map((entry, index) => {
    const heading = '<h2 class="section">' + escapeHtml(entry.name) + '</h2>'
    const body = index === 0 ? mainContent(functions, page) : statePanelBody(entry)
    const hidden = index === 0 ? '' : ' hidden'
    return '<section class="panel' + hidden + '" data-state="' + entry.key + '">' + heading + body + '</section>'
  }).join('')
}

function stateSwitcher(entries) {
  return '<div class="switcher" id="state-switcher">' + entries.map((entry, index) =>
    '<button type="button"' + (index === 0 ? ' class="active"' : '') + ' data-state="' + entry.key + '">' + escapeHtml(entry.name) + '</button>').join('') + '</div>'
}

function pager(position, total) {
  if (total <= 1) return ''
  const prev = position > 0 ? '<a class="nav" href="?page=' + (position - 1) + '">← 上一页</a>' : '<span class="off">← 上一页</span>'
  const next = position < total - 1 ? '<a class="nav" href="?page=' + (position + 1) + '">下一页 →</a>' : '<span class="off">下一页 →</span>'
  const nums = []
  for (let index = 0; index < total; index++) {
    nums.push(index === position
      ? '<a class="cur" href="?page=' + index + '">' + (index + 1) + '</a>'
      : '<a href="?page=' + index + '">' + (index + 1) + '</a>')
  }
  return '<div class="pager">' + prev + '<span class="nums">' + nums.join('') + '</span>' + next + '</div>'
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

/** `:root` variables only; the renderer styles everything through var() fallbacks. */
function tokenRootCss(prototype, page) {
  const tokens = tokensOf(prototype, page)
  const declarations = Object.entries(tokens)
    .filter(([key, value]) => TOKEN_VARS[key] && typeof value === 'string' && value.trim())
    .map(([key, value]) => TOKEN_VARS[key] + ':' + value.trim())
  if (!declarations.length) return ''
  return ':root{' + declarations.join(';') + '}'
}

/** Authored pages get the same shell the renderer uses: tokens + script-allowing CSP meta. */
function injectPrototypeShell(html, tokenCss) {
  const injection = CSP_META + (tokenCss ? '<style>' + tokenCss + '</style>' : '')
  if (/<\/head\s*>/i.test(html)) return html.replace(/<\/head\s*>/i, injection + '</head>')
  return injection + html
}

/**
 * Render one prototype page as a self-contained interactive HTML document.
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
  const tokenCss = tokenRootCss(prototype, page)
  if (typeof page.html === 'string' && page.html.trim()) {
    return {
      status: 200,
      raw: 'text/html; charset=utf-8',
      body: injectPrototypeShell(page.html.trim(), tokenCss),
      index: position,
      pages: pages.length,
      code: 'PROTOTYPE_SKILL_HTML',
    }
  }
  const name = escapeHtml(page.name || '未命名页面')
  const functions = functionsOf(page)
  const entries = stateEntries(page, functions)
  const html = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    CSP_META,
    '<title>' + name + '</title><style>' + STYLE + '</style>',
    tokenCss ? '<style>' + tokenCss + '</style>' : '',
    '</head><body>',
    '<div class="page">',
    '<div class="topbar">',
    page.app ? '<span class="app">' + escapeHtml(page.app) + '</span>' : '',
    page.module ? '<span>模块：' + escapeHtml(page.module) + '</span>' : '',
    '<span>页面 ' + (position + 1) + ' / ' + pages.length + '</span>',
    '</div>',
    '<div class="bar"><span class="title">' + name + '</span>' + stateSwitcher(entries) + '</div>',
    '<div class="body">',
    statePanels(page, functions),
    '<div class="feedback hidden" id="feedback"></div>',
    '</div>',
    pager(position, pages.length),
    '</div>',
    '<script>' + SCRIPT + '</script>',
    '</body></html>',
  ].join('')
  return { status: 200, raw: 'text/html; charset=utf-8', body: html, index: position, pages: pages.length }
}
