import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addMember, api, docs, proposals, repo, seedProject, seedRequirement, seedUser, store, workspace } from './helpers.mjs'

const pm = seedUser({ id: 'U-PM', name: '林产品', role: 'pm' })
const project = seedProject({ scope: { applications: ['CRM', 'ERP'] } })
addMember(project.id, pm.id, 'pm')

let seq = 0

function confirmed() {
  seq += 1
  return repo.createProposal({
    requirementId: '',
    action: 'update_clarification',
    payload: {},
    summary: '',
    actorId: pm.id,
    _seq: seq,
  })
}

/**
 * Artifact actions require a recent `skill-loaded` event and an agent source;
 * the helper plays the part of a session that loaded the matching skill first.
 */
function propose(requirementId, action, payload, summary = '测试提案') {
  const gate = repo.SKILL_REQUIRED_ACTIONS[action]
  if (gate && requirementId) {
    seq += 1
    const at = new Date().toISOString()
    store.run(
      'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, created_at) VALUES (?,?,?,?,?,?,?)',
      `EV-SKILL-${seq}`, project.id, requirementId, 'skill-loaded', `加载技能 ${gate.any[0]}`,
      JSON.stringify({ slug: gate.any[0], version: 'test', pack: 'test@1' }), at,
    )
  }
  return repo.createProposal({ requirementId, action, payload, summary, actorId: pm.id, source: 'agent' })
}

function apply(row) {
  return proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
}

function readyRequirement(status = '待需求分析') {
  return seedRequirement(project, { status })
}

const analysis = {
  description: '支持客户资料批量导入',
  flows: ['录入', '校验', '导入'],
  functions: [
    { name: '导入客户资料', description: '上传模板后校验并写入客户主数据', acceptance: '一次导入 500 条' },
    { name: '导出错误清单', description: '把校验失败的行导出给运营修正', acceptance: '错误行可回传修正' },
  ],
  integration: ['CRM 客户主数据'],
  acceptance: ['一次导入 500 条'],
  diagramPlan: [{ type: 'function', title: '客户资料导入流程', scenario: '运营批量导入客户资料', refs: ['functions:导入客户资料'] }],
}

/** The same requirement organized per application, as prd-analysis emits it. */
const specAnalysis = {
  ...analysis,
  applicationDesigns: [{ name: 'CRM', summary: '承载客户资料导入', functions: analysis.functions }],
  integrationSystems: [],
}

test('all closed-list actions now have a handler', () => {
  assert.equal(proposals.registeredActions().length, proposals.ACTION_NAMES.length)
  const pending = proposals.pendingActions()
  assert.deepEqual(pending, [])
})

test('generate_analysis writes version one and moves the requirement into analysis', () => {
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', { analysis })
  const result = apply(row)
  assert.equal(result.result.version, 1)
  const fresh = repo.getRequirement(req.id)
  assert.equal(fresh.status, '需求分析中')
  const version = store.get('SELECT * FROM requirement_versions WHERE requirement_id = ?', req.id)
  assert.equal(version.version, 1)
  assert.equal(JSON.parse(version.analysis_json).functions.length, 2)
})

test('generate_analysis rejects a function name that repeats the title', () => {
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', {
    analysis: { ...analysis, functions: [{ name: req.title }] },
  })
  assert.throws(() => apply(row), /功能名称不能与需求标题相同/)
  assert.equal(repo.getRequirement(req.id).status, '待需求分析')
  assert.equal(repo.getProposal(row.id).status, 'failed')
})

test('generate_analysis needs at least one function', () => {
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', { analysis: { description: 'x', functions: [] } })
  assert.throws(() => apply(row), /至少需要一条功能说明/)
})

test('update_analysis merges into a new version', () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-BASE', req.id, 1, JSON.stringify(analysis), '', pm.id, store.now(),
  )
  const row = propose(req.id, 'update_analysis', { analysis: { description: '补充说明' }, note: '改描述' })
  const result = apply(row)
  assert.equal(result.result.version, 2)
  const merged = JSON.parse(store.get('SELECT * FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC LIMIT 1', req.id).analysis_json)
  assert.equal(merged.description, '补充说明')
  assert.equal(merged.functions.length, 2)
})

