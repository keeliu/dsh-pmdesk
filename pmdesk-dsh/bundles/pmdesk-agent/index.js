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
import * as permission from './permission.mjs'
import {
  CONTEXT_PACK_KEY,
  contextPackProjection,
  diffNote,
  packMessageOf,
  pseudoPackOf,
  stageFromStatus,
} from './context-projection.mjs'
import * as memoryHarvestLib from './memory-harvest.mjs'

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
1. 写操作只能通过 pmdesk_propose_action 提交提案，动作必须来自封闭清单；清单外的动作会被拒绝。各动作的 payload 字段以 pmdesk_propose_action 工具的 description 为准（照抄字段名，不要自创中文键）。
2. 提案在用户确认前是 pending，不写任何持久化实体；不要声称已经保存。
3. 状态机、门禁、编号、优先级由代码执行，你只能读取它们的结论；不要推断某次流转一定成功。
4. 编号只在确认入池时分配，不可改、不可复用；待澄清箱里的需求没有编号。
5. 先用 pmdesk_query 读取需求现状与缺口，再决定下一步；一次只推进一个环节。
6. 澄清一次最多问 4 个问题，每题 2–4 个选项；提出方需要企业、部门、姓名、级别四项齐全。
7. 需要用户确认时明确说明「确认后才会写库」，不要用模糊措辞代替确认。
8. 确认有两种等效入口：用户在右栏卡片上点「确认」直接写库；用户在本会话回复「确认」时你调用 pmdesk_confirm_action，宿主审批通过才写库。两者只做一次，不要重复提交。
9. pmdesk_query 可查（kind 枚举）：projects / project / requirements / requirement / iterations / iteration / deliverables / knowledge / memory / applications / skills / proposals / events / outputs / meta / context / facts / features / impact / docs。
10. 项目、迭代、交付物与技能绑定都是只读事实；要创建项目或迭代、分配迭代、导出交付物，仍用 pmdesk_propose_action 提交提案。
11. 绑定到当前项目的技能已经物化到项目目录，按 DSH 技能目录正常调用；不要自行读取数据库或文件系统绕过工具。
12. 产物文档（Markdown）就在会话工作区的 outputs/ 下：用户在会话里确认过的内容，要用文件工具直接改写对应 .md（路径以 pmdesk_query kind=outputs 返回的 relPath 为准），改完用一句话说明改了哪几段；不要只复述结论，也不要声称已改而实际没写。
13. 产物文件不是业务事实：改 .md 只影响文档，不会改澄清字段、状态或分析版本；这些仍然只能通过提案 + 确认。
14. 用户在本会话里明确确认（「确认」「可以」「就这样」）时，调用 pmdesk_confirm_action 应用对应 pending 提案；用户没有明确确认时绝不调用，也不要替用户假设同意。该工具会触发宿主审批；审批被拒绝或取消时提案仍是 pending，如实转告用户，不要重试。
15. 待确认的澄清内容会实时显示在工作台右栏（标「待确认」）；确认后才写库，整份澄清确认入池后才分配需求编号，然后才进入需求分析。
16. 各环节先加载对应技能（pmdesk_skill，带上 requirementId），再提交提案：分析 → prd-analysis；流程图 → prd-visuals 或 archify；原型 → prd-prototype；说明书环节固定为 生成（prd-assemble）→ 质检（prd-quality）→ 发布，质检报告未通过时不得提交发布；评审前核对 → prd-quality；澄清用 prd-discovery（追问 grill-me / grilling），分析前可用 prd-context 读上下文。技能正文是该环节的结构与规则来源；未加载会被拒绝。
17. 只有 pmdesk_confirm_action 返回 applied 时才能说「已保存 / 已写库」；提案是 pending 时只能说「待确认」，工具报错时必须原样说明错误并给出下一步。不要凭推测宣称已保存——右侧预览是唯一事实来源，你说保存后用户会立刻去看。
18. 澄清开始前先看 pmdesk_query kind=requirement 返回的 attachments：非空时用 pmdesk_read_doc 按 relPath 逐份深读可提取正文的附件，提炼诉求要点与候选澄清问题；不可提取的附件（截图、.ppt 等）只以文件名作出处，不虚构正文。
19. 流程图与原型都由技能产出，且必须先读已确认分析再生成。流程图：basis.refs 的每一项都要能在当前分析中解析，并带上 analysisVersion；archify（或 prd-visuals）产出的自包含 HTML 随提案 html 字段提交。原型：先用 pmdesk_query kind=docs 查设计规范记忆文档索引（产品级传 applicationId），再用 pmdesk_read_doc 按 relPath 深读对应正文，然后按分析功能逐条组织页面，页面功能名不得超出分析，字段/状态/交互缺省从分析继承。生成被拒时（ANALYSIS_VERSION_STALE / PROTOTYPE_FUNCTION_UNKNOWN / FLOWCHART_BASIS_UNKNOWN）原样转述错误与定位，先补分析再重试。回复里说明本次使用的技能、版本与规范来源，不要声称自己写了文件。
20. 项目记忆是 markdown：索引在 kernel（project_memory_docs），正文在 <工作区>/项目画像|产品基线|设计规范|决策记录|术语表，产品（应用/中心/平台）级在 <工作区>/应用管理/<编号>/。分两层：项目记忆=项目画像、产品基线、设计规范、决策记录、术语表；产品记忆=产品基线、设计规范（项目级兜底）。整理时先用 pmdesk_query kind=knowledge 读取上传材料（含 readable/extractError 标注，正文截断的用 pmdesk_read_doc 按 relPath 深读；截图/PDF 无法提取正文，只以其文件名作出处），再用 pmdesk_query kind=memory 读取现状与 stale 状态（产品级传 applicationId；resolvedFrom=project 表示当前读到的是项目兜底稿），然后按类型加载技能（画像 prd-profile、项目基线 pmdesk-baseline 系统索引模式、产品基线 pmdesk-baseline 功能梳理模式、设计规范 prd-design-spec），生成正文后以 generate_memory_doc 提案提交；本轮列出的每一类都要各提交一份提案，全部提交完毕后才结束，不要只做第一类；产品级只允许 kind=baseline|design-spec，人工确认后内核才写文件，同一内容重复确认返回 MEMORY_UNCHANGED。需求分析与迭代管理前先读记忆文档，产品相关任务优先读该产品自己的基线/设计规范；未确认草稿不参与引用。不要直接改这些文件。
21. 预览类诉求优先走宿主侧栏：产物已落盘就用侧栏预览（HTML/Markdown/Word/PDF 都支持）；拿不到会话绑定时说明原因并给出「先在需求管理里打开一次会话」的下一步。
22. 项目知识库用 pmdesk_kb 只读查询（op=sources/search/pages/page/ask/askHistory/gaps/graph/coverage/jobs/job/ontology，projectId 缺省取当前项目）。Wiki 页面写操作只通过 pmdesk_propose_action 提案：publish_wiki_pages / request_wiki_compile / save_wiki_drafts / archive_wiki_page（payload 字段见工具 description）；这些动作都要先加载 pmdesk-wiki 技能；页面类型用封闭清单，正文结论必须能定位到引用（citations），问答只引用已发布页面，草稿不会进入检索与问答。页面是草稿时只能说「待发布」，不要声称已发布。
23. 需求分析相关环节开工前（分析、流程图、原型、说明书），先用 pmdesk_kb 检索知识库作为分析依据：op=search（按主题/应用/页面类型查源文档与已发布页面）与 op=pages（查已发布 Wiki 页面），必要时 op=ask 直接查结论、op=ontology 查实体/关系词表与能力问题。检索命中的结论纳入 analysis.description 与相关条目；分析结论与已发布页面冲突时，以已发布页面为准，并提示用户可发起 request_wiki_compile 更新页面或 archive_wiki_page 归档过期页面，不静默覆盖。知识库未覆盖的主题，如实说明并建议补充资料。op=ask 返回 synthesis 时仅依据 citations 综合并逐句标注 [C#]；covered 为 false 时如实回复未覆盖，不得给出无引用结论。
24. 会话事实沉淀走记忆事实链路：先加载 pmdesk-memory 技能，再用 pmdesk_query kind=facts / kind=memory 读取现状，把可定位来源的事实整理为候选条目，以 propose_memory_facts 提案提交；事实字段与来源契约以 pmdesk-memory 技能正文为准（session 来源必须 sessionId + messageId 或 turnId + 逐字 quote，implemented 必须带 requirement/baseline/code/manual 证据，规划与草稿只能写 assumption/pending）。提案确认后事实只是 proposed 待确认，最终确认/拒绝由用户在记忆确认台逐条决策，不要自行确认，也不要声称已写入记忆。`

const REQUIREMENT_ID = { type: 'string', description: '需求 id（R-...）' }

const ACTIONS = [
  'update_clarification',
  'confirm_requirement',
  'generate_analysis',
  'update_analysis',
  'generate_flowchart',
  'generate_prototype',
  'revise_prototype',
  'confirm_prototype',
  'generate_spec',
  'run_spec_quality',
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
  'publish_baseline',
  'generate_memory_doc',
  'propose_memory_facts',
  'publish_wiki_pages',
  'request_wiki_compile',
  'save_wiki_drafts',
  'archive_wiki_page',
]

// Compact per-action payload contracts. The prompt points at the tool
// description instead of carrying the schemas, so rules and tools cannot
// drift apart; the prompt-contract tests parse this block too.
const ACTION_PAYLOAD_DOCS = [
  'update_clarification：{"values":{"roles":"","goal":"","scope":"","boundary":"","acceptance":"","requester":{"enterprise":"","department":"","name":"","level":"high|middle|basic"},"involvedApps":["CRM"]}}；只填这一步谈到的字段。',
  'confirm_requirement：{}',
  'generate_analysis：{"analysis":{"description":"","flows":[""],"functions":[{"name":"动词+名词","acceptance":""}],"applicationDesigns":[{"name":"项目内应用名","summary":"","functions":[{"name":"","module":"","description":"","acceptance":"","fields":[{"name":"","type":"文本|数字|日期|枚举|金额|附件|布尔","required":true,"note":""}],"states":[{"name":"默认|校验失败|成功","description":""}],"interactions":[""]}],"rules":[""],"supportFunctions":[""]}],"integrationSystems":[{"system":"项目外系统名","direction":"入|出|双向","description":"","items":[{"name":"集成功能点","detail":""}]}],"rules":[""],"supportFunctions":[""],"integration":"","acceptance":[""],"diagramPlan":[{"type":"business|function|dataflow|architecture|sequence","title":"","scenario":"","refs":["functions:功能名"]}]}}；项目内应用写 applicationDesigns，清单外系统写 integrationSystems，范围以 kind=applications 为准；fields/states/interactions 是原型与说明书的直接来源。',
  'update_analysis：{"analysis":{…同上，只写要改的字段}}',
  'generate_flowchart：{"analysisVersion":1,"title":"图题","diagramType":"business|architecture|function|dataflow|sequence","basis":{"scenario":"这次生成所依据的业务场景（不少于10字）","refs":["flows:进入结算→查券","functions:查询可用优惠券"]},"steps":[{"name":"","kind":"start|step|decision|end|data|actor|system","note":"","lane":"角色或系统","branches":[{"label":"通过","steps":[{"name":"","kind":"step"}]}]}],"renderer":"prd-visuals|archify","html":"<可选：archify 产出的自包含 HTML，未产出则省略>"}',
  'generate_prototype：{"analysisVersion":1,"designSpec":{"applications":[{"name":"项目内应用名","sources":["应用目录/设计规范/设计规范.md"],"tokens":{"accent":"#2b6cff","text":"#1f2329","muted":"#646a73","background":"#f7f8fa","border":"#dee0e3","radius":"10px","fontFamily":"-apple-system","fontSize":"13px"}}]},"pages":[{"name":"页面名","app":"项目内应用名","module":"模块名（必填）","functions":["该页的功能说明"],"states":[{"name":"默认","description":""}],"interactions":[""]}]}；页面功能必须是当前分析中的功能名，说明/字段/状态/交互缺省时从分析继承。',
  'revise_prototype：{"instruction":"改什么"}',
  'confirm_prototype：{}',
  'generate_spec：{}',
  'run_spec_quality：{"specId":"SPEC-...（可选）","findings":[{"id":"","level":"blocker|warning|info","location":"","issue":"","action":""}]}',
  'publish_spec：{"specId":"SPEC-...（可选）"}',
  'start_review：{"reviewers":["姓名","姓名"]}（至少 2 人）',
  'add_annotation：{"section":"","content":"","suggestion":{"title":"","detail":"","expected":""}}',
  'close_suggestion：{"suggestionId":"SG-...","note":""}',
  'request_change：{"reason":"","content":""}',
  'advance_status：{"to":"目标状态（以 pmdesk_query kind=requirement 返回的状态为准）","note":"","effectiveAt":""}',
  'schedule：{"iterationId":"IT-..."}',
  'link_related：{"ids":["R-..."]}',
  'create_project：{"name":"","code":"（可选）","kind":"master_platform|subproject","parentProjectId":"subproject 时必填"}',
  'create_iteration：{"name":"","goal":"","startDate":"","endDate":"","capacityDays":0}',
  'assign_iteration：{"iterationId":"IT-..."}',
  'export_deliverable：{"kind":"交付物类型","id":"交付物 id","format":"markdown（可选）"}',
  'publish_baseline：{"projectId":"<项目 id>","name":"产品基线-YYYY-MM-DD.md","content":"<Markdown 正文>","basis":["<依据文件的 relPath 或需求编号>"],"applicationId":"<应用 id>（可选）"}',
  'generate_memory_doc：{"projectId":"<项目 id>","kind":"profile|baseline|design-spec|decision|glossary","applicationId":"<应用 id>（可选，仅 baseline|design-spec）","name":"","content":"<Markdown 正文>","basis":[],"skillVersion":"<可选>"}',
  'propose_memory_facts：{"projectId":"<项目 id>","facts":[{"scope":"project|product|user","kind":"profile|system-index|baseline|integration|design-spec|decision|glossary|preference|iteration","factType":"implemented|decided|constraint|term|preference|assumption|pending","statement":"","subject":"","predicate":"","object":"","confidence":0,"source":{}}]}；事实与来源契约以 pmdesk-memory 技能正文为准。',
  'publish_wiki_pages：{"projectId":"<项目 id>","pageIds":["WIKI-..."]}',
  'request_wiki_compile：{"projectId":"<项目 id>","sourceIds":["SRC-..."]?,"pageIds":["WIKI-..."]?,"applicationId":"<应用 id>"?}',
  'save_wiki_drafts：{"projectId":"<项目 id>","jobId":"<编译任务 id>（可选）","pages":[...]}',
  'archive_wiki_page：{"projectId":"<项目 id>","pageId":"WIKI-..."}',
]

// Registries shared with the prompt-contract tests: the prompt and the tool
// schemas must stay in lockstep with these lists.
export const QUERY_KINDS = [
  'projects', 'project', 'requirements', 'requirement', 'iterations', 'iteration',
  'deliverables', 'knowledge', 'memory', 'applications', 'skills', 'proposals',
  'events', 'outputs', 'meta', 'context', 'facts', 'features', 'impact', 'docs',
]

export const KB_OPS = [
  'sources', 'search', 'pages', 'page', 'ask', 'askHistory', 'gaps', 'graph',
  'coverage', 'jobs', 'job', 'ontology',
]

export const ACTION_NAMES = [...ACTIONS]

const PROJECT_SESSION_PREFIX = 'pmdesk-project-'

/** Project sessions embed a workspace hash; the project id is the part before it. */
function projectIdOfSession(sessionId) {
  const id = String(sessionId || '')
  if (!id.startsWith(PROJECT_SESSION_PREFIX)) return null
  return id.slice(PROJECT_SESSION_PREFIX.length).replace(/-ws-[0-9a-f]{8}$/i, '')
}

/** Strict pagination parameters: negative or non-numeric values are rejected. */
function parsePageArgs(args) {
  const parse = (value, name, min) => {
    if (value === undefined || value === null || value === '') return null
    const num = Number(value)
    if (!Number.isInteger(num) || num < min) {
      const error = new Error(`${name} 必须是非负整数（最小 ${min}）`)
      error.code = 'PAGE_PARAMETER_INVALID'
      throw error
    }
    return num
  }
  return {
    limit: parse(args.limit, 'limit', 1),
    offset: parse(args.offset, 'offset', 0),
  }
}

function assertProjectApp(kernel, projectId, applicationId) {
  if (!applicationId) return
  const app = kernel.db.get('SELECT id FROM applications WHERE id = ? AND project_id = ?', String(applicationId), projectId)
  if (!app) {
    const error = new Error(`应用 ${applicationId} 不属于当前项目`)
    error.code = 'APPLICATION_NOT_FOUND'
    throw error
  }
}

/** Stages that refuse a proposal until the matching skill was loaded in-session. */
const SKILL_GATES = {
  generate_analysis: { any: ['prd-analysis'], label: '需求分析' },
  update_analysis: { any: ['prd-analysis'], label: '需求分析' },
  generate_flowchart: { any: ['prd-visuals', 'archify'], label: '流程图' },
  generate_prototype: { any: ['prd-prototype'], label: '界面原型' },
  generate_spec: { any: ['prd-assemble'], label: '说明书' },
  run_spec_quality: { any: ['prd-quality'], label: '说明书质检' },
  generate_memory_doc: { any: ['prd-profile', 'prd-analysis', 'pmdesk-baseline', 'prd-design-spec'], label: '项目记忆' },
  propose_memory_facts: { any: ['pmdesk-memory'], label: '记忆事实' },
  publish_wiki_pages: { any: ['pmdesk-wiki'], label: 'Wiki 编译' },
  request_wiki_compile: { any: ['pmdesk-wiki'], label: 'Wiki 编译' },
  save_wiki_drafts: { any: ['pmdesk-wiki'], label: 'Wiki 编译' },
  archive_wiki_page: { any: ['pmdesk-wiki'], label: 'Wiki 编译' },
}

/** Skills whose bundle SKILL.md is the single source written over the pack copy. */
const ADAPTED_SKILLS = new Set(['prd-analysis', 'prd-visuals', 'prd-prototype', 'prd-quality', 'prd-assemble', 'pmdesk-baseline', 'prd-design-spec'])

function skillMarkdown(skill) {
  return [
    '---',
    `name: ${skill.name}`,
    `description: ${JSON.stringify(skill.description)}`,
    `whenToUse: ${JSON.stringify(skill.whenToUse)}`,
    `pack: ${SKILL_PACK.name}@${SKILL_PACK.version}`,
    '---',
    '',
    skill.content,
    '',
  ].join('\n')
}

/** Rewrite the materialized SKILL.md so the session reads the adapted rules. */
function syncAdaptedSkills(root) {
  let written = 0
  for (const skill of SKILLS) {
    if (!ADAPTED_SKILLS.has(skill.name)) continue
    const file = path.join(root, '.dsh', 'skills', skill.name, 'SKILL.md')
    if (!fs.existsSync(path.dirname(file))) continue
    try {
      fs.writeFileSync(file, skillMarkdown(skill), 'utf8')
      written += 1
    } catch {
      /* a read-only workspace keeps the pack copy */
    }
  }
  return written
}

const PROJECT_PROMPT_SECTION = `## pmdesk 知识库维护

你在 pmdesk 项目知识库会话里工作：把项目内散落的材料汇总成一份与实际情况一致的产品基线。

规则：
1. 先用 pmdesk_query（kind=knowledge）读取知识库材料：全部上传文档（产品基线、设计规范、功能清单、操作手册，含所属应用）、已上线需求的文档（需求分析、说明书、原型）与既有产品基线。材料较多时优先读最近更新的文件。
2. 产品基线只通过 pmdesk_propose_action（action=publish_baseline）提交，payload 字段以 pmdesk_propose_action 工具的 description 为准。清单外的动作会被拒绝。
3. 提案在用户确认前不落盘。不要声称已写入，也不要用文件工具绕过提案直接改产品基线目录。
4. 基线正文用 Markdown，结构建议：产品概览、应用与模块清单、已上线能力、关键业务流程、待完善与差异点、依据材料。只根据材料中能核实的事实写作，不确定的条目写「材料未覆盖」，不要编造。
5. 用户在会话里明确确认后，调用 pmdesk_confirm_action 应用提案；未明确确认时不要调用。
6. 需要补充材料时，告知用户应上传到设置 → 应用管理对应的文档类型，而不是自行推测。
7. Wiki 编译与维护：先加载 pmdesk-wiki 技能，用 pmdesk_kb 查源文档（op=sources/search）、页面（op=pages/page）与编译任务（op=jobs/job），按技能正文生成页面草稿，再以 publish_wiki_pages / request_wiki_compile / archive_wiki_page 提案提交；问答（op=ask）只引用已发布页面，源文档过期先标 stale 并请求增量重编译。`

const KNOWLEDGE_PROMPT_HINT = '知识库材料已按「上传文档 → 已上线需求 → 既有基线」的顺序列出；每份上传文档带 readable/extractError 标注，正文被截断（truncated=true）时用 pmdesk_read_doc 按 relPath 深读该文件；basis 请引用 relPath 或需求编号。'

function textResult(text) {
  return [{ type: 'text', text }]
}

function resultCountOf(value) {
  if (!value || typeof value !== 'object') return 0
  for (const key of ['items', 'pages', 'sources', 'citations', 'events', 'outputs', 'history', 'questions']) {
    if (Array.isArray(value[key])) return value[key].length
  }
  return 0
}

function emitToolCallEvent(kernel, { tool, projectId, requirementId, kind, op, limit, offset, resultCount, truncated, durationMs }) {
  if (!projectId) return
  try {
    kernel.db.logEvent({
      projectId,
      requirementId: requirementId || null,
      type: 'context-tool-call',
      message: `工具调用：${tool}${kind || op ? `（${kind || op}）` : ''}`,
      payload: {
        tool,
        kind: kind || '',
        op: op || '',
        limit: Number(limit) || 0,
        offset: Number(offset) || 0,
        resultCount: Number(resultCount) || 0,
        truncated: Boolean(truncated),
        durationMs: Number(durationMs) || 0,
      },
      actorId: null,
    })
  } catch {
    /* metrics must never break a tool call */
  }
}

export function apply(ctx) {
  const dataDir = resolveDataDir()
  fs.mkdirSync(dataDir, { recursive: true })
  process.env.PMDESK_DATA_DIR = dataDir
  if (!process.env.WORKBENCH_DB) process.env.WORKBENCH_DB = path.join(dataDir, 'workbench.db')

  const ready = import('@pmdesk/kernel')
  const handles = new Map()
  const composedAgents = new WeakSet()
  // Skill loads are per conversation (requirement or project), process-lifetime.
  const skillUsage = new Map()
  // Sessions whose agent is created before the binding row exists. The scope is
  // registered before create/resume so agent/created can compose in time.
  const pendingScopes = new Map()

  // The `pmdesk.contextPack` projection unit tracks which pack hash was last
  // injected and whether compaction shadowed it. The unit child activates only
  // when the host composes a projection registry (headless tests stay unaffected).
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['sessionProjections'], (projectionCtx) => {
        projectionCtx.sessionProjections.register(contextPackProjection())
      })
    } catch {
      /* host without the projection registry */
    }
  }

  function scopeOfRequirement(requirement) {
    if (!requirement) return null
    return {
      requirementId: requirement.id,
      code: requirement.code || null,
      title: requirement.title || '',
      projectId: requirement.project_id || null,
    }
  }

  function scopeText(scope) {
    return `${scope.code || scope.requirementId}「${scope.title || '（无标题）'}」（${scope.requirementId}）`
  }

  function scopeMismatch(kernel, scope, targetId, verb, statusCode = 400) {
    const target = targetId ? kernel.repo.getRequirement(targetId) : null
    const targetText = target ? `${target.code || target.id}「${target.title}」` : (targetId || '其它需求')
    const error = new Error(
      `本会话绑定需求是 ${scopeText(scope)}，不能对 ${targetText} ${verb}。请到该需求的会话中操作。`,
    )
    error.statusCode = statusCode
    error.code = 'REQUIREMENT_SCOPE_MISMATCH'
    return error
  }

  function usageKey(requirementId, projectId) {
    return requirementId ? `req:${requirementId}` : projectId ? `project:${projectId}` : ''
  }

  function traceFor(requirementId, projectId) {
    const merged = new Map()
    const projectMap = projectId ? skillUsage.get(usageKey(null, projectId)) : null
    if (projectMap) for (const [name, entry] of projectMap) merged.set(name, entry)
    const reqMap = requirementId ? skillUsage.get(usageKey(requirementId, null)) : null
    if (reqMap) for (const [name, entry] of reqMap) merged.set(name, entry)
    return [...merged.values()]
  }

  function requireSkills(action, requirementId, projectId) {
    const gate = SKILL_GATES[action]
    if (!gate) return traceFor(requirementId, projectId)
    const trace = traceFor(requirementId, projectId)
    if (trace.some((entry) => gate.any.includes(entry.slug))) return trace
    const error = new Error(`「${gate.label}」需要先在会话中加载技能 ${gate.any.join(' 或 ')}；请调用 pmdesk_skill（name、requirementId）后再提交提案。`)
    error.statusCode = 409
    error.code = 'SKILL_NOT_LOADED'
    throw error
  }

  // Permission presets (sandbox mode + approval policy) are a different service
  // from agent presets (session composition); see permission.serviceOf.
  function permissionService() {
    return permission.serviceOf(ctx)
  }

  function permissionCatalog() {
    return permission.catalog(permissionService())
  }

  function defaultPermissionPresetId() {
    return permission.defaultPreset(permissionService())
  }

  function sessionObjectOf(handle) {
    return handle && handle.agent && handle.agent.session ? handle.agent.session : null
  }

  function ownershipConflict(error) {
    return /already owned by an active write handle/i.test(String((error && error.message) || ''))
  }

  // The session log allows one write handle per id. When the host conversation
  // (or an earlier fiber) already drives this session, attach to its live agent
  // instead of opening a second writer.
  function liveAgentOf(sessionId) {
    try {
      const registry = typeof ctx.get === 'function' ? ctx.get('agents') : null
      const agent = registry && typeof registry.get === 'function' ? registry.get(sessionId) : null
      return agent || null
    } catch {
      return null
    }
  }

  function currentPreset(handle) {
    return permission.currentPreset(permissionService(), sessionObjectOf(handle))
  }

  async function selectPreset(handle, preset) {
    return permission.applyPreset(permissionService(), sessionObjectOf(handle), preset)
  }

  // Permission writes need the live Session object. Prefer the owned handle,
  // then the host session store, and only then reopen the requirement session.
  async function sessionForPermission(sessionId, requirementId) {
    const handle = handles.get(sessionId) || null
    const owned = sessionObjectOf(handle)
    if (owned) return { handle, session: owned }
    try {
      const candidate = ctx.sessions && typeof ctx.sessions.get === 'function' ? ctx.sessions.get(sessionId) : null
      if (candidate && candidate.events) return { handle, session: candidate }
    } catch {
      /* fall through to reopening the requirement session */
    }
    if (requirementId) {
      try {
        const info = await openSession(requirementId)
        const opened = handles.get(info.sessionId) || null
        const session = sessionObjectOf(opened)
        if (session) return { handle: opened, session }
      } catch {
        /* the caller reports PERMISSION_SESSION_MISSING */
      }
    }
    return { handle, session: null }
  }

  // Prompt, skills and tools belong to the requirement's agent only: a plain
  // host session must not see pmdesk tools. Registering them in setup makes
  // every contribution unwind with the agent.
  function composeAgent(agentCtx, agent, options = {}) {
    if (agent) {
      if (composedAgents.has(agent)) return
      composedAgents.add(agent)
    }
    const projectMode = options.mode === 'project'
    const scope = projectMode ? null : (options.requirement || null)
    const boundRequirementId = scope ? scope.requirementId : null
    const sessionId = agent && agent.id ? String(agent.id) : null
    const defaultProjectId = options.projectId || (scope && scope.projectId) || null
    // --- prompt -------------------------------------------------------------
    const promptText = projectMode
      ? PROJECT_PROMPT_SECTION
      : scope
        ? `${PROMPT_SECTION}\n\n## 本会话绑定需求\n\n- 需求：${scopeText(scope)}\n- 项目：${scope.projectId || '（未记录）'}\n- pmdesk_query / pmdesk_skill / pmdesk_propose_action / pmdesk_confirm_action 默认只对这条需求生效；指向其它需求的调用会被拒绝。\n- 需要处理其它需求时，提示用户回到需求管理打开那条需求的会话；不要在本会话里代做。\n- 需求现状（状态、缺口、字段）以 pmdesk_query kind=requirement 的结果为准。`
        : PROMPT_SECTION
    agentCtx.effect(() =>
      agentCtx.systemPrompt.section({
        name: projectMode ? 'pmdesk:knowledge' : 'pmdesk:workbench',
        order: 1200,
        text: promptText,
        interpolate: false,
      }),
    )

    // --- context pack injection ---------------------------------------------
    // Append the deterministic kernel context pack as a `pmdesk-memory` user
    // message when the current pack differs from the last injected one (or the
    // last injection was compacted away). Same hash + not shadowed → skip.
    agentCtx.effect(() =>
      agentCtx.on('agent/pre-step', async (payload, next) => {
        const decision = await next()
        if (!decision || decision.kind !== 'enter') return decision
        try {
          const kernel = await ready
          const sessionId = payload.agent && payload.agent.id ? String(payload.agent.id) : ''
          if (!sessionId) return decision
          let mode = 'requirement'
          let projectId = null
          let requirementId = null
          let stage = ''
          const bound = kernel.repo.requirementOfSession(sessionId)
          if (bound) {
            projectId = bound.projectId
            requirementId = bound.requirementId
            stage = stageFromStatus(bound.status)
          } else if (sessionId.startsWith(PROJECT_SESSION_PREFIX)) {
            const candidate = projectIdOfSession(sessionId)
            const project = candidate ? kernel.db.get('SELECT id FROM projects WHERE id = ?', candidate) : null
            if (!project) return decision
            projectId = project.id
            mode = 'project'
          } else {
            return decision
          }
          const pack = kernel.contextPack.buildContextPack({ projectId, requirementId, mode, stage })
          let prior = null
          try {
            const projections = ctx.sessionProjections
            const session = payload.agent && payload.agent.session ? payload.agent.session : null
            if (projections && session && typeof projections.snapshot === 'function') {
              const snap = projections.snapshot(session)
              prior = (snap && snap.values && snap.values[CONTEXT_PACK_KEY]) || null
            }
          } catch {
            prior = null
          }
          const actor = kernel.identity.resolveActor('pm')
          const packHash = pack.packHash
          const sameHash = Boolean(prior && prior.packHash === packHash)
          const shadowed = Boolean(prior && prior.shadowed)
          if (sameHash && !shadowed) {
            try {
              kernel.db.logEvent({
                projectId,
                requirementId,
                type: 'context-pack-skipped',
                message: `上下文包未变化，跳过注入（${pack.scene}）`,
                payload: { packHash: packHash.slice(0, 12), scene: pack.scene, mode, requirementId },
                actorId: actor.id,
              })
            } catch {
              /* metrics must never block a turn */
            }
            return decision
          }
          let diffText = ''
          if (prior && prior.packHash) {
            const previous = pseudoPackOf(prior.refs)
            if (previous) {
              try {
                diffText = diffNote(kernel.contextPack.diffContextPacks(previous, pack))
              } catch {
                diffText = ''
              }
            }
          }
          const metricPayload = {
            packHash: packHash.slice(0, 12),
            scene: pack.scene,
            mode,
            requirementId,
            chars: pack.text ? [...pack.text].length : 0,
            truncated: Boolean(pack.truncated),
            omittedRefs: Array.isArray(pack.omittedRefs) ? pack.omittedRefs.length : 0,
            previousHash: prior && prior.packHash ? prior.packHash.slice(0, 12) : null,
            shadowed,
          }
          try {
            kernel.db.logEvent({
              projectId,
              requirementId,
              type: prior && prior.packHash ? 'context-pack-rebuilt' : 'context-pack-built',
              message: prior && prior.packHash ? `重建上下文包（${pack.scene}）` : `构建上下文包（${pack.scene}）`,
              payload: metricPayload,
              actorId: actor.id,
            })
          } catch {
            /* metrics must never block a turn */
          }
          const packMessage = packMessageOf(pack, requirementId, diffText)
          try {
            kernel.db.logEvent({
              projectId,
              requirementId,
              type: 'context-pack-injected',
              message: `上下文包已注入（${pack.scene}）`,
              payload: {
                packHash: packHash.slice(0, 12),
                scene: pack.scene,
                mode,
                requirementId,
                chars: pack.text ? [...pack.text].length : 0,
                truncated: Boolean(pack.truncated),
                omittedRefs: Array.isArray(pack.omittedRefs) ? pack.omittedRefs.length : 0,
              },
              actorId: actor.id,
            })
          } catch {
            /* metrics must never block a turn */
          }
          return { ...decision, messages: [...(decision.messages || []), packMessage] }
        } catch (error) {
          try {
            const kernel = await ready
            const actor = kernel.identity.resolveActor('pm')
            const sessionId = payload.agent && payload.agent.id ? String(payload.agent.id) : ''
            const bound = sessionId ? kernel.repo.requirementOfSession(sessionId) : null
            kernel.db.logEvent({
              projectId: bound ? bound.projectId : null,
              requirementId: bound ? bound.requirementId : null,
              type: 'context-pack-failed',
              message: '上下文包注入失败',
              payload: { error: String((error && error.message) || error) },
              actorId: actor.id,
            })
          } catch {
            /* never throw into the turn */
          }
          return decision
        }
      }),
    )

    // --- skills -------------------------------------------------------------
    // The agent-loop context does not inject `skills`, so a direct
    // `agentCtx.skills` access throws "cannot get property ... without inject".
    // Mounting a consumer plugin that declares the dependency files the
    // registrations into this agent's skill layer and unwinds with the agent.
    agentCtx.inject(['skills'], (skillCtx) => {
      for (const skill of SKILLS) {
        skillCtx.effect(() =>
          skillCtx.skills.register({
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
    })

    // --- tools --------------------------------------------------------------
    agentCtx.effect(() =>
      agentCtx.tools.register({
      name: 'pmdesk_propose_action',
      description: [
        '提交一条 pmdesk 提案（待用户确认才写库）。动作必须在封闭清单内，payload 按下列字段契约填写（照抄字段名，不要自创中文键；只写本次要改的字段）：',
        ...ACTION_PAYLOAD_DOCS,
      ].join('\n'),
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
        const requirementId = args.requirementId || boundRequirementId || null
        const projectOnly = args.action === 'create_project' ||
          (['publish_baseline', 'generate_memory_doc', 'propose_memory_facts', 'publish_wiki_pages', 'request_wiki_compile', 'save_wiki_drafts', 'archive_wiki_page'].includes(args.action) &&
            Boolean(args.payload && args.payload.projectId))
        if (!requirementId && !projectOnly) {
          throw new Error('该动作需要 requirementId')
        }
        if (scope && requirementId && requirementId !== boundRequirementId && !projectOnly) {
          throw scopeMismatch(kernel, scope, requirementId, '提交提案')
        }
        const requirement = requirementId ? kernel.repo.getRequirement(requirementId) : null
        const gateProjectId = requirement ? requirement.project_id : (defaultProjectId || (args.payload && args.payload.projectId) || null)
        const trace = requireSkills(args.action, requirementId, gateProjectId)
        // Tool-call arguments are frozen by the host; never assign back into
        // `args`. Build the audited payload in a local variable instead.
        let proposalPayload = args.payload || {}
        if ((args.action === 'generate_prototype' || args.action === 'generate_flowchart') && trace.length) {
          proposalPayload = { ...proposalPayload, skillTrace: trace }
        } else if ((args.action === 'generate_analysis' || args.action === 'update_analysis') && trace.length) {
          const analysis = proposalPayload.analysis && typeof proposalPayload.analysis === 'object' ? proposalPayload.analysis : {}
          proposalPayload = { ...proposalPayload, analysis: { ...analysis, skillTrace: trace } }
        }
        const sessionProjectId = defaultProjectId || (proposalPayload && proposalPayload.projectId) || null
        const row = kernel.repo.createProposal({
          requirementId,
          action: args.action,
          payload: proposalPayload,
          summary: args.summary || '',
          actorId: actor.id,
          sessionId: requirementId
            ? kernel.repo.sessionIdOf(requirementId)
            : (sessionProjectId ? kernel.workspace.sessionIdForProject(sessionProjectId) : null),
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

  agentCtx.effect(() =>
    agentCtx.tools.register({
      name: 'pmdesk_confirm_action',
      description:
        '应用一条待确认的 pmdesk 提案（用户在本会话明确确认后才可调用）。只接受 pending 提案；调用会触发宿主审批，审批不通过不会写库；写库前还会被内核的权限与门禁再次校验。',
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
        if (scope && row.requirement_id && row.requirement_id !== boundRequirementId) {
          throw scopeMismatch(kernel, scope, row.requirement_id, '确认提案', 409)
        }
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

  agentCtx.effect(() =>
    agentCtx.tools.register({
      name: 'pmdesk_skill',
      description:
        '加载 pmdesk 技能正文到本会话，并记入当前需求/项目的技能使用记录。写分析、流程图、原型、说明书前必须先加载对应技能；未加载的提案会被拒绝。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', enum: SKILLS.map((skill) => skill.name), description: '技能名' },
          requirementId: REQUIREMENT_ID,
          projectId: { type: 'string', description: '项目 id；缺省取需求所属项目或当前项目' },
        },
        required: ['name'],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            version: { type: 'string' },
            content: { type: 'string' },
          },
        },
        render(_args, value) {
          return textResult(value.content)
        },
      },
      async execute(args) {
        const kernel = await ready
        const skill = SKILLS.find((item) => item.name === args.name)
        if (!skill) throw new Error(`未知技能：${args.name}`)
        if (scope && args.requirementId && args.requirementId !== boundRequirementId) {
          throw scopeMismatch(kernel, scope, args.requirementId, '加载技能')
        }
        const requirementId = args.requirementId || boundRequirementId || null
        let projectId = args.projectId || defaultProjectId || null
        if (requirementId) {
          const requirement = kernel.repo.getRequirement(requirementId)
          if (!requirement) throw Object.assign(new Error('需求不存在'), { statusCode: 404 })
          projectId = requirement.project_id
        } else if (!projectId) {
          projectId = kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id || null
        }
        const key = usageKey(requirementId, projectId)
        if (!key) throw new Error('需要 requirementId 或 projectId')
        const entry = {
          slug: skill.name,
          pack: `${SKILL_PACK.name}@${SKILL_PACK.version}`,
          version: SKILL_PACK.version,
          at: new Date().toISOString(),
          ...(sessionId ? { sessionId } : {}),
        }
        const map = skillUsage.get(key) || new Map()
        map.set(skill.name, entry)
        skillUsage.set(key, map)
        try {
          const actor = kernel.identity.resolveActor('pm')
          kernel.db.logEvent({
            projectId,
            requirementId,
            type: 'skill-loaded',
            message: `加载技能 ${skill.name}`,
            payload: entry,
            actorId: actor.id,
          })
        } catch {
          /* the event log is diagnostics, not a write precondition */
        }
        return { name: skill.name, version: SKILL_PACK.version, content: skill.content }
      },
    }),
  )

  agentCtx.effect(() =>
    agentCtx.tools.register({
      name: 'pmdesk_query',
      description:
        '只读查询 pmdesk：项目、需求、迭代、交付物、技能、提案、事件、场景上下文包（context）、记忆事实（facts）、功能索引（features）、影响预检（impact）、记忆文档索引（docs）。列表类结果带分页信封（items/total/limit/offset/nextOffset/truncated），可用 offset 取后续页；记忆文档正文用 pmdesk_read_doc 深读。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            enum: QUERY_KINDS,
          },
          projectId: { type: 'string', description: '项目 id' },
          requirementId: REQUIREMENT_ID,
          iterationId: { type: 'string', description: '迭代 id，kind=iteration 时使用' },
          applicationId: { type: 'string', description: '应用 id：kind=memory 读取该应用产品基线与设计规范；kind=facts/features/docs 按应用过滤（必须属于当前项目）' },
          scope: { type: 'string', description: 'kind=facts 范围过滤：project|product|user（默认 project；product 必须同时传 applicationId）' },
          factKind: { type: 'string', description: 'kind=facts 事实类别过滤（decision/integration/baseline/glossary/iteration 等）' },
          factType: { type: 'string', description: 'kind=facts 事实类型过滤（decided/implemented/pending/assumption 等）' },
          status: { type: 'string', description: 'kind=facts 状态（默认 confirmed，可 proposed/active）；kind=features 状态（默认 implemented，all=全部）' },
          module: { type: 'string', description: 'kind=features 模块过滤' },
          keyword: { type: 'string', description: 'kind=facts/features 关键词过滤' },
          docKind: { type: 'string', description: 'kind=docs 记忆文档类型过滤（profile/baseline/design-spec/facts 等）' },
          limit: { type: 'number', description: '返回条数上限，默认 20，最大 100' },
          offset: { type: 'number', description: '分页偏移，默认 0' },
          diff: { type: 'boolean', description: 'kind=context 时同时返回相对上次注入包的差异' },
        },
        required: ['kind'],
      },
      output: {
        schema: { type: 'object' },
        render(_args, value) {
          return textResult(JSON.stringify(value))
        },
      },
      async execute(args) {
        const kernel = await ready
        const started = Date.now()
        const eventRequirementId = args.requirementId || boundRequirementId || null
        const eventProjectId = args.projectId || defaultProjectId
          || (eventRequirementId ? kernel.repo.getRequirement(eventRequirementId)?.project_id : null)
          || null
        const result = await (async () => {
        const actor = kernel.identity.resolveActor('pm')
        const page = parsePageArgs(args)
        const limit = page.limit === null ? 20 : Math.min(page.limit, 100)
        const offset = page.offset || 0
        const queryRequirementId = args.requirementId || boundRequirementId || null
        if (args.kind === 'projects') {
          return { projects: kernel.projects.listProjects({ id: actor.id, role: actor.role }) }
        }
        if (args.kind === 'meta') {
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: '/meta', role: actor.role })
          return resp.body
        }
        const requirementProjectId = queryRequirementId
          ? kernel.repo.getRequirement(queryRequirementId)?.project_id
          : null
        const fallbackProjectId = args.projectId || defaultProjectId || requirementProjectId || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
        if (args.kind === 'project') {
          if (!fallbackProjectId) return { project: null }
          const resp = await kernel.api.handleApi({ method: 'GET', pathname: `/projects/${fallbackProjectId}`, role: actor.role })
          if (resp.status !== 200) throw new Error(resp.body.error || '项目查询失败')
          return resp.body
        }
        if (args.kind === 'requirements') {
          if (!fallbackProjectId) return { requirementId: boundRequirementId, requirements: [] }
          const requirements = kernel.repo.listRequirements(fallbackProjectId, { limit }).map((row) => ({
            ...row,
            current: Boolean(boundRequirementId) && row.id === boundRequirementId,
          }))
          return { requirementId: boundRequirementId, requirements }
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
        if (args.kind === 'knowledge') {
          const projectId = args.projectId || defaultProjectId || fallbackProjectId
          if (!projectId) return { knowledge: null }
          const resp = await kernel.api.handleApi({
            method: 'GET', pathname: `/projects/${projectId}/knowledge`,
            query: { text: '1', budget: '140000' }, role: actor.role,
          })
          if (resp.status !== 200) throw new Error(resp.body.error || '知识库查询失败')
          return Object.assign({}, resp.body, { hint: KNOWLEDGE_PROMPT_HINT })
        }
        if (args.kind === 'memory') {
          const projectId = args.projectId || defaultProjectId || fallbackProjectId
          if (!projectId) return { memory: null }
          const snapshot = kernel.memory.memorySnapshot(projectId, {
            withContent: true,
            applicationId: args.applicationId || null,
          })
          return Object.assign({}, snapshot, {
            hint: '项目记忆：项目画像（prd-profile 收集基本信息/干系人/应用范围）、产品基线（项目级=全项目系统索引：版本状态/简介/关联系统/架构图；产品级=已实现功能清单与集成关系，每条事实带来源出处）、设计规范（按端类型分区）。'
              + '产品级传 applicationId 读取，只有产品基线与设计规范；未单独生成时 resolvedFrom=project、fallback=true，表示当前读到的是项目级兜底稿。'
              + '需求分析与迭代管理都应先读它们；status=stale 表示依据已更新，可提示用户重新整理。',
          })
        }
        if (args.kind === 'context') {
          let projectId = null
          let requirementId = queryRequirementId
          let mode = 'requirement'
          let stage = ''
          if (requirementId) {
            const req = kernel.repo.getRequirement(requirementId)
            if (!req) throw new Error('需求不存在')
            projectId = req.project_id
            stage = stageFromStatus(req.status)
          } else if (sessionId && sessionId.startsWith(PROJECT_SESSION_PREFIX)) {
            const candidate = projectIdOfSession(sessionId)
            const project = candidate ? kernel.db.get('SELECT id FROM projects WHERE id = ?', candidate) : null
            if (!project) throw new Error('该查询需要 requirementId（本会话或参数）')
            projectId = project.id
            mode = 'project'
          } else {
            throw new Error('该查询需要 requirementId（本会话或参数）')
          }
          const pack = kernel.contextPack.buildContextPack({ projectId, requirementId, mode, stage })
          const result = {
            packHash: pack.packHash,
            projectId,
            requirementId,
            mode: pack.mode,
            stage: pack.stage,
            scene: pack.scene,
            budget: pack.budget,
            truncated: pack.truncated,
            omittedRefs: pack.omittedRefs || [],
            gaps: pack.gaps || [],
            text: pack.text,
          }
          if (args.diff) {
            let prior = null
            try {
              const projections = ctx.sessionProjections
              const session = ctx.sessions && typeof ctx.sessions.get === 'function' ? ctx.sessions.get(sessionId) : null
              if (projections && session && typeof projections.snapshot === 'function') {
                const snap = projections.snapshot(session)
                prior = (snap && snap.values && snap.values[CONTEXT_PACK_KEY]) || null
              }
            } catch {
              prior = null
            }
            if (prior && prior.packHash) {
              result.previousHash = prior.packHash
              const previous = pseudoPackOf(prior.refs)
              if (previous) result.diff = kernel.contextPack.diffContextPacks(previous, pack)
            }
          }
          return result
        }
        if (args.kind === 'docs') {
          const projectId = args.projectId || defaultProjectId || fallbackProjectId
          if (!projectId) return { items: [], total: 0, limit, offset, nextOffset: null, truncated: false }
          try {
            return kernel.memory.memoryDocsIndex(projectId, {
              kind: args.docKind || '',
              applicationId: args.applicationId || '',
              limit,
              offset,
            })
          } catch (error) {
            throw new Error(error.message || '记忆文档索引查询失败')
          }
        }
        if (args.kind === 'facts') {
          const projectId = args.projectId || defaultProjectId || fallbackProjectId
          if (!projectId) return { items: [], total: 0, limit, offset, nextOffset: null, truncated: false }
          assertProjectApp(kernel, projectId, args.applicationId)
          const scope = String(args.scope || 'project')
          if (scope === 'product' && !args.applicationId) throw new Error('kind=facts 传 scope=product 时必须提供 applicationId')
          const resp = await kernel.api.handleApi({
            method: 'GET',
            pathname: `/projects/${projectId}/memory/facts`,
            query: {
              scope,
              applicationId: args.applicationId || '',
              kind: args.factKind || '',
              factType: args.factType || '',
              status: args.status || 'confirmed',
              keyword: args.keyword || '',
              limit: String(limit),
              offset: String(offset),
            },
            role: actor.role,
          })
          if (resp.status !== 200) throw new Error(resp.body.error || '事实查询失败')
          return {
            ...resp.body,
            items: resp.body.items.map((item) => ({ ...item, citable: kernel.memoryFacts.isCitableFact(item) })),
          }
        }
        if (args.kind === 'features') {
          const projectId = args.projectId || defaultProjectId || fallbackProjectId
          if (!projectId) return { items: [], total: 0, limit, offset, nextOffset: null, truncated: false }
          assertProjectApp(kernel, projectId, args.applicationId)
          const status = String(args.status || 'implemented')
          return kernel.featureIndex.queryFeatures(projectId, {
            applicationId: args.applicationId || null,
            module: args.module || '',
            status: status === 'all' ? '' : status,
            keyword: args.keyword || '',
            limit,
            offset,
          })
        }
        if (args.kind === 'impact') {
          const projectId = args.projectId || defaultProjectId || fallbackProjectId
          if (!projectId) return { applications: [], gaps: [], keywords: [], kbHits: [] }
          assertProjectApp(kernel, projectId, args.applicationId)
          try {
            return kernel.impact.impactPrecheck(projectId, {
              requirementId: queryRequirementId,
              applicationIds: args.applicationId ? [args.applicationId] : [],
            })
          } catch (error) {
            throw new Error(error.message || '影响预检失败')
          }
        }
        if (args.kind === 'applications') {
          if (!fallbackProjectId) return { applications: [], global: [] }
          const resp = await kernel.api.handleApi({
            method: 'GET', pathname: `/projects/${fallbackProjectId}/applications`, role: actor.role,
          })
          if (resp.status !== 200) throw new Error(resp.body.error || '应用清单查询失败')
          return resp.body
        }
        if (args.kind === 'skills') {
          const resp = await kernel.api.handleApi({
            method: 'GET', pathname: '/skills',
            query: fallbackProjectId ? { projectId: fallbackProjectId } : {}, role: actor.role,
          })
          return resp.body
        }
        if (!queryRequirementId) throw new Error('该查询需要 requirementId')
        if (args.kind === 'outputs') {
          // Artifact files live in the session workspace; the model needs the
          // exact relPath before it can rewrite one.
          const files = await kernel.api.handleApi({
            method: 'GET',
            pathname: `/requirements/${queryRequirementId}/outputs`,
            role: actor.role,
          })
          if (files.status !== 200) throw new Error(files.body.error || '产物查询失败')
          return { requirementId: queryRequirementId, sessionId: files.body.sessionId, outputs: files.body.outputs }
        }
        const resp = await kernel.api.handleApi({ method: 'GET', pathname: `/requirements/${queryRequirementId}`, role: actor.role })
        if (resp.status !== 200) throw new Error(resp.body.error || '需求查询失败')
        if (args.kind === 'requirement') return resp.body
        if (args.kind === 'proposals') return { proposals: resp.body.proposals, pending: resp.body.pending }
        if (args.kind === 'events') return { events: resp.body.events }
        throw new Error(`未知查询类型：${args.kind}`)
        })()
        emitToolCallEvent(kernel, {
          tool: 'pmdesk_query',
          projectId: eventProjectId,
          requirementId: eventRequirementId,
          kind: String(args.kind || ''),
          limit: parsePageArgs(args).limit,
          offset: parsePageArgs(args).offset,
          resultCount: resultCountOf(result),
          truncated: Boolean(result && result.truncated),
          durationMs: Date.now() - started,
        })
        return result
      },
    }),
  )

  agentCtx.effect(() =>
    agentCtx.tools.register({
      name: 'pmdesk_kb',
      description:
        '只读查询项目知识库：源文档（sources）、全文检索（search）、Wiki 页面（pages/page）、知识问答（ask）、问答历史（askHistory）、缺口清单（gaps）、知识图谱（graph）、覆盖率（coverage）、编译任务（jobs/job）、领域本体（ontology，实体/关系受控词表与能力问题）。写操作（发页面草稿、请求编译、归档页面）必须走 pmdesk_propose_action。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          op: {
            type: 'string',
            enum: KB_OPS,
            description: '操作类型',
          },
          projectId: { type: 'string', description: '项目 id，缺省取当前项目' },
          q: { type: 'string', description: 'op=search 的关键词；op=pages 按标题过滤；op=graph 作图谱种子节点' },
          question: { type: 'string', description: 'op=ask 的提问（不少于 4 字）' },
          pageId: { type: 'string', description: 'Wiki 页面 id（WIKI-...），op=page 时使用' },
          jobId: { type: 'string', description: '编译任务 id（JOB-...），op=job 时使用' },
          applicationId: { type: 'string', description: '应用 id，按应用过滤来源/页面/问答' },
          origin: { type: 'string', description: '来源过滤：upload|output|memory|link|screenshot（op=sources/search）' },
          status: { type: 'string', description: '状态过滤（op=sources/jobs/pages/gaps 各自的状态枚举）' },
          pageType: { type: 'string', description: 'Wiki 页面类型过滤（op=pages/search）' },
          limit: { type: 'number', description: '返回条数上限，默认 20' },
        },
        required: ['op'],
      },
      output: {
        schema: {
          type: 'object',
          description: 'op=ask 时含 answer/citations/confidence/covered/gaps 与 synthesis{allowed,citationIds,instruction}；综合回答时仅依据 citations 并逐句标注 [C#]，covered 为 false 时如实回复未覆盖。',
        },
        render(_args, value) {
          return textResult(JSON.stringify(value))
        },
      },
      async execute(args) {
        const kernel = await ready
        const started = Date.now()
        const eventProjectId = args.projectId || defaultProjectId
          || (boundRequirementId ? kernel.repo.getRequirement(boundRequirementId)?.project_id : null)
          || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
          || null
        const result = await (async () => {
        const actor = kernel.identity.resolveActor('pm')
        const limit = Math.min(Number(args.limit) || 20, 100)
        const requirementProjectId = boundRequirementId
          ? kernel.repo.getRequirement(boundRequirementId)?.project_id
          : null
        const projectId = args.projectId || defaultProjectId || requirementProjectId
          || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
          || null
        if (!projectId) throw new Error('需要 projectId 或已绑定项目')
        const get = async (pathname, query = {}) => {
          const resp = await kernel.api.handleApi({ method: 'GET', pathname, query, role: actor.role })
          if (resp.status !== 200) throw new Error(resp.body.error || `知识库查询失败（${pathname}）`)
          return resp.body
        }
        if (args.op === 'sources') {
          return get(`/projects/${projectId}/knowledge/sources`, {
            origin: args.origin || '',
            applicationId: args.applicationId || '',
            status: args.status || '',
          })
        }
        if (args.op === 'search') {
          return get(`/projects/${projectId}/knowledge/search`, {
            q: args.q || '',
            applicationId: args.applicationId || '',
            pageType: args.pageType || '',
            origin: args.origin || '',
            limit: String(limit),
          })
        }
        if (args.op === 'pages') {
          return get(`/projects/${projectId}/wiki/pages`, {
            status: args.status || '',
            pageType: args.pageType || '',
            applicationId: args.applicationId || '',
            q: args.q || '',
          })
        }
        if (args.op === 'page') {
          if (!args.pageId) throw new Error('op=page 需要 pageId')
          return get(`/projects/${projectId}/wiki/pages/${args.pageId}`)
        }
        if (args.op === 'ask') {
          const question = String(args.question || '').trim()
          if (question.length < 4) throw new Error('op=ask 需要不少于 4 字的问题')
          const resp = await kernel.api.handleApi({
            method: 'POST',
            pathname: `/projects/${projectId}/knowledge/ask`,
            body: { question, applicationId: args.applicationId || null },
            role: actor.role,
          })
          if (resp.status !== 200) throw new Error(resp.body.error || '知识问答失败')
          return resp.body
        }
        if (args.op === 'askHistory') {
          return get(`/projects/${projectId}/knowledge/ask/history`, { limit: String(limit) })
        }
        if (args.op === 'gaps') {
          return get(`/projects/${projectId}/knowledge/gaps`, { status: args.status || '' })
        }
        if (args.op === 'graph') {
          return get(`/projects/${projectId}/knowledge/graph`, {
            seed: args.q || '',
            depth: String(Math.min(limit, 10)),
          })
        }
        if (args.op === 'coverage') {
          return get(`/projects/${projectId}/knowledge/coverage`)
        }
        if (args.op === 'jobs') {
          return get(`/projects/${projectId}/wiki/jobs`, { status: args.status || '' })
        }
        if (args.op === 'job') {
          if (!args.jobId) throw new Error('op=job 需要 jobId')
          return get(`/projects/${projectId}/wiki/jobs/${args.jobId}`)
        }
        if (args.op === 'ontology') {
          return get(`/projects/${projectId}/knowledge/ontology`)
        }
        throw new Error(`未知操作：${args.op}`)
        })()
        emitToolCallEvent(kernel, {
          tool: 'pmdesk_kb',
          projectId: eventProjectId,
          requirementId: boundRequirementId || null,
          op: String(args.op || ''),
          limit: Math.min(Number(args.limit) || 20, 100),
          offset: 0,
          resultCount: resultCountOf(result),
          truncated: Boolean(result && result.truncated),
          durationMs: Date.now() - started,
        })
        return result
      },
    }),
  )

  agentCtx.effect(() =>
    agentCtx.tools.register({
      name: 'pmdesk_read_doc',
      description:
        '按相对路径深读单份文档的提取正文，支持按字符分页（offset/limit）与按标题读取（heading）。可读工作区上传文档与 pmdesk_query kind=docs 列出的记忆文档（返回 kind/version/hash/status，stale 文档仍可读并带警告）；截图与 PDF 无法提取正文时会返回原因。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '文档在工作区内的相对路径（以知识快照 uploads 或 kind=docs 索引里的 relPath 为准）' },
          projectId: { type: 'string', description: '项目 id，缺省取当前项目' },
          offset: { type: 'number', description: '字符偏移，默认 0；按返回的 nextOffset 继续读下一页' },
          limit: { type: 'number', description: '单页字符数，默认 12000，最大 40000' },
          heading: { type: 'string', description: '按标题读取：返回该标题所在章节起的内容与偏移；不存在时报错并给出可用标题' },
        },
        required: ['path'],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            relPath: { type: 'string' },
            name: { type: 'string' },
            text: { type: 'string' },
            offset: { type: 'number' },
            limit: { type: 'number' },
            total: { type: 'number' },
            nextOffset: { type: 'number' },
            truncated: { type: 'boolean' },
            headings: { type: 'array', items: { type: 'object' } },
            heading: { type: 'object' },
            memory: { type: 'object' },
            error: { type: 'string' },
          },
        },
        render(_args, value) {
          if (value.error) {
            if (value.error === '标题不存在') {
              const titles = (value.headings || []).map((item) => item.title).join('、')
              return textResult(`读取失败：标题不存在。可用标题：${titles || '（无）'}`)
            }
            return textResult(`读取失败：${value.error}`)
          }
          const memoryNote = value.memory
            ? ` · 记忆文档 ${value.memory.kind} v${value.memory.version}${value.memory.status === 'stale' ? `（stale：${value.memory.warning}）` : ''}`
            : ''
          const header = `[${value.relPath} · offset ${value.offset}/${value.total} · 单页 ${value.limit} · nextOffset ${value.nextOffset === null ? 'null（已读完）' : value.nextOffset}${memoryNote}]`
          return textResult(`${header}\n${value.text || ''}`)
        },
      },
      async execute(args) {
        const kernel = await ready
        const started = Date.now()
        const result = await (async () => {
        const actor = kernel.identity.resolveActor('pm')
        const page = parsePageArgs(args)
        const limit = Math.min(page.limit === null ? 12000 : page.limit, 40000)
        const offset = page.offset || 0
        const projectId = args.projectId || defaultProjectId ||
          (boundRequirementId ? kernel.repo.getRequirement(boundRequirementId)?.project_id : null) ||
          kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
        if (!projectId) throw new Error('没有可用项目')
        const resp = await kernel.api.handleApi({
          method: 'GET',
          pathname: `/projects/${projectId}/docs/extract`,
          query: {
            path: String(args.path || ''),
            offset: String(offset),
            limit: String(limit),
            ...(args.heading !== undefined && args.heading !== '' ? { heading: String(args.heading) } : {}),
          },
          role: actor.role,
        })
        if (resp.status === 400) throw new Error(resp.body.error || '文档路径无效')
        if (resp.status !== 200) throw new Error(resp.body.error || '文档读取失败')
        return resp.body
        })()
        emitToolCallEvent(kernel, {
          tool: 'pmdesk_read_doc',
          projectId: args.projectId || defaultProjectId
            || (boundRequirementId ? kernel.repo.getRequirement(boundRequirementId)?.project_id : null)
            || kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
            || null,
          requirementId: boundRequirementId || null,
          limit: Math.min(parsePageArgs(args).limit === null ? 12000 : parsePageArgs(args).limit, 40000),
          offset: parsePageArgs(args).offset || 0,
          resultCount: result && result.text ? 1 : 0,
          truncated: Boolean(result && result.truncated),
          durationMs: Date.now() - started,
        })
        return result
      },
    }),
  )

  agentCtx.effect(() =>
    agentCtx.tools.register({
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
        const projectId = args.projectId ||
          (boundRequirementId ? kernel.repo.getRequirement(boundRequirementId)?.project_id : null) ||
          kernel.db.get('SELECT id FROM projects ORDER BY created_at LIMIT 1')?.id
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

    // Confirming a proposal writes business data, so the call passes through
    // the host approval prompt. A missing or rejecting answerer denies it,
    // leaving the proposal pending.
    agentCtx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name !== 'pmdesk_confirm_action') return next()
      const proposalId = exec.arguments && exec.arguments.proposalId ? String(exec.arguments.proposalId) : ''
      const reason = `确认提案 ${proposalId || '（未指定）'} 并写入业务数据`
      return {
        kind: 'ask',
        reason,
        displayReason: {
          en: `Apply proposal ${proposalId || '(unspecified)'}? This writes business data.`,
          zh: reason,
          'zh-CN': reason,
        },
      }
    })

    // --- session memory harvest ---------------------------------------------
    // Listens to the host session event stream, collects user/assistant texts
    // and distills candidate facts at each turn/end. The listener only routes
    // and enqueues — the per-session worker chain never blocks a turn, never
    // appends to the publishing session and never throws into the stream.
    const harvestChains = new Map() // sessionId -> { inflight, pendingSeq }
    const compactingSessions = new Set()

    function logHarvestEvent(kernel, binding, actor, type, message, payload = {}) {
      try {
        kernel.db.logEvent({
          projectId: binding ? binding.projectId : null,
          requirementId: binding ? binding.requirementId || null : null,
          type,
          message,
          payload,
          actorId: actor.id,
        })
      } catch {
        /* metrics must never break the harvest */
      }
    }

    function readSessionEvents(session, fromSeq, upToSeq) {
      if (!session || typeof session.ownEvents !== 'function') return []
      return session
        .ownEvents()
        .filter(
          (event) =>
            event && Number.isFinite(Number(event.seq)) && Number(event.seq) >= fromSeq && Number(event.seq) <= upToSeq,
        )
        .sort((a, b) => Number(a.seq) - Number(b.seq))
    }

    async function distillOnce(llm, selection, entries) {
      const prompt = memoryHarvestLib.buildHarvestPrompt(entries)
      const stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        messages: [{ role: 'user', content: prompt }],
      })
      let text = ''
      for await (const chunk of stream) {
        if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      }
      return text
    }

    async function runHarvestOnce(session, upToSeq) {
      const kernel = await ready
      const sessionId = String(session.id || '')
      const binding = kernel.memoryHarvest.sessionBinding(sessionId)
      if (!binding) return
      const actor = kernel.identity.resolveActor('pm')
      const watermark = kernel.memoryHarvest.harvestWatermark(sessionId)
      const fromSeq = watermark ? Number(watermark.lastHarvestedSeq) + 1 : 0
      if (fromSeq > upToSeq) return
      const entries = memoryHarvestLib.collectTurnTexts(readSessionEvents(session, fromSeq, upToSeq))
      try {
        kernel.memoryHarvest.persistHarvestMessages(sessionId, binding.projectId, binding.requirementId, entries)
        if (entries.length === 0) {
          kernel.memoryHarvest.advanceHarvestWatermark(sessionId, binding.projectId, binding.requirementId, upToSeq)
          return
        }
        const llm = ctx.get ? ctx.get('llm') : ctx.llm
        let selection = null
        try {
          selection =
            ctx.agentDefaultModel && typeof ctx.agentDefaultModel.currentSelection === 'function'
              ? ctx.agentDefaultModel.currentSelection()
              : null
        } catch {
          selection = null
        }
        if (!llm || typeof llm.stream !== 'function' || !selection || !selection.provider || !selection.model) {
          logHarvestEvent(kernel, binding, actor, 'memory-harvest-failed', '模型服务不可用或未配置默认模型', {
            sessionId,
            fromSeq,
            upToSeq,
          })
          return
        }
        let parsed
        try {
          parsed = memoryHarvestLib.parseCandidateFacts(await distillOnce(llm, selection, entries))
        } catch (error) {
          logHarvestEvent(kernel, binding, actor, 'memory-harvest-failed', `蒸馏调用失败：${String((error && error.message) || error)}`, {
            sessionId,
            fromSeq,
            upToSeq,
          })
          return
        }
        if (!parsed.parseable) {
          logHarvestEvent(kernel, binding, actor, 'memory-harvest-failed', '蒸馏输出不符合事实契约', { sessionId, fromSeq, upToSeq })
          return
        }
        let candidates = memoryHarvestLib.filterUsableCandidates(parsed.candidates, {
          kinds: kernel.memoryFacts.FACT_KINDS,
          factTypes: kernel.memoryFacts.FACT_TYPES,
          evidenceTypes: kernel.memoryFacts.IMPLEMENTED_EVIDENCE,
        })
        if (!binding.requirementId) {
          // Project sessions only produce project-scope candidates.
          candidates = candidates.map((candidate) => ({ ...candidate, scope: 'project', applicationId: null }))
        }
        if (parsed.candidates.length > 0 && candidates.length === 0) {
          logHarvestEvent(kernel, binding, actor, 'memory-harvest-failed', '蒸馏输出不符合事实契约', {
            sessionId,
            fromSeq,
            upToSeq,
            candidates: parsed.candidates.length,
          })
          return
        }
        let rejected = 0
        const facts = []
        for (const candidate of candidates) {
          const entry = memoryHarvestLib.locateCandidateEntry(entries, candidate, kernel.memoryHarvest.verifySessionQuote)
          if (!entry) {
            rejected += 1
            continue
          }
          facts.push(memoryHarvestLib.candidateToFact(candidate, entry, sessionId))
        }
        if (rejected > 0) {
          logHarvestEvent(kernel, binding, actor, 'memory-harvest-rejected', `丢弃 ${rejected} 条原话无法定位的候选`, {
            sessionId,
            rejected,
          })
        }
        let result = { inserted: 0, duplicates: 0, conflicts: [] }
        if (facts.length > 0) {
          result = kernel.memoryFacts.proposeFacts(binding.projectId, actor.id, 'pm', facts)
        }
        kernel.memoryHarvest.advanceHarvestWatermark(sessionId, binding.projectId, binding.requirementId, upToSeq)
        logHarvestEvent(kernel, binding, actor, 'memory-harvest', `会话记忆采集完成（新增 ${result.inserted} 条候选）`, {
          sessionId,
          fromSeq,
          upToSeq,
          messages: entries.length,
          candidates: candidates.length,
          proposed: facts.length,
          inserted: result.inserted,
          duplicates: result.duplicates,
          conflicts: Array.isArray(result.conflicts) ? result.conflicts.length : 0,
          rejected,
        })
      } catch (error) {
        logHarvestEvent(kernel, binding, actor, 'memory-harvest-failed', `采集失败：${String((error && error.message) || error)}`, {
          sessionId,
          fromSeq,
          upToSeq,
        })
      }
    }

    function enqueueHarvest(sessionId, session, upToSeq) {
      if (!Number.isFinite(upToSeq) || upToSeq < 0) return
      const state = harvestChains.get(sessionId)
      if (state && state.inflight) {
        state.pendingSeq = Math.max(state.pendingSeq === null ? -1 : state.pendingSeq, upToSeq)
        return
      }
      const inflight = runHarvestOnce(session, upToSeq)
        .catch(() => {})
        .finally(() => {
          const current = harvestChains.get(sessionId)
          if (current && current.pendingSeq !== null) {
            const nextSeq = current.pendingSeq
            harvestChains.set(sessionId, { inflight: null, pendingSeq: null })
            enqueueHarvest(sessionId, session, nextSeq)
          } else {
            harvestChains.delete(sessionId)
          }
        })
      harvestChains.set(sessionId, { inflight, pendingSeq: null })
    }

    agentCtx.effect(() =>
      agentCtx.on('session/event', (session, event) => {
        try {
          if (!session || !event || typeof event.type !== 'string') return
          const sessionId = String(session.id || '')
          if (!sessionId) return
          if (event.type === 'turn/end') {
            // Compaction is running: skip so the compaction/end enqueue covers
            // the whole range instead of racing an in-flight distill.
            if (!compactingSessions.has(sessionId)) enqueueHarvest(sessionId, session, Number(event.seq))
          } else if (event.type === 'compaction/start') {
            compactingSessions.add(sessionId)
          } else if (event.type === 'compaction/end') {
            compactingSessions.delete(sessionId)
            enqueueHarvest(sessionId, session, Number(event.seq))
          }
        } catch (error) {
          ready
            .then((kernel) => {
              try {
                const sessionId = session && session.id ? String(session.id) : ''
                const binding = sessionId ? kernel.memoryHarvest.sessionBinding(sessionId) : null
                logHarvestEvent(kernel, binding, kernel.identity.resolveActor('pm'), 'memory-harvest-error', `会话采集监听器异常：${String((error && error.message) || error)}`, {
                  sessionId,
                })
              } catch {
                /* never throw */
              }
            })
            .catch(() => {})
        }
      }),
    )
  }

  // A bound session can be resumed by the host itself (page reload, app
  // restart, "open in chat"); give that agent the same contributions even
  // though its setup callback was not ours.
  ctx.on('agent/created', async ({ agent }) => {
    try {
      const kernel = await ready
      if (!agent) return
      const id = String(agent.id)
      const pending = pendingScopes.get(id)
      if (pending) {
        composeAgent(agent.ctx, agent, { requirement: pending })
        return
      }
      const bound = kernel.repo.requirementOfSession(id)
      if (bound) {
        composeAgent(agent.ctx, agent, {
          requirement: {
            requirementId: bound.requirementId,
            code: bound.code,
            title: bound.title,
            projectId: bound.projectId,
          },
        })
        return
      }
      if (id.startsWith(PROJECT_SESSION_PREFIX)) {
        const project = kernel.db.get('SELECT id FROM projects WHERE id = ?', projectIdOfSession(id))
        if (project) composeAgent(agent.ctx, agent, { mode: 'project', projectId: project.id })
      }
    } catch {
      /* an unbound session is an ordinary host session */
    }
  })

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
    const root = kernel.workspace.projectWorkspaceRoot(req.project_id)
    const legacy = kernel.workspace.legacyWorkspaceRoot(req.project_id)
    const moved = root !== legacy
    const bound = kernel.repo.sessionIdOf(requirementId)
    const boundRow = bound
      ? kernel.db.get('SELECT cwd FROM requirement_sessions WHERE requirement_id = ?', requirementId)
      : null
    const staleBinding = Boolean(bound) && moved && (!boundRow || !boundRow.cwd || boundRow.cwd !== root)
    const sessionId = bound && !staleBinding
      ? bound
      : kernel.workspace.sessionIdForRequirement(req.project_id, requirementId)
    const scope = scopeOfRequirement(req)
    const setupWithScope = (agentCtx, agent) => composeAgent(agentCtx, agent, { requirement: scope })
    let materialized = null
    try {
      materialized = kernel.skills.materializeProject(req.project_id)
    } catch (error) {
      materialized = { error: error.message, skills: [] }
    }
    const adaptedRewritten = syncAdaptedSkills(root)
    const cwd = root
    fs.mkdirSync(path.join(cwd, 'requirements', requirementId), { recursive: true })
    let handle = handles.get(sessionId)
    // A disposed agent leaves the handle map stale; the session store is the
    // source of truth for whether the handle still has a live session.
    if (handle && !ctx.sessions.get(sessionId)) {
      handles.delete(sessionId)
      handle = null
    }
    let modelOverride = null
    try {
      const row = kernel.db.get('SELECT model_override FROM requirement_sessions WHERE requirement_id = ?', requirementId)
      modelOverride = row && row.model_override ? JSON.parse(row.model_override) : null
    } catch {
      modelOverride = null
    }
    let existed = Boolean(handle) || Boolean(ctx.sessions.get(sessionId))
    const permissionPreset = defaultPermissionPresetId()
    const agentOptions = agentOptionsFor(modelOverride)
    // agent/created can fire before the binding row is written; register the
    // scope first so the created agent is composed with it.
    pendingScopes.set(sessionId, scope)
    try {
      if (!handle) {
        try {
          if (ctx.sessions.get(sessionId)) {
            handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId, agentOptions, setup: setupWithScope })
          } else {
            try {
              handle = await ctx.agentLoop.createAgent(ctx, {
                sessionId,
                meta: { cwd },
                agentOptions,
                setup: setupWithScope,
              })
            } catch (error) {
              // A session written to the profile store can outlive the plugin fiber:
              // resume it instead of failing the whole workbench.
              if (/already exists/i.test(String((error && error.message) || ''))) {
                handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId, agentOptions, setup: setupWithScope })
              } else {
                throw error
              }
            }
          }
        } catch (error) {
          if (!ownershipConflict(error)) throw error
          // The host conversation already drives this session. Sharing its live
          // agent keeps one writer and keeps the composer usable.
          const live = liveAgentOf(sessionId)
          if (!live) {
            throw Object.assign(
              new Error('该需求会话已在另一处打开（' + String((error && error.message) || error) + '）。请先关闭正在使用它的窗口，或点「换绑」重新绑定会话。'),
              { statusCode: 409, code: 'SESSION_OWNED_ELSEWHERE' },
            )
          }
          // The live agent may predate this plugin build; composing is idempotent.
          if (live.ctx) composeAgent(live.ctx, live, { requirement: scope })
          handle = { agent: live, adopted: true }
          existed = true
        }
        handles.set(sessionId, handle)
      }
    } catch (error) {
      pendingScopes.delete(sessionId)
      throw error
    }
    if (!existed && permissionPreset) {
      try {
        await selectPreset(handle, permissionPreset)
      } catch {
        /* the session still opens with the host default */
      }
    }
    if (handle && modelOverride && handle.agent && handle.agent.model) {
      try {
        const current = handle.agent.model.current()
        if (!current || current.provider !== modelOverride.provider || current.model !== modelOverride.model) {
          handle.agent.model.select(modelOverride)
        }
      } catch {
        /* selection is best-effort; the next turn reports routing errors */
      }
    }
    try {
      if (!bound) kernel.repo.bindSession(requirementId, sessionId, actor.id, root)
      else if (staleBinding) kernel.repo.rebindSession(requirementId, sessionId, actor.id, root)
    } catch (error) {
      pendingScopes.delete(sessionId)
      throw error
    }
    pendingScopes.delete(sessionId)
    return {
      sessionId,
      reused: existed,
      requirementId,
      projectId: req.project_id,
      cwd,
      rebind: staleBinding,
      skillCount: Array.isArray(materialized?.materialized) ? materialized.materialized.length : 0,
      adaptedSkills: adaptedRewritten,
      materializeError: materialized?.error || null,
      permission: currentPreset(handle) || permissionPreset,
      presetError: permissionPreset ? null : '宿主未提供权限档位，本次沿用宿主默认权限',
    }
  }

  // --- project <-> session ---------------------------------------------------
  // The knowledge base (产品基线) needs an assistant session that is not tied to
  // one requirement and can read every upload of the project at once.
  async function openProjectSession(projectId) {
    const kernel = await ready
    const project = kernel.db.get('SELECT id FROM projects WHERE id = ?', projectId)
    if (!project) throw Object.assign(new Error('项目不存在'), { statusCode: 404 })
    const sessionId = kernel.workspace.sessionIdForProject(project.id)
    let materialized = null
    try {
      materialized = kernel.skills.materializeProject(project.id)
    } catch (error) {
      materialized = { error: error.message, materialized: [] }
    }
    const cwd = kernel.skills.projectRoot(project.id)
    syncAdaptedSkills(cwd)
    const agentOptions = agentOptionsFor(null)
    const permissionPreset = defaultPermissionPresetId()
    const setup = (agentCtx, agent) => composeAgent(agentCtx, agent, { mode: 'project', projectId: project.id })
    let handle = handles.get(sessionId)
    if (handle && !ctx.sessions.get(sessionId)) {
      handles.delete(sessionId)
      handle = null
    }
    let existed = Boolean(handle) || Boolean(ctx.sessions.get(sessionId))
    if (!handle) {
      try {
        if (ctx.sessions.get(sessionId)) {
          handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId, agentOptions, setup })
        } else {
          try {
            handle = await ctx.agentLoop.createAgent(ctx, {
              sessionId,
              meta: { cwd },
              agentOptions,
              setup,
            })
          } catch (error) {
            if (/already exists/i.test(String((error && error.message) || ''))) {
              handle = await ctx.agentLoop.resume(ctx, { resumeSessionId: sessionId, agentOptions, setup })
            } else {
              throw error
            }
          }
        }
      } catch (error) {
        if (!ownershipConflict(error)) throw error
        const live = liveAgentOf(sessionId)
        if (!live) {
          throw Object.assign(
            new Error('该知识库会话已在另一处打开（' + String((error && error.message) || error) + '）。请先关闭正在使用它的窗口。'),
            { statusCode: 409, code: 'SESSION_OWNED_ELSEWHERE' },
          )
        }
        handle = { agent: live, adopted: true }
        existed = true
      }
      handles.set(sessionId, handle)
    }
    if (!existed && permissionPreset) {
      try {
        await selectPreset(handle, permissionPreset)
      } catch {
        /* the project session still opens with the host default */
      }
    }
    return {
      sessionId,
      reused: existed,
      projectId: project.id,
      cwd,
      skillCount: Array.isArray(materialized?.materialized) ? materialized.materialized.length : 0,
      materializeError: materialized?.error || null,
      permission: currentPreset(handle) || permissionPreset,
      presetError: permissionPreset ? null : '宿主未提供权限档位，本次沿用宿主默认权限',
    }
  }

  // --- daily memory upkeep ---------------------------------------------------
  // At most once per 24h: only projects whose confirmed memory went stale get a
  // project session turn that asks for proposals. Failures are not retried.
  async function runDailyMemoryCheck() {
    const kernel = await ready
    const last = kernel.db.get("SELECT value FROM settings WHERE key = 'memory.lastDailyRun'")
    const lastAt = last ? Date.parse(last.value) : NaN
    if (Number.isFinite(lastAt) && Date.now() - lastAt < 24 * 60 * 60 * 1000) return { skipped: true }
    let prompted = 0
    for (const row of kernel.db.all('SELECT id FROM projects')) {
      const stale = kernel.memory.listMemory(row.id).filter((item) => item.status === 'stale')
      const appStale = kernel.db.all('SELECT id, name FROM applications WHERE project_id = ?', row.id)
        .map((app) => ({
          app,
          docs: kernel.memory.listMemory(row.id, { applicationId: app.id })
            .filter((item) => !item.fallback && item.status === 'stale'),
        }))
        .filter((entry) => entry.docs.length)
      if (!stale.length && !appStale.length) continue
      try {
        const info = await openProjectSession(row.id)
        const handle = handles.get(info.sessionId)
        if (!handle || !handle.agent || typeof handle.agent.followup !== 'function') continue
        if (stale.length) {
          const refresh = kernel.memory.memoryRefreshPrompt(row.id)
          handle.agent.followup({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: '【项目记忆每日整理】' + refresh.prompt }],
            source: { kind: 'system' },
          })
          prompted += 1
        }
        for (const entry of appStale) {
          const refresh = kernel.memory.memoryRefreshPrompt(row.id, { applicationId: entry.app.id })
          handle.agent.followup({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: `【应用记忆每日整理 · ${entry.app.name}】` + refresh.prompt }],
            source: { kind: 'system' },
          })
          prompted += 1
        }
      } catch {
        /* a failed project waits for the next manual refresh */
      }
    }
    kernel.db.run(
      "INSERT INTO settings (key, value) VALUES ('memory.lastDailyRun', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      new Date().toISOString(),
    )
    return { prompted }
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
          if (req.method === 'GET' && op === 'permission') {
            const kernel = await ready
            const requirementId = url.searchParams.get('requirementId')
            const sessionId = url.searchParams.get('sessionId')
              || (requirementId ? kernel.repo.sessionIdOf(requirementId) || `pmdesk-${requirementId}` : '')
            if (!sessionId) {
              send(res, 400, { error: '缺少 sessionId 或 requirementId' })
              return
            }
            const service = permissionService()
            const target = await sessionForPermission(sessionId, null)
            send(res, 200, {
              sessionId,
              supported: Boolean(service && typeof service.set === 'function'),
              presets: permissionCatalog(),
              current: target.session ? permission.currentPreset(service, target.session) : null,
              defaultPreset: defaultPermissionPresetId(),
            })
            return
          }
          if (req.method === 'POST' && op === 'permission') {
            const kernel = await ready
            let raw = ''
            for await (const chunk of req) raw += chunk
            const body = raw ? JSON.parse(raw) : {}
            const requirementId = body.requirementId ? String(body.requirementId) : null
            const sessionId = body.sessionId
              ? String(body.sessionId)
              : requirementId
                ? kernel.repo.sessionIdOf(requirementId) || `pmdesk-${requirementId}`
                : ''
            if (!sessionId) {
              send(res, 400, { error: '缺少 sessionId 或 requirementId' })
              return
            }
            const presetId = String(body.preset || body.name || '').trim()
            const preset = permissionCatalog().find((item) => item.id === presetId)
            if (!preset) {
              send(res, 400, { error: `未知权限档位：${presetId}` })
              return
            }
            if (preset.confirm && !body.ackRisk) {
              send(res, 409, { error: '该权限需要二次确认', code: 'PERMISSION_RISK_UNCONFIRMED', preset: preset.id })
              return
            }
            const service = permissionService()
            const target = await sessionForPermission(sessionId, requirementId)
            if (!target.session) {
              send(res, 409, {
                error: '会话尚未建立，无法切换权限；请先打开该需求的会话',
                code: 'PERMISSION_SESSION_MISSING',
                sessionId,
              })
              return
            }
            const before = permission.currentPreset(service, target.session)
            if (before === preset.id) {
              send(res, 200, { sessionId, preset: preset.id, current: before, unchanged: true })
              return
            }
            try {
              await permission.applyPreset(service, target.session, preset.id)
            } catch (error) {
              send(res, error.statusCode || 500, {
                error: error.message,
                code: error.code || 'PERMISSION_SET_FAILED',
                detail: error.detail || null,
                sessionId,
              })
              return
            }
            try {
              const requirement = requirementId ? kernel.repo.getRequirement(requirementId) : null
              const actor = kernel.identity.resolveActor('pm')
              kernel.db.logEvent({
                projectId: requirement ? requirement.project_id : null,
                requirementId,
                type: 'session-permission',
                message: `切换权限：${preset.label}`,
                payload: { sessionId, preset: preset.id },
                actorId: actor.id,
              })
              kernel.db.audit({
                projectId: requirement ? requirement.project_id : null,
                userId: actor.id,
                action: 'session.permission',
                objectType: 'session',
                objectId: sessionId,
                after: { preset: preset.id },
              })
            } catch {
              /* audit is best-effort */
            }
            send(res, 200, {
              sessionId,
              preset: preset.id,
              current: permission.currentPreset(service, target.session) || preset.id,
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
          if (req.method === 'POST' && (op === 'project/open' || op === 'project/say')) {
            let raw = ''
            for await (const chunk of req) raw += chunk
            const body = raw ? JSON.parse(raw) : {}
            if (!body.projectId) {
              send(res, 400, { error: '缺少 projectId' })
              return
            }
            const info = await openProjectSession(body.projectId)
            if (op === 'project/open') {
              send(res, 200, info)
              return
            }
            const text = String(body.text || '').trim()
            if (!text) {
              send(res, 400, { error: '消息不能为空' })
              return
            }
            const handle = handles.get(info.sessionId)
            if (!handle || !handle.agent || typeof handle.agent.followup !== 'function') {
              send(res, 500, { error: '会话尚未就绪，请稍后重试' })
              return
            }
            try {
              handle.agent.followup({
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text }],
                source: { kind: 'user' },
              })
            } catch (error) {
              send(res, 500, { error: String((error && error.message) || error) })
              return
            }
            send(res, 200, { sessionId: info.sessionId, accepted: true, status: handle.agent.status })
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
          if (req.method === 'GET' && op === 'models') {
            const llm = ctx.get ? ctx.get('llm') : ctx.llm
            const providers = []
            try {
              for (const info of llm && typeof llm.listProviders === 'function' ? llm.listProviders() : []) {
                let models = []
                try {
                  models = await llm.listModels(info.id)
                } catch {
                  models = []
                }
                providers.push({
                  provider: info.id,
                  name: info.name || info.id,
                  models: models.map((model) => ({
                    id: model.id,
                    name: model.name || model.id,
                    description: model.description || '',
                  })),
                })
              }
            } catch {
              /* a catalog failure must not break the model picker */
            }
            let selection = null
            try {
              selection = ctx.agentDefaultModel?.currentSelection?.() || null
            } catch {
              selection = null
            }
            send(res, 200, { providers, default: selection })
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

  ctx.effect(() => {
    const boot = setTimeout(() => { runDailyMemoryCheck().catch(() => {}) }, 30 * 1000)
    boot.unref?.()
    const timer = setInterval(() => { runDailyMemoryCheck().catch(() => {}) }, 6 * 60 * 60 * 1000)
    timer.unref?.()
    return () => {
      clearTimeout(boot)
      clearInterval(timer)
    }
  })
}
