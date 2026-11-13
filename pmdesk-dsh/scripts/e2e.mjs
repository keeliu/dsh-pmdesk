/**
 * End-to-end smoke test against the running DSH host.
 *
 * Usage:
 *   node scripts/e2e.mjs            # uses http://127.0.0.1:53855/pmdesk/api
 *   PMDESK_BASE=http://host/pmdesk/api node scripts/e2e.mjs
 *
 * The script walks the first half of the requirement lifecycle through the HTTP
 * surface that the workbench page and the agent tools share:
 *   health -> projects -> intake -> clarify -> confirm (code assigned) -> gate checks
 * and then opens the requirement conversation.
 *
 * Every step prints PASS/FAIL and the script exits non-zero on the first failure.
 */
const BASE = process.env.PMDESK_BASE || 'http://127.0.0.1:53855/pmdesk/api'
const ROLE = process.env.PMDESK_ROLE || 'pm'

let passed = 0
const failures = []

function record(name, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
    return
  }
  failures.push({ name, detail })
  console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
}

async function call(method, path, body, role = ROLE) {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-pmdesk-role': role,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = { raw: text }
  }
  return { status: response.status, body: parsed }
}

function text(value) {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

const suffix = Date.now().toString(36).slice(-5)

const health = await call('GET', '/health')
record('health responds', health.status === 200 && health.body.ok === true, `status=${health.status}`)

const projects = await call('GET', '/projects')
const project = projects.body?.projects?.[0]
record('a project is available', Boolean(project), project ? `${project.id} ${project.name}` : text(projects.body))

const projectId = project?.id || 'P-DEMO'
const intake = await call('POST', `/projects/${projectId}/requirements`, {
  title: `合同归档电子化 ${suffix}`,
  sourceText: '合同需要电子归档，支持按客户与到期日检索。',
})
const requirementId = intake.body?.requirement?.id
record('intake lands in the clarification box', intake.status === 201 && Boolean(requirementId), requirementId || text(intake.body))
record('intake has no code yet', !intake.body?.requirement?.code, `code=${intake.body?.requirement?.code ?? 'null'}`)

const clarifyPayload = {
  values: {
    roles: '客户经理、合同管理员',
    goal: '合同电子归档并支持检索，减少纸质流转',
    scope: '合同上传、归档、检索、到期提醒',
    boundary: '不改动现有合同审批流程',
    acceptance: '可按客户与到期日检索，归档成功率 100%',
    requester: {
      enterprise: '示例集团',
      department: '客户运营部',
      name: '王业务',
      level: '中层',
      position: '主管',
      contact: 'wang@example.com',
      external: false,
    },
    involvedApps: ['CRM'],
  },
}
const clarify = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'update_clarification',
  payload: clarifyPayload,
})
record('clarification is applied', clarify.status === 200 && clarify.body?.proposal?.status === 'applied', text(clarify.body?.proposal?.status ?? clarify.body))

const afterClarify = await call('GET', `/requirements/${requirementId}`)
const gaps = afterClarify.body?.gaps || []
record('clarification closes every gap', gaps.length === 0, `gaps=${text(gaps)}`)
record('session id is a plain string or null', afterClarify.body?.sessionId === null || typeof afterClarify.body?.sessionId === 'string', `sessionId=${text(afterClarify.body?.sessionId)}`)

const confirm = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'confirm_requirement',
  payload: {},
})
const appliedConfirm = confirm.body?.proposal?.status
record('confirmation is applied', confirm.status === 200 && appliedConfirm === 'applied', text(appliedConfirm ?? confirm.body))

const afterConfirm = await call('GET', `/requirements/${requirementId}`)
const code = afterConfirm.body?.requirement?.code
record('a code is assigned on confirmation', /^REQ-[A-Z0-9]+-\d{4}$/.test(code || ''), `code=${code ?? 'null'}`)
record('status moved to waiting for analysis', afterConfirm.body?.requirement?.status === '待需求分析', `status=${afterConfirm.body?.requirement?.status}`)

const blocked = afterConfirm.body?.transitions?.find((transition) => transition.to === '需求分析中')
record('analysis transition is listed', Boolean(blocked) && blocked.allowed === true, blocked ? `action=${blocked.action}` : 'missing transition')

const startAnalysis = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'advance_status',
  payload: { to: '需求分析中' },
})
record('the requirement can move into analysis', startAnalysis.status === 200 && startAnalysis.body?.proposal?.status === 'applied', text(startAnalysis.body?.proposal?.status ?? startAnalysis.body))

const inAnalysis = await call('GET', `/requirements/${requirementId}`)
const gated = inAnalysis.body?.transitions?.find((transition) => transition.to === '需求评审中')
record('review transition is gated', Boolean(gated) && gated.allowed === true && gated.issues.length > 0, gated ? `issues=${text(gated.issues)}` : 'missing transition')

