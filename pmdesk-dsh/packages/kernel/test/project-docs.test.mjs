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

test('resolveRequirementDocs carries hash/status/freshness/updatedAt/headings and keeps missing entries', () => {
  const designDir = path.join(workspace, '设计规范')
  fs.mkdirSync(designDir, { recursive: true })
  fs.writeFileSync(path.join(designDir, '设计规范.md'), '# 设计规范\n\n## 色彩\n\n- 主色 #2f54eb\n\n## 字体\n\n- 标题 16px\n')

  const { docs: globalDocs, gaps, matchedApplications } = docs.resolveRequirementDocs(project.id, [])
  assert.deepEqual(matchedApplications, [])
  assert.equal(globalDocs.length, 2)

  const design = globalDocs.find((doc) => doc.kind === 'design')
  assert.equal(design.scope, 'global')
  assert.match(design.hash, /^[0-9a-f]{64}$/)
  assert.equal(design.status, 'active')
  assert.equal(design.freshness, 'fresh')
  assert.ok(design.updatedAt)
  assert.equal(design.error, null)
  assert.ok(design.headings.some((heading) => heading.title === '色彩'))

  const baseline = globalDocs.find((doc) => doc.kind === 'baseline')
  assert.equal(baseline.scope, 'missing')
  assert.equal(baseline.hash, null)
  assert.equal(baseline.status, 'missing')
  assert.equal(baseline.freshness, 'missing')
  assert.equal(baseline.updatedAt, null)
  assert.deepEqual(baseline.headings, [])
  assert.equal(baseline.error, 'missing')
  assert.ok(gaps.includes('缺少产品基线'))
})

test('application baseline resolution prefers the confirmed version and returns version metadata', () => {
  store.run(
    'INSERT INTO applications (id, project_id, code, name, type, description, workspace_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'APP-DOCS', project.id, 'CRM', '客户App', 'pc-web', '客户管理', workspace, store.now(), store.now(),
  )
  const baselineFile = '产品基线/客户App基线.md'
  fs.mkdirSync(path.join(workspace, '产品基线'), { recursive: true })
  fs.writeFileSync(path.join(workspace, baselineFile), '# 产品基线 V1\n\n## 模块\n\n- 客户管理\n')
  const confirmedAt = '2026-12-18T03:00:00.000Z'
  store.run(
    `INSERT INTO application_baselines (id, application_id, version, status, content_path, features_json, sources_json, confirmed_by, confirmed_at, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    'ABL-DOCS-1', 'APP-DOCS', 1, 'confirmed', baselineFile, null, null, pm.id, confirmedAt, store.now(),
  )
  store.run(
    `INSERT INTO application_baselines (id, application_id, version, status, content_path, features_json, sources_json, confirmed_by, confirmed_at, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    'ABL-DOCS-2', 'APP-DOCS', 2, 'draft', '产品基线/草稿.md', null, null, null, null, store.now(),
  )

  const hit = docs.resolveProjectDoc(project.id, 'APP-DOCS', 'baseline')
  assert.equal(hit.scope, 'application')
  assert.equal(hit.version, 1, 'draft v2 must not shadow confirmed v1')
  assert.equal(hit.title, '产品基线 V1')
  assert.equal(hit.updatedAt, confirmedAt)
  assert.match(hit.hash, /^[0-9a-f]{64}$/)
  assert.equal(hit.status, 'active')
  assert.equal(hit.freshness, 'fresh')
  assert.ok(hit.headings.some((heading) => heading.title === '模块'))

  const { docs: appDocs } = docs.resolveRequirementDocs(project.id, ['客户App'])
  const baselineRecord = appDocs.find((doc) => doc.kind === 'baseline')
  assert.equal(baselineRecord.version, 1)
  assert.equal(baselineRecord.applicationId, 'APP-DOCS')
  assert.match(baselineRecord.hash, /^[0-9a-f]{64}$/)
  assert.ok(baselineRecord.headings.some((heading) => heading.title === '模块'))

  const designRecord = appDocs.find((doc) => doc.kind === 'design')
  assert.equal(designRecord.scope, 'global', 'design falls back to the project-level doc')
  assert.match(designRecord.hash, /^[0-9a-f]{64}$/)
  assert.equal(designRecord.status, 'active')
})
