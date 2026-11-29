/**
 * pmdesk agent bundle.
 *
 * Turns the closed action list into model-callable tools, binds one DSH session
 * to one requirement, contributes the pmdesk prompt section and registers the
 * skill pack. The kernel still performs every write.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SKILLS, SKILL_PACK } from './skills.mjs'

const STAGE_LABELS = {
  clarify: '需求澄清',
  analysis: '需求分析',
  design: '流程和原型设计',
  review: '需求评审',
}

export const inject = ['webServer', 'tools', 'systemPrompt', 'skills', 'sessions', 'agentLoop', 'agentDefaultModel']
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
8. 需求工作台就在本会话的「Pmdesk」视图里（左会话、右结构化预览）。**确认入口就是本会话**：用户回复「确认」后你调用 pmdesk_confirm_action，不要引导用户去页面点按钮；确认后无需重复提交。
9. 当前会话已绑定项目与需求；pmdesk_query 可查 projects / project / requirements / iterations / iteration / deliverables / skills。
10. 项目、迭代、交付物与技能绑定都是只读事实；要创建项目或迭代、分配迭代、导出交付物，仍用 pmdesk_propose_action 提交提案（create_project / create_iteration / assign_iteration / export_deliverable）。
11. 绑定到当前项目的技能已经物化到项目目录，按 DSH 技能目录正常调用；不要自行读取数据库或文件系统绕过工具。
12. 产物文档（Markdown）就在会话工作区的 outputs/ 下：用户在会话里确认过的内容，要用文件工具直接改写对应 .md（路径以 pmdesk_query kind=outputs 返回的 relPath 为准），改完用一句话说明改了哪几段；不要只复述结论，也不要声称已改而实际没写。
13. 产物文件不是业务事实：改 .md 只影响文档，不会改澄清字段、状态或分析版本；这些仍然只能通过提案 + 确认。
14. 用户在本会话里明确确认（「确认」「可以」「就这样」）时，调用 pmdesk_confirm_action 应用对应 pending 提案；用户没有明确确认时绝不调用，也不要替用户假设同意。
15. 待确认的澄清内容会实时显示在工作台右栏（标「待确认」）；确认后才写库，整份澄清确认入池后才分配需求编号，然后才进入需求分析。
16. 提案载荷必须使用下列字段名（照抄，不要自创中文键）：
    - update_clarification：{"values":{"roles":"","goal":"","scope":"","boundary":"","acceptance":"","requester":{"enterprise":"","department":"","name":"","level":"high|middle|basic"},"involvedApps":["CRM"]}}；只填这一步谈到的字段即可。
    - confirm_requirement：{}
    - generate_analysis：{"analysis":{"description":"","flows":[""],"functions":[{"name":"动词+名词"}],"rules":[""],"supportFunctions":[""],"integration":"","acceptance":""}}
    - update_analysis：{"analysis":{…同上，只写要改的字段}}
    - generate_prototype：{"pages":[{"name":"页面名","functions":["该页的功能说明"]}]}
    - revise_prototype：{"instruction":"改什么"}
    - start_review：{"reviewers":["姓名","姓名"]}（至少 2 人）
    - add_annotation：{"section":"","content":"","suggestion":{"title":"","detail":"","expected":""}}
    - close_suggestion：{"suggestionId":"SG-...","note":""}
    - request_change：{"reason":"","content":""}
    - schedule：{"iterationId":"IT-..."}
    - link_related：{"ids":["R-..."]}
17. 各环节用已注册技能推进，产物按技能定义的结构生成：澄清 prd-discovery（追问用 grill-me / grilling）；分析 prd-context → prd-analysis（设计规范补 prd-design-spec）；流程图 prd-visuals / archify；原型 prd-prototype；评审核对 prd-quality。流程图与原型产物是自包含 HTML，生成后同步到 outputs/ 便于预览。
18. 只有 pmdesk_confirm_action 返回 applied 时才能说「已保存 / 已写库」；提案是 pending 时只能说「待确认」，工具报错时必须原样说明错误并给出下一步。不要凭推测宣称已保存——右侧预览是唯一事实来源，你说保存后用户会立刻去看。
19. 流程图 / 架构图 / 集成关系图与界面原型必须由技能产出，不要自己临时拼 HTML：先按 prd-visuals（或 archify）给出 diagram_plan，再按 prd-prototype 的页面结构生成自包含 HTML（无脚本、无外链、样式内联），写入 outputs/ 对应目录。内核的确定性渲染器只是兜底，用户要求「用技能生成」时说明本次用了哪个技能。
20. 产品基线与设计规范是项目工作区里的文件（产品基线/ 与 设计规范/ 目录）：查看先说「在设置 → 产品基线 / 设计规范」，更新时用文件工具写具体文件，并在回复里列出改了哪些文件、依据是什么（历史文档、截图、链接或刚完成的迭代）。
21. 预览类诉求优先走宿主侧栏：产物已落盘就用侧栏预览（HTML/Markdown/Word/PDF 都支持）；拿不到会话绑定时说明原因并给出「先在需求管理里打开一次会话」的下一步。`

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
  'create_project',
  'create_iteration',
  'assign_iteration',
  'export_deliverable',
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
        required: ['action'],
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
          return textResult(`提案 ${value.proposalId}（${value.action}）状态 ${value.status}（尚未写库）：${value.summary || '无摘要'}\n下一步：${value.next || ''}`)
        },
      },
      async execute(args) {
        const kernel = await ready
        const actor = kernel.identity.resolveActor('pm')
        if (!kernel.proposals.ACTION_NAMES.includes(args.action)) {
          throw new Error(`动作不在封闭清单中：${args.action}`)
        }
        const requirementId = args.requirementId || null
        if (!requirementId && args.action !== 'create_project') {
          throw new Error('该动作需要 requirementId')
        }
        const row = kernel.repo.createProposal({
          requirementId,
          action: args.action,
          payload: args.payload || {},
          summary: args.summary || '',
          actorId: actor.id,
          sessionId: requirementId ? kernel.repo.sessionIdOf(requirementId) : null,
          source: 'agent',
        })
        return {
          proposalId: row.id,
          action: row.action,
          status: row.status,
          summary: row.diff_json ? (JSON.parse(row.diff_json).summary || '') : '',
          next: '等待用户在本会话中回复「确认」，然后用 pmdesk_confirm_action 应用；确认前不会写入任何业务数据。',
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.tools.register({
      name: 'pmdesk_confirm_action',
      description:
        '应用一条待确认的 pmdesk 提案（用户在本会话明确确认后才可调用）。只接受 pending 提案；会被内核的权限与门禁再次校验。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          proposalId: { type: 'string', description: '待确认提案 id（PROP-...）' },
          note: { type: 'string', description: '用户确认时说的话，用于审计说明' },
        },
        required: ['proposalId'],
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
          return textResult(`已按确认应用 ${value.proposalId}（${value.action || '未知动作'}）：${value.status}`)
        },
      },
      async execute(args) {
        const kernel = await ready
        const actor = kernel.identity.resolveActor('pm')
        const row = kernel.repo.getProposal(args.proposalId)
        if (!row) throw new Error(`提案不存在：${args.proposalId}`)
        if (row.status !== 'pending') throw new Error(`提案已处理（当前状态：${row.status}），不能重复确认`)
        const applied = kernel.proposals.applyProposal({
          proposalId: args.proposalId,
          user: actor,
          role: 'pm',
          note: args.note || '',
        })
        return {
          proposalId: args.proposalId,
          action: applied.proposal.action,
          status: applied.proposal.status,
          summary: args.note || '',
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.tools.register({
      name: 'pmdesk_query',
      description: '只读查询 pmdesk：项目、需求、迭代、交付物、技能、提案、事件。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            enum: ['projects', 'project', 'requirements', 'requirement', 'iterations', 'iteration', 'deliverables', 'skills', 'proposals', 'events', 'outputs', 'meta'],
          },
          projectId: { type: 'string', description: '项目 id' },
          requirementId: REQUIREMENT_ID,
          iterationId: { type: 'string', description: '迭代 id，kind=iteration 时使用' },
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
          return { projects: kernel.projects.listProjects({ id: actor.id, role: actor.role }) }
        }
        if (args.kind === 'meta') {
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: '/meta', role: actor.role })
          return resp.body
        }
        const fallbackProjectId = args.projectId || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
        if (args.kind === 'project') {
          if (!fallbackProjectId) return { project: null }
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: `/projects/${fallbackProjectId}`, role: actor.role })
          if (resp.status !== 200) throw new Error(resp.body.error || '项目查询失败')
          return resp.body
        }
        if (args.kind === 'requirements') {
          if (!fallbackProjectId) return { requirements: [] }
          return { requirements: kernel.repo.listRequirements(fallbackProjectId, { limit }) }
        }
        if (args.kind === 'iterations') {
          if (!fallbackProjectId) return { iterations: [] }
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: `/projects/${fallbackProjectId}/iterations`, role: actor.role })
          if (resp.status !== 200) throw new Error(resp.body.error || '迭代查询失败')
          return resp.body
        }
        if (args.kind === 'iteration') {
          if (!args.iterationId) throw new Error('该查询需要 iterationId')
          const projectId = fallbackProjectId
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: `/projects/${projectId}/iterations/${args.iterationId}`, role: actor.role })
          if (resp.status !== 200) throw new Error(resp.body.error || '迭代查询失败')
          return resp.body
        }
        if (args.kind === 'deliverables') {
          if (!fallbackProjectId) return { deliverables: [] }
          const resp = await kernel.api.handleApi({
            method: 'GET', pathname: `/projects/${fallbackProjectId}/deliverables`,
            query: { limit: String(limit) }, role: actor.role,
          })
          if (resp.status !== 200) throw new Error(resp.body.error || '交付物查询失败')
          return resp.body
        }
        if (args.kind === 'skills') {
          const resp = await kernel.api.handleApi({
            method: 'GET', pathname: '/skills',
            query: fallbackProjectId ? { projectId: fallbackProjectId } : {}, role: actor.role,
          })
          return resp.body
        }
        if (!args.requirementId) throw new Error('该查询需要 requirementId')
        if (args.kind === 'outputs') {
          // Artifact files live in the session workspace; the model needs the
          // exact relPath before it can rewrite one.
          const files = await kernel.api.handleApi({
            method: 'GET',
            pathname: `/requirements/${args.requirementId}/outputs`,
            role: actor.role,
          })
          if (files.status !== 200) throw new Error(files.body.error || '产物查询失败')
          return { requirementId: args.requirementId, sessionId: files.body.sessionId, outputs: files.body.outputs }
        }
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

  // The host composes a default provider/model for sessions it creates; an
  // Agent made by this plugin must carry the same selection or every turn ends
  // with "has no provider/model".
  function agentOptionsFor(override) {
    try {
      if (override && override.provider && override.model) {
        return {
          provider: override.provider,
          model: override.model,
          ...override.reasoningEffort === undefined ? {} : { reasoningEffort: override.reasoningEffort },
        }
      }
      const selection = ctx.agentDefaultModel?.currentSelection?.()
      if (selection && selection.provider && selection.model) {
        return {
          provider: selection.provider,
          model: selection.model,
          ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort },
        }
      }
    } catch {
      /* fall through to the host default */
    }
    return undefined
  }

  // --- requirement <-> session ---------------------------------------------
  async function openSession(requirementId) {
    const kernel = await ready
    const req = kernel.repo.getRequirement(requirementId)
    if (!req) throw Object.assign(new Error('需求不存在'), { statusCode: 404 })
    const actor = kernel.identity.resolveActor('pm')
    const bound = kernel.repo.sessionIdOf(requirementId)
    const sessionId = bound || `pmdesk-${requirementId}`
    let materialized = null
    try {
      materialized = kernel.skills.materializeProject(req.project_id)
    } catch (error) {
      materialized = { error: error.message, skills: [] }
    }
    const cwd = kernel.skills.projectRoot(req.project_id)
    fs.mkdirSync(path.join(cwd, 'requirements', requirementId), { recursive: true })
    let handle = handles.get(sessionId)
    let modelOverride = null
    try {
      const row = kernel.db.get('SELECT model_override FROM requirement_sessions WHERE requirement_id = ?', requirementId)
      modelOverride = row && row.model_override ? JSON.parse(row.model_override) : null
    } catch {
      modelOverride = null
    }
    const agentOptions = agentOptionsFor(modelOverride)
    if (!handle) {
      if (ctx.sessions.get(sessionId)) {
        handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId, agentOptions })
      } else {
        try {
          handle = await ctx.agentLoop.createAgent(ctx, {
            sessionId,
            meta: { cwd },
            agentOptions,
          })
        } catch (error) {
          // A session written to the profile store can outlive the plugin fiber:
          // resume it instead of failing the whole workbench.
          if (/already exists/i.test(String((error && error.message) || ''))) {
            handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId, agentOptions })
          } else {
            throw error
          }
        }
      }
      handles.set(sessionId, handle)
    }
    if (!bound) kernel.repo.bindSession(requirementId, sessionId, actor.id)
    return {
      sessionId,
      reused: Boolean(bound),
      requirementId,
      projectId: req.project_id,
      cwd,
      skillCount: Array.isArray(materialized?.materialized) ? materialized.materialized.length : 0,
      materializeError: materialized?.error || null,
    }
  }

  function send(res, status, payload) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(payload))
  }

  function blocksToText(message) {
    const blocks = Array.isArray(message.content) ? message.content : []
    const texts = []
    const tools = []
    for (const block of blocks) {
      if (!block) continue
      if (block.type === 'text' && block.text) texts.push(block.text)
      if (block.type === 'tool-call' && block.name) tools.push(block.name)
    }
    if (texts.length) return texts.join('\n')
    if (tools.length) return `（调用工具 ${tools.join('、')}）`
    return ''
  }

  function messagesOf(session) {
    if (!session || typeof session.deriveMessages !== 'function') return []
    return session.deriveMessages()
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({
        id: message.id,
        role: message.role,
        text: blocksToText(message),
        source: message.source && message.source.kind ? message.source.kind : 'unknown',
      }))
      // The host appends its runtime reminder as a user message; the workbench
      // transcript shows the conversation, not that machinery.
      .filter((message) => message.text && !message.text.startsWith('<system-reminder>'))
  }

  function usageOf(session) {
    const totals = { inputTokens: 0, outputTokens: 0, responses: 0 }
    if (!session || typeof session.snapshotEvents !== 'function') return totals
    for (const event of session.snapshotEvents()) {
      if (event.type !== 'assistant/message') continue
      const usage = event.data && event.data.usage
      if (!usage) continue
      totals.inputTokens += Number(usage.inputTokens) || 0
      totals.outputTokens += Number(usage.outputTokens) || 0
      totals.responses += 1
    }
    return totals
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
          if (req.method === 'GET' && op === 'skills') {
            const kernel = await ready
            const requirementId = url.searchParams.get('requirementId')
            if (!requirementId) {
              send(res, 400, { error: '缺少 requirementId' })
              return
            }
            const requirement = kernel.repo.getRequirement(requirementId)
            if (!requirement) {
              send(res, 404, { error: '需求不存在' })
              return
            }
            send(res, 200, {
              requirementId,
              projectId: requirement.project_id,
              cwd: kernel.skills.projectRoot(requirement.project_id),
              skills: kernel.skills.sessionSkillFiles(requirement.project_id),
            })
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
          if (req.method === 'POST' && op === 'say') {
            let raw = ''
            for await (const chunk of req) raw += chunk
            const body = raw ? JSON.parse(raw) : {}
            if (!body.requirementId) {
              send(res, 400, { error: '缺少 requirementId' })
              return
            }
            const text = String(body.text || '').trim()
            if (!text) {
              send(res, 400, { error: '消息不能为空' })
              return
            }
            const info = await openSession(body.requirementId)
            const handle = handles.get(info.sessionId)
            if (!handle || !handle.agent || typeof handle.agent.followup !== 'function') {
              send(res, 500, { error: '会话尚未就绪，请稍后重试' })
              return
            }
            const stage = STAGE_LABELS[body.stage] || ''
            const prefix = stage ? `【环节：${stage}】` : ''
            try {
              handle.agent.followup({
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text: prefix + text }],
                source: { kind: 'user' },
              })
            } catch (error) {
              send(res, 500, { error: String((error && error.message) || error) })
              return
            }
            send(res, 200, {
              sessionId: info.sessionId,
              accepted: true,
              status: handle.agent.status,
            })
            return
          }
          if (req.method === 'GET' && op === 'messages') {
            const sessionId = url.searchParams.get('sessionId')
            if (!sessionId) {
              send(res, 400, { error: '缺少 sessionId' })
              return
            }
            const session = ctx.sessions.get(sessionId)
            if (!session) {
              send(res, 200, { sessionId, messages: [], exists: false })
              return
            }
            send(res, 200, {
              sessionId,
              exists: true,
              messages: messagesOf(session),
              usage: usageOf(session),
            })
            return
          }
          if (req.method === 'GET' && op === 'cost') {
            const kernel = await ready
            const requirementId = url.searchParams.get('requirementId')
            if (!requirementId) {
              send(res, 400, { error: '缺少 requirementId' })
              return
            }
            const rows = kernel.db.all('SELECT session_id FROM requirement_sessions WHERE requirement_id = ?', requirementId)
            const sessions = []
            let inputTokens = 0
            let outputTokens = 0
            for (const row of rows) {
              const session = ctx.sessions.get(row.session_id)
              const usage = usageOf(session)
              inputTokens += usage.inputTokens
              outputTokens += usage.outputTokens
              sessions.push({ sessionId: row.session_id, ...usage, live: Boolean(session) })
            }
            const inPrice = Number(process.env.PMDESK_PRICE_INPUT_USD || 0)
            const outPrice = Number(process.env.PMDESK_PRICE_OUTPUT_USD || 0)
            const cost = (inputTokens / 1e6) * inPrice + (outputTokens / 1e6) * outPrice
            send(res, 200, {
              requirementId,
              sessions,
              inputTokens,
              outputTokens,
              tokens: inputTokens + outputTokens,
              cost,
              priced: inPrice > 0 || outPrice > 0,
            })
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
