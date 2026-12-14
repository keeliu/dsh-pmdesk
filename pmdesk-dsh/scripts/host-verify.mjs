const BASE = process.env.PMDESK_BASE || 'http://127.0.0.1:53561/pmdesk/api'
let pass = 0
let fail = 0

async function call(method, path, body, role = 'pm') {
  const response = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-pmdesk-role': role },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* raw */ }
  return { status: response.status, body: json, text }
}

function check(label, condition, detail) {
  if (condition) { pass += 1; console.log(`PASS ${label}`) }
  else { fail += 1; console.log(`FAIL ${label} — ${detail}`) }
}

const suffix = Date.now().toString().slice(-6)

// 1. master project + workspace binding
const master = await call('POST', '/projects', {
  name: `宿主验证-${suffix}`,
  code: `HV${suffix}`,
  kind: 'master_platform',
  systemScope: { applications: ['CRM'] },
})
check('project created with kind', master.status === 201 || master.status === 200, JSON.stringify(master.body).slice(0, 200))
const projectId = master.body?.project?.id
check('workspace path recorded', Boolean(master.body?.project?.workspacePath), JSON.stringify(master.body?.project || {}).slice(0, 200))

// 2. sub project under the master
const child = await call('POST', '/projects', {
  name: `宿主验证子项目-${suffix}`,
  code: `HVC${suffix}`,
  kind: 'subproject',
  parentProjectId: projectId,
})
check('subproject bound to master', child.status === 200 || child.status === 201, JSON.stringify(child.body).slice(0, 200))

// 3. profile doc revision
const profileRead = await call('GET', `/projects/${projectId}/profile-doc`)
check('profile doc readable', profileRead.status === 200 && Boolean(profileRead.body?.profile), String(profileRead.status))
const profileSave = await call('PUT', `/projects/${projectId}/profile-doc`, {
  basic: { name: `宿主验证-${suffix}`, description: '宿主验证项目', goals: ['验证二期接口'] },
  organizations: [{ name: '易捷公司', type: 'business', role: '提出方' }],
  stakeholders: [{ name: '王雨虹', affiliation: 'business', position: '业务员', contact: { phone: '13800000000' } }],
  systems: [{ name: 'CRM', layer: 'platform', status: 'active' }],
  scope: { system_scope: { applications: ['CRM'] }, enterprise_scope: { mode: 'unified', companies: ['易捷公司'], total: 1 } },
})
check('profile saved with revision bump', profileSave.status === 200, JSON.stringify(profileSave.body).slice(0, 200))

// 4. stakeholders: register twice -> dedupe
const s1 = await call('POST', `/projects/${projectId}/stakeholders`, { name: '王雨虹', affiliation: 'business', position: '业务员', contact: { phone: '13800000000' } })
const s2 = await call('POST', `/projects/${projectId}/stakeholders`, { name: '王雨虹', contact: { phone: '13800000000' } })
check('stakeholder dedupe', s1.body?.stakeholder?.id && s1.body.stakeholder.id === s2.body?.stakeholder?.id, `${s1.body?.stakeholder?.id} vs ${s2.body?.stakeholder?.id}`)
const confirmed = await call('POST', `/projects/${projectId}/stakeholders/${s1.body.stakeholder.id}/confirm`, {})
check('stakeholder confirm', confirmed.status === 200, String(confirmed.status))

// 5. status definitions
const defs = await call('GET', `/projects/${projectId}/status-definitions`)
check('17 builtin statuses', Array.isArray(defs.body?.statuses) && defs.body.statuses.length >= 17, String(defs.body?.statuses?.length))
const custom = await call('POST', `/projects/${projectId}/status-definitions`, { name: `并行验证-${suffix}`, stage: 'analysis', description: '验证自定义状态' })
check('custom status maps to a stage', custom.status === 200 || custom.status === 201, JSON.stringify(custom.body).slice(0, 200))
const badStage = await call('POST', `/projects/${projectId}/status-definitions`, { name: `坏状态-${suffix}`, stage: 'nope' })
check('invalid stage rejected', badStage.status === 400, String(badStage.status))

// 6. requirement + epic + decompose
const created = await call('POST', `/projects/${projectId}/requirements`, { title: '宿主验证史诗需求', sourceText: '验证二期接口' })
const requirementId = created.body?.requirement?.id
check('requirement created', Boolean(requirementId), JSON.stringify(created.body).slice(0, 200))
const epic = await call('POST', `/requirements/${requirementId}/level`, { level: 'epic' })
check('requirement promoted to epic', epic.status === 200, JSON.stringify(epic.body).slice(0, 200))
const decomposed = await call('POST', `/requirements/${requirementId}/decompose`, {
  items: [{ title: '宿主验证子需求一' }, { title: '宿主验证子需求二' }],
})
check('epic decomposed into stories', decomposed.status === 200 || decomposed.status === 201, JSON.stringify(decomposed.body).slice(0, 200))

