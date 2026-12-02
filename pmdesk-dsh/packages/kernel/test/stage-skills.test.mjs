/**
 * Stage skills, embeddable previews, thumbnails and submitter projection.
 *
 * These are the kernel-side halves of the workbench-stage-skills-preview
 * change: page requests cannot generate artifacts, artifacts carry a
 * thumbnail URL, embed routes relax only `frame-ancestors`, and requester
 * data stays a single truth across clarification and detail.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { addMember, api, proposals, repo, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'

const pm = seedUser({ id: 'U-STAGE', name: '阶段产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM', 'ERP'] } })
addMember(project.id, pm.id, 'pm')

const call = (method, pathname, body = {}, role = 'pm', query = {}) => api.handleApi({ method, pathname, body, role, query })

let evSeq = 0

function loadSkill(requirementId, slug, { at = new Date().toISOString(), sessionId } = {}) {
  evSeq += 1
  store.run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
    `EV-STAGE-${evSeq}`, project.id, requirementId, 'skill-loaded', `加载技能 ${slug}`,
    JSON.stringify({ slug, version: '1.0.0', pack: 'test@1.0.0', ...(sessionId ? { sessionId } : {}), at }), at,
  )
}

function propose(requirementId, action, payload, source = 'agent') {
  return repo.createProposal({ requirementId, action, payload, summary: '测试', actorId: pm.id, source })
}

function apply(row) {
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

const stageFunctions = [{ name: '导入客户资料', description: '上传模板后校验并写入', acceptance: '一次导入 500 条' }]

const analysis = {
  description: '批量导入客户资料',
  flows: ['录入', '校验'],
  functions: stageFunctions,
  applicationDesigns: [{ name: 'CRM', summary: '承载客户资料导入', functions: stageFunctions }],
  integrationSystems: [],
  diagramPlan: [{ type: 'function', title: '客户资料导入流程', scenario: '运营批量导入客户资料', refs: ['functions:导入客户资料'] }],
}

test('a page request cannot generate a gated artifact', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  const res = await call('POST', `/requirements/${req.id}/actions`, {
    action: 'generate_analysis',
    payload: { analysis },
  }, 'pm')
  assert.equal(res.status, 409)
  assert.equal(res.body.code, 'SKILL_REQUIRED')
  assert.deepEqual(res.body.details.skills, ['prd-analysis'])
  const rows = store.all('SELECT * FROM proposals WHERE requirement_id = ?', req.id)
  assert.equal(rows.length, 0, 'a refused request writes nothing')
})

test('an agent proposal is refused without a recent skill-loaded event', () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  assert.throws(
    () => propose(req.id, 'generate_analysis', { analysis }),
    (error) => error.code === 'SKILL_NOT_LOADED' && error.statusCode === 409,
  )
  assert.equal(store.all('SELECT * FROM proposals WHERE requirement_id = ?', req.id).length, 0)
})

test('stale and foreign evidence do not unlock the gate', () => {
  const stale = seedRequirement(project, { status: '需求分析中' })
  loadSkill(stale.id, 'prd-analysis', { at: new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString() })
  assert.throws(() => propose(stale.id, 'generate_analysis', { analysis }), (error) => error.code === 'SKILL_NOT_LOADED')

  const target = seedRequirement(project, { status: '需求分析中' })
  const other = seedRequirement(project, { status: '需求分析中' })
  loadSkill(other.id, 'prd-analysis')
  assert.throws(() => propose(target.id, 'generate_analysis', { analysis }), (error) => error.code === 'SKILL_NOT_LOADED')

  loadSkill(target.id, 'prd-analysis')
  const row = propose(target.id, 'generate_analysis', { analysis })
  assert.equal(row.status, 'pending')
})

test('an evidence from another session is not accepted when the proposal names one', () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  loadSkill(req.id, 'prd-analysis', { sessionId: 'pmdesk-A' })
  assert.throws(
    () => repo.createProposal({
      requirementId: req.id, action: 'generate_analysis', payload: { analysis },
      actorId: pm.id, source: 'agent', sessionId: 'pmdesk-B',
    }),
    (error) => error.code === 'SKILL_NOT_LOADED',
  )
  const row = repo.createProposal({
    requirementId: req.id, action: 'generate_analysis', payload: { analysis },
    actorId: pm.id, source: 'agent', sessionId: 'pmdesk-A',
  })
  assert.equal(row.status, 'pending')
})

test('non-gated actions still run from the page', async () => {
  const req = seedRequirement(project)
  const res = await call('POST', `/requirements/${req.id}/proposals`, {
    action: 'update_clarification',
    payload: { values: { goal: '页面仍可直接补充目标' } },
  })
  assert.equal(res.status, 201)
  const applied = await call('POST', `/proposals/${res.body.proposal.id}/apply`)
  assert.equal(applied.status, 200)
})

test('the generated spec records which skill produced it', () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-STAGE-1', req.id, 1, JSON.stringify(analysis), '', pm.id, store.now(),
  )
  loadSkill(req.id, 'prd-prototype')
  loadSkill(req.id, 'prd-assemble')
  apply(propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', module: '客户管理', functions: ['导入客户资料'] }] }))
  apply(propose(req.id, 'confirm_prototype', {}))
  apply(propose(req.id, 'generate_spec', {}))
  const spec = store.get('SELECT * FROM specs WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', req.id)
  assert.equal(spec.skill_slug, 'prd-assemble')
  assert.equal(spec.skill_version, '1.0.0')

  const detail = repo.getRequirement(req.id)
  assert.ok(detail)
})

test('embed=1 relaxes frame-ancestors only for the embedding route', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  store.run(
    'INSERT INTO specs (id, requirement_id, version, html, status, analysis_version, created_at) VALUES (?,?,?,?,?,?,?)',
    'SPEC-EMBED', req.id, 1, '<!doctype html><html><body><p>说明书</p></body></html>', 'draft', 1, store.now(),
  )
  const plain = await call('GET', '/specs/SPEC-EMBED/html')
  assert.equal(plain.status, 200)
  assert.match(plain.headers['content-security-policy'], /frame-ancestors 'none'/)
  const embed = await call('GET', '/specs/SPEC-EMBED/html', {}, 'pm', { embed: '1' })
  assert.match(embed.headers['content-security-policy'], /frame-ancestors 'self'/)
  assert.match(embed.headers['content-security-policy'], /default-src 'none'/)
  assert.match(embed.headers['content-security-policy'], /img-src data:/)
})

test('flowcharts and prototype pages expose thumbnail URLs with a content hash', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  store.run(
    `INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, source_json, html, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    'FC-STAGE', req.id, 1, 'prd-visuals', JSON.stringify({ title: '导入流程' }),
    '<!doctype html><html><body><p>流程图</p></body></html>', store.now(), store.now(),
  )
  store.run(
    'INSERT INTO prototypes (id, requirement_id, version, pages_json, status, analysis_version, created_at) VALUES (?,?,?,?,?,?,?)',
    'PT-STAGE', req.id, 1, JSON.stringify([{ name: '列表页', module: '客户' }]), 'draft', 1, store.now(),
  )
  const detail = await call('GET', `/requirements/${req.id}`)
  const chart = detail.body.flowcharts.find((row) => row.id === 'FC-STAGE')
  assert.equal(chart.title, '导入流程')
  assert.match(chart.thumbnailUrl, /\/requirements\/.+\/thumbnail\?kind=flowchart&artifactId=FC-STAGE&v=[0-9a-f]{12}$/)

  const proto = detail.body.prototypes.find((row) => row.id === 'PT-STAGE')
  assert.equal(proto.pageCount, 1)
  assert.match(proto.pages[0].thumbnailUrl, /kind=prototype&artifactId=PT-STAGE&v=[0-9a-f]{12}&page=0$/)

  const before = chart.thumbnailUrl.match(/v=([0-9a-f]{12})/)[1]
  store.run('UPDATE flowcharts SET html = ? WHERE id = ?', '<!doctype html><html><body><p>流程图改版</p></body></html>', 'FC-STAGE')
  const edited = await call('GET', `/requirements/${req.id}`)
  const after = edited.body.flowcharts.find((row) => row.id === 'FC-STAGE').thumbnailUrl.match(/v=([0-9a-f]{12})/)[1]
  assert.notEqual(after, before, 'editing the artifact changes the cache key')
})

test('the thumbnail route validates kind and ownership', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  const other = seedRequirement(project, { status: '需求分析中' })
  store.run(
    `INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, html, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?)`,
    'FC-OWNED', other.id, 1, 'prd-visuals', '<!doctype html><html><body>x</body></html>', store.now(), store.now(),
  )
  const bad = await call('GET', `/requirements/${req.id}/thumbnail`, {}, 'pm', { kind: 'video', artifactId: 'X' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'THUMBNAIL_PARAMS')

  const foreign = await call('GET', `/requirements/${req.id}/thumbnail`, {}, 'pm', { kind: 'flowchart', artifactId: 'FC-OWNED' })
  assert.equal(foreign.status, 404)
  assert.equal(foreign.body.code, 'THUMBNAIL_ARTIFACT_MISSING')
})

test('a thumbnail renders to PNG or fails with a coded 503', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  store.run(
    `INSERT INTO flowcharts (id, requirement_id, analysis_version, renderer, html, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?)`,
    'FC-PNG', req.id, 1, 'prd-visuals',
    '<!doctype html><html><body style="font:16px sans-serif">缩略图</body></html>', store.now(), store.now(),
  )
  const res = await call('GET', `/requirements/${req.id}/thumbnail`, {}, 'pm', { kind: 'flowchart', artifactId: 'FC-PNG' })
  if (res.status === 200) {
    assert.equal(res.raw, 'image/png')
    assert.equal(res.headers['cache-control'], 'private, max-age=3600')
    assert.equal(res.body.subarray(1, 4).toString('ascii'), 'PNG')
    const again = await call('GET', `/requirements/${req.id}/thumbnail`, {}, 'pm', { kind: 'flowchart', artifactId: 'FC-PNG' })
    assert.equal(again.status, 200, 'the second request is served from the hash cache')
  } else {
    assert.equal(res.status, 503)
    assert.ok(['THUMBNAIL_RENDERER_MISSING', 'THUMBNAIL_RENDER_FAILED', 'THUMBNAIL_BUSY'].includes(res.body.code), res.body.code)
  }
})

test('clarification writes the submitter columns and the dossier reads them back', async () => {
  await call('GET', '/health')
  const created = await call('POST', `/projects/${project.id}/requirements`, { title: '提交方投影' })
  assert.equal(created.status, 201)
  const id = created.body.requirement.id

  const proposal = await call('POST', `/requirements/${id}/proposals`, {
    action: 'update_clarification',
    payload: {
      values: {
        requester: { enterprise: '销售管理部', department: '客户组', name: '张三', level: '中层', position: '主管', contact: '13800000000' },
      },
    },
  })
  assert.equal(proposal.status, 201)
  const applied = await call('POST', `/proposals/${proposal.body.proposal.id}/apply`)
  assert.equal(applied.status, 200)

  const row = store.get('SELECT * FROM requirements WHERE id = ?', id)
  assert.equal(row.submitter_name, '张三')
  assert.equal(row.submit_enterprise, '销售管理部')

  const dossier = await call('GET', `/requirements/${id}/dossier`)
  assert.equal(dossier.body.submitter.name, '张三')
  assert.equal(dossier.body.submitter.level, 'middle')
  assert.equal(dossier.body.submitter.levelText, '中层')
  assert.equal(dossier.body.submitter.contact, '13800000000')

  const saved = await call('POST', `/requirements/${id}/submit-info`, { name: '李四', position: '经理' })
  assert.equal(saved.status, 200)
  const merged = JSON.parse(store.get('SELECT requester_json FROM requirements WHERE id = ?', id).requester_json)
  assert.equal(merged.name, '李四')
  assert.equal(merged.level, 'middle', 'the level written by clarification survives')
  assert.equal(store.get('SELECT submitter_name FROM requirements WHERE id = ?', id).submitter_name, '李四')

  const list = await call('GET', `/requirements/${id}/dossier`)
  assert.equal(list.body.submitter.name, '李四')
})

test('the deliverable html view renders an analysis version and refuses other kinds', async () => {
  const req = seedRequirement(project, { status: '需求分析中' })
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, created_at) VALUES (?,?,?,?,?)',
    'RV-HTML', req.id, 3,
    JSON.stringify({
      description: '移动收银增加智能用券',
      flows: ['选品', '结算'],
      applicationDesigns: [{ name: 'CRM', functions: [{ name: '查询优惠券', acceptance: '1 秒内返回' }] }],
      acceptance: ['展示与券中心一致'],
    }),
    store.now(),
  )
  const page = await call('GET', `/projects/${project.id}/deliverables/analysis/RV-HTML/html`)
  assert.equal(page.status, 200)
  assert.equal(page.raw, 'text/html; charset=utf-8')
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/)
  const html = String(page.body)
  assert.match(html, /需求描述/)
  assert.match(html, /移动收银增加智能用券/)
  assert.match(html, /查询优惠券/)
  assert.match(html, /功能说明/)
  assert.match(html, /集成说明/)
  assert.match(html, /验收口径/)

  const unknown = await call('GET', `/projects/${project.id}/deliverables/clarification/RV-HTML/html`)
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.code, 'DELIVERABLE_HTML_UNSUPPORTED')

  const missing = await call('GET', `/projects/${project.id}/deliverables/analysis/RV-NOPE/html`)
  assert.equal(missing.status, 404)
})
