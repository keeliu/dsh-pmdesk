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
const SEED_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed')
const SEED_ZIP = (() => {
  const version = (name) => (String(name).match(/v(\d+(?:\.\d+)*)\.zip$/) || [])[1] || null
  const candidates = fs.existsSync(SEED_DIR)
    ? fs.readdirSync(SEED_DIR).filter((name) => /^qoder-prd-skill-pack-v\d+(?:\.\d+)*\.zip$/.test(name) && version(name))
    : []
  candidates.sort((a, b) => {
    const left = version(a).split('.').map(Number)
    const right = version(b).split('.').map(Number)
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const diff = (left[i] || 0) - (right[i] || 0)
      if (diff) return diff
    }
    return 0
  })
  return candidates.length ? path.join(SEED_DIR, candidates[candidates.length - 1]) : path.join(SEED_DIR, 'qoder-prd-skill-pack-v1.5.0.zip')
})()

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

// --- stage skill gate ------------------------------------------------------
// Artifact stages may only run inside the requirement session via the agent;
// the page path must be refused with a coded 409 instead of writing rows.
const gatedAnalysis = await call('POST', `/requirements/${requirementId}/actions`, {
  action: 'generate_analysis',
  payload: { analysis: { description: '批量导入客户资料', functions: [{ name: '导入客户资料' }] } },
})
record(
  'stage analysis is refused on the page path (skill required)',
  gatedAnalysis.status === 409 && gatedAnalysis.body?.code === 'SKILL_REQUIRED',
  `status=${gatedAnalysis.status} code=${text(gatedAnalysis.body?.code)}`,
)

for (const [action, payload] of [
  ['generate_flowchart', { steps: [{ name: '开始' }] }],
  ['generate_prototype', { pages: [{ name: '列表页', functions: ['导入客户资料'] }] }],
  ['generate_spec', {}],
]) {
  const denied = await call('POST', `/requirements/${requirementId}/actions`, { action, payload })
  record(
    `page cannot run ${action} without the session skill`,
    denied.status === 409 && denied.body?.code === 'SKILL_REQUIRED',
    `status=${denied.status} code=${text(denied.body?.code)}`,
  )
}

const grouped = await call('GET', `/requirements/${requirementId}`)
record('the project workspace is exposed to the preview layer', Boolean(grouped.body?.project?.workspacePath), text(grouped.body?.project?.workspacePath))
record(
  'the refused stages left no version, prototype or spec behind',
  (grouped.body?.versions || []).length === 0 &&
    (grouped.body?.prototypes || []).length === 0 &&
    (grouped.body?.specs || []).length === 0,
  `versions=${(grouped.body?.versions || []).length} prototypes=${(grouped.body?.prototypes || []).length} specs=${(grouped.body?.specs || []).length}`,
)

// --- artifact previews (best effort, needs a session-built requirement) ----
const candidates = await call('GET', `/projects/${projectId}/requirements?limit=200`)
let donor = null
for (const item of candidates.body?.requirements || []) {
  const detail = await call('GET', `/requirements/${item.id}`)
  if ((detail.body?.specs || []).length) { donor = detail.body; break }
}

