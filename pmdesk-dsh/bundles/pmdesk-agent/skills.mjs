/**
 * The built-in pmdesk skill pack, re-registered as DSH skills.
 *
 * Each entry keeps the pack's name, stage mapping and methodology, but the
 * artifact template and the validation rules stay in the kernel: a skill is
 * advice for the model, never a script we execute.
 *
 * Pack 1.5.0 adds `page-annotator` (review-ready `<name>.annotated.html`
 * copies of every kernel-generated HTML artifact; the kernel performs the
 * injection deterministically) and a reworked `prd-design-spec` (user-supplied
 * specs win, per-end/per-system-type coverage, confirm-first paths).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SKILL_PACK = { name: 'qoder-prd-skill-pack', version: '1.5.0' }

const here = path.dirname(fileURLToPath(import.meta.url))

/** Skills with a standalone SKILL.md use that file as the single source. */
function readSkill(slug) {
  const text = fs.readFileSync(path.join(here, 'skills', slug, 'SKILL.md'), 'utf8')
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
}

const base = `工作方式：先读取需求详情（pmdesk_query kind=requirement），确认当前环节与缺口，
再用 pmdesk_propose_action 提交提案；不要直接把结论写进数据库。
所有提案在用户确认前都是 pending，模型无权确认或放行门禁。`

