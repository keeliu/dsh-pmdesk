/**
 * pmdesk_read_doc tool contract: registration, parameter shape, kernel route
 * and the rule-20 material-reading sequence. index.js runs inside the DSH
 * host, so the tests assert the source contract instead of executing it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')

test('pmdesk_read_doc is registered with required path and pagination params', () => {
  assert.match(src, /name: 'pmdesk_read_doc'/)
  assert.match(src, /required: \['path'\]/)
  assert.match(src, /limit: \{ type: 'number', description: '单页字符数，默认 12000，最大 40000' \}/)
  assert.match(src, /offset: \{ type: 'number', description: '字符偏移，默认 0；按返回的 nextOffset 继续读下一页' \}/)
  assert.match(src, /heading: \{ type: 'string', description: '按标题读取：返回该标题所在章节起的内容与偏移；不存在时报错并给出可用标题' \}/)
})

test('pmdesk_read_doc pages through the kernel extract route with offset/limit', () => {
  assert.match(src, /\/projects\/\$\{projectId\}\/docs\/extract/)
  assert.match(src, /offset: String\(offset\)/)
  assert.match(src, /limit: String\(limit\)/)
  assert.match(src, /heading: String\(args\.heading\)/)
  assert.match(src, /const limit = Math\.min\(page\.limit === null \? 12000 : page\.limit, 40000\)/)
  assert.match(src, /resp\.status === 400/)
  assert.match(src, /throw new Error\(resp\.body\.error \|\| '文档路径无效'\)/)
  assert.match(src, /throw new Error\(resp\.body\.error \|\| '文档读取失败'\)/)
})

test('the render prints full pages with pagination meta and never slices text', () => {
  assert.match(src, /nextOffset \$\{value\.nextOffset === null \? 'null（已读完）' : value\.nextOffset\}/)
  assert.match(src, /记忆文档 \$\{value\.memory\.kind\} v\$\{value\.memory\.version\}/)
  assert.match(src, /标题不存在/)
  assert.doesNotMatch(src, /slice\(0, 4000\)/)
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

test('rule 17 makes clarification read requirement attachments first', () => {
  const rule17 = src.match(/17\. 各环节先加载对应技能[\s\S]*?\n18\./)?.[0] || ''
  assert.ok(rule17, 'rule 17 not found')
  assert.match(rule17, /pmdesk_query kind=requirement 返回的 attachments/)
  assert.match(rule17, /pmdesk_read_doc 按 relPath 逐份深读可提取正文的附件/)
  assert.match(rule17, /只以文件名作出处，不虚构正文/)
})
