import test from 'node:test'
import assert from 'node:assert/strict'
import { renderPrototypePage } from '../src/server/services/prototype-html.mjs'

const prototype = {
  pages: [
    {
      name: '客户列表',
      module: '客户管理',
      app: '客户中台',
      functions: [
        {
          name: '查询客户',
          fields: [{ name: '客户名称', type: '文本', required: true, note: '支持模糊匹配' }],
          interactions: ['点击查询', '导出结果'],
        },
        '导出客户',
      ],
      interactions: ['选择筛选条件后立即刷新列表'],
    },
    { name: '客户详情', functions: ['查看档案'] },
  ],
  designSpec: {
    applications: [{ name: '客户中台', tokens: { accent: '#2b6cff', radius: '10px' } }],
  },
}

test('a page renders as an interactive interface with controls, buttons and the five states', () => {
  const result = renderPrototypePage(prototype, 0)
  assert.equal(result.status, 200)
  assert.match(result.body, /客户列表/)
  assert.match(result.body, /查询客户/)
  assert.match(result.body, /导出客户/)
  assert.match(result.body, /<input/)
  assert.match(result.body, /<button/)
  assert.match(result.body, /addEventListener/)
  for (const label of ['默认态', '空态', '加载中', '错误态', '无权限']) {
    assert.match(result.body, new RegExp(label))
  }
  assert.equal(result.index, 0)
  assert.equal(result.pages, 2)
})

test('the renderer allows inline scripts but stays self-contained', () => {
  const { body } = renderPrototypePage(prototype, 1)
  assert.match(body, /<script>/)
  assert.doesNotMatch(body, /<script[^>]+src=/i)
  assert.doesNotMatch(body, /\son[a-z]+\s*=/i)
  assert.doesNotMatch(body, /https?:\/\//i)
  assert.match(body, /default-src 'none'/)
  assert.match(body, /script-src 'unsafe-inline'/)
  assert.match(body, /frame-ancestors 'none'/)
})

test('pages navigate between each other with ?page=N links', () => {
  const { body } = renderPrototypePage(prototype, 0)
  assert.match(body, /\?page=1/)
})

test('declared page states replace the five defaults', () => {
  const result = renderPrototypePage({
    pages: [{
      name: '导入页',
      functions: ['导入客户资料'],
      states: [
        { name: '默认', description: '字段与按钮布局' },
        { name: '校验失败', description: '错误行高亮' },
        { name: '导入成功', description: '结果摘要' },
      ],
    }],
  }, 0)
  assert.match(result.body, /校验失败/)
  assert.match(result.body, /导入成功/)
  assert.doesNotMatch(result.body, /无权限/)
})

test('design tokens are injected as CSS variables', () => {
  const { body } = renderPrototypePage(prototype, 0)
  assert.match(body, /--page-accent:#2b6cff/)
  assert.match(body, /--page-radius:10px/)
})

test('missing fields and interactions show a placeholder instead of invention', () => {
  const { body } = renderPrototypePage(prototype, 1)
  assert.match(body, /字段：分析未提供/)
  assert.match(body, /交互：分析未提供/)
})

test('skill-authored html passes through with tokens and the script-allowing CSP injected', () => {
  const authored = '<!doctype html><html lang="zh-CN"><head><title>自绘页</title><style>body{margin:0}</style></head><body><div class="page"><script>document.body.dataset.ready="1"</script></div></body></html>'
  const result = renderPrototypePage({
    pages: [{ name: '自绘页', app: '客户中台', html: authored }],
    designSpec: prototype.designSpec,
  }, 0)
  assert.equal(result.status, 200)
  assert.equal(result.code, 'PROTOTYPE_SKILL_HTML')
  assert.match(result.body, /自绘页/)
  assert.match(result.body, /--page-accent:#2b6cff/)
  assert.match(result.body, /script-src 'unsafe-inline'/)
  assert.match(result.body, /<\/head>/)
})

test('an out of range page index is clamped to the last page', () => {
  const result = renderPrototypePage(prototype, 99)
  assert.equal(result.index, 1)
  assert.match(result.body, /客户详情/)
})

test('a prototype without pages is reported instead of rendering a blank page', () => {
  const result = renderPrototypePage({ pages: [] }, 0)
  assert.equal(result.status, 404)
  assert.equal(result.code, 'PROTOTYPE_PAGES_EMPTY')
})

test('html in page names is escaped', () => {
  const result = renderPrototypePage({ pages: [{ name: '<img src=x onerror=alert(1)>', functions: ['a'] }] }, 0)
  assert.doesNotMatch(result.body, /<img src=x/)
  assert.match(result.body, /&lt;img/)
})
