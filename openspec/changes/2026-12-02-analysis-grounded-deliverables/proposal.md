# 原型与流程图以已确认分析为唯一事实来源

## Why

1. **原型与流程图脱离分析**。`generate_prototype` 只记录 `analysis_version`，不校验页面功能是否存在于分析；`prototype-html.mjs` 对每个功能卡片硬编码「功能说明待补充」，`states`、`interactions` 与字段全部被丢弃，评审看到的是空壳页面。
2. **流程图只能表达线性步骤**。内置渲染器把所有节点排成一列 `↓`，无法表达判断分支、参与角色、数据节点与系统分层；业务/架构/数据流/时序图虽然要求 archify HTML，但 `basis.refs` 从不与已确认分析核对，技能可以凭想象生成。
3. **技能拿不到足够结构**。分析版本没有字段、状态、交互与图表计划，prd-prototype 与 prd-visuals 即使想「先读分析再生成」也无从落地，只能在提示词里反复要求。
4. 用户明确要求：「生成产品原型、流程图之前使用技能先去了解我们已经完成的需求分析，在整合能够生成符合要求的原型、流程图的信息，再去进行最终的输出物的生成」。

## What Changes

- **分析结构补齐交付字段**：`applicationDesigns[].functions[]` 增加 `description`、`fields[]`（名称/类型/必填/说明）、`states[]`、`interactions[]`；分析版本新增 `diagramPlan[]`（图类型、图题、场景、依据引用、关键节点），作为原型与流程图的共同上游。
- **生成前强制读分析**：`generate_prototype` 与 `generate_flowchart` 必须带 `analysisVersion`，与当前最新版本不一致时拒绝（`ANALYSIS_VERSION_STALE`）；页面功能、图表 `basis.refs` 必须能在分析中解析到（`PROTOTYPE_FUNCTION_UNKNOWN`、`FLOWCHART_BASIS_UNKNOWN`）。
- **原型内容落地**：页面功能条目可为 `{name}` 或完整对象；缺省时内核按分析同名功能补全说明、字段、状态与交互。渲染器输出功能说明、字段表、状态矩阵与交互清单，只有分析本身缺失时才显示「分析未提供」。
- **流程图表达分支与角色**：步骤新增 `kind`（start/step/decision/end/data/actor/system）与 `branch`、`lane` 字段；内置渲染器支持判断分支（分支标签 + 分支步骤列表）与角色/系统泳道标记，不再只能线性排列。
- **技能与提示词同步**：prd-analysis 要求补齐字段/状态/交互/图计划；prd-prototype 要求逐条对照分析功能；prd-visuals 要求先核对图计划与引用，再提交 steps 或 HTML；系统提示写明生成前置校验与失败原因。

## Impact

| 能力目录 | 变更类型 | 摘要 |
|---|---|---|
| `requirement-analysis` | ADDED | 分析交付结构与图表计划：功能字段/状态/交互与 diagramPlan，生成下游产物时引用可解析 |
| `prototype-workbench` | MODIFIED | 原型生成改为分析驱动：功能/字段/状态/交互来自分析，页面功能与分析对不上即拒绝 |
| `requirement-analysis` | MODIFIED | 流程图技能化生成补充分支、角色与依据引用校验 |

## Non-goals

- 不引入前端绘图库，流程图与原型仍由内核渲染自包含 HTML。
- 不改变原型版本、确认与写说明书的既有流程。
- 不要求历史分析版本补字段；旧版本生成原型时按缺失项提示，不追溯改写。
