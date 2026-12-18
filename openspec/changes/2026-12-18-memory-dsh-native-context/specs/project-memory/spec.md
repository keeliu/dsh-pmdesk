# project-memory 增量

## ADDED Requirements

### Requirement: 记忆快照与查询契约（P0）
系统 SHALL 扩展记忆快照与事实查询输出，使会话上下文装配与 Agent 工具能够读取已确认事实、文档版本/内容哈希/新鲜度与功能索引摘要，同时保持用户级、项目级与产品级的范围隔离。快照 SHALL 将可引用事实（已确认、非失效、来源有效）与待确认/假设/待核实内容分区，并保留待确认计数与失效条目提示。

#### Scenario: 项目级快照包含事实与文档元数据
- **WHEN** 调用 `memorySnapshot(projectId)` 或 `pmdesk_query kind=memory`（未指定应用）
- **THEN** 返回项目级文档及其实例 `version/hash/status/updatedAt/headings` 摘要
- **AND** 返回项目级已确认且非失效事实的 `citable` 条目与 `pendingCount`
- **AND** 返回各已登记应用的文档摘要与功能索引计数或摘要
- **AND** 不包含其他项目或其他用户的记忆

#### Scenario: 产品级快照范围隔离
- **WHEN** 调用 `memorySnapshot(projectId, { applicationId })` 且该应用属于当前项目
- **THEN** 返回该应用的产品基线与设计规范文档，以及该应用的已确认产品级事实与已实现功能摘要
- **AND** 不返回项目级事实或其他应用的事实与功能
- **AND** 应用不属于当前项目时返回 404 或不存在的错误

#### Scenario: 待确认与失效分区
- **WHEN** 项目同时存在 `proposed` 事实、假设/待核实事实与 stale 的已确认事实
- **THEN** `proposed` 事实只计入 `pendingCount`，不出现在可引用事实列表
- **AND** stale 或来源失效的已确认事实不出现在可引用列表，只列入失效提示或 `staleFactIds`
- **AND** 每条可引用事实带有 `id/scope/kind/factType/statement/source/updatedAt/citable` 字段

#### Scenario: 事实与功能分页查询
- **WHEN** 调用事实或功能查询并传入 `limit`、`offset` 与筛选条件
- **THEN** 返回 `{ items, total, limit, offset, nextOffset, truncated }`
- **AND** 事实查询可按 `scope/applicationId/kind/factType/status/keyword` 过滤
- **AND** 功能查询可按 `applicationId/module/status/keyword` 过滤并返回来源与基线版本

### Requirement: 会话来源事实校验（P1）
系统 SHALL 对来源类型为 `session` 的事实执行来源完整性与原话校验：必须包含会话标识、消息或轮次定位与引用原话，且原话必须能在对应会话日志消息中按规范化空白后定位；会话必须归属同一项目。校验失败的事实 SHALL 被拒绝并返回稳定错误码，未能校验的会话来源事实不得作为确定证据。

#### Scenario: 有效会话来源
- **WHEN** 候选事实来源为 `{ type: 'session', sessionId, messageId, turnId, quote }` 且 `quote` 是对应会话消息原文的连续子串
- **THEN** 系统接受该来源并保存会话、消息、轮次与原话字段
- **AND** 事实详情与查询结果返回可用于跳转的会话定位字段
- **AND** 自动采集链路将其标记为已校验来源

#### Scenario: 原话不匹配
- **WHEN** 会话来源的 `quote` 在对应会话消息文本中找不到（统一首尾空白与换行后仍不匹配）
- **THEN** 系统拒绝该事实并返回 `FACT_SESSION_SOURCE_UNVERIFIED`
- **AND** 不写入事实表

#### Scenario: 来源字段缺失或过短
- **WHEN** 会话来源缺少 `sessionId`、`messageId` 与 `turnId` 均缺失，或 `quote` 去空白后少于 4 个字符
- **THEN** 系统拒绝并返回 `FACT_SESSION_SOURCE_UNVERIFIED` 或 `FACT_SESSION_QUOTE_TOO_SHORT`
- **AND** 说明需要补充的字段

