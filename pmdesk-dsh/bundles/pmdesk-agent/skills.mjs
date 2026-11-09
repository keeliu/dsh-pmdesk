/**
 * The built-in pmdesk skill pack, re-registered as DSH skills.
 *
 * Each entry keeps the pack's name, stage mapping and methodology, but the
 * artifact template and the validation rules stay in the kernel: a skill is
 * advice for the model, never a script we execute.
 */
export const SKILL_PACK = { name: 'qoder-prd-skill-pack', version: '1.3.1' }

const base = `工作方式：先读取需求详情（pmdesk_query kind=requirement），确认当前环节与缺口，
再用 pmdesk_propose_action 提交提案；不要直接把结论写进数据库。
所有提案在用户确认前都是 pending，模型无权确认或放行门禁。`

export const SKILLS = [
  {
    name: 'prd-assemble',
    label: '说明书组装',
    stages: ['spec'],
    description: '把分析版本与原型版本组装成一需求一份的需求分析说明书（正文五章 + 附录 A–Q）。',
    whenToUse: '需要生成或重新生成需求分析说明书时。',
    content: `${base}\n说明书由确定性代码组装，不调用模型：你只负责确认章节素材是否齐备，缺章节时提出补充提案。`,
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
    description: '从材料中提取组织、系统范围、应用清单与约定，形成项目画像更新提案。',
    whenToUse: '新项目启动、或材料出现新的系统/组织信息时。',
    content: `${base}\n画像变更写成提案，确认后才落库；无法确认的信息留空并在提案摘要里说明。`,
  },
  {
    name: 'prd-discovery',
    label: '需求澄清',
    stages: ['clarify'],
    description: '按角色目标/范围/边界/验收口径五维补齐澄清信息，并识别提出方与涉及应用。',
    whenToUse: '需求处于「需求调研中」，或用户继续补充需求背景时。',
    content: `${base}\n一次最多问 4 个问题，每题 2–4 个选项；缺口补齐后用 update_clarification 提交提案。`,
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
    content: `${base}\n只引用已存在的基线与需求编号；缺失的引用标为待补充，不虚构来源。`,
  },
  {
    name: 'prd-design-spec',
    label: '设计规范',
    stages: ['analysis', 'prototype'],
    description: '把设计决策固化为可复用的界面规范（布局、组件、交互、无障碍）。',
    whenToUse: '分析或原型阶段需要沉淀设计决策时。',
    content: `${base}\n规范条目必须可被原型页面直接引用；与既有规范冲突时先提变更提案。`,
  },
  {
    name: 'prd-analysis',
    label: '结构化分析',
    stages: ['analysis'],
    description: '产出四段式分析：业务描述、流程、功能清单、集成与验收口径。',
    whenToUse: '需求已确认编号，需要生成分析初稿或改稿时。',
    content: `${base}\n功能名用动宾结构，不得与需求标题相同；每个功能至少一条验收口径。`,
  },
  {
    name: 'prd-visuals',
    label: '图表生成',
    stages: ['analysis', 'prototype'],
    description: '根据分析内容规划流程图与架构图，并选择确定性渲染器。',
    whenToUse: '分析稿需要配图，或用户要求补流程图时。',
    content: `${base}\n只描述图的结构与节点，具体渲染交给代码；渲染失败要在提案摘要里明示，不静默降级。`,
  },
  {
    name: 'prd-prototype',
    label: '界面原型',
    stages: ['prototype'],
    description: '按功能清单生成自包含 HTML 原型，覆盖默认/空/加载/错误/无权限五态。',
    whenToUse: '功能清单已稳定，需要出可点击原型或按意见改稿时。',
    content: `${base}\n每个页面至少挂一条功能说明；不得引用外部脚本或外链资源。`,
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
    description: '按完整性、一致性、可验收性、安全性四项检查产物，列出阻断项。',
    whenToUse: '提交评审前，或用户问「能不能过评审」时。',
    content: `${base}\n只报告可验证的问题，并给出对应字段或章节；不代替评审人下结论。`,
  },
]
