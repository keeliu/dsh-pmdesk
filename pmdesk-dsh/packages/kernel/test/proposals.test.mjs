import test from 'node:test'
import assert from 'node:assert/strict'
import { addMember, eventsOf, proposals, repo, seedProject, seedRequirement, seedUser, store } from './helpers.mjs'

const pm = seedUser({ id: 'U-PM', name: '林产品', role: 'pm' })
const other = seedUser({ id: 'U-OTHER', name: '周产品', role: 'pm' })
const admin = seedUser({ id: 'U-ADMIN', name: '管理员', role: 'admin' })
const project = seedProject({ scope: { applications: ['CRM', 'ERP'] } })
addMember(project.id, pm.id, 'pm')

const completeClarification = () => JSON.stringify({
  answers: {
    roles: { value: '销售管理部' },
    goal: { value: '批量导入客户资料' },
    scope: { value: '全部单位' },
    boundary: { value: '不含历史数据清洗' },
    acceptance: { value: '一次导入 500 条成功' },
  },
  history: [],
})

const completeRequester = () => JSON.stringify({
  enterprise: '示例集团', department: '销售管理部', name: '张三',
  level: 'middle', position: '总监', external: false, source: 'user',
})

test('a proposal starts pending and renders as a stable view', () => {
  const req = seedRequirement(project)
  const row = repo.createProposal({ requirementId: req.id, action: 'update_clarification', payload: { values: { goal: 'x' } }, summary: '补充目标', actorId: pm.id })
  assert.equal(row.status, 'pending')
  const view = repo.proposalView(row)
  assert.equal(view.action, 'update_clarification')
  assert.equal(view.summary, '补充目标')
  assert.equal(view.decidedAt, null)
  assert.deepEqual(repo.listPendingProposals(req.id).map(item => item.id), [row.id])
})

test('applying a clarification proposal writes the fields and an audit trail', () => {
  const req = seedRequirement(project)
  const row = repo.createProposal({
    requirementId: req.id,
    action: 'update_clarification',
    payload: { values: { goal: '批量导入客户资料', acceptance: '一次导入 500 条成功' } },
    summary: '补充目标与验收',
    actorId: pm.id,
  })
  const { result } = proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.deepEqual(result.gaps.filter(field => ['goal', 'acceptance'].includes(field)), [])

  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  const clar = JSON.parse(fresh.clarification_json)
  assert.equal(clar.answers.goal.value, '批量导入客户资料')
  assert.equal(clar.history.length, 2)
  assert.equal(clar.history[0].source, 'ai')
  assert.equal(store.get('SELECT status FROM proposals WHERE id = ?', row.id).status, 'applied')
  assert.equal(eventsOf(req.id).at(-1).type, 'proposal-apply')
})

test('a frozen clarification cannot be changed after confirmation', () => {
  const req = seedRequirement(project, {
    status: '待需求分析',
    clarification_json: completeClarification(),
    requester_json: completeRequester(),
    involved_apps_json: JSON.stringify([{ name: 'CRM', kind: 'internal' }]),
  })
  const row = repo.createProposal({ requirementId: req.id, action: 'update_clarification', payload: { values: { goal: '改目标' } }, actorId: pm.id })
  assert.throws(
    () => proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' }),
    /需求已确认，澄清信息已冻结/,
  )
  assert.equal(store.get('SELECT status FROM proposals WHERE id = ?', row.id).status, 'failed')
})

test('confirmation allocates the code and closes the proposal', () => {
  const req = seedRequirement(project, {
    clarification_json: completeClarification(),
    requester_json: completeRequester(),
    involved_apps_json: JSON.stringify([{ name: 'CRM', kind: 'internal' }]),
  })
  const row = repo.createProposal({ requirementId: req.id, action: 'confirm_requirement', payload: {}, summary: '确认入池', actorId: pm.id })
  const { result, proposal } = proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.match(result.code, /^REQ-DEMO1-\d{4}$/)
  assert.equal(proposal.status, 'applied')
  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  assert.equal(fresh.status, '待需求分析')
})