#### Scenario: 跨项目会话来源
- **WHEN** 来源会话不属于当前项目或当前需求
- **THEN** 系统拒绝保存并返回 `FACT_SESSION_SOURCE_UNVERIFIED`
- **AND** 不泄露其他项目的会话内容

#### Scenario: 未校验来源不得作确定证据
- **WHEN** 手动录入的会话来源事实缺少宿主会话日志可校验或标记为未校验
- **THEN** 该事实可保留为待确认/待核实并展示未校验标记
- **AND** 在确认前或补足其他合法来源前，不得进入分析证据区与可引用集合

### Requirement: 迭代记忆与上线回写（P2）
系统 SHALL 支持项目级迭代记忆：事实类型 `kind='iteration'` 并关联 `iterationId`，用于记录迭代目标、范围变更、延期原因与复盘结论；事实与回写提案 SHALL 支持按迭代过滤和携带迭代标识。需求进入上线回写流程时，系统 SHALL 把需求的 `iterationId` 写入回写提案与生成的产品级事实，并在回写视图中展示迭代标识。

#### Scenario: 保存迭代记忆
- **WHEN** 用户确认一条 `kind='iteration'` 的项目级事实且来源合法
- **THEN** 事实记录 `iteration_id` 并归属当前项目
- **AND** 可按迭代 id 查询该迭代的已确认记忆
- **AND** 传入不属于当前项目的迭代 id 时拒绝保存

#### Scenario: 非项目级迭代事实
- **WHEN** 候选迭代事实被声明为用户级或产品级
- **THEN** 系统拒绝该范围并提示迭代记忆只能为项目级
- **AND** 不写入事实表

#### Scenario: 上线回写携带迭代与变更原因
- **WHEN** 绑定某迭代的需求进入已上线状态并生成上线回写提案
- **THEN** 回写提案记录 `iterationId`、需求编号、分析版本与变更原因
- **AND** 生成的待确认产品级事实携带相同 `iterationId`
- **AND** 回写确认后功能索引与产品级事实按既有规则更新，拒绝时记录原因且索引不变

#### Scenario: 按迭代查询回写
- **WHEN** 查询回写列表并传入 `iterationId`
- **THEN** 系统只返回该迭代关联的回写提案
- **AND** 不返回其他迭代或未绑定迭代的记录

### Requirement: 决策与术语记忆文档（P2）
系统 SHALL 在项目级记忆文档类型中增加 `decision`（决策记录）与 `glossary`（术语表），并支持列表、读取、版本、新鲜度、原材料清单与快照。已确认的 `decision` 与 `glossary` 事实 SHALL 渲染到对应项目级 Markdown 文档的机器区并保留人工区；产品级仍只允许 `baseline` 与 `design-spec`，不得写入决策与术语文档。

#### Scenario: 渲染决策与术语文档
- **WHEN** 用户确认一条项目级 `kind='decision'` 或 `kind='glossary'` 事实
- **THEN** 系统将已确认事实渲染到 `决策记录` 或 `术语表` 记忆文档的机器区
- **AND** 保留该文档人工区内容与既有版本规则
- **AND** 在 `project_memory_docs` 中维护登记行与内容哈希，且不登记到知识库源文档

#### Scenario: 读取与列出新文档类型
- **WHEN** 用户或 Agent 调用记忆列表/读取接口或 `pmdesk_query kind=docs` 查询 `decision`、`glossary`
- **THEN** 返回对应文档的 `kind/label/relPath/version/status/hash/updatedAt` 与标题索引，不内联全文
- **AND** 文档尚未生成时返回空态而不是错误
- **AND** 可用 `pmdesk_read_doc` 按返回路径分页深读

#### Scenario: 产品级禁止新文档类型
- **WHEN** 写入请求对某个 `applicationId` 指定 `kind='decision'` 或 `kind='glossary'`
- **THEN** 系统拒绝并返回允许的产品级类型（`baseline`、`design-spec`）
- **AND** 不创建文件或登记行

#### Scenario: 人工区保护与外部修改
- **WHEN** 重新渲染决策记录或术语表且文件人工区被修改
- **THEN** 人工区内容原样保留
- **AND** 外部修改仍按既有哈希检测规则标记并支持导入为候选事实，不静默覆盖
