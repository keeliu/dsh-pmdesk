---
name: prd-analysis
description: "需求结构化分析：按业务建模、领域建模与数据流把需求简报和上下文转成可开发、可联调、可验收的功能设计。项目范围内的应用逐个展开功能设计、业务规则与支撑功能；范围外的系统归入集成，并按系统列集成功能点。"
---

# 需求结构化分析

## 何时使用

- 需求已完成澄清，需要生成或更新分析版本。
- 分析稿需要按受影响应用重新组织，或补齐集成系统说明。

## 输入

- `pmdesk_query kind=requirement`：需求、澄清、涉及应用与既有分析版本。
- `pmdesk_query kind=applications`：项目应用清单（名称、类型、状态）与项目系统范围。
- `pmdesk_query kind=knowledge`：产品基线、相邻需求文档，用于引用现状而不是猜测。
- `pmdesk_query kind=memory`：项目画像、产品基线、设计规范的当前索引与正文，先读再分析。
- `pmdesk_kb`：知识库检索。分析前先用 `op=search`（主题/应用/页面类型）或 `op=pages` 查已发布 Wiki 页面与源文档，必要时 `op=ask` 直接查结论、`op=ontology` 查实体/关系词表与能力问题清单。op=ask 综合时仅依据返回 citations 逐句标注 [C#]，covered 为 false 时如实说明未覆盖。

## 输出结构

每次分析提交 `generate_analysis` 或 `update_analysis`，`payload.analysis` 按下列字段组织：

```json
{
  "description": "需求要解决的问题与价值",
  "flows": ["角色 → 动作 → 系统响应 → 结果"],
  "functions": [{"name": "动词+名词", "module": "所属模块", "priority": "P0", "acceptance": "可观察结果"}],
  "applicationDesigns": [
    {
      "name": "项目范围内的应用名（与项目应用清单一致）",
      "summary": "该应用在本需求中的改造说明",
      "functions": [{
        "name": "动词+名词",
        "module": "所属模块",
        "description": "触发场景与处理规则",
        "acceptance": "可观察结果",
        "fields": [{"name": "字段名", "type": "文本|数字|日期|枚举|金额|附件|布尔", "required": true, "note": "取值或校验说明"}],
        "states": [{"name": "默认|空|加载|校验失败|成功", "description": "该状态下的界面表现"}],
        "interactions": ["选择文件后立即校验模板"]
      }],
      "rules": [{"name": "可测试的业务规则", "module": "所属模块（可省略）"}],
      "supportFunctions": [{"name": "权限、通知、审批、日志、统计等支撑要求", "module": "所属模块（可省略）"}]
    }
  ],
  "integrationSystems": [
    {
      "system": "项目范围外的系统名",
      "direction": "入 / 出 / 双向",
      "description": "集成的目的与边界",
      "items": [{"name": "集成功能点", "detail": "数据对象、触发时机、频率、失败处理"}]
    }
  ],
  "rules": ["跨应用的公共规则"],
  "supportFunctions": ["跨应用的公共支撑要求"],
  "integration": "旧版自由文本集成说明（可选）",
  "acceptance": ["整体验收口径"],
  "diagramPlan": [
    {"type": "business|function|dataflow|architecture|sequence", "title": "图题", "scenario": "该图要表达的业务场景", "refs": ["functions:导入客户资料"]}
  ],
  "impact": {
    "applications": [
      {
        "applicationId": "应用 id（新登记应用可用 applicationName）",
        "changes": [
          {
            "module": "所属模块",
            "functionName": "功能名",
            "changeType": "new|modify|reuse|deprecate",
            "featureId": "reuse/modify/deprecate 必填：功能索引条目 id",
            "description": "变更说明",
            "evidence": [{"type": "feature|fact|wiki|doc|kb|qa", "ref": "feature:ID / fact:ID / wiki:ID@vN / doc:relPath / page:ID / source:ID / memory-doc:relPath / memory-fact:ID", "version": 1, "hash": "…", "quote": "…", "confidence": 0.9}],
            "status": "confirmed|pending",
            "reason": "status=pending 且无证据时必填"
          }
        ],
        "externalSystems": [{"name": "外部系统", "direction": "入/出/双向", "changeType": "new|modify|reuse|deprecate", "description": "…", "evidence": [], "status": "confirmed|pending"}],
        "noImpactReason": "本需求不涉及该产品时的说明（须附 evidence）",
        "evidence": []
      }
    ],
    "risks": [{"description": "风险描述", "impact": "影响说明", "status": "…"}],
    "pending": [{"description": "待确认事项", "reason": "原因", "applicationId": "…"}]
  }
}
```

## 硬规则

1. 先判断影响范围：项目应用清单内的应用写进 `applicationDesigns`，清单外或只做数据交互的系统写进 `integrationSystems`；同一名称不得同时出现，否则视为范围冲突。
2. 每个受影响应用至少一条功能；功能名用动宾结构，不得与需求标题相同；每条功能给出可观察的验收口径。
3. 规则必须可测试：禁止「合理、适当、酌情、后续再」等表述。
4. 支撑功能逐项写「需要 / 不需要」与具体要求；通知渠道从项目画像约定中取，不自行发明。
5. 业务流程覆盖主链路与关键异常/回退；正文写了失败分支，图上必须有对应节点。
6. 项目应用清单里没有名称但确实受影响的应用，照实写入并在摘要提示「未登记应用，需补登」；不要为通过校验而删掉它。
7. 每条功能填写 `module`；规则与支撑功能能归属模块时也写 `module`。右屏与需求详情按「应用 → 模块 → 功能说明 / 业务规则说明 / 支撑功能说明」展示，未标注模块的条目归入「通用」。
8. 每条功能补齐 `fields`（页面或表单涉及的字段）、`states`（至少默认与一个异常/成功态）与 `interactions`（关键操作后的系统响应）。原型与说明书直接消费这三项，缺失会在下游显示「分析未提供」并阻断说明书发布。
9. `diagramPlan` 至少给出本需求需要的图（业务、功能、数据、架构、时序中实际需要的类型），`refs` 必须能在本版本分析中解析；流程图按此计划逐张生成。
10. 分析 JSON 记录 `memoryRefs`：实际读取并采用的项目记忆，形如 `[{"kind":"profile","version":3},{"kind":"baseline","version":2}]`；未读取的记忆不要写。
11. 先检索知识库再分析：用 `pmdesk_kb` 检索与需求主题相关的已发布页面与源文档，命中的结论纳入 `description` 与相关条目并标注来源（页面标题或文档 relPath）；分析结论与已发布页面冲突时以页面为准，并提示用户可发起 `request_wiki_compile` 更新页面或 `archive_wiki_page` 归档过期页面，不静默覆盖；知识库未覆盖的主题如实说明并建议补充资料。
12. 影响面 `impact` 逐产品覆盖：涉及应用每个产品一条 `applications` 条目；无变更的产品写 `noImpactReason` 并附证据，无依据的无影响声明按待确认处理（写进 `pending` 或提示补充依据）。
13. `changeType` 只限 `new|modify|reuse|deprecate`；`reuse/modify/deprecate` 必须带 `featureId` 且该功能属于该产品、状态为已实现；`new` 必须写 `functionName/module/description`，不得引用不匹配的 `featureId`，与现有已实现功能同名或高度相似会被提示确认是否复用。
14. `status='confirmed'` 的变更必须至少一条可解析证据；证据 `ref` 从 `pmdesk_query kind=impact` 候选与上下文包中取（`feature:ID`/`fact:ID`/`wiki:ID@vN` 等），不编造 id。`fact` 证据须已确认非失效；`wiki` 须已发布且版本匹配；`doc` 须与当前版本/哈希一致；`qa` 置信度低于 0.6 会被降级为待确认。`status='pending'` 允许无证据但必须写 `reason`。

## DSH 运行适配

- 不执行技能包内的 Python 脚本，不生成 `interaction-log.json`；需要用户定夺的问题直接在会话里提问，一次最多 4 问、每题 2–4 个选项。
- 分析只以 `pmdesk_propose_action` 提案提交，用户确认后才写库；不要直接改数据库或声称已保存。
- 右屏、说明书与迭代说明书由内核按上述字段渲染；按应用分节依赖 `applicationDesigns`，缺失时只能作为草稿展示。
- 提交前确认本会话已加载 `prd-analysis`；含业务流程时还需加载 `prd-visuals` 或 `archify`。
