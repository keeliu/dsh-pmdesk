# knowledge-base 增量

## ADDED Requirements

### Requirement: 记忆只读检索桥接与隔离边界（P0）
系统 SHALL 在知识库检索、问答、图谱与覆盖率查询中提供对已确认记忆的只读虚拟检索：记忆文档取自 `project_memory_docs` 中 active/stale 的项目级与产品级文档，事实取自已确认且非失效的 `memory_facts`。桥接结果 SHALL 标注 `virtual: true` 与 `origin: 'memory'`，并携带 `relPath/version/hash/heading` 或 `factId/updatedAt/source`。桥接 SHALL NOT 创建或更新 `knowledge_sources`、`knowledge_chunks` 或全文索引行，记忆文档 SHALL NOT 出现在源文档列表、交付物列表、知识快照、覆盖率源统计与 Wiki 编译源选择中；stale 记忆文档或事实 SHALL NOT 被当作确定结论依据。

#### Scenario: 检索返回记忆虚拟命中
- **WHEN** 调用知识库检索并命中已确认事实或 active 记忆文档片段
- **THEN** 结果在 `memoryHits` 中返回虚拟命中条目，包含 `origin:'memory'`、`virtual:true`、文本片段与引用结构
- **AND** 文档引用包含 `relPath/kind/version/hash/heading`，事实引用包含 `factId/kind/factType/updatedAt/source`
- **AND** 原有页面与源文档分块结果保持原字段与语义

#### Scenario: 知识库隔离边界不变
- **WHEN** 执行记忆虚拟检索、问答或图谱查询
- **THEN** `knowledge_sources`、`knowledge_chunks` 及全文索引行数不增加，不存在 `origin='memory'` 的新登记行
- **AND** `pmdesk_kb op=sources`、知识快照上传文档、交付物列表与源文档计数不返回记忆文档
- **AND** 以记忆文档路径发起编译任务时被拒绝或忽略并返回 `SOURCE_NOT_COMPILABLE`
- **AND** 删除记忆文档登记行后源文档与编译记录不残留孤儿行

#### Scenario: 范围过滤
- **WHEN** 检索或问答传入 `applicationId` 或请求用户仅可访问当前项目
- **THEN** 记忆虚拟命中只包含当前项目及该项目级或传入应用级/项目回退范围的内容
- **AND** 不返回其他项目、其他应用或无权范围的事实与文档片段

#### Scenario: stale 记忆不作为确定依据
- **WHEN** 唯一相关记忆文档状态为 stale 或事实新鲜度为 stale/来源失效
- **THEN** 该命中在结果中标注 `stale: true` 或不被纳入确定结论
- **AND** 问答无法用非 stale 证据回答时返回未覆盖并记录缺口
- **AND** 不把失效内容作为确定引用

### Requirement: 记忆与功能索引混合引用（P1）
系统 SHALL 让知识问答与图谱能够在原有页面/源文档基础上引用已确认记忆与功能索引，并输出统一、可按编号定位的引用结构。问答检索顺序 SHALL 为已发布 Wiki 页面优先、图谱邻居页面其次、记忆虚拟命中再次、源文档分块回退；引用 SHALL 记录类型、来源版本或哈希与片段；无足够非失效证据时 SHALL 返回「知识库未覆盖」并记录缺口。

#### Scenario: 页面与记忆事实共同引用
- **WHEN** 问题可由已发布页面与已确认事实共同回答
- **THEN** 回答引用同时包含 `type:'page'` 与 `type:'memory-fact'`（或 `type:'memory-doc'`）条目
- **AND** 每条引用带 `id`（如 `C1`、`C2`）、`quote` 与版本/哈希/时间字段
- **AND** 回答正文列出对应引用来源

#### Scenario: 仅记忆可覆盖
- **WHEN** 没有相关已发布页面或源文档分块，但存在相关已确认事实或 active 记忆文档且请求范围匹配
- **THEN** 系统基于记忆虚拟命中生成带引用的抽取式回答
- **AND** 引用包含对应文档版本/哈希或事实 id 与更新时间
- **AND** `covered` 为 true，置信度按来源与新鲜度给出

#### Scenario: 记忆与原文同时命中
- **WHEN** 问题同时命中已发布页面、已确认事实与源文档片段
- **THEN** 引用排序体现页面优先、记忆次之、原文回退的顺序
- **AND** 每条引用的 `type` 与 `ref/version/hash` 可区分
- **AND** 相同原文片段不重复计为多个独立证据

#### Scenario: 无覆盖与缺口
- **WHEN** 页面、记忆与源文档均无可用非失效证据
- **THEN** 返回 `covered: false` 与「知识库未覆盖…」回答
- **AND** 按既有规则记录 `knowledge_gaps` 与能力问题
- **AND** 不生成无引用的结论

#### Scenario: 图谱包含只读记忆节点
- **WHEN** 查询知识图谱且类型或种子涉及功能或已确认事实
- **THEN** 返回结果中可包含来自功能索引与已确认事实的只读虚拟节点及关系，带 `virtual:true` 与证据引用
- **AND** 查询不向 `kg_nodes`、`kg_edges` 写入新行
- **AND** 原有已持久化节点与边结果保持兼容

#### Scenario: 问答留痕含新引用类型
- **WHEN** 包含记忆引用的问答被保存并查询问答历史
- **THEN** 保存的 `citations` 完整保留新引用类型及其版本/哈希/时间字段
- **AND** 重复查询同一问答得到相同引用列表与确定性抽取回答

### Requirement: 知识问答会话综合与引用编号（P2）
系统 SHALL 保持内核 `askKnowledge` 为确定性的抽取式问答并生成稳定引用编号；内核 SHALL NOT 直接调用模型。Agent 在会话中通过 `pmdesk_kb op=ask` 获取结果时，工具 SHALL 返回引用列表、可综合标记与引用编号；Agent 综合回答时 SHALL 仅依据返回引用并逐条标注引用编号，证据不足时 SHALL 回复未覆盖，不得编造结论。

#### Scenario: 工具返回可综合契约
- **WHEN** Agent 调用 `pmdesk_kb op=ask`
- **THEN** 返回完整未被截断的结果，包含 `answer`、`citations`、`confidence`、`covered`、`gaps` 与带 `citationIds` 的 `synthesis` 字段
- **AND** `synthesis.allowed` 仅在 `covered` 为 true 时为 true
- **AND** `synthesis.instruction` 要求仅基于引用综合并逐句标注 `[C#]`，证据不足时回复未覆盖

#### Scenario: 内核确定性可复现
- **WHEN** 以相同问题、项目范围与相同数据分别两次调用内核问答
- **THEN** 两次返回的 `answer`、`citations` 编号与顺序、`covered` 与 `confidence` 一致
- **AND** 内核执行过程中不调用任何模型适配器或外部模型服务

#### Scenario: 未覆盖时的综合约束
- **WHEN** 问答结果为 `covered: false`
- **THEN** `synthesis.allowed` 为 false 且 `citationIds` 为空
- **AND** 技能与提示契约要求 Agent 回复未覆盖主题并给出缺口，不得给出无引用结论

#### Scenario: 会话综合不篡改内核记录
- **WHEN** Agent 基于引用在会话回复中综合结论
- **THEN** `knowledge_qa` 与问答历史保存的确定性 `answer` 与 `citations` 不被 Agent 综合文本覆盖
- **AND** 会话回复由 DSH 会话日志保存且引用编号可回溯到问答引用列表
