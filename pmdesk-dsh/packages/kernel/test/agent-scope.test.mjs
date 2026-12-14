/**
 * Agent scope: tools / prompt / skills belong to the requirement's agent, not
 * to the host context, and the confirm gate asks before any write.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { api, store } from './helpers.mjs'
import { SKILLS, SKILL_PACK } from '../../../bundles/pmdesk-agent/skills.mjs'

const agent = await import('../../../bundles/pmdesk-agent/index.js')
const repo = await import('../src/server/repo.mjs')

function makeAgentCtx() {
  const toolList = []
  const skillList = []
  const prompts = []
  const listeners = []
  const effects = []
  const injections = []
  return {
    toolList, skillList, prompts, listeners, effects, injections,
    effect(fn) {
      const result = fn()
      effects.push(result)
      return result
    },
    on(event, handler) {
      listeners.push({ event, handler })
    },
    // The host mounts skill registration inside a consumer plugin because the
    // agent-loop context does not inject `skills`; the fake resolves immediately.
    inject(deps, callback) {
      injections.push(deps)
      callback(this)
    },
    systemPrompt: { section(section) { prompts.push(section) } },
    skills: { register(skill) { skillList.push(skill) } },
    tools: { register(tool) { toolList.push(tool) } },
  }
}

function makeHostCtx() {
  const created = []
  const listeners = []
  const routes = []
  return {
    created, listeners, routes,
    effect(fn) { return fn() },
    on(event, handler) { listeners.push({ event, handler }) },
    webServer: { register(route) { routes.push(route) } },
    sessions: { get: () => null },
    get: () => null,
    agentDefaultModel: { currentSelection: () => ({ provider: 'test', model: 'test-model' }) },
    agentLoop: {
      async createAgent(_ctx, options) {
        created.push(options)
        return { agent: { status: 'idle' }, dispose() {} }
      },
      async resume(_ctx, options) {
        created.push(options)
        return { agent: { status: 'idle' }, dispose() {} }
      },
    },
  }
}

function fakeReq(payload) {
  return {
    method: 'POST',
    url: '/pmdesk/api/session/open',
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(payload))
    },
  }
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(key, value) { this.headers[key] = value },
    end(text) { this.text = String(text) },
  }
}

async function openSessionThroughRoute(ctx, requirementId) {
  await api.handleApi({ method: 'GET', pathname: '/health' })
  const route = ctx.routes.find((item) => item.path === '/pmdesk/api/session')
  assert.ok(route, 'session route registered')
  const res = fakeRes()
  await route.handler(fakeReq({ requirementId }), res)
  return JSON.parse(res.text)
}

test('host ctx gets the routes but no tools, prompt or skills', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  assert.equal(hostCtx.created.length, 0, 'apply must not compose an agent')
  assert.ok(hostCtx.routes.length >= 1)
  assert.ok(hostCtx.listeners.some((item) => item.event === 'agent/created'))
})

test('setup contributes seven tools, the prompt and the skill pack to the agent only', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  const created = await api.handleApi({ method: 'GET', pathname: '/health' })
  const requirement = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '作用域测试' }, role: 'pm' })
  assert.ok(created.body.ok)
  const info = await openSessionThroughRoute(hostCtx, requirement.body.requirement.id)
  assert.ok(info.sessionId)

  const setup = hostCtx.created[0].setup
  assert.equal(typeof setup, 'function')
  const agentCtx = makeAgentCtx()
  const fakeAgent = { id: info.sessionId }
  setup(agentCtx, fakeAgent)

  assert.deepEqual(agentCtx.toolList.map((tool) => tool.name).sort(), [
    'pmdesk_confirm_action', 'pmdesk_intake', 'pmdesk_kb', 'pmdesk_propose_action', 'pmdesk_query', 'pmdesk_read_doc', 'pmdesk_skill',
  ])
  assert.equal(agentCtx.prompts.length, 1)
  assert.equal(agentCtx.prompts[0].name, 'pmdesk:workbench')
  assert.ok(agentCtx.injections.some((deps) => deps.includes('skills')), 'skills are registered through a scoped mount')
  assert.equal(agentCtx.skillList.length, SKILLS.length)
  assert.equal(agentCtx.skillList[0].metadata.pack, `${SKILL_PACK.name}@${SKILL_PACK.version}`)

  setup(agentCtx, fakeAgent)
  assert.equal(agentCtx.toolList.length, 7, 'same agent is not composed twice')
  assert.equal(agentCtx.skillList.length, SKILLS.length)
})

test('pre-execute asks for a confirm call and leaves other tools untouched', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  await api.handleApi({ method: 'GET', pathname: '/health' })
  const requirement = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '审批闸门' }, role: 'pm' })
  const info = await openSessionThroughRoute(hostCtx, requirement.body.requirement.id)
  const agentCtx = makeAgentCtx()
  hostCtx.created[0].setup(agentCtx, { id: info.sessionId })
  const gate = agentCtx.listeners.find((item) => item.event === 'tools/pre-execute')
  assert.ok(gate, 'pre-execute listener registered on the agent ctx')

  let nextCalled = 0
  const decision = await gate.handler(
    { name: 'pmdesk_confirm_action', arguments: { proposalId: 'PROP-X' } },
    async () => { nextCalled += 1 },
  )
  assert.equal(decision.kind, 'ask')
  assert.match(decision.reason, /PROP-X/)
  assert.equal(decision.displayReason.en.length > 0, true)

  const passthrough = await gate.handler({ name: 'pmdesk_query', arguments: {} }, async () => 'next')
  assert.equal(passthrough, 'next')
  assert.equal(nextCalled, 0)
})

test('an unapproved proposal is not written and a confirmed one applies once', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  await api.handleApi({ method: 'GET', pathname: '/health' })
  const requirement = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '一次确认' }, role: 'pm' })
  const requirementId = requirement.body.requirement.id
  const info = await openSessionThroughRoute(hostCtx, requirementId)
  const agentCtx = makeAgentCtx()
  hostCtx.created[0].setup(agentCtx, { id: info.sessionId })

  const propose = agentCtx.toolList.find((tool) => tool.name === 'pmdesk_propose_action')
  const confirm = agentCtx.toolList.find((tool) => tool.name === 'pmdesk_confirm_action')
  const proposal = await propose.execute({
    requirementId,
    action: 'update_clarification',
    payload: { values: { goal: '审批通过才写库' } },
    summary: '补目标',
  })
  assert.equal(proposal.status, 'pending')

  const gate = agentCtx.listeners.find((item) => item.event === 'tools/pre-execute')
  const decision = await gate.handler({ name: 'pmdesk_confirm_action', arguments: { proposalId: proposal.proposalId } }, async () => 'next')
  assert.equal(decision.kind, 'ask')
  const stillPending = repo.getProposal(proposal.proposalId)
  assert.equal(stillPending.status, 'pending', 'the ask itself writes nothing')

  const applied = await confirm.execute({ proposalId: proposal.proposalId })
  assert.equal(applied.status, 'applied')
  const row = store.get('SELECT clarification_json FROM requirements WHERE id = ?', requirementId)
  assert.match(row.clarification_json || '', /审批通过才写库/)
  await assert.rejects(() => confirm.execute({ proposalId: proposal.proposalId }), /提案已处理/)
})

test('agent/created composes only for a session bound to a requirement', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  await api.handleApi({ method: 'GET', pathname: '/health' })
  const requirement = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '恢复重注册' }, role: 'pm' })
  const requirementId = requirement.body.requirement.id
  repo.bindSession(requirementId, 'pmdesk-resume-1', null)
  const listener = hostCtx.listeners.find((item) => item.event === 'agent/created')

  const plain = makeAgentCtx()
  await listener.handler({ agent: { id: 'host-session', ctx: plain } })
  assert.equal(plain.toolList.length, 0, 'a host session stays free of pmdesk tools')

  const bound = makeAgentCtx()
  await listener.handler({ agent: { id: 'pmdesk-resume-1', ctx: bound } })
  assert.equal(bound.toolList.length, 7)
  assert.equal(bound.skillList.length, SKILLS.length)
})

async function seedTwo(hostCtx) {
  await api.handleApi({ method: 'GET', pathname: '/health' })
  const first = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '价签需求' }, role: 'pm' })
  const second = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '另一条需求' }, role: 'pm' })
  const info = await openSessionThroughRoute(hostCtx, first.body.requirement.id)
  const agentCtx = makeAgentCtx()
  hostCtx.created[0].setup(agentCtx, { id: info.sessionId })
  const tools = Object.fromEntries(agentCtx.toolList.map((tool) => [tool.name, tool]))
  return {
    agentCtx,
    tools,
    first: first.body.requirement,
    second: second.body.requirement,
    sessionId: info.sessionId,
  }
}

test('the prompted scope names the bound requirement and tools default to it', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  const { agentCtx, tools, first, second, sessionId } = await seedTwo(hostCtx)

  const prompt = agentCtx.prompts[0].text
  assert.match(prompt, /本会话绑定需求/)
  assert.ok(prompt.includes(first.id), 'prompt carries the requirement id')
  assert.ok(prompt.includes(first.title), 'prompt carries the requirement title')

  const list = await tools.pmdesk_query.execute({ kind: 'requirements' })
  assert.equal(list.requirementId, first.id)
  const current = list.requirements.find((row) => row.id === first.id)
  const other = list.requirements.find((row) => row.id === second.id)
  assert.equal(current.current, true)
  assert.equal(other.current, false)

  const detail = await tools.pmdesk_query.execute({ kind: 'requirement' })
  assert.equal(detail.requirement.id, first.id)

  const loaded = await tools.pmdesk_skill.execute({ name: 'prd-analysis' })
  assert.equal(loaded.name, 'prd-analysis')
  const events = store.all("SELECT * FROM events WHERE requirement_id = ? AND type = 'skill-loaded'", first.id)
  assert.equal(events.length, 1)
  assert.match(events[0].payload_json, new RegExp(sessionId))
})

test('a session cannot load a skill or propose for another requirement', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  const { tools, first, second } = await seedTwo(hostCtx)

  await assert.rejects(
    () => tools.pmdesk_skill.execute({ name: 'prd-analysis', requirementId: second.id }),
    (error) => error.code === 'REQUIREMENT_SCOPE_MISMATCH' && error.message.includes(first.id) && error.message.includes(second.id),
  )
  const skillEvents = store.all("SELECT * FROM events WHERE requirement_id = ? AND type = 'skill-loaded'", second.id)
  assert.equal(skillEvents.length, 0, 'a refused load records nothing')

  await assert.rejects(
    () => tools.pmdesk_propose_action.execute({ requirementId: second.id, action: 'update_clarification', payload: { values: { goal: '串写' } } }),
    (error) => error.code === 'REQUIREMENT_SCOPE_MISMATCH',
  )
  const leaked = store.all("SELECT * FROM proposals WHERE requirement_id = ?", second.id)
  assert.equal(leaked.length, 0)

  const projectLevel = await tools.pmdesk_propose_action.execute({ action: 'create_project', payload: { name: '新项目' } })
  assert.equal(projectLevel.status, 'pending')
})

test('a session cannot confirm a proposal that belongs to another requirement', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  const { tools, second } = await seedTwo(hostCtx)
  const foreign = repo.createProposal({
    requirementId: second.id,
    action: 'update_clarification',
    payload: { values: { goal: '别人的' } },
    actorId: 'U-PM',
    source: 'page',
  })
  await assert.rejects(
    () => tools.pmdesk_confirm_action.execute({ proposalId: foreign.id }),
    (error) => error.code === 'REQUIREMENT_SCOPE_MISMATCH',
  )
  assert.equal(repo.getProposal(foreign.id).status, 'pending')
})

test('agent/created composes a resumed session with its bound scope', async () => {
  const hostCtx = makeHostCtx()
  agent.apply(hostCtx)
  await api.handleApi({ method: 'GET', pathname: '/health' })
  const created = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', body: { title: '恢复带作用域' }, role: 'pm' })
  const requirementId = created.body.requirement.id
  repo.bindSession(requirementId, 'pmdesk-resume-scope-1', null)
  const listener = hostCtx.listeners.find((item) => item.event === 'agent/created')
  const bound = makeAgentCtx()
  await listener.handler({ agent: { id: 'pmdesk-resume-scope-1', ctx: bound } })
  assert.match(bound.prompts[0].text, /本会话绑定需求/)
  assert.ok(bound.prompts[0].text.includes(requirementId))
})
