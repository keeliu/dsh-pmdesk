import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addMember, api, deliverables, docs, seedProject, seedUser, store } from './helpers.mjs'

const knowledge = await import('../src/server/services/knowledge.mjs')

const pm = seedUser({ id: 'U-DOC-PM', name: '文档管理员', role: 'pm' })
const project = seedProject()
addMember(project.id, pm.id, 'pm')
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-docs-workspace-'))
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace, project.id)

function upload(name, bytes, section = 'functions') {
  return docs.saveProjectDoc(project.id, {
    section,
    name,
    contentBase64: bytes.toString('base64'),
  })
}

test('spec section uploads land in 需求规格说明书 and doc/pdf formats are accepted', () => {
  const pdf = upload('已上线需求说明书.pdf', Buffer.from('%PDF-1.4 fake'), 'spec')
  assert.equal(pdf.section, 'spec')
  assert.equal(pdf.relPath, `需求规格说明书/${pdf.name}`)

  const doc = upload('旧版说明.doc', Buffer.from('word'), 'spec')
  assert.equal(doc.section, 'spec')

  assert.throws(
    () => upload('恶意脚本.exe', Buffer.from('x'), 'spec'),
    (error) => error.code === 'DOC_TYPE_UNSUPPORTED',
  )
})

test('knowledge snapshot lists spec uploads with the section label', () => {
  const snapshot = knowledge.knowledgeSnapshot(project.id)
  const specItem = snapshot.uploads.find((item) => item.section === 'spec')
  assert.ok(specItem, 'spec upload should appear in the knowledge snapshot')
  assert.equal(specItem.sectionLabel, '需求规格说明书')
})

test('deliverables classify uploaded specs as spec and only include them when wanted', () => {
  const withSpec = deliverables.listDeliverables(project.id, { category: 'spec', limit: 50 })
  assert.ok(withSpec.items.some((item) => item.kind === 'spec' && item.id.endsWith('已上线需求说明书.pdf')))

  const withoutSpec = deliverables.listDeliverables(project.id, { category: 'flowchart', limit: 50 })
  assert.ok(!withoutSpec.items.some((item) => item.id.endsWith('已上线需求说明书.pdf')))
})

test('registerDocLink appends http(s) links under 设计规范/assets and stays out of listings', () => {
  const link = docs.registerDocLink(project.id, { url: 'https://design.example.com/tokens', title: 'Token 规范' })
  assert.equal(link.relPath, '设计规范/assets/links.md')
  assert.equal(link.url, 'https://design.example.com/tokens')

  const file = path.join(workspace, '设计规范', 'assets', 'links.md')
  assert.ok(fs.existsSync(file))
  assert.match(fs.readFileSync(file, 'utf8'), /Token 规范：https:\/\/design\.example\.com\/tokens/)

  const snapshot = knowledge.knowledgeSnapshot(project.id)
  assert.ok(!snapshot.uploads.some((item) => item.name === 'links.md'), 'link lists stay out of the knowledge listing')

  assert.throws(
    () => docs.registerDocLink(project.id, { url: 'ftp://design.example.com/x' }),
    (error) => error.code === 'DOC_LINK_INVALID',
  )
})

test('POST doc-links enforces project.edit and records the link', async () => {
  const denied = await api.handleApi({
    method: 'POST',
    pathname: `/projects/${project.id}/doc-links`,
    body: { url: 'https://design.example.com/colors', title: '色板' },
    role: 'developer',
  })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'FORBIDDEN')

  const created = await api.handleApi({
    method: 'POST',
    pathname: `/projects/${project.id}/doc-links`,
    body: { url: 'https://design.example.com/colors', title: '色板' },
    role: 'pm',
  })
  assert.equal(created.status, 201)
  assert.equal(created.body.link.relPath, '设计规范/assets/links.md')

  const bad = await api.handleApi({
    method: 'POST',
    pathname: `/projects/${project.id}/doc-links`,
    body: { url: 'not-a-url' },
    role: 'pm',
  })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'DOC_LINK_INVALID')
})