test('a draft confirmed after a newer version is refused as a baseline conflict', () => {
  const req = readyRequirement()
  apply(propose(req.id, 'generate_analysis', { analysis }))
  const stale = propose(req.id, 'update_analysis', { analysis: { description: '旧草稿' } })
  const fresh = propose(req.id, 'update_analysis', { analysis: { description: '新草稿' } })
  apply(fresh)
  assert.throws(
    () => apply(stale),
    (error) => error.code === 'DRAFT_BASELINE_CONFLICT' && error.details.currentVersion === 2,
  )
  assert.equal(store.get('SELECT * FROM proposals WHERE id = ?', stale.id).status, 'pending')
})

test('prototypes require one function per page and a confirmed prototype gates the spec', () => {
  const req = readyRequirement('需求分析中')
  const base = store.get('SELECT * FROM requirement_versions WHERE requirement_id = ?', req.id)
  assert.equal(base, undefined)
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-A', req.id, 1, JSON.stringify(specAnalysis), '', pm.id, store.now(),
  )

  const bad = propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', module: '客户管理', functions: [] }] })
  assert.throws(() => apply(bad), /缺少功能说明/)

  const noModule = propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', functions: ['导入客户资料'] }] })
  assert.throws(() => apply(noModule), /缺少所属模块/)

  const good = propose(req.id, 'generate_prototype', {
    pages: [{ name: '列表页', module: '客户管理', functions: ['导入客户资料'] }],
  })
  assert.equal(apply(good).result.version, 1)

  const early = propose(req.id, 'generate_spec', {})
  assert.throws(() => apply(early), /原型尚未确认/)

  assert.equal(apply(propose(req.id, 'confirm_prototype', {})).result.version, 1)
  const spec = apply(propose(req.id, 'generate_spec', {}))
  assert.equal(spec.result.version, 1)
  const html = store.get('SELECT html FROM specs WHERE requirement_id = ?', req.id).html
  assert.match(html, /class="req-chapter" id="overview"/)
  assert.match(html, /id="appendix-a"/)
})

test('prototype design spec is required once an app has one and its tokens reach the page', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-design-'))
  const p = seedProject({ scope: { applications: ['CRM'] } })
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', ws, p.id)
  store.run(
    'INSERT OR IGNORE INTO applications (id, project_id, code, name, workspace_path, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'APP-DS-CRM', p.id, 'APP-DS-CRM', 'CRM', path.join(ws, 'app-crm'), 'active', store.now(), store.now(),
  )
  const req = seedRequirement(p, {
    status: '需求分析中',
    involved_apps_json: JSON.stringify([{ id: 'APP-DS-CRM', code: 'APP-DS-CRM', name: 'CRM' }]),
  })
  seedAppAnalysis(req)
  docs.saveProjectDoc(p.id, {
    section: 'design', applicationId: 'APP-DS-CRM', name: '设计规范.md',
    contentBase64: Buffer.from('# 设计规范').toString('base64'),
  })
  const pages = [{ name: '客户列表', app: 'CRM', module: '客户管理', functions: ['导入客户资料'] }]

  assert.throws(() => apply(propose(req.id, 'generate_prototype', { pages })), /已配置设计规范/)

  const wrongPath = {
    applications: [{ name: 'CRM', sources: ['产品基线/产品基线.md'], tokens: {} }],
  }
  assert.throws(
    () => apply(propose(req.id, 'generate_prototype', { pages, designSpec: wrongPath })),
    /设计规范来源/,
  )

  const source = '应用管理/APP-DS-CRM/设计规范/设计规范.md'
  const badToken = { applications: [{ name: 'CRM', sources: [source], tokens: { accent: 'blue' } }] }
  assert.throws(
    () => apply(propose(req.id, 'generate_prototype', { pages, designSpec: badToken })),
    /颜色令牌/,
  )
  const unknownToken = { applications: [{ name: 'CRM', sources: [source], tokens: { shadow: '#000000' } }] }
  assert.throws(
    () => apply(propose(req.id, 'generate_prototype', { pages, designSpec: unknownToken })),
    /未知键/,
  )

  const applied = apply(propose(req.id, 'generate_prototype', {
    pages,
    designSpec: { applications: [{ name: 'CRM', sources: [source], tokens: { accent: '#2b6cff', radius: '10px', fontSize: '13px' } }] },
  }))
  const row = store.get('SELECT * FROM prototypes WHERE requirement_id = ? AND version = ?', req.id, applied.result.version)
  assert.ok(row.design_spec_json)
  const page = await api.handleApi({ method: 'GET', pathname: '/previews/artifact/prototype/' + row.id, role: 'pm' })
  assert.equal(page.status, 200)
  assert.match(page.body, /--page-accent:#2b6cff/)
  assert.match(page.body, /--page-radius:10px/)
})

