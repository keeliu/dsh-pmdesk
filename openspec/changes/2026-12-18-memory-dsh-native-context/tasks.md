# 任务清单

> 说明：本清单随规格一起交付，供开发按阶段推进并逐项勾选；文档完成不代表实现完成。除非用户明确要求，不自动重启 DSH 宿主进程。

## 规格覆盖

| 任务 | 能力 | 规格 |
| --- | --- | --- |
| 1 | ai-orchestration | ADDED DSH 原生上下文包注入（P0）/ 上下文包幂等与压缩后重建（P0）/ 场景上下文包内容与预算溢出（P0） |
| 2 | ai-orchestration | ADDED DSH 原生上下文包注入（P0） |
| 3 | ai-orchestration | ADDED 上下文包幂等与压缩后重建（P0） |
| 4 | project-memory | ADDED 记忆快照与查询契约（P0） |
| 5 | requirement-analysis | ADDED 分析引用快照与失效门禁（P0） |
| 6 | knowledge-base | ADDED 记忆只读检索桥接与隔离边界（P0） |
| 7 | ai-orchestration | ADDED 工具查询扩展与提示词一致（P0）/ 工具分页与深度读取（P0） |
| 8 | requirement-analysis / ai-orchestration | ADDED 影响预检查询落地（P1）/ 工具查询扩展与提示词一致（P0） |
| 9 | requirement-analysis | ADDED 分析引用快照与失效门禁（P0） |
| 10 | ai-orchestration | ADDED 会话事实采集与蒸馏（P1） |
| 11 | project-memory / ai-orchestration | ADDED 会话来源事实校验（P1）/ 会话事实采集与蒸馏（P1） |
| 12 | ai-orchestration / project-memory | ADDED 事实提案动作与确认流转（P1）/ 记忆快照与查询契约（P0） |
| 13 | requirement-analysis | ADDED 影响面结构与证据校验（P1） |
| 14 | knowledge-base | ADDED 记忆与功能索引混合引用（P1） |
| 15 | project-memory | ADDED 迭代记忆与上线回写（P2） |
| 16 | project-memory | ADDED 决策与术语记忆文档（P2） |
| 17 | ai-orchestration | ADDED 系统提示瘦身与契约校验（P2） |
| 18 | knowledge-base | ADDED 知识问答会话综合与引用编号（P2） |
| 19 | ai-orchestration | ADDED 上下文与记忆观测指标（P2） |
| 20 | ai-orchestration / project-memory | ADDED 迭代记忆上下文装配（P2）/ 迭代记忆与上线回写（P2） |
| 21 | ai-orchestration / project-memory / requirement-analysis / knowledge-base | 全能力内核测试覆盖上述全部需求 |
| 22 | ai-orchestration / project-memory / knowledge-base | 全能力 Agent 测试与提示契约校验覆盖上述全部需求 |
| 23 | ai-orchestration / project-memory / requirement-analysis / knowledge-base | 端到端脚本覆盖上述全部需求 |
| 24 | ai-orchestration / project-memory / requirement-analysis / knowledge-base | 回归验证上述全部需求 |
| 25 | ai-orchestration / project-memory / requirement-analysis / knowledge-base | 规格与任务收尾校验（覆盖上述全部能力） |
| 26 | ai-orchestration / project-memory / requirement-analysis / knowledge-base | 宿主重启后人工验收上述全部需求 |

## P0 实施任务

