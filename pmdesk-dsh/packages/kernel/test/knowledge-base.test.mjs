/**
 * knowledge-base capability tests (sub-change 2026-12-11-mem-knowledge-base):
 * source registration across origins, extraction/chunking, FTS search with
 * two-character fallback, Wiki draft validation/publish/rollback, job state
 * machine, QA with page-first and chunk fallback, gaps, graph, coverage,
 * daily check and cross-project shares with dual admin authorization.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { seedProject, seedUser, store, api, repo, proposals } from './helpers.mjs'
import { workspace } from './helpers.mjs'

const { get, all, run, now, uid } = store

const memory = await import('../src/server/services/memory.mjs')
const outputs = await import('../src/server/services/outputs.mjs')
const docs = await import('../src/server/services/project-docs.mjs')

function ensureWorkspace(project) {
  const root = workspace.projectWorkspaceRoot(project.id)
  fs.mkdirSync(root, { recursive: true })
  run('UPDATE projects SET workspace_path = ? WHERE id = ?', root, project.id)
  return root
}

async function uploadDoc(project, { name, content, section = 'functions', applicationId = null } = {}) {
  const res = await api.handleApi({
    method: 'POST',
    pathname: `/projects/${project.id}/docs/upload`,
    body: { section, name, applicationId, contentBase64: Buffer.from(content).toString('base64') },
    role: 'pm',
  })
  assert.equal(res.status, 201, `upload failed: ${JSON.stringify(res.body)}`)
  return res.body.doc
}

const call = (method, pathname, body = {}, role = 'pm', query = {}) =>
  api.handleApi({ method, pathname, body, role, query })

async function listSources(project, query = {}) {
  const res = await call('GET', `/projects/${project.id}/knowledge/sources`, {}, 'pm', query)
  assert.equal(res.status, 200, `sources failed: ${JSON.stringify(res.body)}`)
  return res.body.sources
}

const saveDraft = (project, payload, role = 'pm') =>
  call('POST', `/projects/${project.id}/wiki/drafts`, payload, role)

function minimalPdf(text) {
  const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj',
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
  ]
  return Buffer.from(`%PDF-1.4\n${objects.join('\n')}\n%%EOF`)
}

function minimalDocx(texts) {
  const paragraphs = texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
  return Buffer.from(zipSync({
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`),
  }))
}

function validDraft(project, sourceRelPath, overrides = {}) {
  if (sourceRelPath) {
    const source = get('SELECT * FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', project.id, sourceRelPath)
    assert.ok(source, 'cited source must be registered')
  }
  return {
    title: overrides.title || '客户资料导入',
    pageType: overrides.pageType || 'feature',
    module: overrides.module || '资料管理',
    summary: overrides.summary || '客户资料的批量导入功能',
    contentMd: overrides.contentMd || '## 结论\n客户资料支持 Excel 批量导入。\n\n来源见引用。',
    citations: overrides.citations !== undefined ? overrides.citations : [
      { source: sourceRelPath, quote: '客户资料支持 Excel 批量导入', heading: '结论' },
    ],
    ...(overrides.extra || {}),
  }
}

test('upload registers a source, extracts text and chunks by headings', async () => {
  const project = seedProject({ name: '知识库演示' })
  ensureWorkspace(project)
  await uploadDoc(project, {
    name: '客户功能清单.md',
    content: '# 客户管理\n客户资料建档。\n\n## 批量导入\n支持 Excel 批量导入客户。\n\n## 查重\n按证件号查重。',
  })
  const sources = await listSources(project)
  assert.equal(sources.length, 1)
  const source = sources[0]
  assert.equal(source.origin, 'upload')
  assert.equal(source.extractStatus, 'indexed')
  assert.ok(source.chunkCount >= 3, 'expect one chunk per heading block')
  const chunks = all('SELECT * FROM knowledge_chunks WHERE source_id = ? ORDER BY ord', source.id)
  assert.ok(chunks.some((chunk) => chunk.heading === '客户管理 > 批量导入'))
  const res = await call('GET', `/projects/${project.id}/knowledge/search`, {}, 'pm', { q: '批量导入' })
  assert.equal(res.status, 200)
  assert.ok(res.body.items.some((item) => item.type === 'chunk' && item.sourceId === source.id))
})

test('identical re-upload does not duplicate the index and keeps chunks', async () => {
  const project = seedProject({ name: '去重演示' })
  ensureWorkspace(project)
  const content = '# 操作手册\n登录系统后进入工作台。'
  await uploadDoc(project, { name: '操作手册.md', content })
  await uploadDoc(project, { name: '操作手册.md', content })
  const sources = await listSources(project)
  assert.equal(sources.length, 1)
  assert.equal(sources[0].chunkCount, 1)
  assert.equal(all('SELECT COUNT(*) AS n FROM knowledge_chunks WHERE source_id = ?', sources[0].id)[0].n, 1)
})

test('hash change resets the index, stales citing pages and queues a source-change job', async () => {
  const project = seedProject({ name: '失效传播' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '功能清单.md', content: '# 功能\n旧版功能描述。客户资料支持 Excel 批量导入。' })
  const res = await saveDraft(project, { pages: [validDraft(project, doc.relPath)] })
  assert.equal(res.status, 200, `draft failed: ${JSON.stringify(res.body)}`)
  const pageId = res.body.pages[0].id
  assert.equal((await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/publish`)).status, 200)
  await uploadDoc(project, { name: '功能清单.md', content: '# 功能\n新版功能描述已经更新。' })
  const source = get('SELECT * FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', project.id, doc.relPath)
  assert.equal(source.extract_status, 'indexed')
  assert.ok(all('SELECT * FROM knowledge_chunks WHERE source_id = ?', source.id).some((chunk) => chunk.text.includes('新版功能')))
  const page = get('SELECT * FROM wiki_pages WHERE id = ?', pageId)
  assert.equal(page.status, 'stale')
  const jobs = all("SELECT * FROM wiki_jobs WHERE trigger = 'source-change' AND project_id = ?", project.id)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].status, 'queued')
})

test('docx and pdf with a text layer are extracted', async () => {
  const project = seedProject({ name: '办公文档' })
  ensureWorkspace(project)
  await uploadDoc(project, { name: '导入说明.docx', content: minimalDocx(['客户资料批量导入流程', '支持 Excel 与 CSV 两种格式。']) })
  await uploadDoc(project, { name: '手册.pdf', content: minimalPdf('Login with your account and manage customer profiles safely') })
  const sources = await listSources(project)
  assert.equal(sources.length, 2)
  for (const source of sources) assert.equal(source.extractStatus, 'indexed', `${source.title}: ${source.extractError}`)
})

test('images and link-only sources stay without fake chunks', async () => {
  const project = seedProject({ name: '截图演示' })
  ensureWorkspace(project)
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
  await uploadDoc(project, { name: '登录页.png', content: png, section: 'design' })
  const link = docs.registerDocLink(project.id, { url: 'https://example.com/design-spec', title: '设计规范链接' })
  const sources = await listSources(project)
  const image = sources.find((item) => item.relPath.endsWith('.png'))
  assert.ok(image, 'image source registered')
  assert.equal(image.extractStatus, 'unsupported')
  assert.equal(image.chunkCount, 0)
  const linked = sources.find((item) => item.relPath === link.relPath)
  assert.ok(linked, 'link file registered')
  assert.equal(linked.origin, 'link')
  assert.equal(linked.extractStatus, 'unsupported')
})

test('memory docs stay out of the knowledge base while outputs register under their origin', async () => {
  const project = seedProject({ name: '产物登记' })
  ensureWorkspace(project)
  const written = memory.writeMemoryDoc(project.id, { kind: 'profile', content: '# 项目画像\n统一采购平台项目。' }, { id: 'U-PM', role: 'pm' })
  outputs.writeOutput({
    projectId: project.id, requirementId: null, kind: 'flowchart', refId: 'flow-1', version: null,
    label: '流程图', relPath: '05-visuals/rendered/flow-1.html', content: '<h1>开户流程</h1><p>提交资料后进入审核。</p>',
  })
  const sources = await listSources(project)
  assert.ok(!sources.some((item) => item.relPath === written.relPath), 'memory doc must not be registered')
  assert.ok(!sources.some((item) => item.origin === 'memory'), 'no memory origin rows remain')
  const outputSource = sources.find((item) => item.origin === 'output')
  assert.ok(outputSource, 'output source registered')
  assert.equal(outputSource.extractStatus, 'indexed')
  const cards = memory.listMemory(project.id)
  assert.ok(cards.find((item) => item.kind === 'profile' && item.relPath === written.relPath), 'profile card still lists the doc')
  const read = memory.readMemory(project.id, 'profile')
  assert.match(read.content, /统一采购平台项目/)
  const uploaded = docs.listUploadedDocs(project.id)
  assert.ok(!uploaded.some((item) => item.relPath === written.relPath), 'memory doc excluded from uploaded docs')
})

test('search respects project scope, origin filters and two-character queries', async () => {
  const projectA = seedProject({ name: '甲项目' })
  const projectB = seedProject({ name: '乙项目' })
  ensureWorkspace(projectA)
  ensureWorkspace(projectB)
  await uploadDoc(projectA, { name: '甲手册.md', content: '# 登录\n甲系统登录方式说明。' })
  await uploadDoc(projectB, { name: '乙手册.md', content: '# 登录\n乙系统登录方式说明。' })
  const resA = await call('GET', `/projects/${projectA.id}/knowledge/search`, {}, 'pm', { q: '登录' })
  assert.equal(resA.status, 200)
  assert.ok(resA.body.items.length >= 1)
  for (const item of resA.body.items) assert.ok(!String(item.relPath || item.title || '').includes('乙'), 'must not leak other project rows')
  const resFiltered = await call('GET', `/projects/${projectA.id}/knowledge/search`, {}, 'pm', { q: '登录', origin: 'output' })
  assert.equal(resFiltered.body.total, 0, 'origin filter excludes uploads')
})

test('wiki drafts are validated and never auto-publish', async () => {
  const project = seedProject({ name: '草稿校验' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '手册.md', content: '# 手册\n内容。' })
  const bad = await saveDraft(project, { pages: [{ title: '无引用页面', pageType: 'feature', contentMd: '正文' }] })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'KB_DRAFT_INVALID')
  const jobRes = await call('POST', `/projects/${project.id}/wiki/jobs`, { trigger: 'manual', sourceIds: [get('SELECT id FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', project.id, doc.relPath).id] })
  assert.equal(jobRes.status, 200)
  const jobId = jobRes.body.job.id
  const badWithJob = await saveDraft(project, { jobId, pages: [{ title: '缺引用', pageType: 'feature', contentMd: '正文' }] })
  assert.equal(badWithJob.status, 400)
  const failedJob = get('SELECT * FROM wiki_jobs WHERE id = ?', jobId)
  assert.equal(failedJob.status, 'failed')
  const ok = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { citations: [{ source: doc.relPath, quote: '内容。', heading: '手册' }] })] })
  assert.equal(ok.status, 200)
  const pageId = ok.body.pages[0].id
  const search = await call('GET', `/projects/${project.id}/knowledge/search`, {}, 'pm', { q: '客户资料' })
  assert.ok(!search.body.items.some((item) => item.pageId === pageId), 'draft must not be searchable')
  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '客户资料如何导入' })
  assert.equal(ask.body.covered, false, 'draft must not answer questions')
})

test('publish enters search and qa, versions accumulate and rollback restores content', async () => {
  const project = seedProject({ name: '发布流程' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '功能清单.md', content: '# 功能\n支持批量导入客户资料。客户资料支持 Excel 批量导入。' })
  const draft = await saveDraft(project, { pages: [validDraft(project, doc.relPath)] })
  const pageId = draft.body.pages[0].id
  const pub = await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/publish`)
  assert.equal(pub.status, 200)
  assert.equal(pub.body.page.status, 'published')
  assert.equal(pub.body.page.version, 1)
  const search = await call('GET', `/projects/${project.id}/knowledge/search`, {}, 'pm', { q: '批量导入' })
  assert.ok(search.body.items.some((item) => item.type === 'page' && item.pageId === pageId))
  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '客户资料如何批量导入' })
  assert.equal(ask.body.covered, true)
  assert.ok(ask.body.citations.some((citation) => citation.type === 'page' && citation.pageId === pageId))
  const graph = await call('GET', `/projects/${project.id}/knowledge/graph`)
  assert.ok(graph.body.nodes.some((node) => node.type === 'page' && node.refId === pageId))
  assert.ok(graph.body.edges.some((edge) => edge.relation === 'derived_from' && edge.evidence))
  // second publish bumps the version
  const draft2 = await saveDraft(project, { pages: [{ id: pageId, ...validDraft(project, doc.relPath, { contentMd: '## 结论\n客户资料支持 Excel 批量导入，并支持查重。' }) }] })
  assert.equal(draft2.status, 200)
  assert.equal((await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/publish`)).status, 200)
  const diff = await call('GET', `/projects/${project.id}/wiki/pages/${pageId}/diff`, {}, 'pm', { from: 1, to: 2 })
  assert.equal(diff.status, 200)
  assert.ok(diff.body.added.some((line) => line.includes('查重')))
  const rollback = await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/rollback`, { version: 1 })
  assert.equal(rollback.status, 200)
  assert.equal(rollback.body.page.version, 3)
  assert.ok(rollback.body.page.contentMd.includes('客户资料支持 Excel 批量导入'))
  assert.ok(!rollback.body.page.contentMd.includes('查重'))
  const page = await call('GET', `/projects/${project.id}/wiki/pages/${pageId}`)
  assert.equal(page.body.page.history.length, 3)
})

test('job lifecycle: cancel queued, session start defers drafting, drafts land in review, publish completes the job', async () => {
  const project = seedProject({ name: '编译任务' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '手册.md', content: '# 手册\n账户开户流程。客户资料支持 Excel 批量导入。' })
  const sourceId = get('SELECT id FROM knowledge_sources WHERE project_id = ?', project.id).id
  const created = await call('POST', `/projects/${project.id}/wiki/jobs`, { trigger: 'manual', sourceIds: [sourceId] })
  const jobId = created.body.job.id
  assert.equal(created.body.job.status, 'queued')
  const cancelled = await call('POST', `/projects/${project.id}/wiki/jobs/${jobId}/cancel`)
  assert.equal(cancelled.body.job.status, 'failed')
  assert.equal(cancelled.body.job.error, '已取消')
  const retried = await call('POST', `/projects/${project.id}/wiki/jobs/${jobId}/retry`)
  assert.equal(retried.body.job.status, 'queued')
  // a session start hands drafting to the attached agent session: no
  // deterministic skeleton is compiled, steps wait for draft submission
  const started = await call('POST', `/projects/${project.id}/wiki/jobs/${jobId}/start`, { sessionId: 'session-1' })
  assert.equal(started.body.job.status, 'running')
  assert.equal(started.body.job.pages.length, 0)
  const steps = started.body.job.steps
  assert.ok(Array.isArray(steps) && steps.length >= 4)
  assert.equal(steps[1].status, 'done')
  assert.equal(steps[2].status, 'running')
  assert.equal(steps[3].status, 'pending')
  // the session's drafts land through saveWikiDraft and move the job to review
  const draft = await saveDraft(project, { jobId, pages: [validDraft(project, doc.relPath)] })
  assert.equal(draft.status, 200)
  const job = await call('GET', `/projects/${project.id}/wiki/jobs/${jobId}`)
  assert.equal(job.body.job.status, 'review')
  assert.ok(job.body.job.pages.length >= 1)
  const published = await call('POST', `/projects/${project.id}/wiki/jobs/${jobId}/publish`)
  assert.equal(published.status, 200)
  assert.equal(published.body.job.status, 'published')
  const jobList = await call('GET', `/projects/${project.id}/wiki/jobs`)
  assert.ok(jobList.body.jobs.some((item) => item.id === jobId))
})

test('uncovered questions become gaps, gaps turn into jobs and close on page publish', async () => {
  const project = seedProject({ name: '缺口闭环' })
  ensureWorkspace(project)
  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '对账规则是什么' })
  assert.equal(ask.status, 200)
  assert.equal(ask.body.covered, false)
  assert.ok(ask.body.answer.includes('知识库未覆盖'))
  const gaps = await call('GET', `/projects/${project.id}/knowledge/gaps`)
  assert.equal(gaps.body.gaps.length, 1)
  assert.equal(gaps.body.gaps[0].status, 'open')
  const gapId = gaps.body.gaps[0].id
  const jobRes = await call('POST', `/projects/${project.id}/knowledge/gaps/${gapId}/job`)
  assert.equal(jobRes.status, 200)
  assert.equal(jobRes.body.job.trigger, 'gap')
  // publish a page covering the topic closes the gap
  const doc = await uploadDoc(project, { name: '规则手册.md', content: '# 对账\n对账规则说明。客户资料支持 Excel 批量导入。' })
  const draft = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { title: '对账规则说明', contentMd: '## 结论\n对账规则是什么：按日对账。' })] })
  assert.equal((await call('POST', `/projects/${project.id}/wiki/pages/${draft.body.pages[0].id}/publish`)).status, 200)
  const after = await call('GET', `/projects/${project.id}/knowledge/gaps`)
  assert.equal(after.body.gaps[0].status, 'closed')
  assert.ok(after.body.gaps[0].closedByPageId)
})

test('chunk fallback answers without pages and feedback is recorded', async () => {
  const project = seedProject({ name: '原文回退' })
  ensureWorkspace(project)
  await uploadDoc(project, { name: '接口手册.md', content: '# 接口\n查询接口使用 HTTPS POST 调用。' })
  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '查询接口如何调用' })
  assert.equal(ask.body.covered, true)
  assert.ok(ask.body.citations.some((citation) => citation.type === 'chunk'))
  assert.equal(ask.body.confidence, 0.55)
  const feedback = await call('POST', `/projects/${project.id}/knowledge/ask/${ask.body.id}/feedback`, { helpful: true })
  assert.equal(feedback.status, 200)
  assert.equal(feedback.body.feedback, 'helpful')
  const history = await call('GET', `/projects/${project.id}/knowledge/ask/history`)
  assert.equal(history.body.history.length, 1)
  assert.equal(history.body.history[0].feedback, 'helpful')
})

test('daily check triggers at most one incremental job per day', async () => {
  const project = seedProject({ name: '每日检查' })
  ensureWorkspace(project)
  run("INSERT INTO wiki_pages (id, project_id, slug, title, page_type, status, version, content_md, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
    uid('WIK-'), project.id, 'stale-page', '旧页面', 'feature', 'stale', 1, '正文', now())
  const first = await call('GET', `/projects/${project.id}/wiki/jobs`)
  const daily = first.body.jobs.filter((job) => job.trigger === 'daily')
  assert.equal(daily.length, 1)
  const second = await call('GET', `/projects/${project.id}/wiki/jobs`)
  assert.equal(second.body.jobs.filter((job) => job.trigger === 'daily').length, 1)
})

test('cross-project shares need both admins and withdrawal invalidates citations', async () => {
  const projectA = seedProject({ name: '来源项目' })
  const projectB = seedProject({ name: '目标项目' })
  ensureWorkspace(projectA)
  ensureWorkspace(projectB)
  const doc = await uploadDoc(projectA, { name: '共享手册.md', content: '# 共享\n共享知识内容。客户资料支持 Excel 批量导入。' })
  const draft = await saveDraft(projectA, { pages: [validDraft(projectA, doc.relPath, { title: '共享页面' })] })
  const pageId = draft.body.pages[0].id
  assert.equal((await call('POST', `/projects/${projectA.id}/wiki/pages/${pageId}/publish`)).status, 200)
  const denied = await call('POST', `/projects/${projectA.id}/wiki/pages/${pageId}/share`, { targetProjectId: projectB.id }, 'pm')
  assert.equal(denied.status, 403, 'only the admin initiates a share')
  const share = await call('POST', `/projects/${projectA.id}/wiki/pages/${pageId}/share`, { targetProjectId: projectB.id }, 'admin')
  assert.equal(share.status, 200)
  assert.equal(share.body.share.status, 'proposed')
  const invisible = await call('GET', `/projects/${projectB.id}/wiki/pages`)
  assert.ok(!invisible.body.pages.some((page) => page.id === pageId), 'unapproved shares stay invisible')
  const approve = await call('POST', `/projects/${projectB.id}/wiki/shares/${share.body.share.id}/decide`, { approve: true }, 'admin')
  assert.equal(approve.status, 200)
  assert.equal(approve.body.share.status, 'approved')
  const visible = await call('GET', `/projects/${projectB.id}/wiki/pages`)
  const sharedPage = visible.body.pages.find((page) => page.id === pageId)
  assert.ok(sharedPage, 'approved share visible in target project')
  assert.equal(sharedPage.shared.projectId, projectA.id)
  // a target page citing the shared page turns stale on withdrawal
  const citing = await saveDraft(projectB, { pages: [validDraft(projectB, null, { title: '引用共享页', citations: [{ source: `page:${pageId}`, quote: '引用' }] })] })
  assert.equal(citing.status, 200, `citing draft failed: ${JSON.stringify(citing.body)}`)
  assert.equal((await call('POST', `/projects/${projectB.id}/wiki/pages/${citing.body.pages[0].id}/publish`)).status, 200)
  const withdraw = await call('POST', `/projects/${projectA.id}/wiki/shares/${share.body.share.id}/decide`, { approve: false }, 'admin')
  assert.equal(withdraw.status, 200)
  assert.equal(withdraw.body.share.status, 'withdrawn')
  const stalePage = get('SELECT * FROM wiki_pages WHERE id = ?', citing.body.pages[0].id)
  assert.equal(stalePage.status, 'stale')
  const hiddenAgain = await call('GET', `/projects/${projectB.id}/wiki/pages`)
  assert.ok(!hiddenAgain.body.pages.some((page) => page.id === pageId && page.shared), 'withdrawn share no longer visible')
})

test('theme tree, coverage and graph seed queries expose navigation views', async () => {
  const project = seedProject({ name: '视图演示' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '手册.md', content: '# 手册\n开户流程说明。客户资料支持 Excel 批量导入。' })
  const draft = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { title: '开户流程', pageType: 'process', module: '账户' })] })
  const pageId = draft.body.pages[0].id
  assert.equal((await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/publish`)).status, 200)
  const tree = await call('GET', `/projects/${project.id}/wiki/pages`, {}, 'pm', { tree: '1' })
  assert.equal(tree.body.tree.length, 1)
  assert.equal(tree.body.tree[0].modules[0].module, '账户')
  assert.equal(tree.body.tree[0].modules[0].types[0].pageType, 'process')
  const coverage = await call('GET', `/projects/${project.id}/knowledge/coverage`)
  assert.equal(coverage.body.sources.total, 1)
  assert.equal(coverage.body.pages.byStatus.find((item) => item.status === 'published').count, 1)
  const seeded = await call('GET', `/projects/${project.id}/knowledge/graph`, {}, 'pm', { seed: pageId })
  const pageNode = seeded.body.nodes.find((node) => node.refId === pageId)
  assert.ok(pageNode)
  const documentNode = seeded.body.nodes.find((node) => node.type === 'document')
  assert.ok(documentNode, 'one-hop includes the cited document node')
})

test('guest cannot publish, rescan or create jobs; rescan registers existing files', async () => {
  const project = seedProject({ name: '权限演示' })
  const root = ensureWorkspace(project)
  fs.mkdirSync(path.join(root, '功能清单'), { recursive: true })
  fs.writeFileSync(path.join(root, '功能清单', '遗留文档.md'), '# 遗留\n已有文档内容。', 'utf8')
  const denied = await call('POST', `/projects/${project.id}/knowledge/sources/rescan`, {}, 'guest')
  assert.equal(denied.status, 403)
  const rescan = await call('POST', `/projects/${project.id}/knowledge/sources/rescan`, {}, 'pm')
  assert.equal(rescan.status, 200)
  assert.ok(rescan.body.created >= 1)
  const sources = await listSources(project)
  const legacy = sources.find((item) => item.relPath.endsWith('遗留文档.md'))
  assert.ok(legacy, 'rescan registers existing files')
  assert.equal(legacy.extractStatus, 'indexed')
})

test('project isolation: facts of other projects never answer questions here', async () => {
  const projectA = seedProject({ name: '隔离甲' })
  const projectB = seedProject({ name: '隔离乙' })
  ensureWorkspace(projectA)
  ensureWorkspace(projectB)
  await uploadDoc(projectB, { name: '乙秘密.md', content: '# 秘密\n乙项目的绝密参数。' })
  const ask = await call('POST', `/projects/${projectA.id}/knowledge/ask`, { question: '乙项目的绝密参数是什么' })
  assert.equal(ask.body.covered, false)
  assert.ok(ask.body.answer.includes('知识库未覆盖'))
})

test('wiki proposal actions: compile job, publish pages, archive page and gates', async () => {
  const project = seedProject({ name: '提案动作' })
  ensureWorkspace(project)
  const pm = seedUser({ id: 'U-ACT-PM', role: 'pm' })
  const doc = await uploadDoc(project, { name: '手册.md', content: '# 手册\n账户开户流程。客户资料支持 Excel 批量导入。' })
  const sourceId = get('SELECT id FROM knowledge_sources WHERE project_id = ?', project.id).id
  const compileRow = repo.createProposal({ action: 'request_wiki_compile', payload: { projectId: project.id, sourceIds: [sourceId] }, summary: '发起编译', actorId: pm.id })
  const compileResult = proposals.applyProposal({ proposalId: compileRow.id, user: pm, role: 'pm' })
  assert.equal(compileResult.proposal.status, 'applied')
  const jobId = compileResult.result.job.id
  assert.equal(get('SELECT * FROM wiki_jobs WHERE id = ?', jobId).trigger, 'manual')
  const draft = await saveDraft(project, { jobId, pages: [validDraft(project, doc.relPath)] })
  const pageId = draft.body.pages[0].id
  const pubRow = repo.createProposal({ action: 'publish_wiki_pages', payload: { projectId: project.id, pageIds: [pageId] }, summary: '发布页面', actorId: pm.id })
  const pubResult = proposals.applyProposal({ proposalId: pubRow.id, user: pm, role: 'pm' })
  assert.equal(pubResult.proposal.status, 'applied')
  assert.equal(pubResult.result.pages[0].status, 'published')
  const arcRow = repo.createProposal({ action: 'archive_wiki_page', payload: { projectId: project.id, pageId }, summary: '归档页面', actorId: pm.id })
  const arcResult = proposals.applyProposal({ proposalId: arcRow.id, user: pm, role: 'pm' })
  assert.equal(arcResult.result.page.status, 'archived')
  const emptyRow = repo.createProposal({ action: 'publish_wiki_pages', payload: { projectId: project.id, pageIds: [] }, summary: '空发布', actorId: pm.id })
  assert.throws(() => proposals.applyProposal({ proposalId: emptyRow.id, user: pm, role: 'pm' }), /至少指定一个页面/)
  const guestRow = repo.createProposal({ action: 'request_wiki_compile', payload: { projectId: project.id, sourceIds: [sourceId] }, summary: '越权编译', actorId: pm.id })
  assert.throws(() => proposals.applyProposal({ proposalId: guestRow.id, user: pm, role: 'guest' }), /无权执行/)
})

test('conversational QA: follow-ups join the conversation and context rescues anaphora', async () => {
  const project = seedProject({ name: '会话问答' })
  ensureWorkspace(project)
  await uploadDoc(project, { name: '会员规则.md', content: '# 会员等级\n会员等级规则：银卡 9 折，金卡 8 折。' })
  const first = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '会员等级规则是什么' })
  assert.equal(first.status, 200)
  assert.equal(first.body.covered, true)
  assert.ok(first.body.conversationId)
  const follow = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '第二种呢', conversationId: first.body.conversationId })
  assert.equal(follow.status, 200)
  assert.equal(follow.body.conversationId, first.body.conversationId)
  assert.equal(follow.body.covered, true)
  assert.equal(follow.body.usedContext, true)
  const list = await call('GET', `/projects/${project.id}/knowledge/ask/conversations`)
  assert.equal(list.body.conversations.length, 1)
  assert.equal(list.body.conversations[0].id, first.body.conversationId)
  assert.equal(list.body.conversations[0].messageCount, 4)
  assert.equal(list.body.conversations[0].topic, '会员等级规则是什么')
  const detail = await call('GET', `/projects/${project.id}/knowledge/ask/conversations/${first.body.conversationId}`)
  assert.equal(detail.body.conversation.messages.length, 4)
  assert.equal(detail.body.conversation.messages[0].role, 'user')
  assert.equal(detail.body.conversation.messages[1].role, 'assistant')
  assert.ok(detail.body.conversation.messages[1].qa)
  assert.ok(detail.body.conversation.messages[1].qa.citations.length >= 1)
  // foreign conversation id is rejected
  const other = seedProject({ name: '会话问答乙' })
  ensureWorkspace(other)
  const foreign = await call('POST', `/projects/${other.id}/knowledge/ask`, { question: 'x', conversationId: first.body.conversationId })
  assert.equal(foreign.status, 404)
  assert.equal(foreign.body.code, 'KB_CONVERSATION_NOT_FOUND')
})

test('ontology: preset vocab with page-type mapping, CQ induction from QA and pages', async () => {
  const project = seedProject({ name: '本体' })
  ensureWorkspace(project)
  const ontology = await call('GET', `/projects/${project.id}/knowledge/ontology`)
  assert.equal(ontology.status, 200)
  assert.ok(ontology.body.entities.length >= 16)
  assert.ok(ontology.body.relations.length >= 14)
  const product = ontology.body.entities.find((item) => item.type === 'product')
  assert.equal(product.pageType, 'overview')
  assert.ok(ontology.body.relations.every((item) => item.type && item.label))
  // uncovered question inducts a CQ with source kind qa
  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '积分兑换比例是多少' })
  assert.equal(ask.body.covered, false)
  let after = await call('GET', `/projects/${project.id}/knowledge/ontology`)
  assert.ok(after.body.cqs.some((item) => item.topic === '积分兑换比例是多少' && item.sourceKind === 'qa'))
  // publishing a page inducts a CQ with source kind page
  const doc = await uploadDoc(project, { name: '积分.md', content: '# 积分\n积分按消费金额累计。' })
  const draft = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { title: '积分规则说明', citations: [{ source: doc.relPath, quote: '积分按消费金额累计。', heading: '积分' }] })] })
  await call('POST', `/projects/${project.id}/wiki/pages/${draft.body.pages[0].id}/publish`)
  after = await call('GET', `/projects/${project.id}/knowledge/ontology`)
  assert.ok(after.body.cqs.some((item) => item.topic === '积分规则说明' && item.sourceKind === 'page'))
  // graph edges only use controlled relation types from the ontology
  const graph = await call('GET', `/projects/${project.id}/knowledge/graph`)
  const relationTypes = new Set(ontology.body.relations.map((item) => item.type))
  const edgeRelations = graph.body.edges ? graph.body.edges.map((item) => item.relation) : []
  assert.ok(edgeRelations.every((relation) => relationTypes.has(relation)))
})

function docxWith(paragraphsXml) {
  return Buffer.from(zipSync({
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphsXml}</w:body></w:document>`),
  }))
}

test('docx extraction strips field codes and maps heading styles', async () => {
  const project = seedProject({ name: '域代码清洗' })
  ensureWorkspace(project)
  const xml = [
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>客户资料导入</w:t></w:r></w:p>',
    '<w:p><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:t>目录正文</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>支持</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF _Toc27880 \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t> Excel 批量导入客户资料。</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>查重规则</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>按证件号查重。</w:t></w:r></w:p>',
  ].join('')
  await uploadDoc(project, { name: '域代码手册.docx', content: docxWith(xml) })
  const sources = await listSources(project)
  assert.equal(sources.length, 1)
  assert.equal(sources[0].extractStatus, 'indexed')
  const source = get('SELECT * FROM knowledge_sources WHERE id = ?', sources[0].id)
  const texts = all('SELECT text FROM knowledge_chunks WHERE source_id = ?', source.id).map((row) => row.text).join('\n')
  assert.ok(texts.includes('Excel 批量导入客户资料'), 'visible run text survives')
  assert.ok(texts.includes('目录正文'), 'text beside field instruction survives')
  assert.ok(!/TOC\s*\\o/.test(texts), 'TOC field instruction stripped')
  assert.ok(!/PAGEREF/.test(texts), 'PAGEREF field instruction stripped')
  assert.ok(!/_Toc27880/.test(texts), 'bookmark field instruction stripped')
  const headings = all('SELECT heading FROM knowledge_chunks WHERE source_id = ? AND heading IS NOT NULL', source.id).map((row) => row.heading)
  assert.ok(headings.some((heading) => heading.includes('客户资料导入')), 'Heading1 becomes a markdown heading')
  assert.ok(headings.some((heading) => heading.includes('查重规则')), 'Heading2 becomes a markdown heading')
})

test('sources listing pages by limit and offset with real totals', async () => {
  const project = seedProject({ name: '分页演示' })
  ensureWorkspace(project)
  for (const [name, text] of [
    ['甲手册.md', '# 甲\n甲系统登录说明。'],
    ['乙手册.md', '# 乙\n乙系统登录说明。'],
    ['丙手册.md', '# 丙\n丙系统登录说明。'],
  ]) await uploadDoc(project, { name, content: text })
  const first = await call('GET', `/projects/${project.id}/knowledge/sources`, {}, 'pm', { limit: 2, offset: 0 })
  assert.equal(first.status, 200)
  assert.equal(first.body.sources.length, 2)
  assert.equal(first.body.total, 3)
  assert.equal(first.body.limit, 2)
  assert.equal(first.body.offset, 0)
  const second = await call('GET', `/projects/${project.id}/knowledge/sources`, {}, 'pm', { limit: 2, offset: 2 })
  assert.equal(second.body.sources.length, 1)
  assert.equal(second.body.total, 3)
  const firstIds = first.body.sources.map((item) => item.id)
  const secondIds = second.body.sources.map((item) => item.id)
  assert.ok(!secondIds.some((id) => firstIds.includes(id)), 'pages must not overlap')
  const all = await call('GET', `/projects/${project.id}/knowledge/sources`, {}, 'pm', { limit: 100, offset: 0 })
  assert.equal(all.body.sources.length, 3)
})

test('extractor version bump requeues indexed sources and rebuilds chunks', async () => {
  const project = seedProject({ name: '重抽取' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '手册.md', content: '# 手册\n账户开户流程。' })
  const source = get('SELECT * FROM knowledge_sources WHERE id = ?', get('SELECT id FROM knowledge_sources WHERE project_id = ? AND rel_path = ?', project.id, doc.relPath).id)
  assert.equal(source.extractor_version, 2, 'indexed rows carry the current extractor version')
  run("UPDATE knowledge_sources SET extractor_version = 1, extract_status = 'indexed' WHERE id = ?", source.id)
  run('DELETE FROM knowledge_chunks WHERE source_id = ?', source.id)
  run('DELETE FROM knowledge_chunks_fts WHERE source_id = ?', source.id)
  const refreshed = await call('GET', `/projects/${project.id}/knowledge/sources`, {}, 'pm', {})
  assert.equal(refreshed.status, 200)
  const after = refreshed.body.sources.find((item) => item.id === source.id)
  assert.equal(after.extractStatus, 'indexed')
  assert.ok(after.chunkCount >= 1, 'chunks rebuilt by the newer extractor')
  const row = get('SELECT * FROM knowledge_sources WHERE id = ?', source.id)
  assert.equal(row.extractor_version, 2)
  // already current sources are not requeued
  const again = await call('GET', `/projects/${project.id}/knowledge/sources`, {}, 'pm', {})
  assert.equal(again.body.sources.find((item) => item.id === source.id).extractStatus, 'indexed')
})

test('draft quality gates: field residue, unverifiable quotes and shell bodies are rejected', async () => {
  const project = seedProject({ name: '质量门禁' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '功能清单.md', content: '# 功能\n客户资料支持 Excel 批量导入。' })
  const cite = (quote) => [{ source: doc.relPath, quote, heading: '功能' }]
  const residue = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { contentMd: '## 结论\n客户资料支持 Excel 批量导入。TOC \\o "1-3" \\h', citations: cite('客户资料支持 Excel 批量导入') })] })
  assert.equal(residue.status, 400)
  assert.equal(residue.body.code, 'KB_DRAFT_INVALID')
  assert.ok(residue.body.details.issues.some((issue) => issue.includes('TOC 目录域')), `issues: ${JSON.stringify(residue.body.details.issues)}`)
  const badQuote = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { citations: cite('不存在的引用片段XYZ') })] })
  assert.equal(badQuote.status, 400)
  assert.ok(badQuote.body.details.issues.some((issue) => issue.includes('引用片段在源文档分块中未找到')))
  const shell = await saveDraft(project, { pages: [validDraft(project, doc.relPath, { contentMd: '## 概述\n- 待补充\n- 待补充', citations: cite('客户资料支持 Excel 批量导入') })] })
  assert.equal(shell.status, 400)
  assert.ok(shell.body.details.issues.some((issue) => issue.includes('正文缺少实质信息')))
  const okDraft = await saveDraft(project, { pages: [validDraft(project, doc.relPath)] })
  assert.equal(okDraft.status, 200)
})

test('compile job failure marks steps failed and retry resets them', async () => {
  const project = seedProject({ name: '任务步骤' })
  ensureWorkspace(project)
  const created = await call('POST', `/projects/${project.id}/wiki/jobs`, { trigger: 'manual', applicationId: 'APP-NONE' })
  const jobId = created.body.job.id
  assert.equal(created.body.job.steps.length, 4)
  assert.equal(created.body.job.steps[0].status, 'done')
  assert.equal(created.body.job.steps[1].status, 'pending')
  const started = await call('POST', `/projects/${project.id}/wiki/jobs/${jobId}/start`, {})
  assert.equal(started.status, 409)
  assert.equal(started.body.code, 'KB_JOB_NO_SOURCES')
  const failedJob = await call('GET', `/projects/${project.id}/wiki/jobs/${jobId}`)
  assert.equal(failedJob.body.job.status, 'failed')
  assert.equal(failedJob.body.job.steps[2].status, 'failed')
  assert.ok(failedJob.body.job.error)
  const retried = await call('POST', `/projects/${project.id}/wiki/jobs/${jobId}/retry`)
  assert.equal(retried.body.job.status, 'queued')
  assert.ok(retried.body.job.steps.slice(1).every((step) => step.status === 'pending'))
  // only queued/failed jobs can start: a review job refuses to restart
  await uploadDoc(project, { name: '手册.md', content: '# 手册\n账户开户流程。' })
  const sourceId = get('SELECT id FROM knowledge_sources WHERE project_id = ?', project.id).id
  const okJob = await call('POST', `/projects/${project.id}/wiki/jobs`, { trigger: 'manual', sourceIds: [sourceId] })
  await call('POST', `/projects/${project.id}/wiki/jobs/${okJob.body.job.id}/start`, {})
  const restart = await call('POST', `/projects/${project.id}/wiki/jobs/${okJob.body.job.id}/start`, {})
  assert.equal(restart.status, 409)
  assert.equal(restart.body.code, 'KB_JOB_NOT_STARTABLE')
})