test('prototype pages sanitize skill-authored html and reject invalid documents outright', async () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-H', req.id, 1, JSON.stringify(specAnalysis), '', pm.id, store.now(),
  )

  const authored = '<html><head><style>body { color: #111 }</style></head><body><div class="page">'
    + '<img src="https://evil.example/a.png" onerror="alert(1)">'
    + '<script src="https://evil.example/x.js"></script>'
    + '<script>document.body.dataset.ready = "1"</script>'
    + '<button onclick="alert(1)">导入</button>'
    + '</div></body></html>'
  const applied = apply(propose(req.id, 'generate_prototype', {
    pages: [{ name: '导入页', module: '客户管理', functions: ['导入客户资料'], html: authored }],
  }))
  assert.equal(applied.result.version, 1)
  const row = store.get('SELECT * FROM prototypes WHERE requirement_id = ? AND version = 1', req.id)
  const stored = JSON.parse(row.pages_json)[0]
  assert.doesNotMatch(stored.html, /<script[^>]+src=/i)
  assert.doesNotMatch(stored.html, /onerror=/)
  assert.doesNotMatch(stored.html, /onclick=/)
  assert.doesNotMatch(stored.html, /https?:\/\//)
  assert.match(stored.html, /document\.body\.dataset\.ready/)
  assert.match(stored.html, /<style>/)

  const noDocument = propose(req.id, 'generate_prototype', {
    pages: [{ name: '残缺页', module: '客户管理', functions: ['导入客户资料'], html: '<p>只有一段文字</p>' }],
  })
  assert.throws(() => apply(noDocument), { code: 'PROTOTYPE_HTML_INVALID' })

  const oversized = propose(req.id, 'generate_prototype', {
    pages: [{
      name: '超大页', module: '客户管理', functions: ['导入客户资料'],
      html: '<html><body><div>' + 'a'.repeat(220 * 1024) + '</div></body></html>',
    }],
  })
  assert.throws(() => apply(oversized), { code: 'PROTOTYPE_HTML_INVALID' })

  assert.equal(store.get('SELECT COUNT(*) AS c FROM prototypes WHERE requirement_id = ?', req.id).c, 1)
})

test('publishing and starting a review enforces reviewers and spec state', () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-R', req.id, 1, JSON.stringify(specAnalysis), '', pm.id, store.now(),
  )
  assert.throws(() => apply(propose(req.id, 'start_review', { reviewers: ['a', 'b'] })), /已发布的说明书/)

  apply(propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', module: '客户管理', functions: ['导入客户资料', '导出错误清单'] }] }))
  apply(propose(req.id, 'confirm_prototype', {}))
  apply(propose(req.id, 'generate_spec', {}))
  apply(propose(req.id, 'publish_spec', {}))

  store.run('UPDATE requirements SET iteration_id = ? WHERE id = ?', 'IT-ACT-R', req.id)
  store.run(
    'INSERT INTO iteration_specs (id, project_id, iteration_id, version, mode, status, requirement_count, stale, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'ISP-ACT-R', project.id, 'IT-ACT-R', 1, 'draft', 'draft', 1, 0, store.now(),
  )

  assert.throws(() => apply(propose(req.id, 'start_review', { reviewers: ['a'] })), /至少需要两名评审人/)
  const started = apply(propose(req.id, 'start_review', { reviewers: ['评审甲', '评审乙'] }))
  assert.equal(started.result.round, 1)
  assert.equal(repo.getRequirement(req.id).status, '需求评审中')
})

