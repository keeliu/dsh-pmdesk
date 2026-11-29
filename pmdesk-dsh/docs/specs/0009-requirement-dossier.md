# SPEC-0009 需求详情页信息结构

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0007（需求分层）、SPEC-0008（会话绑定）、SPEC-0011（输出物）
- 技能依据：`prd-assemble`（说明书五章 + 附录）、`prd-analysis`（分析字段）、`prd-visuals`/`prd-prototype`（图表与原型产物）

## 1. 目标与范围

### 1.1 目标

1. 一个页面完整呈现需求的相关信息与生命周期：从登记、澄清、分析、设计、评审、变更、排期到交付。
2. 信息密度高、层次清楚：用户能一眼看出「现在处于哪一步、缺什么、产物在哪、谁改了什么」。
3. 所有区块只读，修改仍走会话或既有动作（保持「阅读与修改分离」原则）。

### 1.2 不做

- 不做在线编辑分析正文/原型（仅在产物文件区提供 MD 编辑，见 SPEC-0011）。
- 不做需求合并/删除操作（沿用现有批量与丢弃动作）。
- 不做跨需求对比视图。
- 不新增业务字段（展示数据全部来自既有表与 SPEC-0006/0007/0008 新增字段）。

## 2. 信息结构（区块清单）

| # | 区块 | 展示内容 | 数据来源 |
|---|---|---|---|
| 1 | 顶部对象栏 | 编号（未编号时显示「未编号」）、标题、层级 Chip（史诗/普通）、状态 Chip（`序-名称` 或自定义状态名 + 环节标签）、停滞天数、所属项目、所属迭代 | `requirement.code/title/level/status/status_id/stall_since`、`status_definitions`、`project.name`、`iteration.name` |
| 2 | 操作行 | 返回、打开会话（已绑定则显示「进入会话」）、状态跟进（下拉，禁用项显示门禁原因）、刷新、累计花费 | `transitions[]`、`/session/cost` |
| 3 | 生命周期条 | 14 阶段进度：已过/当前/未到；异常态（挂起/已关闭/已丢弃）单独标记 | `status`、`core.STAGES`、`events` |
| 4 | 基本信息 | 编号、标题、层级、来源、**提交方（企业/部门/提交人/岗位/提交时间）**、负责人、**四类角色（产品经理/技术经理/测试工程师/实施工程师）**、优先级（等级+分数+估算人天）、创建/更新时间、所属迭代 | `requirement.*`、`submit_*`、`submitter_name/position/submitted_at`、`roles_json` |
| 5 | 需求澄清 | 五要素（角色/目标/范围/边界/验收）、涉及应用（名称+内外+置信度）、澄清轮次历史（时间/来源/字段）、确认快照时间 | `clarification_json`、`involved_apps_json`、`snapshot_json` |
| 6 | 需求分析 | 当前版本号与生成时间、**业务场景描述**、**业务流程说明**、四段摘要（业务描述/业务流程/功能清单/集成与验收）、功能数与规则数、校验问题列表、版本列表（V1..Vn） | `requirement_versions`、`analysis`、`analysis_fields_json.business_scenario/process_description` |
| 7 | 业务规则与支撑功能 | 规则条目、支撑功能条目（`rules[]`/`supportFunctions[]`，缺失时显示「技能未产出」） | `analysis.rules/supportFunctions` |
| 7b | **功能点与文档关联** | 功能点清单（`FUN-` 编号、名称、所属应用/模块、改动类型、描述、验收）；每个功能点挂接的流程图/原型页/说明书章节；失效引用单独标记 | `analysis_fields_json.functions[]`、`function_docs`、`output_files.function_id` |
| 8 | 流程图与架构图 | 图清单（编号、标题、类型：业务流/功能流/时序/状态/应用架构/系统架构/数据流）、状态（planned/rendered/ok/failed）、缩略图、点击侧栏预览或内联预览 | `flowcharts`、`output_files(kind=flowchart)` |
| 9 | 界面原型 | 原型版本、状态（draft/confirmed）、页面清单（应用-模块-功能、状态数、锚点）、逐页预览 | `prototypes`、`output_files(kind=prototype)` |
| 10 | 需求分析说明书 | 最新版本、状态（draft/published）、依据的分析版本与原型版本、章节完整性（五章 + 附录 A–O,Q）、预览/导出（HTML/Word/PDF） | `specs`、`output_files(kind=spec/spec-md)` |
| 11 | 评审与改进建议 | 评审轮次（第 N 轮、评审人、截止、结论）、每条建议（编号、标题、严重程度、责任人、状态、关联版本） | `reviews`、`suggestions` |
| 12 | 变更记录 | 变更编号、原因、内容摘要、分级（一般/中等/重大）、处理状态、影响的需求版本 | `changes` |
| 13 | 关联需求 | 上游/下游依赖（编号+标题+状态）、成环提示 | `dependencies` |
| 14 | 迭代与排期 | 所属迭代名、迭代周期、容量占用、排期时间 | `iterations`、`requirement.iteration_id` |
| 15 | 产物文件 | 文件清单（kind、名称、版本、相对路径、更新时间、是否人工编辑过）、预览/下载/在侧栏打开、同步按钮 | `output_files`、`/requirements/:id/outputs` |
| 16 | 操作日志 | 时间线（事件类型、操作人、摘要、生效时间）；默认最近 20 条，可展开全部；置于右下角，固定高度滚动 | `events` |
| 17 | 史诗专属：子需求 | 子需求清单（编号/标题/状态/迭代/优先级）+ 汇总（按状态、按优先级计数）+ 拆分项状态 | `requirements where parent_requirement_id`、`epic_json.decomposition` |