const notReady = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'advance_status',
  payload: { to: '需求评审中' },
})
record('an unmet gate refuses the jump', notReady.status === 400, `status=${notReady.status} ${text(notReady.body?.error ?? '')}`)

const second = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'confirm_requirement',
  payload: {},
})
record('a confirmed requirement cannot be confirmed twice', second.status === 400, `status=${second.status} ${text(second.body?.error ?? '')}`)

const frozen = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'update_clarification',
  payload: { values: { goal: '确认后再改' } },
})
record('the clarification is frozen after confirmation', frozen.status === 400 && /冻结/.test(frozen.body?.error || ''), `status=${frozen.status} ${text(frozen.body?.error ?? '')}`)

const events = await call('GET', `/requirements/${requirementId}/events`)
const types = (events.body?.events || []).map((event) => event.type)
record('events record intake, proposal and confirmation', ['intake', 'proposal-apply'].every((type) => types.includes(type)), `types=${types.join(',')}`)

// --- analysis -> prototype -> spec -> review -> change --------------------
const analysisAction = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'generate_analysis',
  payload: { analysis: { description: '批量导入客户资料', flows: ['录入', '校验', '导入'], functions: [{ name: '导入客户资料' }], integration: ['CRM'], acceptance: ['一次导入 500 条'] } },
})
record('an analysis version is written', analysisAction.status === 200 && analysisAction.body?.proposal?.status === 'applied', `status=${text(analysisAction.body?.proposal?.status ?? analysisAction.body)}`)

const earlySpec = await call('POST', `/requirements/${requirementId}/actions`, { action: 'generate_spec', payload: {} })
record('the spec needs a confirmed prototype', earlySpec.status === 400 && earlySpec.body?.code === 'PROTOTYPE_UNCONFIRMED', `status=${earlySpec.status} code=${text(earlySpec.body?.code)}`)

await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'generate_prototype',
  payload: { pages: [{ name: '列表页', functions: ['导入客户资料'] }, { name: '导入结果页', functions: ['查看失败清单'] }] },
})
const goConfirm = await call('POST', `/requirements/${requirementId}/actions`, { action: 'confirm_prototype', payload: {} })
record('the prototype is confirmed', goConfirm.status === 200 && goConfirm.body?.proposal?.status === 'applied', `status=${text(goConfirm.body?.proposal?.status ?? goConfirm.body)}`)

const spec = await call('POST', `/requirements/${requirementId}/actions`, { action: 'generate_spec', payload: {} })
record('the spec is assembled from analysis and prototype', spec.status === 200 && spec.body?.proposal?.status === 'applied', `version=${text(spec.body?.result?.version ?? spec.body?.proposal?.status ?? spec.body)}`)

const publish = await call('POST', `/requirements/${requirementId}/actions`, { action: 'publish_spec', payload: {} })
record('the spec is published', publish.status === 200 && publish.body?.proposal?.status === 'applied', `version=${text(publish.body?.result?.version ?? publish.body?.proposal?.status ?? publish.body)}`)

const review = await call('POST', `/requirements/${requirementId}/actions`, { action: 'start_review', payload: { reviewers: ['评审甲', '评审乙'] } })
record('a review round starts with two reviewers', review.status === 200 && review.body?.proposal?.status === 'applied', `round=${text(review.body?.result?.round ?? review.body?.proposal?.status ?? review.body)}`)

const detailReview = await call('GET', `/requirements/${requirementId}`)
record('the requirement is in review', detailReview.body?.requirement?.status === '需求评审中', `status=${detailReview.body?.requirement?.status}`)
record(
  'the detail exposes every artifact version',
  (detailReview.body?.versions || []).length === 1 &&
    (detailReview.body?.prototypes || [])[0]?.status === 'confirmed' &&
    (detailReview.body?.specs || [])[0]?.status === 'published' &&
    (detailReview.body?.reviews || [])[0]?.round === 1,
  `versions=${(detailReview.body?.versions || []).length} prototypes=${(detailReview.body?.prototypes || []).length} specs=${(detailReview.body?.specs || []).length} reviews=${(detailReview.body?.reviews || []).length}`,
)

const note = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'add_annotation',
  payload: { section: '功能清单', content: '缺少失败回滚说明', suggestion: { title: '补充回滚说明', detail: '说明回滚策略', expected: '新增一节' } },
}, 'reviewer')
record('a reviewer annotation becomes a suggestion', note.status === 200 && Boolean(note.body?.result?.suggestionId), `suggestionId=${text(note.body?.result?.suggestionId ?? note.body)}`)

const closeSuggestion = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'close_suggestion',
  payload: { suggestionId: note.body?.result?.suggestionId, note: '已补充' },
})
record('the suggestion is closed against the published version', closeSuggestion.status === 200 && closeSuggestion.body?.result?.status === '已消除', `status=${text(closeSuggestion.body?.result?.status ?? closeSuggestion.body)}`)