test('generate_spec writes a quality report and publish_spec is gated by it', () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-Q', req.id, 1, JSON.stringify(specAnalysis), '', pm.id, store.now(),
  )
  apply(propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', module: '客户管理', functions: ['导入客户资料', '导出错误清单'] }] }))
  apply(propose(req.id, 'confirm_prototype', {}))
  const generated = apply(propose(req.id, 'generate_spec', {}))
  assert.equal(generated.result.quality.conclusion, 'pass')
  assert.equal(generated.result.quality.blockers, 0)
  const report = repo.latestSpecQuality(generated.result.specId)
  assert.ok(report)
  assert.equal(report.conclusion, 'pass')
  assert.deepEqual(report.sources, ['kernel'])

  const legacy = 'SPEC-LEGACY'
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    legacy, req.id, 2, 'md', '<div/>', 1, 1, 'draft', pm.id, store.now(),
  )
  assert.throws(() => apply(propose(req.id, 'publish_spec', { specId: legacy })), { code: 'SPEC_QUALITY_REQUIRED' })
  repo.saveSpecQuality({
    requirementId: req.id, specId: legacy, specVersion: 2, conclusion: 'blocked', checks: [], sources: ['kernel'],
    findings: [{ id: 'APP-01', level: 'blocker', location: '四、功能说明', issue: '缺少功能设计', action: 'update_analysis' }],
  })
  assert.throws(() => apply(propose(req.id, 'publish_spec', { specId: legacy })), { code: 'SPEC_QUALITY_BLOCKED' })
  repo.saveSpecQuality({ requirementId: req.id, specId: legacy, specVersion: 2, conclusion: 'pass', findings: [], checks: [], sources: ['kernel'] })
  const published = apply(propose(req.id, 'publish_spec', { specId: legacy }))
  assert.equal(published.result.version, 2)
})

test('run_spec_quality checks the annotated copy on disk and only warns when it is missing', () => {
  const req = readyRequirement('需求分析中')
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-ANN', req.id, 1, JSON.stringify(specAnalysis), '', pm.id, store.now(),
  )
  apply(propose(req.id, 'generate_prototype', { pages: [{ name: '列表页', module: '客户管理', functions: ['导入客户资料', '导出错误清单'] }] }))
  apply(propose(req.id, 'confirm_prototype', {}))
  apply(propose(req.id, 'generate_spec', {}))

  const withCopy = apply(propose(req.id, 'run_spec_quality', {}))
  assert.equal(withCopy.result.quality.conclusion, 'pass')
  const reportOk = repo.latestSpecQuality(withCopy.result.specId)
  const annOk = reportOk.checks.find((item) => item.id === 'ANN-02')
  assert.ok(annOk && annOk.ok, JSON.stringify(annOk))

  const specOut = store.get('SELECT abs_path, rel_path FROM output_files WHERE kind = ? AND requirement_id = ? AND ref_id = ?', 'spec', req.id, withCopy.result.specId + ':html')
  fs.rmSync(specOut.abs_path.replace(/\.html?$/i, '.annotated.html'), { force: true })
  const missing = apply(propose(req.id, 'run_spec_quality', {}))
  assert.equal(missing.result.quality.conclusion, 'pass', 'a missing annotated copy only warns, it must not block')
  const reportMissing = repo.latestSpecQuality(missing.result.specId)
  const annMissing = reportMissing.checks.find((item) => item.id === 'ANN-02')
  assert.ok(annMissing && !annMissing.ok, JSON.stringify(annMissing))
  assert.ok(reportMissing.findings.some((item) => item.id === 'ANN-02' && item.level === 'suggestion' && item.action === 'regenerate_spec'))
})

test('an annotation can become a suggestion and closing it needs a published spec', () => {
  const reviewer = seedUser({ id: 'U-RV', name: '评审甲', role: 'reviewer' })
  const req = seedRequirement(project, { status: '需求评审中' })
  const spec = 'SPEC-T'
  store.run(
    'INSERT INTO specs (id, requirement_id, version, markdown, html, analysis_version, prototype_version, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    spec, req.id, 1, 'md', '<div/>', 1, 1, 'published', pm.id, store.now(),
  )
  store.run(
    'INSERT INTO reviews (id, requirement_id, spec_id, round, reviewers_json, deadline, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'RV-T', req.id, spec, 1, JSON.stringify(['甲', '乙']), null, 'open', pm.id, store.now(),
  )

  const note = repo.createProposal({
    requirementId: req.id,
    action: 'add_annotation',
    payload: {
      section: '功能清单', content: '缺少导入失败回滚说明',
      suggestion: { title: '补充回滚说明', detail: '需要说明失败回滚', expected: '补充一节' },
    },
    summary: '评审批注',
    actorId: reviewer.id,
  })
  const added = proposals.applyProposal({ proposalId: note.id, user: reviewer, role: 'reviewer' })
  assert.ok(added.result.suggestionId)

  const closed = apply(propose(req.id, 'close_suggestion', { suggestionId: added.result.suggestionId, note: '已在 V2 补充' }))
  assert.equal(closed.result.status, '已消除')
  assert.equal(closed.result.version, 1)
})

