# 变更提案：用 DSH 原生机制落地动态记忆上下文、会话采集与影响分析

## 动机

`2026-12-11-memory-wiki` 与 2026-12-15 的用户界面验收已明确记忆与知识库的目标形态，但对齐 DSH 官方会话机制与当前代码后，仍存在以下缺口：

1. **上下文只靠提示词催促，没有在 DSH 步骤层真正装配**：`pmdesk-agent` 当前没有 `agent/pre-step` 监听器，系统提示词要求 Agent「先读记忆和知识库」，但每轮模型请求前没有由内核确定的动态上下文包；会话恢复、阶段推进、文档换版后也无法保证上下文与版本一致。
2. **工具返回被静默截断**：`pmdesk_query`、`pmdesk_kb`、`pmdesk_read_doc` 的 render 把 JSON/正文硬截为 4000 字符，Agent 看不到完整列表或文档，也没有 `offset/limit/nextOffset` 分页与深读入口。
3. **事实与功能索引没有进入会话查询面**：`memorySnapshot` 只返回文档，不含事实与功能索引；`pmdesk_query` 缺少 `context`、`facts`、`features`、`impact`、`docs` 查询，且提示词第 19 条引用了枚举中不存在的 `kind=docs`。
4. **会话到记忆的链路缺失**：没有监听 `session/event` 从会话日志抽取候选事实，也没有在 DSH 压缩（compaction）前后保证未处理轮次不丢失；Agent 没有提交事实提案的封闭动作。
5. **分析结果无法证明「基于哪一版记忆」**：`generate_analysis` / `update_analysis` 只把 `resolveRequirementDocs` 的简化元数据写进 `docSources`，没有内容哈希、新鲜度、`contextRefs` 或 `impact` 结构校验，记忆失效时不会阻断。
6. **记忆与知识库隔离后的只读桥缺失**：2026-12-15 已确定记忆文档不进入知识库源文档、快照与编译，但知识库检索、问答与图谱因此检索不到已确认记忆；需要一个不破坏隔离边界的只读虚拟视图。
7. **P2 欠账**：迭代记忆与回写联动、决策/术语记忆文档、系统提示瘦身与契约校验、问答会话综合、上下文指标仍停留在方案层。

## 本变更与既有变更的关系

- 承接 `2026-12-11-memory-wiki` 的能力目标与术语，不推翻 `2026-12-15-memory-docs-excluded-from-kb` 的隔离决定。
- 本变更把「方案能力」细化为可实现的 DSH 原生执行契约：`agent/pre-step` 注入、`source.kind` 声明、`sessionProjections` 幂等、`session/event` 采集边界、`ctx.llm` 蒸馏、分页深读、分析与知识库契约。
- 既有未归档子变更中的需求名称保持不变；本变更以新增需求补齐执行机制与缺口，不重复定义已覆盖的业务流程。

## 影响范围

| 能力 | 变更 |
| --- | --- |
| `ai-orchestration` | `agent/pre-step` 动态上下文包注入与 `source.kind`；`sessionProjections` 幂等与压缩后重建；场景内容与预算/溢出引用；`pmdesk_query` 扩展（context/facts/features/impact/docs）与提示词一致性；工具分页与 `pmdesk_read_doc` 深度读取；`session/event` 采集与 `ctx.llm` 蒸馏；`propose_memory_facts` 动作；系统提示瘦身与契约校验；上下文与记忆观测指标；迭代记忆上下文 |
| `project-memory` | 记忆快照与事实/功能索引查询契约；会话来源事实校验；迭代记忆事实与上线回写联动；决策与术语记忆文档 |
| `requirement-analysis` | 分析 `docSources` 带版本/哈希/新鲜度与 `contextRefs` 持久化；引用失效/越权门禁；`impact` 结构与证据校验；确定性影响预检查询；历史版本引用不改写 |
| `knowledge-base` | 记忆文档与已确认事实的只读检索桥接（不登记、不列入源文档、不进快照与编译）；搜索/问答/图谱的混合引用与版本哈希；问答在 Agent 会话内的可引用综合约定 |

## What Changes

### P0：动态上下文包、可验证引用与完整查询

- 新增内核侧确定性 `context pack` 构建服务：按场景装配 L0 索引与 L1 摘要，包含项目画像、产品基线与设计规范（含标题索引、版本、哈希、新鲜度）、已确认事实、功能索引、已发布 Wiki/知识库命中与当前迭代记忆；默认软预算 8000 字符、硬上限 12000 字符，超限保留稳定引用与读取入口，不静默截断。
- `pmdesk-agent` 增加 `agent/pre-step` 监听：先调用 `next()` 保留下游决策与 `startsRequestSeries`，再把上下文包作为 `user/message` 注入，来源使用已通过 `MessageSourceMap` 声明的 `source.kind = 'pmdesk-memory'`；不修改用户原始消息；注入失败不阻断回合；静态系统提示新增/修改节显式 `interpolate: false`。
- 新增 `sessionProjections` 投影单元 `pmdesk.contextPack` 记录 `packHash`、注入序号与遮蔽状态：同哈希不重复注入；记忆版本/阶段/涉及产品/需求状态变化时注入新版本与差异；压缩摘要替换遮蔽旧包后在下一次 pre-step 自动重注入；会话恢复从投影恢复不重复。
- 移除工具 render 的 4000 字符硬截断，统一分页结构 `{items,total,limit,offset,nextOffset,truncated}`；`pmdesk_read_doc` 支持 `offset/limit`（单次最多 40000 字符）与按标题读取，返回 `nextOffset`，并支持读取白名单内的记忆文档；JSON 不得被截成非法结构。
- `pmdesk_query` 枚举新增 `context`、`facts`、`features`、`impact`、`docs`：补全事实筛选、功能索引检索、影响预检候选、文档索引（版本/新鲜度/标题）与上下文包/差异查询；修复提示词第 19 条 `kind=docs` 漂移，并以测试约束提示词引用的工具/枚举/动作都在运行时契约内。
- `memorySnapshot` 向会话查询面暴露已确认事实、待确认计数、文档版本/哈希与功能索引摘要，保持用户级/项目级/产品级隔离；事实输出只把 `confirmed` 且非失效项放入可引用集合。
- 分析提交：`docSources` 补充 `hash/status/freshness/updatedAt`；`normalizeAnalysis` 保留并校验 `contextRefs` 与 `impact`；引用文档版本过期、记忆失效、引用事实/功能不存在或不属于相关产品时，阻断提交并返回稳定错误码与定位（`ANALYSIS_MEMORY_STALE`、`ANALYSIS_REF_INVALID`、`ANALYSIS_FEATURE_INVALID` 等）；无记忆文档时按既有 `docGaps` 提示但仍可提交。
- 知识库只读记忆桥：检索、问答、图谱可以引用 active/已确认的记忆文档与已确认事实，引用带 `relPath/version/hash/heading` 或 `factId/updatedAt/source`；不创建 `knowledge_sources` 行，不出现在源文档列表、交付物、知识快照、覆盖率源统计与编译源选择中。