- [x] 1. 新增 `pmdesk-dsh/packages/kernel/src/server/services/memory-context.mjs` 并在 `pmdesk-dsh/packages/kernel/index.js` 或服务导出面暴露：实现确定性 `buildContextPack({projectId, requirementId, stage, scene, applicationIds, budget})`，包含 L0 索引、文档标题索引/摘要/版本/哈希/新鲜度、已确认事实与假设分区、涉及产品已实现功能索引（按模块/产品分组）、已发布 Wiki/KB 命中、迭代记忆与 gaps；`packHash` 稳定计算（sha256 稳定序列化）；场景配方（澄清/分析/流程图/原型/说明书/评审/迭代）；软预算默认 8000、硬上限 12000（`PMDESK_CONTEXT_BUDGET_CHARS` 夹在 4000–20000）；超限按优先级裁剪并产出 `omittedRefs` 与稳定引用/读取入口，`truncated` 标记；不调用模型、不读全文正文（仅元数据/摘要）。
- [x] 2. `pmdesk-dsh/bundles/pmdesk-agent/index.js`：按宿主当前版本实现 `MessageSourceMap` 对 `pmdesk-memory` 来源的声明；`composeAgent` 中通过 `agentCtx.effect` 注册 `agent/pre-step` 监听器：先 `next()`，非 enter 直接返回，pmdesk 会话计算场景/绑定信息与投影状态，需要时追加 `source.kind='pmdesk-memory'` 的 user 消息（带 `packHash/projectId/requirementId/stage/scene/meta`），返回 `{ ...decision, messages: [...decision.messages, packMessage] }`；不修改原用户消息、保留 `startsRequestSeries`；注入失败捕获并记录 `context-pack-failed`，原样返回决策；静态 `systemPrompt.section` 显式加 `interpolate: false`。
- [x] 3. `pmdesk-dsh/bundles/pmdesk-agent/index.js`（或独立 `context-projection.mjs`）：向 `ctx.sessionProjections` 注册 host-only 单元 `pmdesk.contextPack`（`stateVersion=1`、`init/apply` 纯同步、未命中返回同引用）：处理 `user/message` 注入标记、`compaction/summary` 的 `shadowedSeqs` 遮蔽判定、`compaction/end` 状态保持；注入前比较 `packHash` 与 `shadowed`，相同且未遮蔽时跳过并记录 `context-pack-skipped`，变化/遮蔽时重建并附引用差异列表；从检查点恢复不重复注入；注入失败不更新投影。
- [x] 4. `pmdesk-dsh/packages/kernel/src/server/services/memory.mjs` 与 `memory-facts.mjs`：扩展 `memorySnapshot` 输出文档 `hash/status/updatedAt/headings`、项目级可引用已确认事实（`citable`）与 `pendingCount/staleFactIds`、各应用文档摘要与功能索引摘要/计数；新增或复用的 `citable` 计算统一口径（confirmed、非 stale、来源有效、implemented 有合法 evidence）；扩展 `/projects/:id/memory` API 返回；事实/功能查询支持 `limit/offset` 分页信封（`nextOffset/truncated`）与既有筛选。
- [x] 5. `pmdesk-dsh/packages/kernel/src/server/services/project-docs.mjs`：`resolveRequirementDocs` 为每条文档补充 `hash`（内容 sha256/已有 content_hash）、`status`、`freshness`、`updatedAt`、`headings`（标题层级索引）；无法读取时保留条目并给 `hash:null,status:'missing'` 与错误字段；同步 `docSources` 在分析/上下文中的使用，确保不改变文档解析优先级与既有测试语义。
- [x] 6. `pmdesk-dsh/packages/kernel/src/server/services/knowledge-base.mjs`（可拆 `memory-search.mjs`）：实现记忆只读虚拟检索（active/stale `project_memory_docs` + confirmed facts 的标题/片段与事实单元）并接入 `searchKnowledge` 的 `memoryHits`/`origin='memory'`；保证不写 `knowledge_sources/knowledge_chunks`；`pmdesk_kb op=sources`、知识快照、交付物、覆盖率源统计、Wiki 编译源选择仍排除记忆文档；对以记忆文档路径请求编译返回 `SOURCE_NOT_COMPILABLE`。
- [x] 7. `pmdesk-dsh/bundles/pmdesk-agent/index.js` 与 `pmdesk-dsh/packages/kernel/src/server/api.mjs`：`pmdesk_query` 枚举与参数扩展 `context/facts/features/impact/docs`（含筛选与分页），更新 `pmdesk_query kind=memory` 兼容；修复提示词第 19 条等处的 `kind=docs` 引用；移除 `pmdesk_query`/`pmdesk_kb`/`pmdesk_read_doc` render 的 4000 字符截断，统一输出完整分页信封；`pmdesk_read_doc` 增加 `offset/limit/heading`、`nextOffset/headings`、路径白名单（工作区+记忆文档），扩展 `/projects/:id/docs/extract` 支持偏移/标题与记忆文档并标注 stale；新增长期契约测试校验提示词中的工具名、`kind`、`op`、动作名。
- [ ] 8. 新增影响预检服务（建议 `pmdesk-dsh/packages/kernel/src/server/services/impact.mjs` 或 `actions.mjs` 导出）：实现确定性 `impactPrecheck(projectId,{requirementId,applicationIds})`，按涉及产品汇总已实现功能、已确认基线/集成/决策事实、相关已发布页面与候选复用/改造/新增/外部系统线索及 `gaps`；每条候选带统一证据引用；接入 `pmdesk_query kind=impact`；保证只读、项目范围校验、不调用模型。
- [ ] 9. `pmdesk-dsh/packages/kernel/src/server/services/actions.mjs`：`normalizeAnalysis` 保留并补全 `contextRefs`（docs/facts/features/pages/citations）；在 `generate_analysis` 与 `update_analysis` 写入版本/推进状态前增加引用校验：文档版本/哈希/stale/missing → `ANALYSIS_MEMORY_STALE`，事实无效 → `ANALYSIS_REF_INVALID`，功能无效 → `ANALYSIS_FEATURE_INVALID`，页面失效/越权 → `ANALYSIS_REF_INVALID`，返回 details 定位；无记忆文档且无失效引用保持旧流程与 `docGaps`；分析版本 JSON 原样保存当次引用快照。