test('request_change grades the change and refuses states after development', () => {
  const req = seedRequirement(project, { status: '需求评审中' })
  const major = apply(propose(req.id, 'request_change', {
    reason: '验收口径变化', content: '需要补充接口字段',
  }))
  assert.equal(major.result.grade, '重大')

  const closed = seedRequirement(project, { status: '已关闭' })
  assert.throws(() => apply(propose(closed.id, 'request_change', { reason: 'x', content: 'y' })), /不在可变更的阶段/)
})

test('schedule rejects a released iteration and accepts a planning one', () => {
  const req = seedRequirement(project, { status: '待开发' })
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-1', project.id, '2026 第 1 迭代', '', '2026-01-01', '2026-01-14', 10, 'planning', store.now(),
  )
  store.run(
    'INSERT INTO iterations (id, project_id, name, goal, start_date, end_date, capacity_days, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'IT-2', project.id, '已发布迭代', '', '2026-02-01', '2026-02-14', 10, 'released', store.now(),
  )
  assert.throws(() => apply(propose(req.id, 'schedule', { iterationId: 'IT-2' })), /已发布迭代只读/)
  const scheduled = apply(propose(req.id, 'schedule', { iterationId: 'IT-1' }))
  assert.equal(scheduled.result.iterationName, '2026 第 1 迭代')
  assert.equal(repo.getRequirement(req.id).iteration_id, 'IT-1')
})

test('an unused helper stays exported for future fixtures', () => {
  assert.equal(typeof confirmed, 'function')
})

test('analysis accepts the Chinese section names and a flat function list', () => {
  const req = readyRequirement()
  const row = propose(req.id, 'generate_analysis', {
    analysis: {
      业务描述: '门店店员直接提单',
      业务流程: ['提单', '登记'],
      功能清单: '提交需求\n登记需求',
      集成与接口: 'CRM',
      验收口径: '能走到分析版本',
    },
  })
  const applied = apply(row)
  assert.equal(applied.result.version, 1)
  const version = store.get('SELECT analysis_json FROM requirement_versions WHERE requirement_id = ?', req.id)
  const analysis = JSON.parse(version.analysis_json)
  assert.equal(analysis.description, '门店店员直接提单')
  assert.deepEqual(analysis.functions.map((fn) => fn.name), ['提交需求', '登记需求'])
  assert.deepEqual(analysis.functions[0].fields, [])
})

// --- per-application design -------------------------------------------------

function seedApp(targetProject, name) {
  store.run(
    'INSERT OR IGNORE INTO applications (id, project_id, code, name, workspace_path, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'APP-' + name, targetProject.id, 'APP-' + name, name, path.join(os.tmpdir(), 'pmdesk-app-' + name), 'active', store.now(), store.now(),
  )
}

function bindSkill(targetProject, slug) {
  const id = 'SK-' + slug
  if (!store.get('SELECT id FROM skills WHERE id = ?', id)) {
    store.run(
      'INSERT INTO skills (id, slug, name, version, enabled, created_at) VALUES (?,?,?,?,?,?)',
      id, slug, slug, '1.4.0', 1, store.now(),
    )
  }
  store.run(
    'INSERT OR IGNORE INTO project_skills (id, project_id, skill_id, source_type, stages_json, enabled, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    'PS-' + targetProject.id + '-' + slug, targetProject.id, id, 'builtin', '[]', 1, pm.id, store.now(),
  )
}

function seedAppAnalysis(req, version = 1) {
  store.run(
    'INSERT INTO requirement_versions (id, requirement_id, version, analysis_json, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    'AV-APP-' + req.id + '-' + version, req.id, version, JSON.stringify(analysis), '', pm.id, store.now(),
  )
}

