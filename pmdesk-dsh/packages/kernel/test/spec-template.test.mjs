import test from 'node:test'
import assert from 'node:assert/strict'
import { specTemplate } from './helpers.mjs'

const parts = { docTitle: '客户资料批量导入', docSubtitle: 'V1', toc: '<nav>目录</nav>', content: '<section class="req-chapter" data-req-id="REQ-DEMO-0001"><h2 id="req-1">需求</h2></section>', footer: '内部文档' }

test('the default template renders every placeholder', () => {
  const html = specTemplate.renderSpecTemplate(specTemplate.DEFAULT_SPEC_TEMPLATE, parts)
  assert.match(html, /客户资料批量导入/)
  assert.match(html, /class="req-chapter"/)
  assert.equal(html.includes('{{'), false)
})

test('unknown and missing placeholders are rejected with stable codes', () => {
  assert.throws(() => specTemplate.renderSpecTemplate('<html>{{content}}{{tocTitle}}</html>', parts), /未知占位符/)
  const err = (() => { try { specTemplate.renderSpecTemplate('<html>{{docTitle}}</html>', parts) } catch (e) { return e } })()
  assert.match(err.message, /缺少必需占位符：\{\{content\}\}/)
  assert.throws(() => specTemplate.renderSpecTemplate('   ', parts), /说明书模板为空/)
  assert.throws(() => specTemplate.renderSpecTemplate('<html>{{content}}{{footer</html>', parts), /未闭合的占位符/)
})

test('template hashes are stable for the same input', () => {
  assert.equal(specTemplate.templateHash('<html>{{content}}</html>'), specTemplate.templateHash('<html>{{content}}</html>'))
  assert.notEqual(specTemplate.templateHash('<html>{{content}}</html>'), specTemplate.templateHash('<html>{{content}} </html>'))
})

test('the safety gate refuses scripts, event attributes, javascript: links and remote resources', () => {
  const cases = [
    ['<div><script>alert(1)</script></div>', /脚本或可嵌入标签/],
    ['<iframe src="x"></iframe>', /脚本或可嵌入标签/],
    ['<div onclick="steal()">x</div>', /事件属性/],
    ['<a href="javascript:alert(1)">x</a>', /javascript 链接/],
    ['<img src="data:image/svg+xml;base64,PHN2Zz4=">', /data 内联资源/],
    ['<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>', /data 内联资源/],
    ['<div style="background:url(https://evil.example/x.png)">x</div>', /外部样式资源/],
    ['<img src="//evil.example/x.png">', /外部资源引用/],
  ]
  for (const [html, pattern] of cases) {
    const err = (() => { try { specTemplate.assertSpecSafety(html) } catch (e) { return e } })()
    assert.ok(err, `expected rejection for ${html}`)
    assert.equal(err.code, 'SPEC_TEMPLATE_UNSAFE')
    assert.match(err.message, pattern)
  }
  specTemplate.assertSpecSafety('<div class="card">纯文本</div>')
  specTemplate.assertSpecSafety('<img src="data:image/png;base64,iVBORw0KGgo=">')
})

test('the structure gate enforces the chapter contract', () => {
  const chapter = (id) => `<section class="req-chapter" id="${id}"><h2>${id}</h2></section>`
  const html = '<html><body>'
    + ['overview', 'flow', 'requirements', 'functions', 'integration', 'appendix-a', 'appendix-b'].map(chapter).join('')
    + '</body></html>'
  specTemplate.assertSpecStructure(html, { docType: 'requirement' })
  assert.throws(
    () => specTemplate.assertSpecStructure(html.replace('id="flow"', 'id="clarify"'), { docType: 'requirement' }),
    { code: 'SPEC_STRUCTURE_MISSING' },
  )
  assert.throws(
    () => specTemplate.assertSpecStructure(html.replace('<h2>overview</h2>', '<h2>overview</h2><p>REQ-X-1</p>'), {
      docType: 'requirement',
      codes: ['REQ-X-1'],
    }),
    { code: 'SPEC_CODE_LEAK' },
  )
  specTemplate.assertSpecStructure(
    html.replace('<h2>appendix-b</h2>', '<h2>appendix-b</h2><p>REQ-X-1</p>'),
    { docType: 'requirement', codes: ['REQ-X-1'] },
  )
})
