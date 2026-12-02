/**
 * Preview materialization: every artifact kind lands under `<workspace>/previews/`
 * and answers with a session-relative path the DSH sidebar can open.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { api, store } from './helpers.mjs'

const outputs = await import('../src/server/services/outputs.mjs')
const preview = await import('../src/server/services/preview.mjs')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })
const { run, get, uid, now } = store

async function fixtureRequirement() {
  await call('GET', '/health')
  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '预览物化' })
  return get('SELECT * FROM requirements WHERE id = ?', created.body.requirement.id)
}

test('output artifacts are copied into previews with their mime type', async () => {
  const req = await fixtureRequirement()
  const written = outputs.writeOutput({
    projectId: req.project_id, requirementId: req.id, kind: 'analysis-md', refId: 'AN-1',
    relPath: '04-analysis/preview.md', content: '# 预览测试\n',
  })
  const res = await call('POST', `/requirements/${req.id}/preview`, { kind: 'output', id: written.id })
  assert.equal(res.status, 200)
  assert.match(res.body.preview.relPath, /^previews\//)
  assert.match(res.body.preview.mime, /text\/markdown/)
  assert.ok(fs.existsSync(res.body.preview.absPath))
})

test('flowcharts, prototypes and specs render their stored html', async () => {
  const req = await fixtureRequirement()
  const stamp = now()
  run('INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, html, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    uid('FC-'), req.id, 1, 'html', '<html><body>flow</body></html>', stamp, stamp)
  const flow = get('SELECT id FROM flowcharts WHERE requirement_id = ?', req.id)
  run('INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, created_at) VALUES (?,?,?,?,?,?,?)',
    uid('PRO-'), req.id, 1, JSON.stringify([{ name: '列表页', functions: ['导入'] }, { name: '详情页' }]), 'draft', 1, stamp)
  const proto = get('SELECT id FROM prototypes WHERE requirement_id = ?', req.id)
  run('INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    uid('SPC-'), req.id, 1, '# 说明书', '<html><body>spec</body></html>', 1, 'draft', stamp)
  const spec = get('SELECT id FROM specs WHERE requirement_id = ?', req.id)

  const f = await call('POST', `/requirements/${req.id}/preview`, { kind: 'flowchart', id: flow.id })
  assert.equal(f.status, 200)
  assert.equal(f.body.preview.mime, 'text/html; charset=utf-8')

  const p0 = await call('POST', `/requirements/${req.id}/preview`, { kind: 'prototype', id: proto.id, page: 0 })
  assert.equal(p0.status, 200)
  assert.notEqual(p0.body.preview.relPath, (await call('POST', `/requirements/${req.id}/preview`, { kind: 'prototype', id: proto.id, page: 1 })).body.preview.relPath)
  const p9 = await call('POST', `/requirements/${req.id}/preview`, { kind: 'prototype', id: proto.id, page: 9 })
  assert.equal(p9.status, 404)
  assert.equal(p9.body.code, 'PROTOTYPE_PAGE_MISSING')

  const s = await call('POST', `/requirements/${req.id}/preview`, { kind: 'spec', id: spec.id })
  assert.equal(s.status, 200)
  assert.match(s.body.preview.title, /说明书/)
})

test('iteration specs materialize the requested format', async () => {
  const req = await fixtureRequirement()
  run(
    `INSERT INTO iteration_specs (id, project_id, iteration_id, version, mode, status, html, markdown, source_json, requirement_count, missing_json, stale, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?)`,
    uid('ISP-'), req.project_id, 'ITR-TEST', 1, 'template', 'draft',
    '<html><body>iteration</body></html>', '# 迭代说明书\n\n- 条目\n', '{}', 1, '[]', now(),
  )
  const spec = get('SELECT id FROM iteration_specs WHERE iteration_id = ?', 'ITR-TEST')
  const res = await call('POST', `/requirements/${req.id}/preview`, { kind: 'iteration-spec', id: spec.id, format: 'md' })
  assert.equal(res.status, 200)
  assert.match(res.body.preview.mime, /text\/markdown/)
  assert.match(fs.readFileSync(res.body.preview.absPath, 'utf8'), /迭代说明书/)
})

test('preview refuses unknown kinds, foreign ids and path traversal', async () => {
  const req = await fixtureRequirement()
  const unknown = await call('POST', `/requirements/${req.id}/preview`, { kind: 'video', id: 'x' })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.code, 'PREVIEW_KIND_UNSUPPORTED')

  const foreign = await call('POST', `/requirements/${req.id}/preview`, { kind: 'output', id: 'OUT-does-not-exist' })
  assert.equal(foreign.status, 404)

  assert.throws(() => preview.readPreviewFile(req, '../kernel-test.db'), { code: 'PREVIEW_PATH_UNSAFE' })
  assert.throws(() => preview.readPreviewFile(req, 'previews/../../kernel-test.db'), { code: 'PREVIEW_PATH_UNSAFE' })
})

test('the GET route serves a materialized preview file', async () => {
  const req = await fixtureRequirement()
  const written = outputs.writeOutput({
    projectId: req.project_id, requirementId: req.id, kind: 'analysis-md', refId: 'AN-2',
    relPath: '04-analysis/served.md', content: '# 可读取\n',
  })
  const made = await call('POST', `/requirements/${req.id}/preview`, { kind: 'output', id: written.id })
  const res = await call('GET', `/requirements/${req.id}/preview`, {}, 'pm', { relPath: made.body.preview.relPath })
  assert.equal(res.status, 200)
  assert.match(res.raw, /text\/markdown/)
  assert.equal(res.body.toString(), '# 可读取\n')
})