## P1 实施任务

- [ ] 10. `pmdesk-dsh/bundles/pmdesk-agent/index.js`（可抽 `memory-harvest.mjs` 到 kernel）与 `pmdesk-dsh/packages/kernel/src/server/db.mjs`：在 `agentCtx.effect`/`agent.ctx` 注册 `session/event` 监听器，在 `turn/end` 与 `compaction/summary|end` 后异步入队，按 append-only 日志与持久化水位（新增迁移表 `session_harvest_state`）采集未处理轮次；监听器不向当前会话 append、不阻塞、异常记录 `memory-harvest-error/failed`；通过 `ctx.get('llm')` 或宿主既有模型获取方式调用模型蒸馏候选事实（限 user/assistant 文本，跳过注入上下文/系统消息），校验每条 `source.quote` 为对应消息规范化后连续子串、会话归属当前项目/需求，再调用 `proposeFacts` 写为 `proposed`；实现 `sessionProjections` 辅助单元或等价状态读取，处理压缩 `shadowedSeqs` 范围补采；失败不前进水位可重试。
- [ ] 11. `pmdesk-dsh/packages/kernel/src/server/services/memory-facts.mjs`：实现会话来源校验函数并接入 `normalizeFact`/`proposeFacts`：`type='session'` 需 `sessionId` 且 `messageId` 或 `turnId`，`quote` 去空白后 ≥4 字符且可定位；不匹配返回 `FACT_SESSION_SOURCE_UNVERIFIED`/`FACT_SESSION_QUOTE_TOO_SHORT`；校验会话归属项目（需求会话映射/项目会话解析）；`factView` 保留会话定位字段与校验标记；手动无日志校验的来源标记未校验且不得进入 `citable`。
- [ ] 12. `actions-list.mjs`、`actions.mjs`、`proposals.mjs` 与 `bundles/pmdesk-agent/index.js`：新增封闭动作 `propose_memory_facts`（`ACTION_NAMES`、`ACTIONS`、Agent 动作清单、`SKILL_GATES` 要求 `pmdesk-memory` 技能，补充 `bundles/pmdesk-agent/skills/pmdesk-memory/SKILL.md` 及技能契约适配），action apply 调用 `proposeFacts` 并返回 `inserted/duplicates/conflicts/items`；确认前保持 `proposed`；同步提示词/技能说明与权限校验（不得直接确认）。
- [ ] 13. `pmdesk-dsh/packages/kernel/src/server/services/actions.mjs`：实现 `impact` 规范化（`applications/changes/externalSystems/noImpactReason/risks/pending`）与校验 `checkAnalysisImpact`：涉及产品覆盖 `ANALYSIS_IMPACT_COVERAGE`、变更类型与功能索引引用 `ANALYSIS_FEATURE_INVALID`、证据解析与必需 `ANALYSIS_IMPACT_EVIDENCE_REQUIRED`/`ANALYSIS_IMPACT_EVIDENCE_INVALID`、QA 低置信度降级为 pending、待确认项保留原因且不进入已确认集合、无依据 noImpact 按待确认处理；接入 `generate_analysis`/`update_analysis` 提交前校验并保留历史影响面原文；与任务 9 共用校验入口。
- [ ] 14. `pmdesk-dsh/packages/kernel/src/server/services/knowledge-base.mjs`：问答检索按「已发布页面 → 图谱邻居页面 → 记忆虚拟命中 → 源文档分块回退」实现，生成统一结构化引用（`page/chunk/memory-doc/memory-fact`，含 `id=C1..`、版本/哈希/时间/片段/`stale`）；stale 记忆不作为确定依据并在无可用证据时返回未覆盖与缺口；`knowledgeGraph` 合并只读虚拟功能/事实节点与关系且不写 `kg_nodes/kg_edges`；问答历史完整保存新引用类型；覆盖检索与问答范围/应用过滤。

