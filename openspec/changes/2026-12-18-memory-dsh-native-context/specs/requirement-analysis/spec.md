# requirement-analysis 增量

## ADDED Requirements

### Requirement: 分析引用快照与失效门禁（P0）
系统 SHALL 在分析提交时把所引用的记忆文档（版本、内容哈希、新鲜度）、事实、功能条目与 Wiki 页面版本保存为 `contextRefs`，并让解析出的 `docSources` 带 `hash/status/freshness/updatedAt/headings`。`generate_analysis` 与 `update_analysis` SHALL 在写入新版本前校验引用仍指向当前有效版本：文档被替代或失效、哈希变化、事实非已确认/已失效、功能不存在或不属于涉及产品时 SHALL 阻断提交并返回稳定错误码与定位；未引用任何记忆文档的旧式分析提交 SHALL 保持兼容并按 `docGaps` 提示缺口。历史分析版本的引用 SHALL 原样保留，不随当前记忆变化被改写。

#### Scenario: 成功保存引用快照
- **WHEN** Agent 提交包含 `contextRefs` 的分析版本且引用均有效
- **THEN** 系统在分析版本中保存 `contextRefs.docs/facts/features/pages` 与每条的版本/哈希/时间定位
- **AND** `docSources` 每条包含 `relPath/kind/scope/applicationId/version/hash/status/updatedAt/headings`
- **AND** 返回值与分析版本详情可按原样读取这些引用

#### Scenario: 引用文档版本过期或哈希变化
- **WHEN** 分析引用的产品基线或设计规范版本已被新版本替代、文档状态为 stale/missing 或内容哈希与引用不一致
- **THEN** 提交被阻断并返回 409 与错误码 `ANALYSIS_MEMORY_STALE`
- **AND** `details` 列出 `relPath`、引用版本/哈希、当前版本/哈希与当前状态
- **AND** 不写入新的分析版本、不推进需求状态

#### Scenario: 引用事实无效
- **WHEN** `contextRefs.facts` 引用的事实不存在、属于其他项目、状态不是已确认、已被替代、新鲜度为 stale、来源失效，或声明已实现但缺少合法证据
- **THEN** 提交被阻断并返回错误码 `ANALYSIS_REF_INVALID`
- **AND** `details` 列出 `factId` 与具体原因

#### Scenario: 引用功能无效
- **WHEN** `contextRefs.features` 或影响面引用的功能条目不存在、属于其他项目或其他产品、或状态不是已实现
- **THEN** 提交被阻断并返回错误码 `ANALYSIS_FEATURE_INVALID`
- **AND** `details` 列出 `featureId`、所属产品与原因

#### Scenario: 引用页面失效或越权
- **WHEN** `contextRefs.pages` 引用的 Wiki 页面未发布、已归档、版本不一致或不属于当前项目
- **THEN** 提交被阻断并返回 `ANALYSIS_REF_INVALID`
- **AND** 不把该页面作为有效证据保存到新版本

#### Scenario: 无记忆文档的存量流程
- **WHEN** 项目或涉及产品尚无记忆文档且分析提交未声明失效引用
- **THEN** 系统按既有流程保存分析版本并在 `docSources.gaps` 列出缺失文档
- **AND** 不返回引用类错误
- **AND** 需求状态推进保持既有规则

#### Scenario: 历史版本引用不改写
- **WHEN** 记忆文档或事实在新版本提交后发生变化
- **THEN** 查看历史分析版本时仍返回该版本当时保存的 `contextRefs` 与 `docSources`
- **AND** 不用当前文档版本替换历史引用

### Requirement: 影响面结构与证据校验（P1）
系统 SHALL 在分析版本中规范化并保存结构化 `impact`：按涉及产品记录功能变化（模块、功能名、变更类型 `new/modify/reuse/deprecate`、说明、证据与状态）、外部系统变化、无影响说明、风险与待确认项。系统 SHALL 在分析提交时校验涉及产品覆盖、变更类型与功能引用、证据可解析性与状态一致性；不满足项的确定结论 SHALL 被阻断，待确认项 SHALL 保留原因且不进入已确认影响集合。

#### Scenario: 规范化影响面结构
- **WHEN** 分析提交包含 `impact`
- **THEN** 系统保存 `impact.applications`（每项含 `applicationId`、`changes`、`externalSystems`、可选 `noImpactReason`）、`impact.risks` 与 `impact.pending`
- **AND** 每条 `changes` 含 `module/functionName/changeType/description/evidence/status`
- **AND** `changeType` 不在 `new/modify/reuse/deprecate` 内时返回参数校验错误

