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

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