if (!donor) {
  console.log('SKIP artifact preview/thumbnail checks — no requirement has a spec yet; run the workbench session once, then re-run')
} else {
  const donorId = donor.requirement.id
  const flow = (donor.flowcharts || [])[0]
  const proto = (donor.prototypes || [])[0]
  const spec = (donor.specs || [])[0]

  if (flow) {
    record('a flowchart exposes a thumbnail url', /\/requirements\/.+\/thumbnail\?kind=flowchart/.test(flow.thumbnailUrl || ''), text(flow.thumbnailUrl))
    const thumb = await callRaw('GET', String(flow.thumbnailUrl || '').replace(/^\/pmdesk\/api/, ''))
    record('the flowchart thumbnail renders a png', thumb.status === 200 && thumb.headers.get('content-type') === 'image/png', `status=${thumb.status} type=${thumb.headers.get('content-type')}`)
  }
  if (proto) {
    const pages = proto.pages || []
    record('prototype pages expose thumbnail urls', pages.length > 0 && pages.every((page) => /kind=prototype/.test(page.thumbnailUrl || '')), `pages=${pages.length}`)
    if (pages.length) {
      const thumb = await callRaw('GET', String(pages[0].thumbnailUrl || '').replace(/^\/pmdesk\/api/, ''))
      record('the prototype thumbnail renders a png', thumb.status === 200 && thumb.headers.get('content-type') === 'image/png', `status=${thumb.status} type=${thumb.headers.get('content-type')}`)
    }
  }

  const previewSpec = await call('POST', `/requirements/${donorId}/preview`, { kind: 'spec', id: spec.id })
  record(
    'the spec preview file lands in the project workspace for the browser tab',
    previewSpec.status === 200 && Boolean(previewSpec.body?.preview?.absPath) && fs.existsSync(previewSpec.body.preview.absPath),
    text(previewSpec.body?.preview?.relPath ?? previewSpec.body?.error),
  )

  const embed = await callRaw('GET', `/specs/${spec.id}/html?embed=1`)
  record(
    'the spec html allows same-origin framing only when embed=1',
    embed.status === 200 && /frame-ancestors 'self'/.test(embed.headers.get('content-security-policy') || ''),
    text(embed.headers.get('content-security-policy')),
  )
  const plain = await callRaw('GET', `/specs/${spec.id}/html`)
  record(
    'the plain spec html stays unframeable',
    plain.status === 200 && /frame-ancestors 'none'/.test(plain.headers.get('content-security-policy') || ''),
    text(plain.headers.get('content-security-policy')),
  )

  const unified = await callRaw('GET', `/previews/artifact/spec/${spec.id}`)
  record(
    'the unified preview route serves the spec html',
    unified.status === 200 && /text\/html/.test(unified.headers.get('content-type') || ''),
    `status=${unified.status} type=${text(unified.headers.get('content-type'))}`,
  )

  const annotatedPreview = await callRaw('GET', `/previews/artifact/spec/${spec.id}?annotated=1`)
  record(
    'the annotated preview injects the annotation layer with the script CSP',
    annotatedPreview.status === 200 && /__ANNOT_RUNTIME__/.test(await annotatedPreview.text()) &&
      /script-src 'unsafe-inline'/.test(annotatedPreview.headers.get('content-security-policy') || ''),
    `status=${annotatedPreview.status} csp=${text(annotatedPreview.headers.get('content-security-policy'))}`,
  )

  const outputsList = await call('GET', `/requirements/${donorId}/outputs`)
  const specOutput = (outputsList.body?.outputs || []).find((item) => item.kind === 'spec')
  const annotatedCopy = specOutput ? specOutput.absPath.replace(/\.html?$/i, '.annotated.html') : ''
  record(
    'the spec artifact lands with a review-ready .annotated.html copy carrying the runtime',
    Boolean(specOutput) && fs.existsSync(annotatedCopy) && /__ANNOT_RUNTIME__/.test(fs.readFileSync(annotatedCopy, 'utf8')),
    `relPath=${text(specOutput?.relPath)}`,
  )

  // --- generate -> quality -> publish -------------------------------------
  const qualityRun = await call('POST', `/requirements/${donorId}/actions`, {
    action: 'run_spec_quality',
    payload: { specId: spec.id },
    summary: 'e2e 说明书质检',
  })
  const quality = qualityRun.body?.result?.quality || null
  record(
    'run_spec_quality writes a report with a conclusion',
    qualityRun.status === 200 && Boolean(qualityRun.body?.result?.reportId) && ['pass', 'blocked'].includes(quality?.conclusion),
    `status=${qualityRun.status} conclusion=${text(quality?.conclusion)}`,
  )

  const publishRun = await call('POST', `/requirements/${donorId}/actions`, {
    action: 'publish_spec',
    payload: { specId: spec.id },
    summary: 'e2e 发布说明书',
  })
  if (spec.status === 'published') {
    record(
      'an already published spec reports without republishing',
      publishRun.status === 200 && publishRun.body?.result?.alreadyPublished === true,
      `status=${publishRun.status}`,
    )
  } else if (quality && quality.conclusion === 'pass') {
    record('a spec with a passing report publishes', publishRun.status === 200, `status=${publishRun.status} ${text(publishRun.body?.error ?? '')}`)
    const html = (await callRaw('GET', `/specs/${spec.id}/html`)).body.toString('utf8')
    record(
      'the published spec follows the seven-chapter contract',
      ['overview', 'flow', 'requirements', 'functions', 'integration', 'appendix-a', 'appendix-b']
        .every((id) => html.includes(`id="${id}"`)),
      'appendix-b present',
    )
    record(
      'appendix A carries inline thumbnails or placeholders',
      /data:image\/(?:png|jpeg|webp);base64,|thumb-missing/.test(html),
      'thumbnail or placeholder',
    )
  } else {
    record(
      'a blocked spec refuses publishing with findings',
      publishRun.status === 409 && publishRun.body?.code === 'SPEC_QUALITY_BLOCKED',
      `status=${publishRun.status} code=${text(publishRun.body?.code)}`,
    )
  }

  const refreshedDetail = await call('GET', `/requirements/${donorId}`)
  const refreshedSpec = (refreshedDetail.body?.specs || []).find((item) => item.id === spec.id)
  record(
    'the requirement detail exposes the latest quality summary',
    Boolean(refreshedSpec?.quality?.conclusion),
    text(refreshedSpec?.quality),
  )
  const unifiedMissing = await call('GET', '/previews/artifact/spec/SPEC-DOES-NOT-EXIST')
  record(
    'a missing artifact preview answers 404 instead of a blank page',
    unifiedMissing.status === 404 && unifiedMissing.body?.code === 'PREVIEW_NOT_FOUND',
    `status=${unifiedMissing.status} code=${text(unifiedMissing.body?.code)}`,
  )
  const unsupportedKind = await call('GET', '/previews/artifact/nonsense/XYZ')
  record(
    'an unsupported preview kind is rejected with a code',
    unsupportedKind.status === 400 && unsupportedKind.body?.code === 'PREVIEW_UNSUPPORTED',
    `status=${unsupportedKind.status} code=${text(unsupportedKind.body?.code)}`,
  )
}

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
record(
  'iteration detail reports the spec quality summary',
  emptyIteration.status === 200 && Boolean(emptyIteration.body?.quality) && emptyIteration.body.quality.ready === false,
  text(emptyIteration.body?.quality),
)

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
record(
  'the new requirement also refuses page-side analysis (skill required)',
  freshAnalysis.status === 409 && freshAnalysis.body?.code === 'SKILL_REQUIRED',
  `status=${freshAnalysis.status} code=${text(freshAnalysis.body?.code)}`,
)