const designedAnalysis = {
  description: '门店批量开户',
  flows: ['选择文件', '校验', '写入'],
  applicationDesigns: [
    {
      name: 'CRM',
      summary: '承载客户资料录入与校验',
      functions: [
        { name: '导入客户资料', description: '上传模板后校验并写入', acceptance: '一次 500 条' },
        { name: '导出错误清单', description: '导出校验失败的行', acceptance: '错误行可回传修正' },
      ],
      rules: ['同一证件号只保留一条有效记录'],
      supportFunctions: ['导入操作日志'],
    },
    {
      name: 'ERP',
      summary: '同步客户主数据到库存侧',
      functions: [{ name: '同步客户主数据', description: '把客户主数据同步到库存侧', acceptance: '10 分钟内完成' }],
      rules: [],
      supportFunctions: [],
    },
  ],
  integrationSystems: [
    {
      system: '财务中台',
      direction: '出',
      description: '开户完成后推送客户档案',
      items: [{ name: '客户档案推送', detail: '每日增量，失败重试三次' }],
    },
  ],
  acceptance: ['500 条导入成功率 100%'],
  diagramPlan: [{ type: 'business', title: '批量开户业务', scenario: '门店批量开户并同步主数据', refs: ['functions:导入客户资料'] }],
}

test('analysis organizes function design per in-scope application and the spec keeps the grouping', () => {
  seedApp(project, 'CRM')
  seedApp(project, 'ERP')
  const req = readyRequirement('待需求分析')
  const applied = apply(propose(req.id, 'generate_analysis', { analysis: designedAnalysis }))
  assert.equal(applied.result.version, 1)
  const latest = JSON.parse(store.get('SELECT analysis_json FROM requirement_versions WHERE requirement_id = ?', req.id).analysis_json)
  assert.equal(latest.applicationDesigns.length, 2)
  assert.equal(latest.functions.length, 3)
  assert.equal(latest.integrationSystems[0].system, '财务中台')

  apply(propose(req.id, 'generate_prototype', {
    pages: [
      { name: '客户资料导入', app: 'CRM', module: '客户管理', functions: ['导入客户资料', '导出错误清单'] },
      { name: '客户主数据同步', app: 'ERP', module: '主数据', functions: ['同步客户主数据'] },
    ],
  }))
  const prototype = store.get('SELECT * FROM prototypes WHERE requirement_id = ?', req.id)
  const pages = JSON.parse(prototype.pages_json)
  assert.equal(pages[0].app, 'CRM')
  assert.equal(pages[1].module, '主数据')

  apply(propose(req.id, 'confirm_prototype', {}))
  apply(propose(req.id, 'generate_spec', {}))
  const html = store.get('SELECT html FROM specs WHERE requirement_id = ?', req.id).html
  assert.match(html, /<h3>CRM<\/h3>/)
  assert.match(html, /<h3>ERP<\/h3>/)
  assert.match(html, /<h3>财务中台<\/h3>/)
  assert.match(html, /客户档案推送/)
  assert.match(html, /附录 A：界面原型/)
  assert.match(html, /客户资料导入/)
})

test('an application outside the project list is registered by the analysis', () => {
  seedApp(project, 'CRM')
  const req = readyRequirement('待需求分析')
  const applied = apply(propose(req.id, 'generate_analysis', {
    analysis: {
      description: 'x',
      applicationDesigns: [{ name: 'MES', functions: [{ name: '下发工单' }] }],
    },
  }))
  assert.equal(applied.result.version, 1)
  const stored = JSON.parse(store.get('SELECT analysis_json FROM requirement_versions WHERE requirement_id = ?', req.id).analysis_json)
  assert.deepEqual(stored.unknownApplications, [])
  assert.deepEqual(stored.autoRegisteredApplications.map((item) => item.name), ['MES'])
  const row = store.get('SELECT name, type FROM applications WHERE project_id = ? AND name = ?', project.id, 'MES')
  assert.equal(row.name, 'MES')
  assert.equal(row.type, '')
})

test('an application may not appear both in scope and as an integration system', () => {
  seedApp(project, 'CRM')
  const req = readyRequirement('待需求分析')
  const row = propose(req.id, 'generate_analysis', {
    analysis: {
      description: 'x',
      applicationDesigns: [{ name: 'CRM', functions: [{ name: '导入客户资料' }] }],
      integrationSystems: [{ system: 'CRM', items: [{ name: '同步' }] }],
    },
  })
  assert.throws(() => apply(row), /同时出现在范围内应用与集成系统中/)
})

// --- flowchart --------------------------------------------------------------

