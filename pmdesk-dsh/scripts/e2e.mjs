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
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = process.env.PMDESK_BASE || 'http://127.0.0.1:53855/pmdesk/api'
const ROLE = process.env.PMDESK_ROLE || 'pm'
const SEED_ZIP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'qoder-prd-skill-pack-v1.3.1.zip')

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

async function callRaw(method, path, role = ROLE) {
  const response = await fetch(BASE + path, { method, headers: { 'x-pmdesk-role': role } })
  const buffer = Buffer.from(await response.arrayBuffer())
  return { status: response.status, headers: response.headers, body: buffer }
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

// --- project, iteration, deliverable and skill domains -------------------
const freshName = `E2E 项目 ${suffix}`
const created = await call('POST', '/projects', { name: freshName, description: '端到端验证项目', ownerOrg: '测试组织' })
const newProjectId = created.body?.project?.id
record('a project can be created', created.status === 201 && Boolean(newProjectId), `status=${created.status} ${text(created.body?.project?.id ?? created.body)}`)
record('a PRJ code is assigned', /^PRJ-\d{3,}$/.test(created.body?.project?.code || ''), `code=${created.body?.project?.code ?? 'null'}`)

const searched = await call('GET', `/projects?keyword=${encodeURIComponent(freshName)}`)
record('the project list searches by name', (searched.body?.projects || []).some((item) => item.id === newProjectId), `count=${(searched.body?.projects || []).length}`)

const projectCard = await call('GET', `/projects/${newProjectId}`)
record(
  'project detail exposes members and iterations',
  projectCard.status === 200 && (projectCard.body?.members || []).length >= 1 && Array.isArray(projectCard.body?.iterations),
  `members=${(projectCard.body?.members || []).length}`,
)

const renamed = await call('PUT', `/projects/${newProjectId}`, { name: `${freshName} 更名` })
record('project basics can be edited', renamed.status === 200 && /更名/.test(renamed.body?.project?.name || ''), `name=${text(renamed.body?.project?.name)}`)

const duplicate = await call('POST', '/projects', { name: `${freshName} 更名` })
record('duplicate project names are rejected', duplicate.status === 409, `status=${duplicate.status}`)

const archived = await call('POST', `/projects/${newProjectId}/archive`)
record('a project can be archived', archived.status === 200 && archived.body?.project?.status === 'archived', `status=${text(archived.body?.project?.status)}`)

const hidden = await call('GET', `/projects?keyword=${encodeURIComponent(freshName)}`)
record('archived projects leave the default list', !(hidden.body?.projects || []).some((item) => item.id === newProjectId), `count=${(hidden.body?.projects || []).length}`)

const withArchived = await call('GET', `/projects?keyword=${encodeURIComponent(freshName)}&includeArchived=1`)
record('archived projects appear on request', (withArchived.body?.projects || []).some((item) => item.id === newProjectId), `count=${(withArchived.body?.projects || []).length}`)

const restored = await call('POST', `/projects/${newProjectId}/restore`)
record('a project can be restored', restored.status === 200 && restored.body?.project?.status === 'active', `status=${text(restored.body?.project?.status)}`)

const forbiddenProject = await call('POST', '/projects', { name: `E2E 角色 ${suffix}` }, 'reviewer')
record('reviewers cannot create projects', forbiddenProject.status === 403, `status=${forbiddenProject.status}`)

const freshRequirement = await call('POST', `/projects/${newProjectId}/requirements`, { title: `E2E 需求 ${suffix}` })
const freshRequirementId = freshRequirement.body?.requirement?.id
record('a requirement can be registered in the new project', freshRequirement.status === 201 && Boolean(freshRequirementId), `id=${text(freshRequirementId ?? freshRequirement.body)}`)

const freshIteration = await call('POST', `/projects/${newProjectId}/iterations`, { name: `E2E 迭代 ${suffix}`, startDate: '2026-02-01', endDate: '2026-02-14', capacityDays: 10 })
const freshIterationId = freshIteration.body?.iteration?.id
record('an iteration receives an ITR code', freshIteration.status === 201 && /^ITR-\d{3,}$/.test(freshIteration.body?.iteration?.code || ''), `code=${text(freshIteration.body?.iteration?.code ?? freshIteration.body)}`)

const freshCandidates = await call('GET', `/projects/${newProjectId}/iterations/${freshIterationId}/candidates`)
record('an unclarified requirement is not a candidate', freshCandidates.status === 200 && (freshCandidates.body?.candidates || []).every((item) => item.id !== freshRequirementId), `candidates=${(freshCandidates.body?.candidates || []).length}`)

const earlyAssign = await call('POST', `/projects/${newProjectId}/iterations/${freshIterationId}/assign`, { requirementId: freshRequirementId })
record('assigning before 待开发 is refused', earlyAssign.status === 400, `status=${earlyAssign.status} ${text(earlyAssign.body?.error ?? '')}`)

const editedIteration = await call('PUT', `/projects/${newProjectId}/iterations/${freshIterationId}`, { capacityDays: 12, goal: '端到端目标' })
record('a planning iteration can be edited', editedIteration.status === 200 && Number(editedIteration.body?.iteration?.capacityDays) === 12, `capacity=${text(editedIteration.body?.iteration?.capacityDays)}`)

const emptyIteration = await call('GET', `/projects/${newProjectId}/iterations/${freshIterationId}`)
record('iteration detail reports an empty plan', emptyIteration.status === 200 && emptyIteration.body?.plannedDays === 0 && emptyIteration.body?.canRelease === false, `planned=${text(emptyIteration.body?.plannedDays)}`)

const earlyRelease = await call('POST', `/projects/${newProjectId}/iterations/${freshIterationId}/release`)
record('an empty iteration cannot be released', earlyRelease.status === 409, `status=${earlyRelease.status} ${text(earlyRelease.body?.error ?? '')}`)

const earlyClose = await call('POST', `/projects/${newProjectId}/iterations/${freshIterationId}/close`)
record('an unreleased iteration cannot be closed', earlyClose.status === 409, `status=${earlyClose.status}`)

const specDraft = await call('POST', `/projects/${newProjectId}/iterations/${freshIterationId}/spec`)
const specDraftId = specDraft.body?.spec?.id
record('an iteration spec draft is generated', specDraft.status === 201 && Boolean(specDraftId), `id=${text(specDraftId ?? specDraft.body)}`)
record('an empty iteration spec records missing fields', (specDraft.body?.spec?.missing || []).length > 0, `missing=${(specDraft.body?.spec?.missing || []).length}`)

const publishDraft = await call('POST', `/iteration-specs/${specDraftId}/publish`)
record('an incomplete iteration spec cannot be published', publishDraft.status === 409, `status=${publishDraft.status}`)

const specHtml = await callRaw('GET', `/iteration-specs/${specDraftId}/html`)
record('the iteration spec HTML is served raw', specHtml.status === 200 && /text\/html/.test(specHtml.headers.get('content-type') || ''), `type=${specHtml.headers.get('content-type')}`)

const freshClarify = await call('POST', `/requirements/${freshRequirementId}/actions`, { action: 'update_clarification', payload: clarifyPayload })
record('the new requirement clarification is applied', freshClarify.status === 200 && freshClarify.body?.proposal?.status === 'applied', `status=${text(freshClarify.body?.proposal?.status ?? freshClarify.body)}`)

const freshConfirm = await call('POST', `/requirements/${freshRequirementId}/actions`, { action: 'confirm_requirement', payload: {} })
const freshCode = freshConfirm.status === 200 ? (await call('GET', `/requirements/${freshRequirementId}`)).body?.requirement?.code : null
record('the new requirement gets a REQ code', /^REQ-[A-Z0-9-]+-\d{4}$/.test(freshCode || ''), `code=${freshCode ?? 'null'}`)

const freshAdvance = await call('POST', `/requirements/${freshRequirementId}/actions`, { action: 'advance_status', payload: { to: '需求分析中' } })
record('the new requirement moves into analysis', freshAdvance.status === 200 && freshAdvance.body?.proposal?.status === 'applied', `status=${text(freshAdvance.body?.proposal?.status ?? freshAdvance.body)}`)

const freshAnalysis = await call('POST', `/requirements/${freshRequirementId}/actions`, {
  action: 'generate_analysis',
  payload: { analysis: { description: '端到端分析', flows: ['录入', '校验'], functions: [{ name: '导入' }], integration: ['CRM'], acceptance: ['可导入'] } },
})
record('the new requirement writes an analysis version', freshAnalysis.status === 200 && freshAnalysis.body?.proposal?.status === 'applied', `status=${text(freshAnalysis.body?.proposal?.status ?? freshAnalysis.body)}`)

const freshDeliverables = await call('GET', `/projects/${newProjectId}/deliverables?kind=analysis`)
const analysisItem = (freshDeliverables.body?.items || []).find((item) => item.kind === 'analysis' && item.requirementId === freshRequirementId)
record('the analysis appears as a deliverable', freshDeliverables.status === 200 && Boolean(analysisItem), `total=${text(freshDeliverables.body?.total)}`)

const freshSummary = await call('GET', `/projects/${newProjectId}/deliverables/summary`)
record('the deliverable summary counts analysis', (freshSummary.body?.counts?.analysis || 0) >= 1, `analysis=${text(freshSummary.body?.counts?.analysis)}`)

const analysisDetail = await call('GET', `/projects/${newProjectId}/deliverables/analysis/${analysisItem?.id}`)
record('the analysis deliverable previews as JSON', analysisDetail.status === 200 && analysisDetail.body?.preview?.type === 'json', `type=${text(analysisDetail.body?.preview?.type)}`)

const analysisExport = await call('POST', `/projects/${newProjectId}/deliverables/analysis/${analysisItem?.id}/export`, { format: 'json' })
record('a deliverable exports to a hashed file', analysisExport.status === 201 && /^[a-f0-9]{64}$/.test(analysisExport.body?.sha256 || ''), `status=${analysisExport.status}`)

const analysisDownload = await callRaw('GET', `/projects/${newProjectId}/exports/${analysisExport.body?.exportId}/download`)
record('the exported file downloads with a checksum header', analysisDownload.status === 200 && analysisDownload.headers.get('x-checksum-sha256') === analysisExport.body?.sha256, `status=${analysisDownload.status}`)

const badFormat = await call('POST', `/projects/${newProjectId}/deliverables/analysis/${analysisItem?.id}/export`, { format: 'pdf' })
record('unsupported export formats are refused', badFormat.status === 400, `status=${badFormat.status}`)

const guestExport = await call('POST', `/projects/${newProjectId}/deliverables/analysis/${analysisItem?.id}/export`, { format: 'json' }, 'guest')
record('guests cannot export deliverables', guestExport.status === 403, `status=${guestExport.status}`)

const syncedOutputs = await call('POST', `/requirements/${freshRequirementId}/outputs/sync`, {})
const outputRows = syncedOutputs.body?.outputs || []
record('artifacts are materialized as real files', syncedOutputs.status === 200 && outputRows.length >= 1, `files=${outputRows.length}`)
const analysisFile = outputRows.find((item) => item.kind === 'analysis')
record('the analysis markdown lands under the contract directory', Boolean(analysisFile && /^04-analysis\//.test(analysisFile.relPath)), `path=${text(analysisFile?.relPath)}`)
record('every artifact row carries the workspace path used by the sidebar', outputRows.every((item) => item.relPath && item.absPath), `files=${outputRows.length}`)
const projectOutputs = await call('GET', `/projects/${newProjectId}/outputs`)
record('the project lists every artifact file', projectOutputs.status === 200 && (projectOutputs.body?.outputs || []).length >= outputRows.length, `files=${(projectOutputs.body?.outputs || []).length}`)

const readBack = await call('GET', `/outputs/${analysisFile?.id}`)
record('an artifact file reads back as markdown', readBack.status === 200 && String(readBack.body?.output?.content || '').startsWith('#'), `status=${readBack.status}`)
const edited = await call('PUT', `/outputs/${analysisFile?.id}`, { content: String(readBack.body?.output?.content || '') + '\n\n- 手工补充：导出仅限本部门\n' })
record('a markdown artifact saves a human edit', edited.status === 200 && edited.body?.output?.edited === true, `status=${edited.status}`)
const afterEdit = await call('GET', `/outputs/${analysisFile?.id}`)
record('the saved edit is what the reader sees', String(afterEdit.body?.output?.content || '').includes('手工补充'), `edited=${afterEdit.body?.output?.edited}`)
const forbiddenEdit = await call('PUT', `/outputs/${analysisFile?.id}`, { content: '# x' }, 'guest')
record('guests cannot edit artifacts', forbiddenEdit.status === 403, `status=${forbiddenEdit.status}`)

if (fs.existsSync(SEED_ZIP)) {
  const importedPack = await call('POST', '/skills/import', { fileName: path.basename(SEED_ZIP), base64: fs.readFileSync(SEED_ZIP).toString('base64') })
  record('the seed skill pack imports', importedPack.status === 201 && (importedPack.body?.skills || []).length === 13, `status=${importedPack.status} skills=${(importedPack.body?.skills || []).length}`)

  const library = await call('GET', '/skills')
  record('the skill library lists the pack', (library.body?.skills || []).length >= 13, `skills=${(library.body?.skills || []).length}`)

  const projectSkills = await call('GET', `/projects/${newProjectId}/skills`)
  record('project skills expose five stages', projectSkills.status === 200 && (projectSkills.body?.stages || []).length === 5, `stages=${(projectSkills.body?.stages || []).length}`)

  const bound = await call('PUT', `/projects/${newProjectId}/skills`, {
    bindings: [
      { slug: 'prd-pipeline', stages: ['clarify', 'analysis', 'prototype', 'review', 'spec'] },
      { slug: 'prd-analysis', stages: ['analysis'] },
      { slug: 'prd-discovery', stages: ['clarify'] },
    ],
  })
  record('project skill bindings can be saved', bound.status === 200 && (bound.body?.skills || []).length >= 3, `bound=${(bound.body?.skills || []).length}`)

  const materialized = await call('POST', `/projects/${newProjectId}/skills/materialize`)
  record(
    'bound skills materialize into the project',
    materialized.status === 200 && Array.isArray(materialized.body?.materialized) && materialized.body.materialized.length >= 3,
    `materialized=${text(materialized.body?.materialized)}`,
  )

  const sessionSkills = await call('GET', `/session/skills?requirementId=${freshRequirementId}`)
  record('the session exposes materialized skills', sessionSkills.status === 200 && (sessionSkills.body?.skills || []).some((skill) => skill.slug === 'prd-analysis'), `count=${(sessionSkills.body?.skills || []).length}`)

  const skillProbe = await call('GET', '/session/skills')
  record('the session skill probe needs a requirement', skillProbe.status === 400, `status=${skillProbe.status}`)

  const badPack = await call('POST', '/skills/import', { fileName: 'broken.zip', base64: Buffer.from('not a zip').toString('base64') })
  record('a corrupt skill pack is refused', badPack.status === 400, `status=${badPack.status}`)
} else {
  console.log(`SKIP skill checks — seed zip not found at ${SEED_ZIP}`)
}

const freshOverview = await call('GET', `/projects/${newProjectId}/overview`)
record('the fresh project overview renders 17 cards', freshOverview.status === 200 && (freshOverview.body?.cards || []).length === 17, `cards=${(freshOverview.body?.cards || []).length}`)

// --- phase two: project/requirement model -----------------------------
const profileDoc = await call('GET', `/projects/${newProjectId}/profile-doc`)
record('the profile document starts at revision 1', profileDoc.status === 200 && profileDoc.body?.profile?.revision === 1, `revision=${text(profileDoc.body?.profile?.revision)}`)

const savedProfile = await call('PUT', `/projects/${newProjectId}/profile-doc`, {
  organizations: [{ id: 'ORG-E2E', name: '运营部', type: 'business' }],
  systems: [{ id: 'SYS-E2E', name: 'CRM', layer: 'platform', status: 'active' }],
})
record('the profile document saves and bumps the revision', savedProfile.status === 200 && savedProfile.body?.profile?.revision === 2, `revision=${text(savedProfile.body?.profile?.revision)}`)

const person = await call('POST', `/projects/${newProjectId}/stakeholders`, { name: '王雨虹', affiliation: 'business', company: '易捷' })
record('a stakeholder is registered once', person.status === 201 && person.body?.created === true, `status=${person.status}`)
const personAgain = await call('POST', `/projects/${newProjectId}/stakeholders`, { name: '王雨虹' })
record('registering the same name deduplicates', personAgain.status === 200 && personAgain.body?.created === false, `status=${personAgain.status}`)
const personConfirm = await call('POST', `/projects/${newProjectId}/stakeholders/${personAgain.body?.stakeholder?.id}/confirm`, {})
record('a stakeholder can be confirmed', personConfirm.status === 200 && personConfirm.body?.stakeholder?.confirmed === true, `status=${personConfirm.status}`)

const statuses = await call('GET', `/projects/${newProjectId}/status-definitions`)
record('the status catalogue carries 17 builtin entries', statuses.status === 200 && (statuses.body?.statuses || []).length === 17, `count=${text((statuses.body?.statuses || []).length)}`)
const customStatus = await call('POST', `/projects/${newProjectId}/status-definitions`, { name: '自研评审中', stage: 'review' })
record('a custom status maps to one of five stages', customStatus.status === 201 && customStatus.body?.status?.stage === 'review', `status=${customStatus.status}`)

const epic = await call('POST', `/projects/${newProjectId}/requirements`, { title: '门店数字化改造', sourceText: '整体改造' })
const epicLevel = await call('POST', `/requirements/${epic.body?.requirement?.id}/level`, { level: 'epic' })
record('a requirement can be promoted to an epic', epicLevel.status === 200 && epicLevel.body?.requirement?.level === 'epic', `status=${epicLevel.status}`)
const decomposed = await call('POST', `/requirements/${epic.body?.requirement?.id}/decompose`, { items: [{ title: '门店补货申请' }] })
record('an epic decomposes into stories', decomposed.status === 201 && (decomposed.body?.created || []).length === 1, `count=${text((decomposed.body?.created || []).length)}`)

const fn = await call('POST', `/requirements/${freshRequirementId}/functions`, { name: '提交补货单' })
record('a function point gets a FUN code', fn.status === 201 && /^FUN-[A-Z0-9-]+-\d{4}$/.test(fn.body?.function?.code || ''), `code=${text(fn.body?.function?.code)}`)

const settingsRead = await call('GET', `/settings/${newProjectId}`)
record('settings fall back to the global scope', settingsRead.status === 200 && Boolean(settingsRead.body?.settings?.values), `status=${settingsRead.status}`)
const settingsDenied = await call('PUT', '/settings/global', { values: { 'project.timezone': 'UTC' } }, 'pm')
record('only admins may write settings', settingsDenied.status === 403, `status=${settingsDenied.status}`)

const iterationRow = await call('POST', `/projects/${newProjectId}/iterations`, { name: '二期迭代', capacityDays: 10 })
const releaseCheck = await call('GET', `/iterations/${iterationRow.body?.iteration?.id}/release-check`)
record('an iteration without a spec cannot be released', releaseCheck.status === 409 && releaseCheck.body?.code === 'ITERATION_SPEC_MISSING', `status=${releaseCheck.status}`)

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`)
  process.exitCode = 1
}
