/**
 * P0 tool pagination & deep read (change 2026-12-18-memory-dsh-native-context):
 * readDocPage char pagination/heading reads, the extended /docs/extract route,
 * memory-doc whitelist resolution with stale marking, and the kind=docs
 * memoryDocsIndex envelope.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addMember, api, seedProject, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-PAGE', name: '分页产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM'] } })
addMember(project.id, pm.id, 'pm')
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(project.id), project.id)

const knowledge = await import('../src/server/services/knowledge.mjs')
const memory = await import('../src/server/services/memory.mjs')

const wsRoot = workspace.projectWorkspaceRoot(project.id)

function writeWorkspaceFile(relPath, content) {
  const absolute = path.join(wsRoot, relPath)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, content, 'utf8')
  return relPath
}

function seedMemoryRow({ id, kind, relPath, title, applicationId = '', status = 'active', version = 1 }) {
  store.run(
    `INSERT INTO project_memory_docs (id, project_id, kind, application_id, rel_path, version, title, summary, status, content_hash, confirmed_at, confirmed_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, project.id, kind, applicationId, relPath, version, title, '', status, 'c'.repeat(64), store.now(), pm.id, store.now(), store.now(),
  )
}

test('readDocPage pages a long doc and reassembles the text exactly', () => {
  const long = '# 长文档\n\n' + Array.from({ length: 5000 }, (_, i) => `第 ${i} 行 内容 abcd`).join('\n')
  const relPath = writeWorkspaceFile('资料/长文档.md', long)
  const first = knowledge.readDocPage(project.id, relPath, { offset: 0, limit: 20000 })
  assert.equal(first.error, null)
  assert.equal(first.offset, 0)
  assert.equal(first.limit, 20000)
  assert.equal(first.total, long.length)
  assert.equal(first.truncated, true)
  assert.equal(first.nextOffset, 20000)
  assert.equal(first.text, long.slice(0, 20000))
  const pages = [first]
  let cursor = first.nextOffset
  while (cursor !== null) {
    const page = knowledge.readDocPage(project.id, relPath, { offset: cursor, limit: 20000 })
    pages.push(page)
    cursor = page.nextOffset
  }
  assert.ok(pages.length >= 5, `expected >=5 pages, got ${pages.length}`)
  assert.equal(pages.map((page) => page.text).join(''), long)
  assert.equal(pages.at(-1).nextOffset, null)
  assert.equal(pages.at(-1).truncated, false)
})

test('offset beyond the end returns an empty page without error', () => {
  const relPath = writeWorkspaceFile('资料/短文档.md', '# 短\n\n- 一行\n')
  const page = knowledge.readDocPage(project.id, relPath, { offset: 99999, limit: 2000 })
  assert.equal(page.text, '')
  assert.equal(page.nextOffset, null)
  assert.equal(page.truncated, false)
  assert.equal(page.error, null)
})

test('the extract route rejects invalid pagination params and traversal paths', async () => {
  const relPath = writeWorkspaceFile('资料/路由文档.md', '# 路由\n\n正文内容\n')
  const call = (query) => api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/docs/extract`, query, role: 'pm',
  })
  const negative = await call({ path: relPath, offset: '-3' })
  assert.equal(negative.status, 400)
  assert.equal(negative.body.code, 'DOC_OFFSET_INVALID')
  const nan = await call({ path: relPath, offset: 'abc' })
  assert.equal(nan.status, 400)
  assert.equal(nan.body.code, 'DOC_OFFSET_INVALID')
  const zeroLimit = await call({ path: relPath, limit: '0' })
  assert.equal(zeroLimit.status, 400)
  assert.equal(zeroLimit.body.code, 'DOC_LIMIT_INVALID')
  const traversal = await call({ path: '../secret.md' })
  assert.equal(traversal.status, 400)
  assert.equal(traversal.body.code, 'DOC_PATH_INVALID')
  const paged = await call({ path: relPath, offset: '2', limit: '4' })
  assert.equal(paged.status, 200)
  assert.equal(paged.body.text, fs.readFileSync(path.join(wsRoot, relPath), 'utf8').slice(2, 6))
  assert.equal(paged.body.offset, 2)
})

test('heading jumps to the section and missing headings report the index', () => {
  const content = '# 总纲\n\n开头\n\n## 色彩\n\n- 主色 #2f54eb\n\n## 字体\n\n- 16px\n'
  const relPath = writeWorkspaceFile('设计规范/设计规范.md', content)
  const hit = knowledge.readDocPage(project.id, relPath, { heading: '色彩', limit: 100 })
  assert.equal(hit.error, null)
  assert.equal(hit.heading.title, '色彩')
  assert.equal(hit.offset, content.indexOf('## 色彩'))
  assert.ok(hit.text.startsWith('## 色彩'))
  const miss = knowledge.readDocPage(project.id, relPath, { heading: '不存在', limit: 100 })
  assert.equal(miss.error, '标题不存在')
  assert.ok(miss.headings.some((h) => h.title === '色彩'))
  assert.ok(miss.headings.some((h) => h.title === '字体'))
})

test('memory docs resolve through the whitelist with kind/version/hash/status and stale warning', async () => {
  const relPath = writeWorkspaceFile('项目画像/项目画像.md', '# 项目画像\n\n## 干系人\n\n- 客户资料统一由 CRM 维护\n')
  seedMemoryRow({ id: 'PMD-PAGE-1', kind: 'profile', relPath, title: '项目画像' })
  const page = knowledge.readDocPage(project.id, relPath, { limit: 2000 })
  assert.equal(page.error, null)
  assert.deepEqual(page.memory, {
    kind: 'profile', version: 1, hash: 'c'.repeat(64), status: 'active', stale: false, warning: '',
  })
  store.run("UPDATE project_memory_docs SET status = 'stale' WHERE id = 'PMD-PAGE-1'")
  const stalePage = knowledge.readDocPage(project.id, relPath, { limit: 2000 })
  assert.equal(stalePage.memory.status, 'stale')
  assert.equal(stalePage.memory.stale, true)
  assert.match(stalePage.memory.warning, /stale/)
  const viaRoute = await api.handleApi({
    method: 'GET', pathname: `/projects/${project.id}/docs/extract`, query: { path: relPath }, role: 'pm',
  })
  assert.equal(viaRoute.status, 200)
  assert.equal(viaRoute.body.memory.kind, 'profile')
  assert.equal(viaRoute.body.memory.status, 'stale')
})

test('memoryDocsIndex returns metadata envelopes with headings and scope filters', () => {
  const appId = 'APP-PAGE-1'
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    appId, project.id, 'CRM', '客户App', 'pc-web', '测试', wsRoot, store.now(), store.now(),
  )
  const appRel = writeWorkspaceFile(`应用管理/${appId}/产品基线/产品基线.md`, '# 产品基线\n\n## 模块\n\n- 客户导入\n')
  seedMemoryRow({ id: 'PMD-PAGE-2', kind: 'baseline', relPath: appRel, title: '产品基线', applicationId: appId })

  const all = memory.memoryDocsIndex(project.id, {})
  assert.ok(all.total >= 2)
  assert.equal(all.nextOffset, null)
  const profileItem = all.items.find((item) => item.kind === 'profile')
  assert.ok(profileItem, 'profile row must be listed')
  assert.equal(profileItem.relPath, '项目画像/项目画像.md')
  assert.ok(profileItem.headings.some((h) => h.title === '干系人'))
  assert.match(profileItem.hash, /^[0-9a-f]{64}$/)
  const appItem = all.items.find((item) => item.kind === 'baseline' && item.applicationId === appId)
  assert.ok(appItem)
  assert.equal(appItem.scope, 'application')
  assert.equal(appItem.applicationName, '客户App')

  const appOnly = memory.memoryDocsIndex(project.id, { applicationId: appId })
  assert.ok(appOnly.items.length >= 1)
  assert.ok(appOnly.items.every((item) => item.applicationId === appId))
  const kindOnly = memory.memoryDocsIndex(project.id, { kind: 'profile' })
  assert.ok(kindOnly.items.every((item) => item.kind === 'profile'))

  assert.throws(() => memory.memoryDocsIndex(project.id, { kind: 'nope' }), (error) => error.code === 'MEMORY_KIND_INVALID')
  assert.throws(() => memory.memoryDocsIndex(project.id, { applicationId: 'APP-NOPE' }), (error) => error.code === 'APPLICATION_NOT_FOUND')
  assert.throws(
    () => memory.memoryDocsIndex(project.id, { kind: 'profile', applicationId: appId }),
    (error) => error.code === 'MEMORY_KIND_NOT_APPLICATION',
  )
})