#### Scenario: 涉及产品未覆盖
- **WHEN** 涉及应用集合中的某产品在 `impact.applications` 中没有条目
- **THEN** 若该产品没有带证据的 `noImpactReason`，系统阻断提交并返回 `ANALYSIS_IMPACT_COVERAGE`
- **AND** `details` 列出缺失的产品 id 与名称

#### Scenario: 复用改造下线引用功能索引
- **WHEN** 某条变更类型为 `reuse`、`modify` 或 `deprecate`
- **THEN** 该条必须带 `featureId` 且对应功能存在于该产品与当前项目的 `application_features` 中
- **AND** 声称复用的功能状态必须为已实现，改造与下线引用的功能必须存在且属于该产品
- **AND** 不满足时阻断并返回 `ANALYSIS_FEATURE_INVALID`

#### Scenario: 新增功能说明差异
- **WHEN** 某条变更类型为 `new`
- **THEN** 该条必须有 `functionName`、`module`、`description` 与证据
- **AND** 不得引用不匹配的 `featureId`
- **AND** 若与现有已实现功能同名或高度相似，响应返回告警但不自动改写变更类型

#### Scenario: 已确认影响必须有可解析证据
- **WHEN** 某条影响记录 `status='confirmed'`
- **THEN** 至少存在一条可解析证据，类型为 `feature/fact/wiki/doc/kb` 或带引用的问答证据
- **AND** `fact` 证据必须为已确认非失效事实，`wiki` 证据必须为已发布且版本匹配，`doc` 证据必须与当前文档版本/哈希匹配
- **AND** 无有效证据时阻断并返回 `ANALYSIS_IMPACT_EVIDENCE_REQUIRED` 或 `ANALYSIS_IMPACT_EVIDENCE_INVALID`
- **AND** 低置信度问答证据被降级为待确认告警，不作为确定证据

#### Scenario: 待确认项与无证据声明
- **WHEN** 影响记录 `status='pending'` 且缺少证据
- **THEN** 系统允许保存但要求写明待确认原因
- **AND** 该条不出现在已确认影响集合、评审摘要与上线回写输入中
- **AND** 无依据的无影响声明按待确认处理并提示补充依据

#### Scenario: 证据越权
- **WHEN** 证据指向其他项目、无权访问的文档/页面或其他用户级数据
- **THEN** 系统按不可解析处理并阻断该确定条目
- **AND** 不返回证据指向正文

### Requirement: 影响预检查询落地（P1）
系统 SHALL 提供确定性的影响预检服务与 `pmdesk_query kind=impact` 查询：依据需求涉及产品、标题与摘要关键词，从已实现功能索引、已确认基线/集成事实、已发布 Wiki 页面与知识库检索结果生成候选复用、改造、新增项及外部系统线索，并列出底座缺口。预检 SHALL 只读、不调用模型、不写入任何业务表，且每条候选带可解析证据引用。

#### Scenario: 按需求生成影响预检
- **WHEN** Agent 对已登记涉及产品的需求调用 `pmdesk_query kind=impact`
- **THEN** 返回按产品分组的已实现功能列表、相关已确认基线/集成/决策事实、相关已发布 Wiki 页面与候选复用/改造/可能新增项
- **AND** 每条候选带有 `{type, ref, version?, quote?}` 形式的证据引用
- **AND** 返回结果包含 `gaps` 字段（无缺口时为空数组）

#### Scenario: 底座缺失
- **WHEN** 某涉及产品没有已确认产品基线、没有功能索引且没有相关页面
- **THEN** 该产品预检结果返回明确的底座缺失 `gaps`
- **AND** 不生成无证据的候选影响结论
- **AND** 不抛错中断其他产品的预检

#### Scenario: 范围与只读保证
- **WHEN** 传入不属于当前项目的应用或需求
- **THEN** 系统拒绝并返回范围错误
- **AND** 预检前后 `requirement_versions`、`memory_facts`、`application_features` 与提案表无新增或修改
- **AND** 预检不调用任何模型适配器

#### Scenario: 预检与上下文/分析共享口径
- **WHEN** 同一需求使用相同输入分别调用预检接口、上下文包装配与 `pmdesk_query kind=impact`
- **THEN** 三处返回的产品、功能与缺口集合一致
- **AND** 均使用相同的证据引用格式与版本字段