const freshDeliverables = await call('GET', `/projects/${newProjectId}/deliverables?kind=analysis`)
const analysisItem = (freshDeliverables.body?.items || []).find((item) => item.kind === 'analysis' && item.requirementId === freshRequirementId)

if (!analysisItem) {
  console.log('SKIP deliverable/analysis + output-file checks — the fresh project has no session-built analysis (run the workbench session once, then re-run)')
} else {
  record('the analysis appears as a deliverable', freshDeliverables.status === 200 && Boolean(analysisItem), `total=${text(freshDeliverables.body?.total)}`)

  const freshSummary = await call('GET', `/projects/${newProjectId}/deliverables/summary`)
  record('the deliverable summary counts analysis', (freshSummary.body?.counts?.analysis || 0) >= 1, `analysis=${text(freshSummary.body?.counts?.analysis)}`)

  const analysisDetail = await call('GET', `/projects/${newProjectId}/deliverables/analysis/${analysisItem?.id}`)
  record('the analysis deliverable previews as JSON', analysisDetail.status === 200 && analysisDetail.body?.preview?.type === 'json', `type=${text(analysisDetail.body?.preview?.type)}`)

  const analysisHtml = await callRaw('GET', `/projects/${newProjectId}/deliverables/analysis/${analysisItem?.id}/html`)
  record(
    'the analysis deliverable opens as a rendered HTML page in the browser',
    analysisHtml.status === 200 &&
      /text\/html/.test(analysisHtml.headers.get('content-type') || '') &&
      /需求描述/.test(analysisHtml.body.toString('utf8')),
    `status=${analysisHtml.status} type=${analysisHtml.headers.get('content-type')}`,
  )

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
  record('every artifact row carries the workspace path used by preview files', outputRows.every((item) => item.relPath && item.absPath), `files=${outputRows.length}`)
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
}

