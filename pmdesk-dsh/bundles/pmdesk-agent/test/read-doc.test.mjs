/**
 * pmdesk_read_doc tool contract: registration, parameter shape, kernel route
 * and the rule-20 material-reading sequence. index.js runs inside the DSH
 * host, so the tests assert the source contract instead of executing it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')

test('pmdesk_read_doc is registered with required path and optional limit', () => {
  assert.match(src, /name: 'pmdesk_read_doc'/)
  assert.match(src, /required: \['path'\]/)
  assert.match(src, /limit: \{ type: 'number', description: '正文长度上限（字符），默认 70000' \}/)
})

test('pmdesk_read_doc calls the kernel extract route and passes errors through', () => {
  assert.match(src, /\/projects\/\$\{projectId\}\/docs\/extract/)
  assert.match(src, /resp\.status === 400/)
  assert.match(src, /throw new Error\(resp\.body\.error \|\| '文档路径无效'\)/)
  assert.match(src, /throw new Error\(resp\.body\.error \|\| '文档读取失败'\)/)
})

test('rule 20 walks knowledge → read_doc → memory and demands one proposal per kind', () => {
  const rule20 = src.match(/20\. 项目记忆是 markdown[\s\S]*?\n21\./)?.[0] || ''
  assert.ok(rule20, 'rule 20 not found')
  assert.match(rule20, /pmdesk_query kind=knowledge/)
  assert.match(rule20, /pmdesk_read_doc 按 relPath 逐份深读/)
  assert.match(rule20, /pmdesk_query kind=memory/)
  assert.match(rule20, /每一类都要各提交一份提案，全部提交完毕后才结束/)
})

test('the knowledge hint points truncated documents to pmdesk_read_doc', () => {
  assert.match(src, /每份上传文档带 readable\/extractError 标注/)
  assert.match(src, /pmdesk_read_doc 按 relPath 深读该文件/)
})