### P1：会话采集、事实提案与影响结构

- 在 pmdesk 需求/项目会话中监听 `agent.ctx` 的 `session/event`：在 `turn/end` 后按游标消费追加日志，在 `compaction/summary|end` 时确保被压缩范围已纳入采集；用 DSH `ctx.llm` 或宿主模型蒸馏候选事实，校验引用原话确实存在于会话原文；只经 `proposeFacts` 写入 `proposed`，绝不自动确认；采集结果、来源与失败写入投影/事件；`session/event` 监听器不得向当前正在发布事件的会话追加内容，失败不得阻断回合。
- 新增封闭动作 `propose_memory_facts`（`actions-list.mjs`、`actions.mjs`、`pmdesk_propose_action` 清单与技能门禁 `pmdesk-memory`）：提交候选事实批次，经去重与冲突分组进入待确认队列，保持 `proposed` 状态，用户仍在记忆确认台逐条处理。
- 事实来源校验：`session` 来源必须带 `sessionId`、`messageId`/`turnId` 与 `quote`，且原话在对应会话消息中可定位；校验归属项目/需求；不匹配拒绝并返回 `FACT_SESSION_SOURCE_UNVERIFIED`。
- 分析 `impact` 结构落地：按涉及产品记录模块内功能影响（变更类型 `new/modify/reuse/deprecate`、说明、证据、状态）、外部系统变更、无影响说明、风险与待确认项；校验涉及产品覆盖、复用/改造/下线引用的功能索引条目存在且状态正确、已确认条目证据可解析，缺失即阻断；见证问题返回明细。
- 新增确定性影响预检：`impactPrecheck` / `pmdesk_query kind=impact` 按需求涉及产品与标题从功能索引、已确认集成/基线事实、已发布 Wiki 页面生成候选复用/改造/新增项与缺口；不调用模型、不写库。
- 知识库问答改为「页面优先 → 记忆虚拟视图 → 原文分块」的检索顺序，引用结构化且带版本/哈希/新鲜度；仅有 stale 证据时不作为确定结论覆盖，转缺口。
- 上线回写联动兼容迭代信息：回写提案与事实携带 `iterationId` 和分析版本、变更原因。

### P2：迭代记忆、提示瘦身、问答综合与观测

- 迭代记忆：新增项目级事实类型 `iteration` 与 `iteration_id`；记录迭代目标、范围变更、延期原因与复盘结论，可经提案确认；上下文包在需求绑定迭代时装配当前迭代记忆；上线回写写入 `iterationId` 与变更原因。
- 决策/术语记忆文档：`MEMORY_KINDS` 增加项目级 `decision`（决策记录）与 `glossary`（术语表），由已确认 `decision`/`glossary` 事实渲染机器区并保留人工区；产品级仍只允许 `baseline`/`design-spec`。
- 系统提示瘦身：`pmdesk:knowledge` / `pmdesk:workbench` 静态节只保留身份、权限与写入边界、范围约束、工具入口和输出纪律；动作 JSON 示例与操作步骤移入技能及工具描述；自动测试比对提示词中的工具名、`kind`、`op`、动作名与运行时契约。
- 知识问答综合：内核 `askKnowledge` 保持确定性抽取式回答与稳定 `citationId`；Agent 在会话中可基于返回引用综合结论，但每条结论必须标注引用编号，证据不足必须回复未覆盖；内核不直接调用模型。
- 上下文与记忆观测：通过事件日志记录上下文注入/跳过/重建/溢出、事实蒸馏与提案、工具调用与引用校验结果，提供项目级指标聚合接口；不记录正文，仅记录范围、数量、哈希与结果。

## 非目标

- 不推翻 `2026-12-15-memory-docs-excluded-from-kb`：记忆文档不重新登记为知识库源文档，不进入源文档列表、交付物、知识快照与 Wiki 编译源。
- 不让内核直接调用模型生成上下文包或知识问答结论；模型调用只发生在 DSH 会话（`ctx.llm` / Agent）内。
- 不允许 Agent 直接写入 `memory_facts` 为已确认状态或绕过提案/确认闸门。
- 不改动冻结的 `app/` 独立站点，不新增独立站点或第二套 AI 入口，不引入第三方运行时依赖。
- 本次仅产出规格与任务文档，不自动重启 DSH 宿主进程，不执行代码改动。