export const SKILLS = [
  {
    name: 'prd-assemble',
    label: '说明书组装',
    stages: ['spec'],
    description: '把分析版本、流程图、原型与设计规范组装为七章说明书，生成 Markdown、自包含 HTML 与 DOCX，生成后须质检通过才能发布；说明书 HTML 带可标注副本供评审。',
    whenToUse: '需要生成或重新生成需求分析说明书时。',
    content: `${base}\n${readSkill('prd-assemble')}`,
  },
  {
    name: 'prd-pipeline',
    label: '需求流水线编排',
    stages: [],
    description: '按澄清→分析→原型→评审→调整的顺序编排需求推进步骤，指出当前阻断点。',
    whenToUse: '用户问下一步该做什么，或需要多条需求批量推进时。',
    content: `${base}\n输出每个需求的当前阶段、最近门禁结果与下一步动作；不要跳阶段。`,
  },
  {
    name: 'prd-profile',
    label: '项目画像',
    stages: ['clarify'],
    description: '持续收集项目基本信息、干系人信息与应用范围信息，形成项目画像更新提案，确认后才落库。',
    whenToUse: '新项目启动、材料出现新的组织/干系人/系统信息，或项目画像记忆缺失、过期时。',
    content: `${base}\n项目画像整理：先用 pmdesk_query kind=project 读项目信息，kind=applications 读应用（产品）清单，再从需求材料中收集①项目基本信息（名称、编号、类型、目标、背景）②干系人信息（提出方、产品经理、相关角色与职责）③应用范围信息（应用/中心/平台清单：编号、端类型、简介）。只写材料中可确认的事实；无法确认的留空并在提案摘要里说明。出现未登记的应用时在提案 basis 中列出，供确认分析时自动登记。画像变更写成提案（generate_memory_doc，kind=profile），确认后才落库；不要直接改工作区文件。`,
  },
  {
    name: 'prd-discovery',
    label: '需求澄清',
    stages: ['clarify'],
    description: '按角色目标/范围/边界/验收口径五维补齐澄清信息，并识别提出方与涉及应用。',
    whenToUse: '需求处于「需求调研中」，或用户继续补充需求背景时。',
    content: `${base}\n一次最多问 4 个问题，每题 2–4 个选项；缺口补齐后用 update_clarification 提交提案。澄清开始前先看 pmdesk_query kind=requirement 返回的 attachments：非空时用 pmdesk_read_doc 按 relPath 逐份深读可提取正文的附件，提炼诉求要点与候选澄清问题；不可提取的附件（截图、.ppt 等）只以文件名作出处，不虚构正文。`,
  },
  {
    name: 'grill-me',
    label: '深度追问',
    stages: ['clarify'],
    description: '逐条追问模糊表述，逼出可验收的事实，而不是接受概括性回答。',
    whenToUse: '澄清信息含「优化」「提升」「尽快」等不可验收措辞时。',
    content: `${base}\n每个追问都要指向一个可写入 clarification 的字段；问不出结论时记为缺口。`,
  },
  {
    name: 'grilling',
    label: '结构化访谈',
    stages: ['clarify'],
    description: '按固定提纲完成一次结构化访谈，覆盖现状、痛点、期望与替代方案。',
    whenToUse: '用户需要一次性访谈式补全需求背景时。',
    content: `${base}\n提纲按现状→痛点→期望→替代方案推进，每段结束复述确认，避免自行推断。`,
  },
  {
    name: 'prd-context',
    label: '需求上下文',
    stages: ['analysis'],
    description: '收集产品基线、相邻需求与历史决策，形成分析的上下文索引。',
    whenToUse: '进入需求分析前，需要确认参考了哪些基线时。',
    content: `${base}\n先用 pmdesk_query kind=memory 读取项目画像、产品基线、设计规范，再收集相邻需求与历史决策；\n只引用已存在的基线与需求编号；缺失的引用标为待补充，不虚构来源。`,
  },
  {
    name: 'pmdesk-baseline',
    label: '产品基线梳理',
    stages: ['analysis'],
    description: '从已登记的历史文档、功能清单、操作手册与源代码梳理应用已实现功能，逐条记录来源，草稿确认后才成为正式基线。',
    whenToUse: '新建应用、新增来源材料，或需求分析前需要确认应用现有功能时。',
    content: `${base}\n${readSkill('pmdesk-baseline')}`,
  },
  {
    name: 'prd-design-spec',
    label: '设计规范',
    stages: ['analysis', 'prototype'],
    description: '把设计决策固化为可复用的界面规范（布局、组件、交互、无障碍），按沿用/补充/新建/中性基线路径经提案确认，登记适用端与系统类型并分端分类型补齐，整理为项目级设计规范记忆文档，确认后才生效。',
    whenToUse: '分析或原型阶段需要沉淀设计决策，或设计规范记忆缺失、过期时。',
    content: `${base}\n${readSkill('prd-design-spec')}`,
  },
  {
    name: 'prd-analysis',
    label: '结构化分析',
    stages: ['analysis'],
    description: '按业务建模、领域建模与数据流把需求转成可开发、可联调、可验收的功能设计；项目内应用逐个展开，范围外系统归入集成。',
    whenToUse: '需求已确认编号，需要生成分析初稿或改稿时。',
    content: `${base}\n${readSkill('prd-analysis')}`,
  },
  {
    name: 'prd-visuals',
    label: '图表生成',
    stages: ['analysis', 'prototype'],
    description: '从分析版本推导图表清单，生成业务流程图与关系图；流程图经 generate_flowchart 提交，由内核渲染为自包含 HTML，每个查看页自动带可标注副本。',
    whenToUse: '分析稿需要配图，或用户要求补流程图时。',
    content: `${base}\n${readSkill('prd-visuals')}`,
  },
  {
    name: 'prd-prototype',
    label: '界面原型',
    stages: ['prototype'],
    description: '按分析结果把每个功能落到具体页面，生成可预览、可交互的系统界面原型，标注所属应用与模块，覆盖默认、空、错误、成功等状态；每页自动带可标注副本供评审。',
    whenToUse: '功能清单已稳定，需要出可交互预览的原型或按意见改稿时。',
    content: `${base}\n${readSkill('prd-prototype')}`,
  },
  {
    name: 'archify',
    label: '架构图',
    stages: ['analysis', 'prototype'],
    description: '生成系统架构与集成关系图，标注外部依赖与数据流向。',
    whenToUse: '需求涉及多系统集成，需要说明调用关系时。',
    content: `${base}\n节点命名与项目画像中的应用名一致；未知系统标为待确认。`,
  },
  {
    name: 'prd-quality',
    label: '全链路质检',
    stages: ['review'],
    description: '对澄清、分析、图表、原型与说明书做一致性检查，覆盖章节契约、应用覆盖、追踪闭环、术语一致与标注副本完整性；说明书发布前必须提交质检报告。',
    whenToUse: '提交评审前、说明书发布前，或用户问「能不能过评审」时。',
    content: `${base}\n${readSkill('prd-quality')}`,
  },
  {
    name: 'pmdesk-wiki',
    label: 'Wiki 编译',
    stages: [],
    description: '把已登记源文档编成结构化 Wiki 页面（12 类页面类型），草稿经提案发布；问答只引用已发布页面，源文档过期时增量重编。',
    whenToUse: '需要编译 Wiki 页面、补引用、处理问答缺口或维护编译任务时。',
    content: `${base}\n${readSkill('pmdesk-wiki')}`,
  },
  {
    name: 'pmdesk-memory',
    label: '记忆事实',
    stages: [],
    description: '把会话中确认的事实整理为结构化候选记忆（范围、类型、陈述、来源与引用原话），以 propose_memory_facts 提案写入待确认事实，由用户在记忆确认台逐条决策。',
    whenToUse: '需要把对话结论、决策、偏好或约束登记为候选记忆事实，或整理会话事实时。',
    content: `${base}\n${readSkill('pmdesk-memory')}`,
  },
  {
    name: 'page-annotator',
    label: '页面标注器',
    stages: ['prototype', 'review', 'spec'],
    description: '内核生成的说明书、原型页、流程图与迭代说明书都带同目录 .annotated.html 可标注副本；按契约读取评审者标注并归入改稿提案。',
    whenToUse: '评审者用标注副本写修改意见后，需要把标注意见归类为改分析/改原型/改说明书提案时。',
    content: `${base}\n${readSkill('page-annotator')}`,
  },
]
