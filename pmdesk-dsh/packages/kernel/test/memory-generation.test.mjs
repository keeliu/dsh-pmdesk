/**
 * Memory generation chain: readability annotations on the knowledge snapshot,
 * the workspace-wide single-document extract route and the rewritten refresh
 * prompt with material lists and per-kind proposal discipline.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { addMember, api, deliverables, docs, seedProject, seedUser, store, workspace } from './helpers.mjs'

const knowledge = await import('../src/server/services/knowledge.mjs')
const memory = await import('../src/server/services/memory.mjs')
const knowledgeBase = await import('../src/server/services/knowledge-base.mjs')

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

test('docs/extract pages with the requested limit instead of a 1000 floor', async () => {
  upload('长文.md', '长'.repeat(2000), 'functions')
  const res = await call('GET', `/projects/${project.id}/docs/extract`, { path: '功能清单/长文.md', limit: '10' })
  assert.equal(res.status, 200)
  assert.equal(res.body.text.length, 10)
  assert.equal(res.body.truncated, true)
})

test('the materials route lists per-kind uploads with readability and rejects unknown kinds', async () => {
  const design = await call('GET', `/projects/${project.id}/memory/design-spec/materials`)
  assert.equal(design.status, 200)
  assert.deepEqual(design.body.materials.map((item) => item.name).sort(), ['界面设计规范.md', '登录页.png'])
  const designMd = design.body.materials.find((item) => item.name === '界面设计规范.md')
  assert.equal(designMd.readable, true)
  assert.equal(designMd.sectionLabel, '设计规范')
  const designPng = design.body.materials.find((item) => item.name === '登录页.png')
  assert.equal(designPng.readable, false)

  const baseline = await call('GET', `/projects/${project.id}/memory/baseline/materials`)
  assert.equal(baseline.status, 200)
  assert.deepEqual(baseline.body.materials.map((item) => item.name).sort(), ['功能清单.md', '长文.md', '需求模板.docx'])

  const unknown = await call('GET', `/projects/${project.id}/memory/nope/materials`)
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.code, 'MEMORY_KIND_INVALID')
})

test('a project without uploads answers the materials route with an empty list', async () => {
  const owner = seedUser({ id: 'U-MR-PM', name: '材料管理员', role: 'pm' })
  const bare = seedProject({ id: 'P-MR-BARE' })
  addMember(bare.id, owner.id, 'pm')
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(bare.id), bare.id)
  const empty = await api.handleApi({ method: 'GET', pathname: `/projects/${bare.id}/memory/profile/materials`, role: 'pm' })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body.materials, [])
})

test('deliverable doc rows carry the file name and linked product names', async () => {
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${project.id}/applications`, role: 'pm',
    body: { name: '关联应用A', type: 'android' },
  })
  const app = created.body.application
  const linked = docs.saveProjectDoc(project.id, {
    section: 'functions', name: '关联清单A.md',
    contentBase64: Buffer.from('# 关联清单A').toString('base64'), productIds: [app.id],
  })
  const list = deliverables.listDeliverables(project.id, { category: 'all', limit: 200 })
  const item = list.items.find((entry) => entry.doc && entry.doc.relPath === linked.relPath)
  assert.ok(item, 'linked upload appears in the deliverables list')
  assert.equal(item.doc.name, '关联清单A.md')
  assert.deepEqual(item.doc.productNames, ['关联应用A'])
  assert.equal(item.title, '关联清单A')
})

test('product-scoped materials include cross-directory linked docs and drop after unlinking', async () => {
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${project.id}/applications`, role: 'pm',
    body: { name: '关联应用B', type: 'android' },
  })
  const app = created.body.application
  const linked = docs.saveProjectDoc(project.id, {
    section: 'manual', name: '关联手册B.md',
    contentBase64: Buffer.from('# 关联手册B').toString('base64'), productIds: [app.id],
  })
  assert.equal(linked.applicationId, null, 'the doc is stored at project scope')

  const materials = await call('GET', `/projects/${project.id}/memory/baseline/materials`, { applicationId: app.id })
  assert.equal(materials.status, 200)
  assert.ok(materials.body.materials.some((item) => item.relPath === linked.relPath), 'linked doc counts as product material')
  const entry = materials.body.materials.find((item) => item.relPath === linked.relPath)
  assert.equal(entry.name, '关联手册B.md')
  assert.equal(entry.sectionLabel, '操作手册')

  const list = memory.listMemory(project.id, { applicationId: app.id })
  const baseline = list.find((item) => item.kind === 'baseline')
  assert.equal(baseline.materials, 1)

  const cleared = await api.handleApi({
    method: 'PUT', pathname: `/projects/${project.id}/doc-products`, role: 'pm',
    body: { relPath: linked.relPath, productIds: [] },
  })
  assert.equal(cleared.body.products.length, 0)
  const after = await call('GET', `/projects/${project.id}/memory/baseline/materials`, { applicationId: app.id })
  assert.ok(!after.body.materials.some((item) => item.relPath === linked.relPath), 'unlinked doc no longer counts')
})

test('memory-generated docs never enter the knowledge base but stay viewable in memory', async () => {
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${project.id}/applications`, role: 'pm',
    body: { name: '记忆应用C', type: 'android' },
  })
  const app = created.body.application
  const profile = memory.writeMemoryDoc(project.id, { kind: 'profile', content: '# 项目画像\n仅记忆可见。' }, { id: pm.id, role: 'pm' })
  const baseline = memory.writeMemoryDoc(project.id, { kind: 'baseline', name: '产品基线-记忆.md', content: '# 产品基线\n仅记忆可见。' }, { id: pm.id, role: 'pm' })
  const design = memory.writeMemoryDoc(project.id, { kind: 'design-spec', applicationId: app.id, content: '# 设计规范\n仅记忆可见。' }, { id: pm.id, role: 'pm' })
  for (const doc of [profile, baseline, design]) assert.equal(doc.unchanged, false, `${doc.kind} should be written`)

  const uploaded = docs.listUploadedDocs(project.id)
  for (const doc of [profile, baseline, design]) {
    assert.ok(!uploaded.some((item) => item.relPath === doc.relPath), `${doc.kind} excluded from uploaded docs`)
  }

  const list = deliverables.listDeliverables(project.id, { category: 'all', limit: 200 })
  for (const doc of [profile, baseline, design]) {
    assert.ok(!list.items.some((entry) => entry.doc && entry.doc.relPath === doc.relPath), `${doc.kind} absent from deliverables`)
  }

  const snapshot = knowledge.knowledgeSnapshot(project.id)
  for (const doc of [profile, baseline, design]) {
    assert.ok(!snapshot.uploads.some((item) => item.relPath === doc.relPath), `${doc.kind} absent from the knowledge snapshot`)
  }

  const sources = knowledgeBase.listKnowledgeSources(project.id)
  assert.ok(!sources.items.some((item) => item.origin === 'memory'), 'no memory origin rows')
  for (const doc of [profile, baseline, design]) {
    assert.ok(!sources.items.some((item) => item.relPath === doc.relPath), `${doc.kind} absent from knowledge sources`)
  }

  const projectCards = memory.listMemory(project.id)
  const profileCard = projectCards.find((item) => item.kind === 'profile')
  const baselineCard = projectCards.find((item) => item.kind === 'baseline')
  assert.equal(profileCard.relPath, profile.relPath)
  assert.equal(baselineCard.relPath, baseline.relPath)
  const appCards = memory.listMemory(project.id, { applicationId: app.id })
  const designCard = appCards.find((item) => item.kind === 'design-spec')
  assert.equal(designCard.relPath, design.relPath)

  const globalMaterials = memory.materialsFor(project.id, 'design-spec')
  assert.ok(!globalMaterials.some((item) => item.relPath === design.relPath), 'memory design spec is not its own material')
  assert.ok(globalMaterials.some((item) => item.name === '界面设计规范.md'), 'user uploads still count as materials')
})

test('purge removes legacy memory registrations scoped to the project', async () => {
  const owner = seedUser({ id: 'U-PG-PM', name: '清理员', role: 'pm' })
  const other = seedProject({ id: 'P-PG-OTHER' })
  addMember(other.id, owner.id, 'pm')
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', workspace.projectWorkspaceRoot(other.id), other.id)
  const otherUpload = docs.saveProjectDoc(other.id, {
    section: 'design', name: '设计规范.md',
    contentBase64: Buffer.from('# 他项目上传').toString('base64'),
  })
  assert.ok(store.get('SELECT id FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', other.id, otherUpload.relPath))

  const design = memory.writeMemoryDoc(project.id, { kind: 'design-spec', content: '# 设计规范\n仅记忆可见。' }, { id: pm.id, role: 'pm' })
  assert.equal(design.relPath, '设计规范/设计规范.md')

  const fakeId = store.uid('KBS-')
  store.run(
    `INSERT INTO knowledge_sources (id, project_id, application_id, origin, section, rel_path, title, ext, bytes, content_hash, extract_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    store.uid('KBS-'), project.id, null, 'memory', '', design.relPath, '设计规范', '.md', 10, 'hash-design', 'indexed', store.now(), store.now(),
  )
  store.run(
    `INSERT INTO knowledge_sources (id, project_id, application_id, origin, section, rel_path, title, ext, bytes, content_hash, extract_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    fakeId, project.id, null, 'memory', '', '项目画像/项目画像.md', '项目画像', '.md', 10, 'hash-profile', 'indexed', store.now(), store.now(),
  )
  store.run(
    'INSERT INTO knowledge_chunks (id, source_id, ord, heading, text, tokens, content_hash) VALUES (?,?,?,?,?,?,?)',
    store.uid('KC-'), fakeId, 0, null, '仅记忆可见', 2, 'hash-profile',
  )

  knowledgeBase.purgeMemoryKnowledgeSources(project.id)

  assert.equal(store.all("SELECT * FROM knowledge_sources WHERE project_id = ? AND origin = 'memory'", project.id).length, 0)
  assert.equal(store.all('SELECT * FROM knowledge_chunks WHERE source_id = ?', fakeId).length, 0)
  assert.ok(store.get('SELECT id FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', other.id, otherUpload.relPath), 'other project row untouched')
})

test('legacy memory files on disk are backfilled into memory and purged from the knowledge base', async () => {
  const { backfillLegacyMemoryDocs } = await import('../src/server/db.mjs')
  const legacy = seedProject({ id: 'P-LG' })
  addMember(legacy.id, pm.id, 'pm')
  const legacyRoot = workspace.projectWorkspaceRoot(legacy.id)
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', legacyRoot, legacy.id)
  const created = await api.handleApi({
    method: 'POST', pathname: `projects/${legacy.id}/applications`, role: 'pm',
    body: { name: '存量App', type: 'android' },
  })
  const app = created.body.application

  const write = (rel, content) => {
    const abs = path.join(legacyRoot, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }
  write('产品基线/产品基线-2026-12-01.md', '# 旧基线\n- 客户管理\n')
  write('产品基线/产品基线-2026-12-02.md', '# 新基线\n- 客户管理、营销\n')
  write('设计规范/设计规范.md', '# 设计规范\n- 主色 #2b6cff\n')
  write('项目画像/项目画像.md', '# 项目画像\n- 系统范围：CRM\n')
  write(`应用管理/${app.code}/产品基线/产品基线-2026-12-01.md`, '# 应用基线\n- 登录\n')
  write('产品基线/.history/2026-12-14T00-10-42-090Z-产品基线-2026-12-01.md', '# 旧备份\n')
  write('产品基线/界面截图.png', 'not-a-doc')

  const sources = [
    ['KS-LG-1', '产品基线/产品基线-2026-12-01.md'],
    ['KS-LG-2', '产品基线/产品基线-2026-12-02.md'],
    ['KS-LG-3', '设计规范/设计规范.md'],
    ['KS-LG-4', '项目画像/项目画像.md'],
    ['KS-LG-5', `应用管理/${app.code}/产品基线/产品基线-2026-12-01.md`],
    ['KS-LG-6', '产品基线/界面截图.png'],
  ]
  for (const [id, rel] of sources) {
    store.run(
      'INSERT INTO knowledge_sources (id, project_id, origin, section, rel_path, title, ext, bytes, content_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, legacy.id, 'upload', 'baseline', rel, rel.split('/').pop(), rel.endsWith('.md') ? '.md' : '.png', 20, 'hash-legacy', store.now(), store.now(),
    )
  }
  store.run('INSERT INTO knowledge_chunks (id, source_id, ord, text, tokens, content_hash) VALUES (?,?,?,?,?,?)',
    'CH-LG-1', 'KS-LG-1', 0, '旧基线', 1, 'hash-legacy')
  store.run("INSERT INTO knowledge_chunks_fts (text, heading, source_id, chunk_id) VALUES ('旧基线', '', 'KS-LG-1', 'CH-LG-1')")

  const returned = backfillLegacyMemoryDocs()
  assert.ok(returned >= 5, `backfill captures this project's legacy docs (got ${returned})`)

  const rows = store.all(
    'SELECT kind, application_id, rel_path, status, version, content_hash FROM project_memory_docs WHERE project_id = ? ORDER BY rel_path',
    legacy.id,
  )
  assert.equal(rows.length, 5)
  assert.deepEqual(
    rows.filter((row) => row.kind === 'baseline' && !row.application_id).map((row) => [row.rel_path, row.status, row.version]),
    [
      ['产品基线/产品基线-2026-12-01.md', 'superseded', 1],
      ['产品基线/产品基线-2026-12-02.md', 'active', 2],
    ],
  )
  for (const row of rows) assert.match(row.content_hash || '', /^[0-9a-f]{64}$/)
  const appRow = rows.find((row) => row.application_id === app.id)
  assert.equal(appRow.kind, 'baseline')
  assert.equal(appRow.status, 'active')
  assert.equal(appRow.version, 1)
  assert.equal(rows.find((row) => row.kind === 'profile').status, 'active')

  // re-running is a no-op (guarded by rel_path) and never double-counts
  assert.equal(backfillLegacyMemoryDocs(), 0)

  // in the host process the boundary purge runs at db load right after the
  // backfill; here it is exercised explicitly with the same SQL
  knowledgeBase.purgeMemoryKnowledgeSources(legacy.id)

  const remaining = store.all('SELECT rel_path FROM knowledge_sources WHERE project_id = ?', legacy.id).map((row) => row.rel_path)
  assert.deepEqual(remaining, ['产品基线/界面截图.png'])

  const uploads = docs.listUploadedDocs(legacy.id)
  assert.ok(uploads.every((item) => !item.relPath.includes('产品基线-2026-12')))
  assert.equal(knowledge.knowledgeSnapshot(legacy.id).baseline.relPath, '产品基线/产品基线-2026-12-02.md')

  const cards = memory.listMemory(legacy.id)
  const baselineCard = cards.find((item) => item.kind === 'baseline')
  assert.equal(baselineCard.status, 'active')
  assert.equal(baselineCard.relPath, '产品基线/产品基线-2026-12-02.md')
})