const FLOW_BASIS = { scenario: '客户资料由运营批量导入客户主数据并回执错误行', refs: ['flows:选择文件→校验→写入主数据'] }

test('generate_flowchart requires a basis before rendering', () => {
  bindSkill(project, 'prd-visuals')
  const req = readyRequirement('需求分析中')
  seedAppAnalysis(req)
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', { steps: [{ name: '开始' }] })),
    /需先说明业务场景与引用的分析内容/,
  )
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', { steps: [{ name: '开始' }], basis: { scenario: '短', refs: [] } })),
    /业务场景说明过短/,
  )
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', { steps: [{ name: '开始' }], basis: { scenario: '客户资料批量导入并回执错误行', refs: [] } })),
    /至少引用一条分析内容/,
  )
})

test('generate_flowchart stores a sanitized skill HTML and records the renderer', () => {
  bindSkill(project, 'archify')
  const req = readyRequirement('需求分析中')
  seedAppAnalysis(req)
  const applied = apply(propose(req.id, 'generate_flowchart', {
    title: '用券架构',
    diagramType: 'architecture',
    basis: FLOW_BASIS,
    steps: [{ name: '收银调用交易中心', kind: 'start' }],
    html: '<!doctype html><html><head><link rel="stylesheet" href="https://cdn.example.com/a.css"></head>'
      + '<body onload="alert(1)"><svg><a href="javascript:alert(2)">券</a></svg>'
      + '<script>alert(3)</script></body></html>',
    renderer: 'archify',
  }))
  assert.equal(applied.result.htmlSource, 'skill')
  const row = store.get('SELECT * FROM flowcharts WHERE id = ?', applied.result.flowchartId)
  assert.equal(row.renderer, 'archify')
  assert.ok(!/<script/i.test(row.html))
  assert.ok(!/onload=/i.test(row.html))
  assert.ok(!/javascript:/i.test(row.html))
  assert.ok(!/<link/i.test(row.html))
  assert.match(row.html, /收银调用交易中心|svg/)
  const source = JSON.parse(row.source_json)
  assert.equal(source.basis.scenario, FLOW_BASIS.scenario)
  assert.equal(source.htmlSource, 'skill')
})

test('generate_flowchart refuses skill HTML without a bound renderer', () => {
  const bare = seedProject({ scope: { applications: ['CRM'] } })
  const req = seedRequirement(bare, { status: '需求分析中' })
  seedAppAnalysis(req)
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', {
      basis: FLOW_BASIS,
      steps: [{ name: '开始' }],
      html: '<!doctype html><html><body>图</body></html>',
    })),
    /需先在项目中启用 archify 或 prd-visuals/,
  )
})

test('generate_flowchart renders through a bound skill and syncs an output file', () => {
  const onlyVisuals = seedProject({ scope: { applications: ['CRM'] } })
  bindSkill(onlyVisuals, 'prd-visuals')
  const req = seedRequirement(onlyVisuals, { status: '需求分析中' })
  seedAppAnalysis(req)
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', { title: '导入流程', basis: FLOW_BASIS, steps: [] })),
    /至少需要一个有效步骤/,
  )
  const applied = apply(propose(req.id, 'generate_flowchart', {
    title: '客户资料批量导入流程',
    basis: FLOW_BASIS,
    steps: [
      { name: '选择导入文件', kind: 'start' },
      { name: '校验模板与必填项', kind: 'step' },
      { name: '存在错误行？', kind: 'decision', note: '是 → 导出错误清单' },
      { name: '写入客户主数据', kind: 'step' },
      { name: '完成并提示结果', kind: 'end' },
    ],
    renderer: 'prd-visuals',
  }))
  assert.equal(applied.result.renderer, 'prd-visuals')
  assert.equal(applied.result.skill, 'prd-visuals')
  assert.equal(applied.result.htmlSource, 'builtin')
  const row = store.get('SELECT * FROM flowcharts WHERE id = ?', applied.result.flowchartId)
  assert.equal(row.skill_slug, 'prd-visuals')
  assert.equal(row.skill_version, '1.4.0')
  assert.match(row.html, /客户资料批量导入流程/)
  assert.match(row.html, /存在错误行/)
  const output = store.get("SELECT * FROM output_files WHERE requirement_id = ? AND kind = 'flowchart'", req.id)
  assert.ok(output)
  assert.match(output.rel_path, /^05-visuals\/rendered\//)
})