if (fs.existsSync(SEED_ZIP)) {
  const importedPack = await call('POST', '/skills/import', { fileName: path.basename(SEED_ZIP), base64: fs.readFileSync(SEED_ZIP).toString('base64') })
  record('the seed skill pack imports', importedPack.status === 201 && (importedPack.body?.skills || []).length === 14, `status=${importedPack.status} skills=${(importedPack.body?.skills || []).length}`)

  const library = await call('GET', '/skills')
  record('the skill library lists the pack', (library.body?.skills || []).length >= 14, `skills=${(library.body?.skills || []).length}`)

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

// --- agent workbench convergence: analysis-stage planning, four formats, field edits ---
const analysisCandidates = await call('GET', `/projects/${newProjectId}/iterations/${freshIterationId}/candidates`)
record(
  'a requirement in analysis is a scheduling candidate',
  analysisCandidates.status === 200 && (analysisCandidates.body?.candidates || []).some((item) => item.id === freshRequirementId),
  `candidates=${(analysisCandidates.body?.candidates || []).length}`,
)
const analysisAssign = await call('POST', `/projects/${newProjectId}/iterations/${freshIterationId}/assign`, { requirementId: freshRequirementId })
record('a requirement in analysis can be scheduled', analysisAssign.status === 200, `status=${analysisAssign.status} ${text(analysisAssign.body?.error ?? '')}`)

const formatSpec = await call('POST', `/iterations/${freshIterationId}/specs`)
const formatSpecId = formatSpec.body?.spec?.id
const formats = formatSpec.body?.spec?.formats || {}
record(
  'an iteration spec freezes markdown, word and html',
  formatSpec.status === 201 && Boolean(formatSpecId) && formats.md?.ok === true && formats.docx?.ok === true && formats.html?.ok === true,
  `formats=${text(Object.keys(formats))}`,
)
const formatOutputs = await call('GET', `/projects/${newProjectId}/outputs`)
const specOutputs = (formatOutputs.body?.outputs || []).filter((item) => item.kind === 'iteration-spec' && item.refId && String(item.refId).includes(formatSpecId))
record('each frozen format is registered as an output file', specOutputs.length >= 3, `rows=${specOutputs.length}`)
const formatExport = await callRaw('GET', `/iterations/${freshIterationId}/specs/${formatSpecId}/export?format=md`)
record('the frozen markdown exports raw', formatExport.status === 200 && formatExport.body.length > 0, `status=${formatExport.status}`)

const beforePatch = await call('GET', `/requirements/${freshRequirementId}`)
const patchedTitle = await call('PATCH', `/requirements/${freshRequirementId}`, {
  title: 'E2E 需求（字段级编辑）',
  baseUpdatedAt: beforePatch.body?.requirement?.updatedAt,
})
record('a requirement title edits with a freshness token', patchedTitle.status === 200 && patchedTitle.body?.requirement?.title === 'E2E 需求（字段级编辑）', `status=${patchedTitle.status}`)
const stalePatch = await call('PATCH', `/requirements/${freshRequirementId}`, {
  title: '过期写入',
  baseUpdatedAt: '2000-01-01T00:00:00.000Z',
})
record('a stale title edit is refused', stalePatch.status === 409 && stalePatch.body?.code === 'REQUIREMENT_CONFLICT', `status=${stalePatch.status} code=${text(stalePatch.body?.code)}`)

const docDossier = await call('GET', `/requirements/${freshRequirementId}/dossier`)
record(
  'the dossier reports document resolution',
  docDossier.status === 200 && Array.isArray(docDossier.body?.docSources?.docs) && docDossier.body.docSources.docs.length >= 2,
  `docs=${(docDossier.body?.docSources?.docs || []).length} gaps=${(docDossier.body?.docSources?.gaps || []).length}`,
)
record(
  'the dossier hands the detail page transition and gap summaries',
  docDossier.status === 200 && Array.isArray(docDossier.body?.transitions) && Array.isArray(docDossier.body?.gapLabels),
  `transitions=${(docDossier.body?.transitions || []).length} gapLabels=${(docDossier.body?.gapLabels || []).length}`,
)
record(
  'the dossier carries the scheduled iteration and its latest spec',
  docDossier.status === 200 && docDossier.body?.iteration?.id === freshIterationId && Boolean(docDossier.body?.iteration?.spec?.id),
  `iteration=${text(docDossier.body?.iteration?.id)} spec=${text(docDossier.body?.iteration?.spec?.id)}`,
)

// --- knowledge base: materials, baseline draft gate, iteration board ---
const knowledgeSnap = await call('GET', `/projects/${newProjectId}/knowledge`)
record(
  'the knowledge base lists uploads, shipped requirements and pending baselines',
  knowledgeSnap.status === 200 && Array.isArray(knowledgeSnap.body?.uploads) && Array.isArray(knowledgeSnap.body?.shipped) &&
    knowledgeSnap.body?.stats && typeof knowledgeSnap.body.stats.uploads === 'number',
  `uploads=${knowledgeSnap.body?.stats?.uploads} shipped=${knowledgeSnap.body?.stats?.shipped}`,
)

const boardDetail = await call('GET', `/projects/${newProjectId}/iterations/${freshIterationId}`)
record(
  'the iteration board exposes metrics, coverage, distribution and milestones',
  boardDetail.status === 200 && Boolean(boardDetail.body?.metrics) && Boolean(boardDetail.body?.coverage) &&
    Array.isArray(boardDetail.body?.statusDistribution) && Array.isArray(boardDetail.body?.milestones) &&
    Array.isArray(boardDetail.body?.blockerItems),
  `total=${boardDetail.body?.metrics?.total} distribution=${(boardDetail.body?.statusDistribution || []).length}`,
)

const batchMilestone = await call('POST', `/projects/${newProjectId}/iterations/${freshIterationId}/milestones`, {
  requirementIds: [freshRequirementId],
  field: 'reviewedAt',
  date: '2026-11-10',
})
record(
  'batch milestone writes one date for the selected requirement',
  batchMilestone.status === 200 && batchMilestone.body?.succeeded === 1 && batchMilestone.body?.failed === 0,
  `status=${batchMilestone.status} succeeded=${batchMilestone.body?.succeeded} failed=${batchMilestone.body?.failed}`,
)

// --- DSH 原生记忆：事实提案/确认、问答引用与隔离、上线回写、指标 -----------
const memoryMeta = await call('GET', `/projects/${newProjectId}/memory/fact-meta`)
record(
  'fact meta exposes scopes, fact types and kinds',
  memoryMeta.status === 200 && Array.isArray(memoryMeta.body?.scopes) && Array.isArray(memoryMeta.body?.factTypes) && Array.isArray(memoryMeta.body?.kinds),
  `scopes=${(memoryMeta.body?.scopes || []).length} types=${(memoryMeta.body?.factTypes || []).length} kinds=${(memoryMeta.body?.kinds || []).length}`,
)

const memorySnapshot = await call('GET', `/projects/${newProjectId}/memory`)
record(
  'the project memory snapshot exposes docs, fact partitions and stale kinds',
  memorySnapshot.status === 200 && Array.isArray(memorySnapshot.body?.memory) && Boolean(memorySnapshot.body?.snapshot) && Array.isArray(memorySnapshot.body?.stale),
  `docs=${(memorySnapshot.body?.memory || []).length} stale=${(memorySnapshot.body?.stale || []).length}`,
)

const factStatement = `电子归档以客户编号为归档主键（e2e 归档口径 ${suffix}）`
const factPayload = {
  scope: 'project',
  kind: 'glossary',
  factType: 'term',
  subject: '电子归档',
  predicate: '归档主键',
  object: '客户编号',
  statement: factStatement,
  source: { type: 'document', relPath: `需求/${freshCode || freshRequirementId}` },
}
const factProposal = await call('POST', `/projects/${newProjectId}/memory/facts`, { facts: [factPayload] })
const factId = factProposal.body?.items?.[0]?.id
record(
  'a candidate fact is proposed with a document source',
  factProposal.status === 201 && factProposal.body?.inserted === 1 && Boolean(factId),
  `id=${text(factId ?? factProposal.body)}`,
)

const factDuplicate = await call('POST', `/projects/${newProjectId}/memory/facts`, { facts: [factPayload] })
record(
  're-proposing the same statement reports a duplicate',
  factDuplicate.status === 201 && factDuplicate.body?.inserted === 0 && factDuplicate.body?.duplicates === 1,
  `inserted=${factDuplicate.body?.inserted} duplicates=${factDuplicate.body?.duplicates}`,
)

const factConflict = await call('POST', `/projects/${newProjectId}/memory/facts`, {
  facts: [{ ...factPayload, object: '合同编号', statement: `电子归档以合同编号为归档主键（e2e 归档口径 ${suffix}）` }],
})
record(
  'a rival statement for the same subject forms a conflict group',
  factConflict.status === 201 && (factConflict.body?.conflicts || []).length >= 1,
  `conflicts=${(factConflict.body?.conflicts || []).length}`,
)

const factDecide = await call('POST', `/projects/${newProjectId}/memory/facts/decide`, { ids: [factId], decision: 'adopt' })
record(
  'a candidate fact is adopted into confirmed memory',
  factDecide.status === 200 && (factDecide.body?.results || []).some((item) => item.id === factId && item.status === 'confirmed'),
  text(factDecide.body?.results ?? factDecide.body),
)

const guestDecide = await call('POST', `/projects/${newProjectId}/memory/facts/decide`, { ids: [factId], decision: 'reject' }, 'guest')
record('guests cannot decide memory facts', guestDecide.status === 403 && guestDecide.body?.code === 'FORBIDDEN', `status=${guestDecide.status}`)

const confirmedFacts = await call('GET', `/projects/${newProjectId}/memory/facts?status=confirmed`)
record(
  'confirmed facts are listed',
  confirmedFacts.status === 200 && (confirmedFacts.body?.items || []).some((item) => item.id === factId),
  `count=${(confirmedFacts.body?.items || []).length}`,
)

const askQuestion = `电子归档主键怎么定 ${suffix}`
const ask = await call('POST', `/projects/${newProjectId}/knowledge/ask`, { question: askQuestion })
const askCitations = ask.body?.citations || []
record(
  'knowledge ask mixes memory docs and the confirmed fact in citations',
  ask.status === 200 && askCitations.some((item) => item.type === 'memory-doc') && askCitations.some((item) => item.type === 'memory-fact' && item.factId === factId),
  `citations=${askCitations.length}`,
)
record(
  'the ask answer is grounded in project memory',
  ask.status === 200 && /根据项目记忆/.test(String(ask.body?.answer || '')),
  String(ask.body?.answer || '').slice(0, 40),
)

const foreignAsk = await call('POST', `/projects/${projectId}/knowledge/ask`, { question: askQuestion })
record(
  "another project cannot cite this project's facts",
  foreignAsk.status === 200 && !(foreignAsk.body?.citations || []).some((item) => item.factId === factId),
  `citations=${(foreignAsk.body?.citations || []).length}`,
)

const kbSources = await call('GET', `/projects/${newProjectId}/knowledge/sources`)
record(
  'memory facts and docs never surface as knowledge sources',
  kbSources.status === 200 && !(kbSources.body?.sources || []).some((item) => /产品记忆|项目画像|决策记录|术语表/.test(`${item.title || ''}${item.relPath || ''}`)),
  `sources=${(kbSources.body?.sources || []).length}`,
)

const supersede = await call('POST', `/projects/${newProjectId}/memory/facts/${factId}/supersede`, { supersededBy: null })
record('a superseded fact leaves active memory', supersede.status === 200 && supersede.body?.status === 'superseded', `status=${text(supersede.body?.status)}`)

const askAfter = await call('POST', `/projects/${newProjectId}/knowledge/ask`, { question: askQuestion })
record(
  'a superseded fact no longer answers questions',
  askAfter.status === 200 && !(askAfter.body?.citations || []).some((item) => item.factId === factId),
  `citations=${(askAfter.body?.citations || []).length}`,
)

const crmApp = await call('POST', `/projects/${newProjectId}/applications`, { name: 'CRM', type: 'pc-web' })
const appId = crmApp.body?.application?.id
record('an application is registered as a writeback target', crmApp.status === 201 && Boolean(appId), `id=${text(appId ?? crmApp.body)}`)

const fnWithApp = await call('POST', `/requirements/${freshRequirementId}/functions`, { name: `客户同步 ${suffix}`, appId })
record(
  'a function point links to the application',
  fnWithApp.status === 201 && fnWithApp.body?.function?.appId === appId,
  `code=${text(fnWithApp.body?.function?.code)}`,
)

const writeback = await call('POST', `/projects/${newProjectId}/memory/writebacks`, { requirementId: freshRequirementId, reason: 'e2e 上线回写' })
const writebackId = writeback.body?.writeback?.id
record(
  'a launch writeback carries iteration, version and change reason',
  writeback.status === 200 && Boolean(writebackId) && writeback.body?.writeback?.iterationId === freshIterationId &&
    (writeback.body?.writeback?.facts || []).length >= 1 && (writeback.body?.writeback?.features || []).length >= 1,
  `iteration=${text(writeback.body?.writeback?.iterationId)} facts=${(writeback.body?.writeback?.facts || []).length} features=${(writeback.body?.writeback?.features || []).length}`,
)

const writebackAgain = await call('POST', `/projects/${newProjectId}/memory/writebacks`, { requirementId: freshRequirementId, reason: '' })
record(
  'an open writeback is reused instead of duplicated',
  writebackAgain.status === 200 && writebackAgain.body?.existing === true,
  `existing=${text(writebackAgain.body?.existing)}`,
)

const wbByIteration = await call('GET', `/projects/${newProjectId}/memory/writebacks?iterationId=${freshIterationId}`)
record(
  'writebacks filter by iteration',
  wbByIteration.status === 200 && (wbByIteration.body?.writebacks || []).some((item) => item.id === writebackId),
  `count=${(wbByIteration.body?.writebacks || []).length}`,
)

const wbGuest = await call('POST', `/projects/${newProjectId}/memory/writebacks`, { requirementId: freshRequirementId }, 'guest')
record('guests cannot generate writebacks', wbGuest.status === 403, `status=${wbGuest.status}`)

const wbDecide = await call('POST', `/projects/${newProjectId}/memory/writebacks/${writebackId}/decide`, { decision: 'confirm' })
record(
  'confirming a writeback adopts its facts as implemented',
  wbDecide.status === 200 && wbDecide.body?.writeback?.status === 'confirmed' &&
    (wbDecide.body?.results || []).every((item) => item.status === 'confirmed'),
  `results=${(wbDecide.body?.results || []).length}`,
)

const reqEvents = await call('GET', `/requirements/${freshRequirementId}/events`)
record(
  'the writeback proposal lands on the requirement timeline with iteration info',
  (reqEvents.body?.events || []).some((item) => item.type === 'memory-writeback-proposed' && item.payload?.iterationId === freshIterationId),
  `events=${(reqEvents.body?.events || []).length}`,
)

const metrics = await call('GET', `/projects/${newProjectId}/memory/metrics`)
record(
  'memory metrics aggregate context, harvest, tools and citations',
  metrics.status === 200 && Boolean(metrics.body?.context) && Boolean(metrics.body?.harvest) && Array.isArray(metrics.body?.tools) && Boolean(metrics.body?.citations),
  text(metrics.body),
)
record(
  'metrics count kb citations by type',
  (metrics.body?.citations?.byType || {})['memory-fact'] >= 1 && (metrics.body?.citations?.byType || {})['memory-doc'] >= 1,
  text(metrics.body?.citations?.byType),
)
record(
  'metrics report zeros for agent-side injections without a session',
  metrics.body?.context?.injected === 0 && metrics.body?.harvest?.turnsProcessed === 0 && metrics.body?.citations?.invalid === 0,
  `injected=${metrics.body?.context?.injected} invalid=${metrics.body?.citations?.invalid}`,
)

const rangedMetrics = await call('GET', `/projects/${newProjectId}/memory/metrics?from=2000-01-01&to=2000-01-02`)
record(
  'a metric range before any event reports zero',
  rangedMetrics.status === 200 && Object.keys(rangedMetrics.body?.citations?.byType || {}).length === 0 && rangedMetrics.body?.context?.injected === 0,
  `byType=${text(rangedMetrics.body?.citations?.byType)}`,
)

const guestMetrics = await call('GET', `/projects/${newProjectId}/memory/metrics`, undefined, 'guest')
record('guests cannot read memory metrics', guestMetrics.status === 403 && guestMetrics.body?.code === 'FORBIDDEN', `status=${guestMetrics.status}`)

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.log(` - ${failure.name}: ${failure.detail}`)
  process.exitCode = 1
}