test('confirmation waits for the pending clarification to be confirmed first', () => {
  const req = seedRequirement(project, {
    clarification_json: completeClarification(),
    requester_json: completeRequester(),
    involved_apps_json: JSON.stringify([{ name: 'CRM', kind: 'internal' }]),
  })
  const pending = repo.createProposal({
    requirementId: req.id,
    action: 'update_clarification',
    payload: { values: { goal: '会话里刚说清的目标' } },
    summary: '补充目标',
    actorId: pm.id,
  })
  const row = repo.createProposal({ requirementId: req.id, action: 'confirm_requirement', payload: {}, summary: '确认入池', actorId: pm.id })
  assert.throws(
    () => proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' }),
    /澄清修改没确认/,
  )
  assert.equal(store.get('SELECT status FROM proposals WHERE id = ?', row.id).status, 'failed')
  assert.equal(store.get('SELECT status FROM requirements WHERE id = ?', req.id).status, '需求调研中')

  proposals.applyProposal({ proposalId: pending.id, user: pm, role: 'pm' })
  const retry = repo.createProposal({ requirementId: req.id, action: 'confirm_requirement', payload: {}, summary: '确认入池', actorId: pm.id })
  const { result } = proposals.applyProposal({ proposalId: retry.id, user: pm, role: 'pm' })
  assert.match(result.code, /^REQ-DEMO1-\d{4}$/)
})

test('a duplicate pending clarification does not block confirmation', () => {
  const req = seedRequirement(project, {
    clarification_json: completeClarification(),
    requester_json: completeRequester(),
    involved_apps_json: JSON.stringify([{ name: 'CRM', kind: 'internal' }]),
  })
  const duplicate = repo.createProposal({
    requirementId: req.id,
    action: 'update_clarification',
    payload: { values: { goal: '批量导入客户资料' } },
    summary: '重复的目标',
    actorId: pm.id,
  })
  const row = repo.createProposal({ requirementId: req.id, action: 'confirm_requirement', payload: {}, summary: '确认入池', actorId: pm.id })
  const { result } = proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.match(result.code, /^REQ-DEMO1-\d{4}$/)
  assert.equal(store.get('SELECT status FROM proposals WHERE id = ?', duplicate.id).status, 'superseded')
  assert.equal(store.get('SELECT status FROM requirements WHERE id = ?', req.id).status, '待需求分析')
})

test('only the author (or an admin) may confirm a proposal', () => {
  const req = seedRequirement(project)
  const row = repo.createProposal({ requirementId: req.id, action: 'update_clarification', payload: { values: { goal: 'x' } }, actorId: pm.id })
  assert.throws(
    () => proposals.applyProposal({ proposalId: row.id, user: other, role: 'pm' }),
    /只能确认自己发起的提案/,
  )
  const byAdmin = proposals.applyProposal({ proposalId: row.id, user: admin, role: 'admin' })
  assert.equal(byAdmin.proposal.status, 'applied')
})

test('a decided proposal cannot be applied twice', () => {
  const req = seedRequirement(project)
  const row = repo.createProposal({ requirementId: req.id, action: 'update_clarification', payload: { values: { goal: 'x' } }, actorId: pm.id })
  proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.throws(
    () => proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' }),
    /提案已处理/,
  )
})

test('discarding writes nothing but the decision and an event', () => {
  const req = seedRequirement(project)
  const row = repo.createProposal({ requirementId: req.id, action: 'update_clarification', payload: { values: { goal: 'x' } }, actorId: pm.id })
  const before = store.get('SELECT clarification_json FROM requirements WHERE id = ?', req.id).clarification_json
  const { proposal } = proposals.discardProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.equal(proposal.status, 'discarded')
  assert.equal(store.get('SELECT clarification_json FROM requirements WHERE id = ?', req.id).clarification_json, before)
  assert.equal(eventsOf(req.id).at(-1).type, 'proposal-discard')
})

test('every closed-list action now has a handler, so none stays pending', () => {
  assert.deepEqual(proposals.pendingActions(), [])
  assert.ok(!proposals.pendingActions().includes('generate_analysis'))
  assert.ok(!proposals.pendingActions().includes('update_clarification'))
})

test('an action outside the closed list is refused before a proposal is written', () => {
  const req = seedRequirement(project)
  assert.throws(
    () => repo.createProposal({ requirementId: req.id, action: 'delete_requirement', payload: {}, actorId: pm.id }),
    /动作不在封闭清单中/,
  )
})

test('advance_status delegates to the status machine and reports gate issues', () => {
  const req = seedRequirement(project, { status: '待需求分析' })
  const ok = repo.createProposal({ requirementId: req.id, action: 'advance_status', payload: { to: '需求分析中' }, actorId: pm.id })
  const applied = proposals.applyProposal({ proposalId: ok.id, user: pm, role: 'pm' })
  assert.equal(applied.result.status, '需求分析中')

  const blocked = repo.createProposal({ requirementId: req.id, action: 'advance_status', payload: { to: '需求评审中' }, actorId: pm.id })
  assert.throws(
    () => proposals.applyProposal({ proposalId: blocked.id, user: pm, role: 'pm' }),
    /原型未确认/,
  )
})