// 7. function points
const stories = await call('GET', `/projects/${projectId}/requirements?limit=50`)
const story = (stories.body?.requirements || []).find((item) => item.level === 'story')
check('decomposed story visible in the pool', Boolean(story), JSON.stringify(stories.body?.requirements || []).slice(0, 200))
const fn = await call('POST', `/requirements/${story ? story.id : requirementId}/functions`, { name: '提交需求单', appId: 'CRM' })
check('function point numbered', Boolean(fn.body?.function?.code || fn.body?.function?.id), JSON.stringify(fn.body).slice(0, 200))
const badFn = await call('POST', `/requirements/${story ? story.id : requirementId}/functions`, { name: story ? story.title : '宿主验证史诗需求' })
check('function name equal to title rejected', badFn.status === 400, String(badFn.status))

// 8. session reuse (kernel fallback route)
const open1 = await call('POST', '/session/open', { requirementId })
const open2 = await call('POST', '/session/open', { requirementId })
check('session bound and reused', open1.body?.sessionId === open2.body?.sessionId && open2.body?.reused === true, `${open1.body?.sessionId} / ${open2.body?.reused}`)

// 9. iteration + release gate
const iteration = await call('POST', `/projects/${projectId}/iterations`, { name: `宿主验证迭代-${suffix}`, capacityDays: 8, startDate: '2026-12-01', endDate: '2026-12-15' })
const iterationId = iteration.body?.iteration?.id
check('iteration created', Boolean(iterationId), JSON.stringify(iteration.body).slice(0, 200))
const gate = await call('GET', `/iterations/${iterationId}/release-check`)
check('release blocked without spec', gate.status === 409, String(gate.status))

// 10. outputs + settings round trip
const outputs = await call('GET', `/requirements/${requirementId}/outputs`)
check('outputs readable', outputs.status === 200 && Array.isArray(outputs.body?.outputs), String(outputs.status))
const settingsWrite = await call('PUT', `/settings/${projectId}`, { values: { 'outputs.autoPreview': true } })
check('pm writes project settings', settingsWrite.status === 200, String(settingsWrite.status))
const settingsRead = await call('GET', `/settings/${projectId}`)
check('project setting read back', settingsRead.body?.settings?.values?.['outputs.autoPreview'] === true, JSON.stringify(settingsRead.body?.settings?.values || {}).slice(0, 160))
const forbidden = await call('PUT', '/settings/global', { values: { 'outputs.autoPreview': false } }, 'developer')
check('settings write forbidden for developer', forbidden.status === 403, String(forbidden.status))

// 11. approval gate: rejection writes nothing, approval applies exactly once
const gateReq = await call('POST', `/projects/${projectId}/requirements`, { title: '审批闸门验证' })
const gateId = gateReq.body?.requirement?.id
const gateProposal = await call('POST', `/requirements/${gateId}/proposals`, {
  action: 'update_clarification',
  payload: { values: { goal: '宿主审批拒绝不落库' } },
  summary: '补目标',
})
const gateProposalId = gateProposal.body?.proposal?.id
check('proposal starts pending', gateProposal.status === 201 && gateProposal.body?.proposal?.status === 'pending', JSON.stringify(gateProposal.body).slice(0, 200))
const discarded = await call('POST', `/proposals/${gateProposalId}/discard`, {})
check('a rejected proposal is discarded', discarded.status === 200 && discarded.body?.proposal?.status === 'discarded', JSON.stringify(discarded.body).slice(0, 200))
const gateRead = await call('GET', `/requirements/${gateId}`)
check('rejection writes nothing to the requirement', !JSON.stringify(gateRead.body?.requirement?.clarification || {}).includes('宿主审批拒绝不落库'), JSON.stringify(gateRead.body?.requirement?.clarification || {}).slice(0, 160))

const onceProposal = await call('POST', `/requirements/${gateId}/proposals`, {
  action: 'update_clarification',
  payload: { values: { goal: '宿主审批通过只应用一次' } },
  summary: '补目标',
})
const onceProposalId = onceProposal.body?.proposal?.id
const firstApply = await call('POST', `/proposals/${onceProposalId}/apply`, {})
check('an approved proposal applies', firstApply.status === 200, JSON.stringify(firstApply.body).slice(0, 200))
const appliedRead = await call('GET', `/requirements/${gateId}`)
check('approval wrote the requirement', JSON.stringify(appliedRead.body?.requirement?.clarification || {}).includes('宿主审批通过只应用一次'), JSON.stringify(appliedRead.body?.requirement?.clarification || {}).slice(0, 160))
const secondApply = await call('POST', `/proposals/${onceProposalId}/apply`, {})
check('a decided proposal cannot apply twice', secondApply.status === 409 && secondApply.body?.code === 'PROPOSAL_DECIDED', `${secondApply.status} ${JSON.stringify(secondApply.body).slice(0, 160)}`)

