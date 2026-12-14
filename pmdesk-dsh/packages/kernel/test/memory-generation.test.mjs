/**
 * Memory generation chain: readability annotations on the knowledge snapshot,
 * the workspace-wide single-document extract route and the rewritten refresh
 * prompt with material lists and per-kind proposal discipline.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { addMember, api, docs, seedProject, seedUser, store, workspace } from './helpers.mjs'

const knowledge = await import('../src/server/services/knowledge.mjs')
const memory = await import('../src/server/services/memory.mjs')

const pm = seedUser({ id: 'U-MG-PM', name: '记忆整理员', role: 'pm' })
const project = seedProject()
addMember(project.id, pm.id, 'pm')
const root = workspace.projectWorkspaceRoot(project.id)
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', root, project.id)

function upload(name, content, section = 'design') {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
  return docs.saveProjectDoc(project.id, { section, name, contentBase64: body.toString('base64') })
}

function minimalDocx(paragraphs) {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`
    + paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
    + `</w:body></w:document>`
  return Buffer.from(zipSync({ 'word/document.xml': strToU8(xml) }, { level: 0 }))
}

const call = (method, pathname, query = {}) => api.handleApi({ method, pathname, role: 'pm', query })

test('the refresh prompt lists materials with readability and demands one proposal per kind', () => {
  upload('界面设计规范.md', '# 设计规范\n主色 #3366FF')
  upload('登录页.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

  const { prompt } = memory.memoryRefreshPrompt(project.id)
  assert.match(prompt, /「界面设计规范\.md」（设计规范，可读正文）/)
  assert.match(prompt, /「登录页\.png」（设计规范，截图或不可提取，仅能引用文件名作出处）/)
  assert.match(prompt, /pmdesk_query kind=knowledge/)
  assert.match(prompt, /pmdesk_read_doc/)
  assert.match(prompt, /pmdesk_query kind=memory/)
  assert.match(prompt, /generate_memory_doc/)
  assert.match(prompt, /全部类型提交完毕后才结束本轮/)
  assert.match(prompt, /提案由我在工作台确认后才写入文件/)
})

test('the knowledge snapshot annotates which uploads have extractable text', () => {
  upload('功能清单.md', '# 功能清单\n- 客户资料导入', 'functions')
  const snapshot = knowledge.knowledgeSnapshot(project.id)
  const md = snapshot.uploads.find((item) => item.name === '功能清单.md')
  const png = snapshot.uploads.find((item) => item.name === '登录页.png')
  assert.equal(md.readable, true)
  assert.equal(png.readable, false)
})

test('the memory list reports how many uploads feed each kind', () => {
  const list = memory.listMemory(project.id)
  const designSpec = list.find((item) => item.kind === 'design-spec')
  const baseline = list.find((item) => item.kind === 'baseline')
  assert.equal(designSpec.materials, 2)
  assert.equal(baseline.materials, 1)
})

test('docs/extract reads a text document from anywhere in the workspace', async () => {
  const res = await call('GET', `/projects/${project.id}/docs/extract`, { path: '功能清单/功能清单.md' })
  assert.equal(res.status, 200)
  assert.equal(res.body.error, null)
  assert.match(res.body.text, /客户资料导入/)
  assert.equal(res.body.name, '功能清单.md')
})

test('docs/extract extracts a docx body', async () => {
  const doc = upload('需求模板.docx', minimalDocx(['第一段正文', '第二段正文']), 'functions')
  const res = await call('GET', `/projects/${project.id}/docs/extract`, { path: doc.relPath })
  assert.equal(res.status, 200)
  assert.equal(res.body.error, null)
  assert.match(res.body.text, /第一段正文/)
  assert.match(res.body.text, /第二段正文/)
})

test('docs/extract reports unreadable screenshots instead of throwing', async () => {
  const res = await call('GET', `/projects/${project.id}/docs/extract`, { path: '设计规范/登录页.png' })
  assert.equal(res.status, 200)
  assert.equal(res.body.error, '该类型不支持提取正文')
  assert.equal(res.body.text, '')
})

test('docs/extract refuses paths escaping the workspace', async () => {
  const res = await call('GET', `/projects/${project.id}/docs/extract`, { path: '../../secret.txt' })
  assert.equal(res.status, 400)
  assert.equal(res.body.code, 'DOC_PATH_INVALID')

  const missing = await call('GET', `/projects/${project.id}/docs/extract`, { path: '功能清单/不存在.md' })
  assert.equal(missing.status, 200)
  assert.equal(missing.body.error, '文档不存在')
})

test('docs/extract clamps the limit into the allowed range', async () => {
  upload('长文.md', '长'.repeat(2000), 'functions')
  const res = await call('GET', `/projects/${project.id}/docs/extract`, { path: '功能清单/长文.md', limit: '10' })
  assert.equal(res.status, 200)
  assert.equal(res.body.text.length, 1000)
  assert.equal(res.body.truncated, true)
})