## P2 实施任务

- [ ] 15. `pmdesk-dsh/packages/kernel/src/server/db.mjs`（迁移 `2026-12-18-memory-iteration`）与 `memory-facts.mjs`、`memory-writeback.mjs`：`memory_facts`、`memory_writebacks` 增加 `iteration_id`；`FACT_KINDS` 增加 `iteration`，`normalizeFact/factView/listFacts` 支持 `iterationId` 校验与过滤；`generateLaunchWriteback` 写入 `iterationId` 与变更原因（需求迭代关联）、`writebackView` 输出、`listWritebacks` 支持按迭代过滤；迭代场景/绑定迭代需求的上下文包装配该迭代已确认迭代记忆。
- [ ] 16. `pmdesk-dsh/packages/kernel/src/server/services/memory.mjs` 与 `memory-facts.mjs`、`api.mjs`：`MEMORY_KINDS` 增加项目级 `decision`（决策记录）与 `glossary`（术语表）；支持 list/read/snapshot/materials/headings、人工区保留、版本与哈希、外部修改检测；`renderFactsDoc` 按事实 kind 映射目标文档（`decision`→决策记录、`glossary`→术语表，其余保持既有目标），不登记知识库；产品级仍拒绝这两个 kind；`pmdesk_query kind=docs` 与 `pmdesk_read_doc` 可列出/读取。
- [ ] 17. `pmdesk-dsh/bundles/pmdesk-agent/index.js` 与技能正文：瘦身 `PROMPT_SECTION` 静态规则（保留身份/权限/范围/写入闸门/诚实性/工具入口/输出纪律，移出大段动作 JSON 示例和步骤到 `bundles/pmdesk-agent/skills/*/SKILL.md` 与工具 description，修正 `kind=docs` 等漂移）；新增提示词-运行时契约测试（解析工具名、`kind=`、`op=`、动作名与注册表/枚举比对，失败即红）；确认所有 `systemPrompt.section` 带 `interpolate:false`。
- [ ] 18. `pmdesk-dsh/packages/kernel/src/server/services/knowledge-base.mjs` 与 `pmdesk-dsh/bundles/pmdesk-agent/index.js`（`pmdesk_kb op=ask`）及 `pmdesk-wiki`/分析技能正文：问答响应增加稳定 `citationIds` 与 `synthesis:{allowed,citationIds,instruction}`；工具不再截断；内核保持确定性抽取且不调用模型；技能/提示要求 Agent 综合时逐句标注 `[C#]`、未覆盖时如实回复；不覆盖 `knowledge_qa` 确定性回答。
- [ ] 19. 事件日志与指标聚合：在 `memory-context.mjs`、Agent 上下文注入/工具调用、`memory-harvest`、分析校验、知识问答中按需写入 `context-pack-*`、`context-tool-call`、`memory-harvest*`、`analysis-ref-invalid`/`analysis-impact-invalid` 等事件（payload 仅范围/数量/哈希/耗时/结果码，不含正文）；新增 `services/memory-metrics.mjs` 与 `GET /projects/:id/memory/metrics?from=&to=`（现有角色权限与项目隔离），聚合上下文、采集、工具与引用统计，空数据返回 0。
- [ ] 20. 迭代记忆上下文最终接线（如第 15 项未一并完成）：在 `memory-context.mjs` 增加 `iterations` 节（需求 `iteration_id` 或迭代场景时取该迭代 confirmed `iteration` 事实，未绑定无节，不混入其他迭代；迭代说明书场景只给摘要与入口）；校验 `packHash` 包含迭代记忆引用版本/更新时间。