// 12. agent scope isolation: one session per requirement, no cross-binding
const secondReq = await call('POST', `/projects/${projectId}/requirements`, { title: '作用域隔离验证' })
const secondReqId = secondReq.body?.requirement?.id
const sessionA = await call('POST', '/session/open', { requirementId })
const sessionB = await call('POST', '/session/open', { requirementId: secondReqId })
check('each requirement owns a distinct session', Boolean(sessionA.body?.sessionId) && Boolean(sessionB.body?.sessionId) && sessionA.body.sessionId !== sessionB.body.sessionId, `${sessionA.body?.sessionId} / ${sessionB.body?.sessionId}`)
const reopened = await call('POST', '/session/open', { requirementId })
check('reopening resumes the same session', reopened.body?.sessionId === sessionA.body?.sessionId && reopened.body?.reused === true, `${reopened.body?.sessionId} / reused=${reopened.body?.reused}`)
const crossBind = await call('POST', `/requirements/${secondReqId}/session`, { mode: 'existing', sessionId: sessionA.body?.sessionId })
check('a bound session cannot move to another requirement', crossBind.status === 409 && crossBind.body?.code === 'SESSION_ALREADY_BOUND', `${crossBind.status} ${JSON.stringify(crossBind.body).slice(0, 160)}`)
const probeA = await call('GET', `/requirements/${requirementId}/session`)
const probeB = await call('GET', `/requirements/${secondReqId}/session`)
check('each requirement reports its own binding', probeA.body?.sessionId === sessionA.body?.sessionId && probeB.body?.sessionId === sessionB.body?.sessionId, `${probeA.body?.sessionId} / ${probeB.body?.sessionId}`)

// 13. knowledge base + iteration board
const knowledge = await call('GET', `/projects/${projectId}/knowledge`)
check(
  'knowledge snapshot exposes materials and baseline state',
  knowledge.status === 200 && Array.isArray(knowledge.body?.uploads) && Boolean(knowledge.body?.stats) && Array.isArray(knowledge.body?.pending),
  JSON.stringify(knowledge.body?.stats || {}).slice(0, 160),
)
const board = await call('GET', `/projects/${projectId}/iterations/${iterationId}`)
check(
  'iteration board carries metrics, coverage and blockers',
  board.status === 200 && Boolean(board.body?.metrics) && Boolean(board.body?.coverage) && Array.isArray(board.body?.blockerItems),
  JSON.stringify(board.body?.metrics || {}).slice(0, 160),
)
const batchEmpty = await call('POST', `/projects/${projectId}/iterations/${iterationId}/milestones`, { requirementIds: [], field: 'reviewedAt', date: '2026-11-10' })
check('batch milestone requires selected requirements', batchEmpty.status === 400 && batchEmpty.body?.code === 'MILESTONE_IDS_REQUIRED', `${batchEmpty.status} ${JSON.stringify(batchEmpty.body || {}).slice(0, 160)}`)

// 14. workspace binding, permission presets and per-app analysis surface
const boundDetail = await call('GET', `/requirements/${requirementId}`)
const workspacePath = boundDetail.body?.project?.workspacePath || ''
check('the requirement bundle exposes the project workspace', Boolean(workspacePath), workspacePath || 'missing')
check('the opened session runs inside that workspace', sessionA.body?.cwd === workspacePath, `${sessionA.body?.cwd} / ${workspacePath}`)

const permission = await call('GET', `/session/permission?requirementId=${encodeURIComponent(requirementId)}`)
const presetIds = (permission.body?.presets || []).map((item) => item.id)
check(
  'the permission catalogue offers the three presets',
  permission.status === 200 && ['read-only', 'workspace-write', 'danger-full-access'].every((id) => presetIds.includes(id)),
  presetIds.join(','),
)
const badPreset = await call('POST', '/session/permission', { requirementId, preset: 'root-everything' })
check('an unknown permission preset is refused', badPreset.status === 400, `${badPreset.status} ${JSON.stringify(badPreset.body).slice(0, 160)}`)
const riskyPreset = await call('POST', '/session/permission', { requirementId, preset: 'danger-full-access' })
check(
  'full access needs the explicit risk acknowledgement',
  riskyPreset.status === 409 && riskyPreset.body?.code === 'PERMISSION_RISK_UNCONFIRMED',
  `${riskyPreset.status} ${JSON.stringify(riskyPreset.body).slice(0, 160)}`,
)

