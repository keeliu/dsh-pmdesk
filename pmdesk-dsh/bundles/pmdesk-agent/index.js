/**
 * pmdesk agent bundle.
 *
 * Turns the closed action list into model-callable tools, binds one DSH session
 * to one requirement, contributes the pmdesk prompt section and registers the
 * skill pack. The kernel still performs every write.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SKILLS, SKILL_PACK } from './skills.mjs'

export const inject = ['webServer', 'tools', 'systemPrompt', 'skills', 'sessions', 'agentLoop']
export const name = 'pmdesk-agent'

function resolveDataDir() {
  return process.env.PMDESK_DATA_DIR || path.join(os.homedir(), '.dsh', 'pmdesk')
}

const PROMPT_SECTION = `## pmdesk 产品经理工作台

你在 pmdesk 需求工作台里工作：一个需求对应一个会话，会话只服务当前需求。

规则：
1. 写操作只能通过 pmdesk_propose_action 提交提案，动作必须来自封闭清单（update_clarification / confirm_requirement / advance_status / link_related 等）；清单外的动作会被拒绝。
2. 提案在用户确认前是 pending，不写任何持久化实体；不要声称已经保存。
3. 状态机、门禁、编号、优先级由代码执行，你只能读取它们的结论；不要推断某次流转一定成功。
4. 编号只在确认入池时分配，不可改、不可复用；待澄清箱里的需求没有编号。
5. 先用 pmdesk_query 读取需求现状与缺口，再决定下一步；一次只推进一个环节。
6. 澄清一次最多问 4 个问题，每题 2–4 个选项；提出方需要企业、部门、姓名、级别四项齐全。
7. 需要用户确认时明确说明「确认后才会写库」，不要用模糊措辞代替确认。
8. 需求工作台就在本会话的「Pmdesk」视图里（只读产物 + 确认按钮）；用户也可以在该视图里确认提案，确认后无需重复提交。`

const REQUIREMENT_ID = { type: 'string', description: '需求 id（R-...）' }

const ACTIONS = [
  'update_clarification',
  'confirm_requirement',
  'generate_analysis',
  'update_analysis',
  'generate_prototype',
  'revise_prototype',
  'confirm_prototype',
  'generate_spec',
  'publish_spec',
  'start_review',
  'add_annotation',
  'close_suggestion',
  'request_change',
  'advance_status',
  'schedule',
  'link_related',
]

function textResult(text) {
  return [{ type: 'text', text }]
}

export function apply(ctx) {
  const dataDir = resolveDataDir()
  fs.mkdirSync(dataDir, { recursive: true })
  process.env.PMDESK_DATA_DIR = dataDir
  if (!process.env.WORKBENCH_DB) process.env.WORKBENCH_DB = path.join(dataDir, 'workbench.db')

  const ready = import('@pmdesk/kernel')
  const handles = new Map()

  // --- prompt ---------------------------------------------------------------
  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: 'pmdesk:workbench',
      order: 1200,
      text: PROMPT_SECTION,
    }),
  )

  // --- skills ---------------------------------------------------------------
  for (const skill of SKILLS) {
    ctx.effect(() =>
      ctx.skills.register({
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse,
        content: skill.content,
        source: 'runtime',
        invocation: { modelInvocable: true, userInvocable: true },
        metadata: { pack: `${SKILL_PACK.name}@${SKILL_PACK.version}`, label: skill.label, stages: skill.stages },
      }),
    )
  }

  // --- tools ----------------------------------------------------------------
  ctx.effect(() =>
    ctx.tools.register({
      name: 'pmdesk_propose_action',
      description: '提交一条 pmdesk 提案（待用户确认才写库）。动作必须在封闭清单内，参数按该动作的 schema 校验。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          requirementId: REQUIREMENT_ID,
          action: { type: 'string', enum: ACTIONS, description: '封闭动作清单中的动作名' },
          payload: { type: 'object', description: '动作参数，按动作契约填写', additionalProperties: true },
          summary: { type: 'string', description: '一句话差异摘要，展示给确认人' },
        },
        required: ['requirementId', 'action'],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            proposalId: { type: 'string' },
            action: { type: 'string' },
            status: { type: 'string' },
            summary: { type: 'string' },
          },
        },
        render(_args, value) {
          return textResult(`提案 ${value.proposalId}（${value.action}）状态 ${value.status}：${value.summary || '无摘要'}`)
        },
      },
      async execute(args) {
        const kernel = await ready
        const actor = kernel.identity.resolveActor('pm')
        if (!kernel.proposals.ACTION_NAMES.includes(args.action)) {
          throw new Error(`动作不在封闭清单中：${args.action}`)
        }
        const row = kernel.repo.createProposal({
          requirementId: args.requirementId,
          action: args.action,
          payload: args.payload || {},
          summary: args.summary || '',
          actorId: actor.id,
          sessionId: kernel.repo.sessionIdOf(args.requirementId),
          source: 'agent',
        })
        return {
          proposalId: row.id,
          action: row.action,
          status: row.status,
          summary: row.diff_json ? (JSON.parse(row.diff_json).summary || '') : '',
          next: '等待用户在页面或卡片上确认；确认前不会写入任何业务数据。',
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.tools.register({
      name: 'pmdesk_query',
      description: '只读查询 pmdesk：项目、需求列表、需求详情（含缺口与门禁）、提案、事件。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['projects', 'requirements', 'requirement', 'proposals', 'events', 'meta'] },
          projectId: { type: 'string', description: '项目 id，kind=requirements 时使用' },
          requirementId: REQUIREMENT_ID,
          limit: { type: 'number', description: '返回条数上限，默认 20' },
        },
        required: ['kind'],
      },
      output: {
        schema: { type: 'object' },
        render(_args, value) {
          const preview = JSON.stringify(value)
          return textResult(preview.length > 4000 ? `${preview.slice(0, 4000)}…` : preview)
        },
      },
      async execute(args) {
        const kernel = await ready
        const actor = kernel.identity.resolveActor('pm')
        const limit = Math.min(Number(args.limit) || 20, 100)
        if (args.kind === 'projects') {
          return { projects: kernel.repo.listProjectsForUser({ id: actor.id, role: actor.role }) }
        }
        if (args.kind === 'meta') {
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: '/meta', role: actor.role })
          return resp.body
        }
        if (args.kind === 'requirements') {
          const projectId = args.projectId || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
          if (!projectId) return { requirements: [] }
          return { requirements: kernel.repo.listRequirements(projectId, { limit }) }
        }
        if (!args.requirementId) throw new Error('该查询需要 requirementId')
        const resp = await kernel.api.handleApi({ method: 'GET', pathname: `/requirements/${args.requirementId}`, role: actor.role })
        if (resp.status !== 200) throw new Error(resp.body.error || '需求查询失败')
        if (args.kind === 'requirement') return resp.body
        if (args.kind === 'proposals') return { proposals: resp.body.proposals, pending: resp.body.pending }
        if (args.kind === 'events') return { events: resp.body.events }
        throw new Error(`未知查询类型：${args.kind}`)
      },
    }),
  )

  ctx.effect(() =>
    ctx.tools.register({
      name: 'pmdesk_intake',
      description: '把一段自然语言材料登记成 pmdesk 需求（进入待澄清箱，不分配编号）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: '需求标题，一句话' },
          sourceText: { type: 'string', description: '原始材料摘录' },
          projectId: { type: 'string', description: '项目 id，缺省用第一个项目' },
        },
        required: ['title'],
      },
      output: {
        schema: { type: 'object', properties: { requirementId: { type: 'string' }, status: { type: 'string' } } },
        render(_args, value) {
          return textResult(`已登记 ${value.requirementId}（${value.status}），尚未分配编号。`)
        },
      },
      async execute(args) {
        const kernel = await ready
        const actor = kernel.identity.resolveActor('pm')
        const projectId = args.projectId || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
        if (!projectId) throw new Error('没有可用项目')
        const row = kernel.repo.createRequirement({
          projectId,
          title: args.title,
          sourceText: args.sourceText || '',
          originType: '会话',
          actorId: actor.id,
        })
        return { requirementId: row.id, status: row.status }
      },
    }),
  )

  // --- requirement <-> session ---------------------------------------------
  async function openSession(requirementId) {
    const kernel = await ready
    const req = kernel.repo.getRequirement(requirementId)
    if (!req) throw Object.assign(new Error('需求不存在'), { statusCode: 404 })
    const actor = kernel.identity.resolveActor('pm')
    const bound = kernel.repo.sessionIdOf(requirementId)
    const sessionId = bound || `pmdesk-${requirementId}`
    let handle = handles.get(sessionId)
    if (!handle) {
      if (ctx.sessions.get(sessionId)) {
        handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId })
      } else {
        handle = await ctx.agentLoop.createAgent(ctx, {
          sessionId,
          meta: { cwd: dataDir },
        })
      }
      handles.set(sessionId, handle)
    }
    if (!bound) kernel.repo.bindSession(requirementId, sessionId, actor.id)
    return { sessionId, reused: Boolean(bound), requirementId }
  }

  function send(res, status, payload) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(payload))
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/pmdesk/api/session',
      handler: async (req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://localhost')
          const op = url.pathname.replace(/^\/pmdesk\/api\/session/, '').replace(/^\/+/, '')
          if (req.method === 'GET' && (op === '' || op === 'list')) {
            const kernel = await ready
            send(res, 200, { sessions: kernel.repo.listSessions ? kernel.repo.listSessions() : [] })
            return
          }
          if (req.method === 'POST' && (op === 'open' || op === '')) {
            let raw = ''
            for await (const chunk of req) raw += chunk
            const body = raw ? JSON.parse(raw) : {}
            if (!body.requirementId) {
              send(res, 400, { error: '缺少 requirementId' })
              return
            }
            send(res, 200, await openSession(body.requirementId))
            return
          }
          send(res, 404, { error: '接口不存在' })
        } catch (error) {
          send(res, error.statusCode || 500, { error: error.message || '内部错误' })
        }
      },
    }),
  )

  ctx.effect(() => () => {
    for (const handle of handles.values()) handle.dispose?.()
    handles.clear()
  })
}