## 验证任务

- [ ] 21. 内核测试（`node --test`）：新增/更新 `memory-context.test.mjs`、`memory-harvest.test.mjs`、`analysis-impact.test.mjs`，更新 `memory.test.mjs`、`memory-facts.test.mjs`、`memory-p1p2.test.mjs`、`knowledge-base.test.mjs`、`knowledge-board.test.mjs`、`actions.test.mjs`、`project-docs.test.mjs`、`migrations.test.mjs`；覆盖上下文包内容/确定性/预算/溢出/失效、投影幂等、快照分区、分页与深读、来源校验、`propose_memory_facts`、引用门禁与错误码、影响结构与证据、预检只读性、KB 隔离与虚拟引用/stale、迭代记忆与回写、决策/术语渲染、指标聚合。每个能力覆盖成功、门禁失败、权限/范围拒绝、边界值。
- [ ] 22. Agent 测试：更新/新增 `bundles/pmdesk-agent/test/`（`pre-step` 注入与来源 kind、`interpolate:false`、失败降级、`pmdesk_query` 新 kind 与分页、`pmdesk_read_doc` 深读/白名单、`pmdesk_kb` 完整输出与 citationIds、`propose_memory_facts` 技能门禁、会话采集监听器不 append 当前会话、提示词契约一致性、技能契约与 `pmdesk-memory` skill）。
- [ ] 23. 端到端：更新 `pmdesk-dsh/scripts/e2e.mjs`（及必要的会话桩/测试辅助）覆盖：分析前预检与上下文注入、引用失效阻断、事实提案与确认、知识库混合引用与隔离边界、上线回写携带迭代信息；保持断言数不低于现有基线。
- [ ] 24. 回归：运行内核全量测试、Agent 全量测试、e2e 脚本与 `pmdesk-dsh/bundles/pmdesk-workbench/client.js` 的 `node --check`；确认既有测试无回归（仅允许任务范围内更新预期），不引入新运行时依赖。
- [ ] 25. 文档与契约收尾：更新 `openspec/changes/2026-12-18-memory-dsh-native-context/tasks.md` 勾选状态；如实现与规格有差异先修订增量规格；核对 `openspec/AGENTS.md` 校验清单（需求/场景/影响表/任务覆盖）。
- [ ] 26. 宿主加载与人工验收（需用户手动重启 DSH 或授权后执行，不自动重启）：验证 pmdesk 会话首轮可看到 `source.kind='pmdesk-memory'` 上下文包、同哈希不重复注入、阶段/文档换版后重建；工具长结果/长文档不被 4000 字符截断；会话结束产生待确认事实提案；分析可引用并门禁生效；知识库源文档/交付物/快照仍不含记忆文档，检索与问答可带版本哈希引用记忆；迭代与决策/术语记忆可见；指标接口返回统计。