test('generate_flowchart falls back to the builtin renderer for the function type', () => {
  const bare = seedProject({ scope: { applications: ['CRM'] } })
  const req = seedRequirement(bare, { status: '需求分析中' })
  seedAppAnalysis(req)
  const applied = apply(propose(req.id, 'generate_flowchart', {
    basis: FLOW_BASIS,
    steps: [{ name: '开始' }],
    diagramType: 'function',
  }))
  assert.equal(applied.result.renderer, 'builtin')
  assert.equal(applied.result.diagramType, 'function')
})

test('generate_flowchart requires archify for the other diagram types', () => {
  const bare = seedProject({ scope: { applications: ['CRM'] } })
  const req = seedRequirement(bare, { status: '需求分析中' })
  seedAppAnalysis(req)
  assert.throws(
    () => apply(propose(req.id, 'generate_flowchart', { basis: FLOW_BASIS, steps: [{ name: '开始' }], diagramType: 'architecture' })),
    /需要项目启用 archify 技能/,
  )
})

test('generate_flowchart renders an archify diagram type once archify is bound', () => {
  bindSkill(project, 'archify')
  const req = readyRequirement('需求分析中')
  seedAppAnalysis(req)
  const applied = apply(propose(req.id, 'generate_flowchart', {
    title: '系统架构',
    diagramType: '架构图',
    basis: FLOW_BASIS,
    messages: [{ from: '门户', to: '网关', text: '请求' }, { from: '网关', to: '客户主数据', text: '查询' }],
  }))
  assert.equal(applied.result.diagramType, 'architecture')
  const row = store.get('SELECT * FROM flowcharts WHERE id = ?', applied.result.flowchartId)
  assert.equal(row.skill_slug, 'archify')
  assert.match(row.html, /门户/)
})

test('two diagram types of one analysis version coexist', () => {
  const multi = seedProject({ scope: { applications: ['CRM'] } })
  bindSkill(multi, 'archify')
  const req = seedRequirement(multi, { status: '需求分析中' })
  seedAppAnalysis(req)
  const architecture = apply(propose(req.id, 'generate_flowchart', {
    title: '用券集成架构',
    diagramType: 'architecture',
    basis: FLOW_BASIS,
    messages: [{ from: '收银', to: '交易中心', text: '查券' }],
  }))
  const business = apply(propose(req.id, 'generate_flowchart', {
    title: '用券结算流程',
    diagramType: 'business',
    basis: FLOW_BASIS,
    steps: [{ name: '进入结算', kind: 'start' }, { name: '完成支付', kind: 'end' }],
  }))
  assert.notEqual(architecture.result.flowchartId, business.result.flowchartId)
  const rows = store.all('SELECT id FROM flowcharts WHERE requirement_id = ?', req.id)
  assert.equal(rows.length, 2)
})

// --- workspace --------------------------------------------------------------

test('a project workspace copies legacy files once and rebinding moves the session', () => {
  const moved = seedProject({ scope: { applications: ['CRM'] } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-ws-'))
  store.run('UPDATE projects SET workspace_path = ? WHERE id = ?', root, moved.id)
  const legacy = workspace.legacyWorkspaceRoot(moved.id)
  fs.mkdirSync(path.join(legacy, 'requirements'), { recursive: true })
  fs.writeFileSync(path.join(legacy, 'requirements', 'legacy.md'), '# 旧稿', 'utf8')

  const resolved = workspace.projectWorkspaceRoot(moved.id)
  assert.equal(resolved, root)
  assert.equal(fs.readFileSync(path.join(root, 'requirements', 'legacy.md'), 'utf8'), '# 旧稿')
  assert.ok(fs.existsSync(path.join(legacy, 'requirements', 'legacy.md')), 'legacy copy is not deleted')

  const req = seedRequirement(moved)
  repo.bindSession(req.id, 'pmdesk-' + req.id, pm.id, legacy)
  repo.rebindSession(req.id, 'pmdesk-' + req.id + '-ws', pm.id, root)
  const binding = store.get('SELECT * FROM requirement_sessions WHERE requirement_id = ?', req.id)
  assert.equal(binding.session_id, 'pmdesk-' + req.id + '-ws')
  assert.equal(binding.cwd, root)
})