## 3. 布局

| 区域 | 规格 |
|---|---|
| 页面容器 | 高 = 视口剩余高度（`innerHeight - top`），自身不滚动；仅区块内部滚动 |
| 顶部（固定） | 1 对象栏 + 2 操作行 + 3 生命周期条，共约 132px，`flexShrink:0` |
| 主体 | 12 栅格；桌面（≥1280px）三列：左 4（基本信息/提出方/关联需求）、中 5（澄清/分析/说明文档）、右 3（图/原型/评审/变更/产物）；1200–1280px 两列；<1200px 单列 |
| 操作日志 | 横跨整行，固定在主体底部（`position: sticky; bottom: 0`），高 220px，内部滚动 |
| 史诗需求 | 主体额外加一行「子需求与拆分」占满整行；其余区块与分析/原型相关区块显示「史诗需求不产出，见子需求」 |
| 空态 | 每个区块一行灰字说明「尚未生成，可在会话里说「…」」；不隐藏区块，保持结构稳定 |
| 危险/异常 | 校验问题、依赖成环、冲突产物用 `warn`/`error` 色 Chip，不只靠颜色（附图标+文案） |

## 4. 数据模型与存储位置

- 不新增表。页面读取聚合接口 `GET /pmdesk/api/requirements/:id/dossier`（现状已返回大部分字段），本期补齐：
  - `level`、`parent`、`stories[]`、`epic`
  - `analysis.rules[]`、`analysis.supportFunctions[]`
  - `analysis_fields.business_scenario/process_description/process_steps/application_changes/functions[]`
  - `functions[]` 与其 `docs`（flowchart/prototype/spec 引用及 `missing` 标记）
  - `submitter {enterprise, department, name, position, submittedAt, stakeholderId}`
  - `roles {pm, tech, test, implement}`
  - `status {id, name, stage, stageLabel}` 与 `statusDefinitions[]`
  - `outputs[]`（含 `editedAt`/`conflictState`）
  - `flowcharts[].thumbnail`（指向 `output_files` 的 `relPath`）
  - `cost`（tokens/花费）
  - `iteration {id,name,startDate,endDate,capacityDays}`
