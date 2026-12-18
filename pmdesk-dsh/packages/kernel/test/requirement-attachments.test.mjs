/**
 * Requirement intake attachments: uploads land in 需求原始材料, extractable
 * bodies merge into the source text, the type gate rejects with no residue,
 * and both the dossier and the detail route expose the attachment list.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { addMember, api, docs, seedProject, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-ATT-PM', name: '附件登记员', role: 'pm' })
const project = seedProject({ id: 'P-ATT' })
addMember(project.id, pm.id, 'pm')
const root = workspace.projectWorkspaceRoot(project.id)
store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', root, project.id)

const call = (method, pathname, body = null, query = {}) => api.handleApi({ method, pathname, body, query, role: 'pm' })
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

function minimalPptx(slideTexts) {
  const files = {}
  slideTexts.forEach((text, index) => {
    files[`ppt/slides/slide${index + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:t>${text}</a:t></p:sld>`,
    )
  })
  return Buffer.from(zipSync(files, { level: 0 }))
}

const materialsDir = () => path.join(root, '需求原始材料')
const fileCount = () => {
  try {
    return fs.readdirSync(materialsDir()).filter((name) => !name.startsWith('.')).length
  } catch {
    return 0
  }
}
const reqCount = () => store.get('SELECT COUNT(*) AS n FROM requirements').n
const docCount = () => store.get('SELECT COUNT(*) AS n FROM requirement_docs').n

test('attachments are saved into 需求原始材料 and extractable bodies merge into the source text', async () => {
  const created = await call('POST', `/projects/${project.id}/requirements`, {
    title: '带附件的需求',
    sourceText: '背景材料第一段',
    attachments: [
      { name: '澄清要点.md', contentBase64: b64('# 要点\n\n- 支持批量导入') },
      { name: '旧讲稿.ppt', contentBase64: b64('fake legacy ppt binary') },
    ],
  })
  assert.equal(created.status, 201)
  const requirement = created.body.requirement
  assert.ok(requirement.id)
  const merged = JSON.parse(requirement.source_json).text
  assert.match(merged, /背景材料第一段/)
  assert.match(merged, /【附件《澄清要点\.md》正文】/)
  assert.match(merged, /支持批量导入/)
  assert.ok(!/【附件《旧讲稿\.ppt》正文】/.test(merged), '.ppt has no extractable body to merge')

  const rows = store.all('SELECT * FROM requirement_docs WHERE requirement_id = ? ORDER BY created_at, id', requirement.id)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((row) => row.section === 'materials'))
  assert.ok(fs.existsSync(path.join(materialsDir(), '澄清要点.md')))
  assert.ok(fs.existsSync(path.join(materialsDir(), '旧讲稿.ppt')))

  const dossier = await call('GET', `/requirements/${requirement.id}/dossier`)
  assert.equal(dossier.status, 200)
  const attachments = dossier.body.attachments
  assert.equal(attachments.length, 2)
  const md = attachments.find((item) => item.name === '澄清要点.md')
  const ppt = attachments.find((item) => item.name === '旧讲稿.ppt')
  assert.equal(md.extractable, true)
  assert.equal(md.sectionLabel, '需求原始材料')
  assert.ok(md.relPath.startsWith('需求原始材料/'))
  assert.ok(md.createdAt)
  assert.equal(ppt.extractable, false)

  const detail = await call('GET', `/requirements/${requirement.id}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.attachments.length, 2)
  assert.match(detail.body.requirement.source.text, /【附件《澄清要点\.md》正文】/)
})

test('pptx bodies are extracted and merged like word files', async () => {
  const created = await call('POST', `/projects/${project.id}/requirements`, {
    title: 'PPT 附件需求',
    attachments: [{ name: '方案汇报.pptx', contentBase64: minimalPptx(['第一页标题', '第一页要点', '第二页要点']).toString('base64') }],
  })
  assert.equal(created.status, 201)
  const text = JSON.parse(created.body.requirement.source_json).text
  assert.match(text, /【附件《方案汇报\.pptx》正文】/)
  assert.match(text, /第一页标题/)
  assert.match(text, /第二页要点/)
})

test('docs/extract reads a pptx body while legacy ppt stays unreadable', async () => {
  const pptx = docs.saveProjectDoc(project.id, {
    section: 'materials',
    name: '提取测试.pptx',
    contentBase64: minimalPptx(['只有一页']).toString('base64'),
  })
  const good = await call('GET', `/projects/${project.id}/docs/extract`, {}, { path: pptx.relPath })
  assert.equal(good.status, 200)
  assert.match(good.body.text, /只有一页/)

  const ppt = docs.saveProjectDoc(project.id, {
    section: 'materials',
    name: '旧版.ppt',
    contentBase64: b64('legacy binary'),
  })
  const unreadable = await call('GET', `/projects/${project.id}/docs/extract`, {}, { path: ppt.relPath })
  assert.equal(unreadable.status, 200)
  assert.equal(unreadable.body.error, '该类型不支持提取正文')
  assert.equal(unreadable.body.text, '')
})

test('unsupported types are rejected without any residue and mid-batch failures clean up written files', async () => {
  const before = { reqs: reqCount(), docs: docCount(), files: fileCount() }

  const bad = await call('POST', `/projects/${project.id}/requirements`, {
    title: '类型不对',
    attachments: [{ name: '病毒.exe', contentBase64: b64('x') }],
  })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'ATTACH_TYPE_UNSUPPORTED')
  assert.equal(reqCount(), before.reqs)
  assert.equal(docCount(), before.docs)
  assert.equal(fileCount(), before.files)

  const mid = await call('POST', `/projects/${project.id}/requirements`, {
    title: '中途失败',
    attachments: [
      { name: '合法.md', contentBase64: b64('# 合法') },
      { name: '不合法.exe', contentBase64: b64('x') },
    ],
  })
  assert.equal(mid.status, 400)
  assert.equal(mid.body.code, 'ATTACH_TYPE_UNSUPPORTED')
  assert.equal(reqCount(), before.reqs)
  assert.equal(docCount(), before.docs)
  assert.equal(fileCount(), before.files)
  assert.ok(!fs.existsSync(path.join(materialsDir(), '合法.md')), 'no orphan file after mid-batch failure')
})
