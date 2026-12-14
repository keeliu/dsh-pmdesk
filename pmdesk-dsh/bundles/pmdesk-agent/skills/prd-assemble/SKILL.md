---
name: prd-assemble
description: "需求说明书组装与交付：把分析版本、流程图、原型与设计规范组装为七章说明书（五章正文 + 两章附录），生成 Markdown、自包含 HTML 与 DOCX，生成后必须经 prd-quality 质检通过才能发布。"
---

# 需求说明书组装

## 何时使用

- 分析、原型已确认，用户要求生成或重新生成说明书。
- 评审意见落地后需要出新版本说明书。

## 前置条件

1. 存在分析版本，且范围内的应用都有功能设计：`applicationDesigns` 非空，每条功能带 `description` 或 `acceptance`，涉及的内外系统都有功能点。
2. 分析版本带 `diagramPlan`，或需求下已有流程图；每个应用的主要功能在 `diagramPlan` 中有对应图题。
3. 原型已确认；有业务流程的需求已有流程图（`archify` 或 `prd-visuals`）。
4. 设计规范可用（项目设计规范目录或画像约定）。

条件不满足时 `generate_spec` 返回 `SPEC_ANALYSIS_INCOMPLETE`，`details.gaps` 列出缺口（`applicationDesigns`、`functions:<名称>`、`diagramPlan`）。先说明缺哪一项，并给出对应动作（`update_analysis` / `generate_flowchart` / `generate_prototype` / `confirm_prototype`），不要强行组装。

## 章节结构

章节由内核按契约渲染，共七节，顺序与名称固定：

| 章 | 内容 | 数据来源 |
| --- | --- | --- |
| 一、概述 | 需求背景、目标、范围、边界、涉及应用 | description、澄清答案 |
| 二、业务流程 | 图表计划表（图类型/图题/场景/已生成或待生成）、业务流程步骤、已生成流程图 | flows、diagramPlan、flowcharts |
| 三、需求说明 | 角色、场景、功能清单总表（应用/模块/功能/验收口径） | clarification.roles、applicationDesigns |
| 四、功能说明 | 按应用分节，应用内按模块分组：功能（含说明与验收）、字段表、状态、交互、规则、支撑功能 | applicationDesigns 的 functions/rules/supportFunctions |
| 五、集成与验收 | 按集成系统分节：方向、功能点；末尾验收口径 | integrationSystems、acceptance |
| 附录 A：界面原型 | 原型页面按应用分组，内联缩略图，缺失时占位 | prototypes pages |
| 附录 B：追踪清单与变更记录 | 分析/原型版本、生成技能、生成时间、评审轮次、图计划完成度、变更记录 | 版本号、技能证据、评审轮次 |

需求编号只允许出现在附录 B，正文五章与附录 A 不写编号。功能章节字段为空时写「分析未提供字段」，不得臆造。

## 生成与发布

说明书环节固定三步，缺一不可：

1. `generate_spec`：内核渲染 HTML，自动跑确定性质检（章节契约、应用覆盖、集成覆盖、原型绑定、术语泄漏、编号越界、追踪完整、分析功能说明与原型覆盖、图计划落地）并写入质检报告；响应返回 `quality.conclusion`。分析结构不全时先被 `SPEC_ANALYSIS_INCOMPLETE` 拦下，按 `gaps` 补齐后再生成。
2. `run_spec_quality`：按 prd-quality 做语义检查，把合并后的问题清单以 `payload.findings` 提交：

```json
{"action": "run_spec_quality", "payload": {"specId": "SPEC-...", "findings": [{"id": "M-03", "level": "blocker", "location": "四、功能说明 / CRM", "issue": "规则缺少异常分支", "action": "update_analysis"}]}}
```

3. `publish_spec`：仅在最新报告结论为「通过」时提交。存在阻断项时内核拒绝发布，必须按 findings 的 `action` 修复分析或原型后重新生成，再质检。

工作台的「重新质检」只提交空 `findings`，仅跑确定性检查；语义项仍由本技能补齐。

## 硬规则

1. 章节名称固定，评审意见只能修改内容，不能新增/合并章节，也不能插入自定义 HTML。
2. 应用与集成系统章节的顺序：先项目内应用（按清单顺序），再集成系统。
3. 原型附录按应用分组，未标注应用的页面单列并提示补标。
4. 说明书正文不出现数据库、接口、代码类描述；技术细节留在分析版本的外部说明字段。
5. 每次生成产生新版本，不覆盖历史版本；发布后修改必须走变更流程。
6. 未经 `run_spec_quality` 且报告未通过时，不得宣称说明书可发布。

## 标注副本（评审入口）

- 内核写说明书 HTML（`07-deliverables/*-说明书-v<n>.html`）时自动生成同目录 `*.annotated.html` 可标注副本；迭代说明书 HTML 同理。
- 质检确定性检查包含标注契约：ANN-01 对说明书正文执行内存注入并自检（运行时、数据块、pageId 一致），ANN-02 检查落盘副本存在且结构完整；缺失副本会进入质检报告（建议项，不阻断发布）。
- 评审者打开标注副本写修改意见；模型按 page-annotator 契约读取并归入改稿提案，不自行注入、不改写 HTML。

## DSH 运行适配

- 不执行技能包内的 Word/HTML 生成脚本；内核生成 Markdown/HTML，需要 DOCX 时由用户在工作台导出。
- 生成后文件同步到 `<工作区>/07-deliverables/`，右屏可预览；预览走 DSH 右侧边栏文件预览。
- 提交前确认本会话已加载 `prd-assemble`。