- 事件读取 `GET /requirements/:id/events?limit=&before=`。

## 5. 接口与交互流程

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pmdesk/api/requirements/:id/dossier` | 页面主数据（一次请求） |
| GET | `/pmdesk/api/requirements/:id/events?limit=20` | 操作日志分页 |
| GET | `/pmdesk/api/outputs/:id` | MD 预览/编辑（SPEC-0011） |
| GET | `/pmdesk/api/specs/:id/html` | 说明书 HTML 预览（CSP 自包含） |
| GET | `/pmdesk/api/prototypes/:id/html?page=` | 原型单页预览 |
| GET | `/pmdesk/api/flowcharts/:id/html` | 流程图预览 |
| POST | `/pmdesk/api/session/open` | 「进入会话」 |

交互：

1. 从需求池/澄清页/搜索结果点「详情」→ 进入本页（独立整页，非弹窗）。
2. 点任一产物「预览」→ 右侧 Sidebar 打开（`sidebarRight.openResource`，SPEC-0011）；失败回退内联预览。
3. 点「进入会话」→ 若已绑定，跳回工作台并把光标放到会话输入框；未绑定则先弹绑定配置（SPEC-0008）。
4. 所有写操作只能通过「状态跟进」下拉与「进入会话」两条路径。

## 6. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 需求池/澄清页 | 提供入口（列表行「详情」） |
| 会话（0008） | 「进入会话」跳转；本页不内嵌会话 |
| 输出物（0011） | 产物区读写与预览复用其文件规范 |
| 迭代（0010） | 迭代详情反向链接到需求的排期信息 |
| 技能 | 区块 6/7/8/9/10 的数据只来自技能产物，插件不自行推断 |

## 7. 验收标准

- A1 任意状态的需求都能打开详情，页面自身不产生外层滚动条。
- A2 未编号需求顶部显示「未编号」，且不显示 `REQ-` 空串。
- A3 史诗需求不显示「需求分析/说明书」的生成按钮，只显示子需求与拆分区块。
- A4 分析版本有 3 个时，版本列表显示 V1–V3，当前版本标记正确。
- A5 任一产物点击「预览」能打开 DSH 侧栏；无会话绑定时提示先打开会话。
- A6 人工编辑过的 MD 显示「已手动编辑」Chip。
- A7 操作日志按时间倒序，默认 20 条，可加载更多，且每条含操作人。
- A8 依赖成环时关联需求区块显示 error 提示与成环路径。
- A9 页面首屏请求数 ≤ 3。

## 8. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | 操作日志固定底部还是可折叠？ | A 固定 220px 高（建议）／B 折叠面板／C 独立页签 |
| Q2 | 分析正文是否要在详情页展示全文？ | A 只展示摘要 + 侧栏预览全文（建议）／B 内联全文 |
| Q3 | 是否需要「版本差异对比」？ | A 本期只标版本号（建议）／B 实现 diff |
| Q4 | 史诗详情的子需求是否支持就地推进状态？ | A 只跳转（建议）／B 支持批量推进 |
| Q5 | 详情页是否显示花费？口径同 SPEC-0008（全部会话累计）？ | A 显示（建议）／B 不显示 |
| Q6 | 三列在 1280px 以下如何降级（两列还是单列）？ | A 1200–1280 两列（建议）／B 直接单列 |
| Q7 | 功能点区块的形态：表格还是卡片？ | A 表格（编号/名称/应用/改动类型/文档数）+ 展开行看文档（建议）／B 卡片列表 |
| Q8 | 自定义状态是否显示原 14 阶段序号？ | A 显示「环节标签」不显示序号（建议）／B 仍显示序号 |
| Q9 | 提交方与干系人是否在详情页提供「打开干系人」跳转？ | A 提供跳转设置页 S2（建议）／B 不跳转 |
| Q10 | 四类人员是否允许在详情页直接改（不经提案）？ | A 允许（沿用现有 leads 编辑，建议）／B 只能通过会话/设置 |
