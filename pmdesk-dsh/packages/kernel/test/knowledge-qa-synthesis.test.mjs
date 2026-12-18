/**
 * QA synthesis contract (change 2026-12-18-memory-dsh-native-context,
 * knowledge-base 增量 P2): askKnowledge returns a deterministic extractive
 * answer with stable C1.. citation ids plus a synthesis contract
 * {allowed, citationIds, instruction}; uncovered questions disable
 * synthesis; the kernel never calls a model adapter; history keeps the
 * deterministic answer and citations.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { seedProject, store, api } from './helpers.mjs'
import { workspace } from './helpers.mjs'

const { get, run } = store

function ensureWorkspace(project) {
  const root = workspace.projectWorkspaceRoot(project.id)
  fs.mkdirSync(root, { recursive: true })
  run('UPDATE projects SET workspace_path = ? WHERE id = ?', root, project.id)
  return root
}

const call = (method, pathname, body = {}, role = 'pm', query = {}) =>
  api.handleApi({ method, pathname, body, role, query })

async function uploadDoc(project, { name, content } = {}) {
  const res = await api.handleApi({
    method: 'POST',
    pathname: `/projects/${project.id}/docs/upload`,
    body: { section: 'functions', name, applicationId: null, contentBase64: Buffer.from(content).toString('base64') },
    role: 'pm',
  })
  assert.equal(res.status, 201, `upload failed: ${JSON.stringify(res.body)}`)
  return res.body.doc
}

async function publishPage(project, doc, quote) {
  const draft = await call('POST', `/projects/${project.id}/wiki/drafts`, {
    pages: [{
      title: '会员积分规则',
      pageType: 'rule',
      module: '积分',
      summary: '会员积分累计与兑换规则',
      contentMd: '## 结论\n积分按消费金额累计，每消费一元积一分。',
      citations: [{ source: doc.relPath, quote, heading: '积分' }],
    }],
  })
  assert.equal(draft.status, 200, `draft failed: ${JSON.stringify(draft.body)}`)
  const pageId = draft.body.pages[0].id
  const pub = await call('POST', `/projects/${project.id}/wiki/pages/${pageId}/publish`)
  assert.equal(pub.status, 200)
  return pageId
}

test('covered asks return a synthesis contract matching the citation ids', async () => {
  const project = seedProject({ name: '综合契约' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '积分手册.md', content: '# 积分\n积分按消费金额累计。每消费一元积一分。' })
  await publishPage(project, doc, '积分按消费金额累计。')

  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '积分如何累计' })
  assert.equal(ask.status, 200)
  assert.equal(ask.body.covered, true)
  assert.ok(ask.body.citations.length >= 1, 'covered ask must carry citations')
  assert.deepEqual(
    ask.body.citations.map((citation) => citation.id),
    Array.from({ length: ask.body.citations.length }, (_v, index) => `C${index + 1}`),
    'citation ids must be stable sequential C1..',
  )
  assert.equal(ask.body.synthesis.allowed, true)
  assert.equal(ask.body.synthesis.allowed, ask.body.covered)
  assert.deepEqual(ask.body.synthesis.citationIds, ask.body.citations.map((citation) => citation.id))
  assert.ok(ask.body.synthesis.instruction.includes('[C#]'), 'instruction must demand per-sentence citation ids')
  const citeEvents = store.all("SELECT payload_json FROM events WHERE project_id = ? AND type = 'kb-citation'", project.id)
  assert.ok(citeEvents.length >= 1, 'the ask writes a kb-citation metric event')
  const citePayload = JSON.parse(citeEvents[0].payload_json)
  assert.equal(citePayload.covered, true)
  assert.equal(citePayload.typeCounts.page, 1)
  assert.equal(citePayload.staleFiltered, 0)
})

test('uncovered asks disable synthesis and empty the citation ids', async () => {
  const project = seedProject({ name: '未覆盖约束' })
  ensureWorkspace(project)
  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '完全未知的主题是什么' })
  assert.equal(ask.status, 200)
  assert.equal(ask.body.covered, false)
  assert.ok(ask.body.answer.includes('知识库未覆盖'))
  assert.equal(ask.body.synthesis.allowed, false)
  assert.deepEqual(ask.body.synthesis.citationIds, [])
  assert.ok(ask.body.synthesis.instruction.includes('未覆盖'), 'uncovered instruction must demand the honest uncovered reply')
  assert.ok(!ask.body.synthesis.instruction.includes('[C#]'), 'no citation marking instruction when uncovered')
})

test('repeat asks are deterministic: same answer, citation ids, order, covered and confidence', async () => {
  const project = seedProject({ name: '确定性' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '积分手册.md', content: '# 积分\n积分按消费金额累计。每消费一元积一分。' })
  await publishPage(project, doc, '积分按消费金额累计。')

  const first = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '积分如何累计' })
  const second = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '积分如何累计' })
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(first.body.answer, second.body.answer)
  assert.equal(first.body.covered, second.body.covered)
  assert.equal(first.body.confidence, second.body.confidence)
  assert.deepEqual(first.body.citations, second.body.citations, 'citation list including ids and order must be identical')
  assert.deepEqual(first.body.synthesis, second.body.synthesis)
})

test('qa history preserves the deterministic citations with their ids', async () => {
  const project = seedProject({ name: '留痕' })
  ensureWorkspace(project)
  const doc = await uploadDoc(project, { name: '积分手册.md', content: '# 积分\n积分按消费金额累计。每消费一元积一分。' })
  await publishPage(project, doc, '积分按消费金额累计。')

  const ask = await call('POST', `/projects/${project.id}/knowledge/ask`, { question: '积分如何累计' })
  const history = await call('GET', `/projects/${project.id}/knowledge/ask/history`)
  assert.equal(history.status, 200)
  const saved = history.body.history.find((item) => item.id === ask.body.id)
  assert.ok(saved, 'the ask must appear in history')
  assert.equal(saved.answer, ask.body.answer)
  assert.deepEqual(saved.citations, ask.body.citations, 'history keeps the deterministic citation list')
})

test('the kernel ask pipeline never imports a model adapter', () => {
  const src = fs.readFileSync(new URL('../src/server/services/knowledge-base.mjs', import.meta.url), 'utf8')
  const imports = [...src.matchAll(/^import .* from '(.*)'/gm)].map((m) => m[1])
  assert.ok(!imports.some((specifier) => /model|adapter|llm|ai-/.test(specifier)), `unexpected model-ish import: ${imports.join(', ')}`)
  assert.doesNotMatch(src, /callModel|complete\(|generateText/)
})