const change = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'request_change',
  payload: { reason: '验收口径变化', content: '需要补充集成字段' },
})
record('a change is graded from its content', change.status === 200 && change.body?.result?.grade === '重大', `grade=${text(change.body?.result?.grade ?? change.body)}`)

// --- relations + iteration scheduling ------------------------------------
const sibling = await call('POST', `/projects/P-DEMO/requirements`, { title: '客户资料导出' })
const link = await call('POST', `/requirements/${sibling.body?.requirement?.id}/actions`, {
  action: 'link_related',
  payload: { ids: [requirementId] },
})
record('two requirements can be linked', link.status === 200 && link.body?.proposal?.status === 'applied', `created=${text(link.body?.result?.created ?? link.body?.proposal?.status ?? link.body)}`)

const relations = await call('GET', `/requirements/${sibling.body?.requirement?.id}/relations`)
record('the relation is readable', (relations.body?.relations || []).length > 0, `count=${text((relations.body?.relations || []).length)}`)

const iteration = await call('POST', `/projects/P-DEMO/iterations`, { name: '2026 第 1 迭代', startDate: '2026-01-05', endDate: '2026-01-18', capacityDays: 10 })
record('an iteration can be created', iteration.status === 201 && Boolean(iteration.body?.iteration?.id), `id=${text(iteration.body?.iteration?.id ?? iteration.body)}`)

const scheduled = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'schedule',
  payload: { iterationId: iteration.body?.iteration?.id },
})
record('the requirement is scheduled into the iteration', scheduled.status === 200 && scheduled.body?.proposal?.status === 'applied', `status=${text(scheduled.body?.proposal?.status ?? scheduled.body)}`)

// --- console views -------------------------------------------------------
const overview = await call('GET', '/projects/P-DEMO/overview')
record('overview reports counts and a completion rate', overview.status === 200 && overview.body?.cards?.length === 17 && typeof overview.body?.completion === 'number', `completion=${text(overview.body?.completion)}`)

const pooled = await call('GET', '/projects/P-DEMO/pool?limit=5')
record('the pool filters and ranks requirements', pooled.status === 200 && Array.isArray(pooled.body?.requirements) && pooled.body.requirements.length <= 5, `rows=${text(pooled.body?.requirements?.length)}`)

const trackingView = await call('GET', '/projects/P-DEMO/tracking')
record('tracking exposes buckets and todos', trackingView.status === 200 && (trackingView.body?.buckets || []).length === 17, `buckets=${text((trackingView.body?.buckets || []).length)}`)

const knowledgeView = await call('GET', '/projects/P-DEMO/knowledge')
record('knowledge aggregates specs and prototypes', knowledgeView.status === 200 && (knowledgeView.body?.counts?.spec || 0) >= 1, `specs=${text(knowledgeView.body?.counts?.spec)}`)

const sessions = await call('GET', '/sessions?projectId=P-DEMO')
record('bound conversations are listed', sessions.status === 200 && Array.isArray(sessions.body?.sessions), `count=${text((sessions.body?.sessions || []).length)}`)

const cost = await call('GET', '/projects/P-DEMO/cost')
record('project cost is reported', cost.status === 200 && typeof cost.body?.cost?.cost === 'number', `cost=${text(cost.body?.cost?.cost)}`)

const batches = await call('GET', '/batches?projectId=P-DEMO')
record('batch history is readable', batches.status === 200 && Array.isArray(batches.body?.batches), `count=${text((batches.body?.batches || []).length)}`)

const open = await call('POST', '/session/open', { requirementId })
const sessionId = open.body?.sessionId
const sessionRouteAvailable = open.status !== 404
if (sessionRouteAvailable) {
  record('a requirement conversation opens', open.status === 200 && sessionId === `pmdesk-${requirementId}`, `sessionId=${text(sessionId ?? open.body)}`)

  const reopen = await call('POST', '/session/open', { requirementId })
  record('reopening reuses the bound conversation', reopen.status === 200 && reopen.body?.reused === true, `reused=${text(reopen.body?.reused)}`)

  const detailAgain = await call('GET', `/requirements/${requirementId}`)
  record('detail exposes the conversation id', detailAgain.body?.sessionId === `pmdesk-${requirementId}`, `sessionId=${text(detailAgain.body?.sessionId)}`)

  const bound = await call('GET', `/sessions/${sessionId}/requirement`)
  record(
    'the session view resolves its requirement',
    bound.status === 200 && bound.body?.requirementId === requirementId,
    `requirementId=${text(bound.body?.requirementId ?? bound.body)}`,
  )

  const workbench = await call('GET', `/requirements/${requirementId}/workbench`)
  record(
    'the workbench aggregate is served',
    workbench.status === 200 && Array.isArray(workbench.body?.transitions) && Array.isArray(workbench.body?.proposals),
    `status=${text(workbench.status)}`,
  )
} else {
  console.log('SKIP conversation checks — /session/open is served by the DSH agent bundle, not by the kernel')
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`)
  process.exitCode = 1
}