const appList = await call('GET', `/projects/${projectId}/applications`)
check('the project application list is reachable', appList.status === 200 && Array.isArray(appList.body?.applications), `${appList.status}`)

// 15. stage skill gate, artifact preview and thumbnail surface
const pageAnalysis = await call('POST', `/requirements/${secondReqId}/actions`, {
  action: 'generate_analysis',
  payload: { analysis: { description: 'x', functions: [{ name: 'f' }] } },
})
check(
  'the page cannot generate analysis without the session skill',
  pageAnalysis.status === 409 && pageAnalysis.body?.code === 'SKILL_REQUIRED',
  `${pageAnalysis.status} ${JSON.stringify(pageAnalysis.body).slice(0, 160)}`,
)
const afterGate = await call('GET', `/requirements/${secondReqId}`)
check(
  'a refused stage writes no version',
  (afterGate.body?.versions || []).length === 0,
  `versions=${(afterGate.body?.versions || []).length}`,
)

const badThumb = await call('GET', `/requirements/${secondReqId}/thumbnail`)
check('thumbnail needs kind and artifactId', badThumb.status === 400 && badThumb.body?.code === 'THUMBNAIL_PARAMS', `${badThumb.status}`)
const missingThumb = await call('GET', `/requirements/${secondReqId}/thumbnail?kind=flowchart&artifactId=missing`)
check('a missing artifact never returns an image', missingThumb.status !== 200, `${missingThumb.status} ${JSON.stringify(missingThumb.body).slice(0, 120)}`)
const missingSpec = await call('GET', '/specs/nope/html')
check('an unknown spec html is 404', missingSpec.status === 404, `${missingSpec.status}`)
const deliverableHtml = await call('GET', `/projects/${projectId}/deliverables/analysis/nope/html`)
check('the deliverables html route answers a browser request', deliverableHtml.status === 404, `${deliverableHtml.status} ${deliverableHtml.text.slice(0, 120)}`)
check(
  'a missing deliverable html is never a broken page',
  deliverableHtml.body?.code === 'DELIVERABLE_NOT_FOUND',
  JSON.stringify(deliverableHtml.body).slice(0, 160),
)
const badDeliverableKind = await call('GET', `/projects/${projectId}/deliverables/clarification/x/html`)
check(
  'an unsupported deliverable kind is refused with a code',
  badDeliverableKind.status === 400 && badDeliverableKind.body?.code === 'DELIVERABLE_HTML_UNSUPPORTED',
  `${badDeliverableKind.status} ${JSON.stringify(badDeliverableKind.body).slice(0, 120)}`,
)

// 5. unified preview routes keep their rejection contract
const pvUnsupported = await call('GET', '/previews/artifact/nonsense/XYZ')
check(
  'an unsupported preview kind is refused with a code',
  pvUnsupported.status === 400 && pvUnsupported.body?.code === 'PREVIEW_UNSUPPORTED',
  `${pvUnsupported.status} ${JSON.stringify(pvUnsupported.body).slice(0, 120)}`,
)
const pvMissing = await call('GET', '/previews/artifact/spec/SPEC-NOPE')
check(
  'a missing artifact preview answers 404',
  pvMissing.status === 404 && pvMissing.body?.code === 'PREVIEW_NOT_FOUND',
  `${pvMissing.status} ${JSON.stringify(pvMissing.body).slice(0, 120)}`,
)
const pvMissingAnnotated = await call('GET', '/previews/artifact/spec/SPEC-NOPE?annotated=1')
check(
  'the annotated preview keeps the 404 contract for missing artifacts',
  pvMissingAnnotated.status === 404 && pvMissingAnnotated.body?.code === 'PREVIEW_NOT_FOUND',
  `${pvMissingAnnotated.status} ${JSON.stringify(pvMissingAnnotated.body).slice(0, 120)}`,
)
const pvAnalysis = await call('GET', '/previews/artifact/analysis/NOPE?annotated=1')
check(
  'analysis pages never carry the annotation layer',
  pvAnalysis.status === 404 && pvAnalysis.body?.code === 'PREVIEW_NOT_FOUND',
  `${pvAnalysis.status} ${JSON.stringify(pvAnalysis.body).slice(0, 120)}`,
)
const pvDoc = await call('GET', '/previews/doc')
check(
  'doc preview without projectId is refused',
  pvDoc.status === 400,
  `${pvDoc.status} ${JSON.stringify(pvDoc.body).slice(0, 120)}`,
)

// 16. skill catalogue carries the annotation skill from seed pack 1.5.0
const skillList = await call('GET', '/skills')
const skillNames = (skillList.body?.skills || []).map((item) => item.slug || item.name)
check(
  'the skill catalogue includes page-annotator',
  skillList.status === 200 && skillNames.includes('page-annotator'),
  `${skillList.status} ${skillNames.join(',')}`,
)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