test('requirement sessions are bound once and never rebound silently', () => {
  const req = seedRequirement(project)
  const bound = repo.bindSession(req.id, 'pmdesk-R-1', pm.id)
  assert.equal(bound.session_id, 'pmdesk-R-1')
  assert.equal(repo.bindSession(req.id, 'pmdesk-R-1', pm.id).session_id, 'pmdesk-R-1')
  assert.throws(() => repo.bindSession(req.id, 'pmdesk-R-2', pm.id), /已绑定其它会话/)
})

test('the requirement bundle carries the project view and the gaps', () => {
  const req = seedRequirement(project)
  const bundle = repo.requirementBundle(req.id)
  assert.equal(bundle.project.id, project.id)
  assert.ok(bundle.gaps.includes('goal'))
  assert.equal(bundle.requirement.statusLabel, '0-需求调研中')
  assert.ok(repo.listProjectsForUser(pm).some(item => item.id === project.id))
})

test('link_related writes the dependency edge once and refuses cycles', () => {
  const first = seedRequirement(project, { title: '批量导入客户资料' })
  const second = seedRequirement(project, { title: '客户资料去重' })
  store.run("UPDATE requirements SET code = ? WHERE id = ?", 'REQ-DEMO1-0101', first.id)
  store.run("UPDATE requirements SET code = ? WHERE id = ?", 'REQ-DEMO1-0102', second.id)

  const proposal = repo.createProposal({ requirementId: first.id, action: 'link_related', payload: { ids: [second.id] }, actorId: pm.id })
  const applied = proposals.applyProposal({ proposalId: proposal.id, user: pm, role: 'pm' })
  assert.deepEqual(applied.result.linked, [{ id: second.id, code: 'REQ-DEMO1-0102', created: true }])

  const again = repo.createProposal({ requirementId: first.id, action: 'link_related', payload: { ids: ['REQ-DEMO1-0102'] }, actorId: pm.id })
  const twice = proposals.applyProposal({ proposalId: again.id, user: pm, role: 'pm' })
  assert.equal(twice.result.linked[0].created, false)
  assert.equal(store.get('SELECT COUNT(*) AS c FROM dependencies WHERE project_id = ?', project.id).c, 1)

  const cycle = repo.createProposal({ requirementId: second.id, action: 'link_related', payload: { ids: [first.id] }, actorId: pm.id })
  assert.throws(() => proposals.applyProposal({ proposalId: cycle.id, user: pm, role: 'pm' }), /依赖环/)

  const self = repo.createProposal({ requirementId: first.id, action: 'link_related', payload: { ids: [first.id] }, actorId: pm.id })
  assert.throws(() => proposals.applyProposal({ proposalId: self.id, user: pm, role: 'pm' }), /不能关联自身/)

  const missing = repo.createProposal({ requirementId: first.id, action: 'link_related', payload: { ids: ['REQ-NOPE'] }, actorId: pm.id })
  assert.throws(() => proposals.applyProposal({ proposalId: missing.id, user: pm, role: 'pm' }), /未找到关联需求/)
})

test('advance_status cannot close a requirement without a release milestone', () => {
  const req = seedRequirement(project, { status: '全国推广中' })
  const proposal = repo.createProposal({ requirementId: req.id, action: 'advance_status', payload: { to: '已关闭' }, actorId: pm.id })
  assert.throws(() => proposals.applyProposal({ proposalId: proposal.id, user: pm, role: 'pm' }), /上线推广日期/)
})

test('clarification accepts Chinese labels, nested answers and a flat requester', () => {
  const req = seedRequirement(project)
  const row = repo.createProposal({
    requirementId: req.id,
    action: 'update_clarification',
    payload: {
      answers: {
        '角色与岗位': '门店店员',
        '目标与价值': '业务方直接提单',
        '范围': '插件内提交与登记',
        '边界': '不含审批流',
        '验收口径': '能走完登记到分析',
        '提出方': { enterprise: '易捷公司', department: '运营部', name: '王雨虹', level: 'middle' },
        '涉及应用': ['CRM'],
      },
    },
    actorId: pm.id,
  })
  const { result } = proposals.applyProposal({ proposalId: row.id, user: pm, role: 'pm' })
  assert.deepEqual(result.gaps, [])
  const fresh = store.get('SELECT * FROM requirements WHERE id = ?', req.id)
  const clar = JSON.parse(fresh.clarification_json)
  assert.equal(clar.answers.roles.value, '门店店员')
  assert.equal(clar.answers.goal.value, '业务方直接提单')
  const requester = JSON.parse(fresh.requester_json)
  assert.equal(requester.name, '王雨虹')
  assert.equal(JSON.parse(fresh.involved_apps_json)[0].name, 'CRM')
})
