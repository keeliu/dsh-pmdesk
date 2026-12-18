# ai-orchestration 增量

## ADDED Requirements

### Requirement: DSH 原生上下文包注入（P0）
系统 SHALL 在需求会话与项目会话的 DSH `agent/pre-step` 瀑布中，把内核确定性构建的只读上下文包作为 user 角色消息注入当前步骤；注入消息的来源 SHALL 使用已通过 `MessageSourceMap` 声明的 `source.kind = 'pmdesk-memory'`，并携带 `packHash`、项目、需求与场景元数据。注入 SHALL 先调用 `next()` 并保留其决策与 `startsRequestSeries`，不得替换或改写用户原始消息；注入失败不得阻断回合。静态系统提示节 SHALL 显式声明 `interpolate: false`，动态记忆正文不得拼入静态提示节。

#### Scenario: 首轮注入上下文包
- **WHEN** 已绑定需求且涉及产品的会话在首轮触发 `agent/pre-step`
- **THEN** 监听器先调用 `next()` 取得 enter 决策
- **AND** 在保留原用户消息的基础上追加一条 `source.kind='pmdesk-memory'` 的 user 消息
- **AND** 消息携带当前 `packHash`、项目 id、需求 id、阶段与场景
- **AND** 返回决策保留 `next()` 的 `startsRequestSeries` 与其余消息

#### Scenario: 非 pmdesk 会话与拒绝决策
- **WHEN** 会话不是 pmdesk 需求或项目会话，或下游 `next()` 返回 reject
- **THEN** 监听器不追加任何注入消息
- **AND** 原样返回下游决策

#### Scenario: 注入失败不阻断回合
- **WHEN** 内核上下文包服务抛错或超时
- **THEN** 监听器捕获异常并记录 `context-pack-failed` 事件
- **AND** 回合继续使用原决策进入请求
- **AND** 不把该次注入标记为已完成

#### Scenario: 来源合法与无旧式包装
- **WHEN** 注入消息进入会话日志
- **THEN** 消息来源为 `{ kind: 'pmdesk-memory', ... }` 且该 kind 已在宿主声明
- **AND** 不使用 `{ kind: 'plugin', plugin: '...' }` 旧式包装
- **AND** 会话格式校验通过

#### Scenario: 提示节字面量保护
- **WHEN** `composeAgent` 注册或更新 pmdesk 系统提示节
- **THEN** `systemPrompt.section` 显式设置 `interpolate: false`
- **AND** 提示文本或项目名称中出现 `{{...}}` 时按字面保留，不触发插值或报错

### Requirement: 上下文包幂等与压缩后重建（P0）
系统 SHALL 以 `ctx.sessionProjections` 注册的纯折叠单元 `pmdesk.contextPack` 记录会话已注入上下文包的 `packHash`、注入事件序号与是否被压缩遮蔽；相同输入哈希在同一会话中 SHALL 只注入一次。输入变化（文档版本/哈希、事实、功能、需求阶段或涉及产品变化）时 SHALL 注入新版本并附差异摘要；已注入包被 `compaction/summary` 的 `shadowedSeqs` 遮蔽时，下一次 `agent/pre-step` SHALL 重新注入当前上下文包；会话恢复时 SHALL 从投影检查点恢复而不重复注入。

#### Scenario: 相同哈希不重复注入
- **WHEN** 同一会话连续两步的上下文包输入未变化且 `packHash` 一致
- **THEN** 第二次 `agent/pre-step` 不追加注入消息
- **AND** 记录一次 `context-pack-skipped` 事件

#### Scenario: 输入变化注入新版本与差异
- **WHEN** 产品基线发布新版本、事实确认或需求涉及产品发生变化导致 `packHash` 改变
- **THEN** 下一次 `agent/pre-step` 注入新上下文包
- **AND** 注入文本列出相对上一包的变更引用（新增/移除/换版的文档、事实、功能或页面）
- **AND** 记录 `context-pack-rebuilt` 事件

#### Scenario: 压缩遮蔽后重注入
- **WHEN** `compaction/summary` 的 `shadowedSeqs` 包含上次上下文包注入消息的事件序号
- **THEN** 投影单元把状态标记为 `shadowed = true`
- **AND** 下一次 `agent/pre-step` 重新注入当前上下文包并更新 `injectedSeq`

#### Scenario: 会话恢复不重复
- **WHEN** 会话冷启动或从检查点恢复且投影恢复出的 `packHash` 与当前一致、未被遮蔽
- **THEN** 监听器不追加重复上下文包
- **AND** 投影状态与日志中已注入记录一致

#### Scenario: 注入失败后可重试
- **WHEN** 上一次 `agent/pre-step` 注入失败未被写入会话日志
- **THEN** 投影中不存在对应 `packHash` 的注入记录
- **AND** 下一次 `agent/pre-step` 重新尝试注入

### Requirement: 场景上下文包内容与预算溢出（P0）
系统 SHALL 在内核侧以确定性只读方式按场景（澄清、分析、流程图、原型、说明书、评审、迭代）装配上下文包，不调用模型。包内 SHALL 包含 L0 索引、项目记忆摘要与版本/哈希/新鲜度、涉及产品的已确认功能索引与已确认事实、相关已发布 Wiki 与知识库命中、当前阶段证据缺口及（需求绑定迭代时的）当前迭代记忆；假设/待核实/已失效内容 SHALL 与可引用内容分区。默认软预算 SHALL 为 8000 字符、硬上限 12000 字符（可在 4000–20000 范围内配置）；超预算 SHALL 按优先级裁剪并输出带稳定引用的 `omittedRefs` 与读取入口，不得在句子或 JSON 中间静默截断。

#### Scenario: 分析场景装配
- **WHEN** 需求进入分析阶段且涉及多个已登记产品
- **THEN** 上下文包包含项目画像与系统索引摘要、每个涉及产品已实现功能索引（按产品分组并标明边界）、产品基线/设计规范版本与新鲜度、已确认事实
- **AND** 每条内容带版本/哈希与读取引用
- **AND** 待确认事实、假设与待核实项只出现在单独分区及计数中

#### Scenario: 原型场景只装配设计规范
- **WHEN** 需求进入原型场景
- **THEN** 上下文包装配项目级与对应产品级设计规范记忆及设计相关 Wiki 页面
- **AND** 不作为视觉规范内联产品功能索引
- **AND** 设计规范缺失时写入 gaps 并提示补齐

#### Scenario: 失效内容不作确定依据
- **WHEN** 绑定文档状态为 stale 或事实来源失效/新鲜度为 stale
- **THEN** 该内容不进入可引用正文
- **AND** 在 gaps 或 warnings 中标注「依据已变化，需复核」
- **AND** 不把该内容标为确定结论

#### Scenario: 超预算按优先级裁剪
- **WHEN** 组装后的渲染文本超过软预算
- **THEN** 系统按「标识与 L0 索引 → 涉及产品功能/基线与关键事实 → 相关 Wiki/知识库命中 → 术语与历史等低优先级摘要」顺序裁剪
- **AND** 保留被省略条目的稳定引用（如 `memory:<relPath>#<heading>`、`fact:<id>`、`feature:<id>`、`wiki:<pageId>@v<n>`、`kb:<ref>`）与读取入口
- **AND** 返回值置 `truncated: true` 并列出 `omittedRefs`

#### Scenario: 单产品功能过多按模块分页
- **WHEN** 单个产品的已实现功能数量使该节超出预算
- **THEN** 系统至少保留该产品及各模块名称与功能数量索引
- **AND** 提示使用 `pmdesk_query kind=features&applicationId=...&offset=...` 分页读取
- **AND** 不静默丢弃整个产品

#### Scenario: 内核不调用模型
- **WHEN** 内核构建任一场景的上下文包
- **THEN** 只读取数据库、文档元数据与检索结果
- **AND** 不调用模型适配器或任何外部模型服务

### Requirement: 工具查询扩展与提示词一致（P0）
系统 SHALL 扩展 `pmdesk_query` 的 `kind` 枚举以支持 `context`、`facts`、`features`、`impact`、`docs` 以及既有类型；系统 SHALL 修复提示词中引用的查询类型与运行时枚举不一致的问题。提示词、技能与工具描述中出现的工具名、`kind`、`op` 与封闭动作名 SHALL 由自动化契约测试与运行时注册表比对，不存在即失败。

#### Scenario: 上下文与文档索引查询
- **WHEN** Agent 调用 `pmdesk_query kind=context` 或 `kind=docs`
- **THEN** `kind=context` 按当前需求绑定返回当前场景上下文包或请求的差异
- **AND** `kind=docs` 返回记忆文档索引，包含 `kind/scope/applicationId/relPath/title/version/status/updatedAt/headings`
- **AND** 不内联文档全文，全文通过 `pmdesk_read_doc` 读取

#### Scenario: 事实查询
- **WHEN** Agent 调用 `pmdesk_query kind=facts` 并传入 `scope`、`applicationId`、`kind`、`factType`、`status` 或 `keyword`
- **THEN** 系统按筛选返回事实条目与 `source`、`freshness`、`updatedAt`
- **AND** 每条返回 `citable` 标记，仅已确认且非失效且来源有效的条目为 true
- **AND** 传入产品范围时校验应用属于当前项目

#### Scenario: 功能索引查询
- **WHEN** Agent 调用 `pmdesk_query kind=features`
- **THEN** 系统按 `applicationId`、`module`、`status`、`keyword` 过滤返回功能条目
- **AND** 每条包含 `id/applicationId/module/name/description/status/sourceRef/factId/baselineVersion`

#### Scenario: 影响预检查询
- **WHEN** Agent 调用 `pmdesk_query kind=impact` 并传入当前需求或涉及产品
- **THEN** 系统返回按产品分组的候选复用/改造/新增项、相关集成事实、相关 Wiki 页面与缺口
- **AND** 每条候选带可解析的证据引用
- **AND** 不写入业务表、不调用模型

#### Scenario: 提示词枚举一致性校验
- **WHEN** 自动化契约测试解析 pmdesk 系统提示词与工具描述中的工具名、`kind=`、`op=` 与动作名
- **THEN** 每个 `kind` 都属于 `pmdesk_query` 注册枚举
- **AND** 每个 `op` 都属于 `pmdesk_kb` 注册枚举
- **AND** 每个动作名都属于 `ACTION_NAMES` 与 Agent 动作清单
- **AND** 存在任一漂移时测试失败并输出漂移项

### Requirement: 工具分页与深度读取（P0）
系统 SHALL 移除 `pmdesk_query`、`pmdesk_kb` 与 `pmdesk_read_doc` 工具 render 对 JSON 或正文的 4000 字符静默截断。列表类查询 SHALL 返回统一的 `{ items, total, limit, offset, nextOffset, truncated }` 分页信封；`pmdesk_read_doc` SHALL 支持按字符偏移与长度分页（默认 12000 字符、单次最大 40000 字符）和按标题读取，返回 `nextOffset` 与标题偏移索引；路径读取 SHALL 仅允许当前项目工作区及记忆文档白名单，并拒绝越权路径。

#### Scenario: 长文档分页读取完整
- **WHEN** Agent 对一份 50000 字符的文档调用 `pmdesk_read_doc`，先取 `offset=0, limit=20000`，再按 `nextOffset` 继续
- **THEN** 每次响应返回 `text/offset/limit/total/nextOffset/truncated`
- **AND** 连续调用拼接后的文本与原文完全一致
- **AND** 最后一次 `nextOffset` 为 null 且 `truncated` 为 false

#### Scenario: 列表查询分页不被截断
- **WHEN** 某查询结果超过一页或超过工具展示上限
- **THEN** 响应是合法 JSON 并带 `total/limit/offset/nextOffset`
- **AND** render 不再对 JSON 做字符切片或加省略号
- **AND** 调用方可用 `offset` 获取后续条目

#### Scenario: 越界与非法分页参数
- **WHEN** `offset` 大于等于 `total` 或为负数
- **THEN** 大于等于 total 返回空列表与 `nextOffset: null`，不报错
- **AND** 负数或非数字被拒绝并返回明确参数错误
- **AND** `limit` 非数字或小于 1 被拒绝并返回 `DOC_LIMIT_INVALID`；`limit` 合法范围为 1..200000，缺省 70000，不再强制 1000 下限

#### Scenario: 记忆文档深读
- **WHEN** Agent 用 `pmdesk_read_doc` 读取 `pmdesk_query kind=docs` 返回的记忆文档 `relPath`
- **THEN** 系统在 `project_memory_docs` 白名单内解析该路径并返回正文分页与 `kind/version/hash/status`
- **AND** 文档为 stale 时仍可读取但响应标注 `status: 'stale'` 与警告
- **AND** 指向工作区外、绝对路径或 `..` 的路径被拒绝

#### Scenario: 按标题读取
- **WHEN** 调用方传入 `heading` 或使用返回的 `headings` 偏移
- **THEN** 系统返回该标题对应章节的文本范围与偏移信息
- **AND** 标题不存在时返回明确错误与可用标题列表

### Requirement: 会话事实采集与蒸馏（P1）
系统 SHALL 在 pmdesk 需求会话与项目会话的 Agent 上下文内监听 `session/event`，在 `turn/end` 以及压缩事件后按 append-only 会话日志游标采集未处理轮次；系统 SHALL 使用 DSH 模型服务（`ctx.llm` 或宿主既有获取方式）将对话蒸馏为符合事实契约的候选事实，校验候选引用原话确实存在于原会话消息中，并只通过 `proposeFacts` 写入 `proposed` 状态等待用户确认。监听器 SHALL NOT 向正在发布该事件的同一会话追加内容，不得因采集或模型失败阻断回合。

#### Scenario: 回合结束采集
- **WHEN** pmdesk 需求会话提交 `turn/end` 事件
- **THEN** 监听器异步入队该会话尚未采集的日志范围
- **AND** 采集只读取 user/assistant 文本消息并跳过系统消息、注入的上下文包与无关工具大块输出
- **AND** 蒸馏出的候选事实调用 `proposeFacts` 写为 `proposed`，不写为 `confirmed`

#### Scenario: 原话校验与拒绝虚构
- **WHEN** 模型输出的候选事实 `source.type='session'` 带有 `quote`
- **THEN** 系统校验 `quote` 是对应会话消息文本去首尾空白并统一换行后的连续子串
- **AND** 校验会话归属当前项目（及需求）
- **AND** 不匹配的候选被丢弃并记录 `memory-harvest-rejected`，不进入事实表

#### Scenario: 规划内容不冒充已实现
- **WHEN** 会话内容来自分析草稿、原型描述或未确认提案
- **THEN** 蒸馏结果只允许为假设、待核实或其他非「已实现」事实类型
- **AND** 缺少已上线需求、已确认基线、代码路径或操作手册证据的条目不能被写为「已实现」

#### Scenario: 重复恢复与幂等
- **WHEN** 会话恢复或同一轮次再次触发采集
- **THEN** 系统按持久化采集水位跳过已成功处理的日志范围
- **AND** 不重复生成候选事实（重复内容由 `proposeFacts` 去重）

#### Scenario: 压缩范围不遗漏
- **WHEN** 会话出现 `compaction/summary` 与 `compaction/end` 事件
- **THEN** 采集逻辑把 `shadowedSeqs` 覆盖范围内尚未处理的轮次纳入待采集范围
- **AND** 从 append-only 日志读取原文，而不依赖被压缩后的派生消息视图
- **AND** 不在 `session/event` 监听器内对当前会话执行追加

#### Scenario: 采集失败降级
- **WHEN** 模型不可用、调用超时或输出不符合事实契约
- **THEN** 记录 `memory-harvest-failed` 及原因，不产出候选事实
- **AND** 不阻断当前回合与其他会话操作
- **AND** 水位不越过失败范围，后续可重试

#### Scenario: 范围隔离
- **WHEN** 项目会话或需求会话进行采集
- **THEN** 需求会话候选事实归属对应项目并记录需求来源
- **AND** 项目会话候选只能为项目级，不写入用户级或产品级越界范围
- **AND** 非 pmdesk 会话不触发采集

### Requirement: 事实提案动作与确认流转（P1）
系统 SHALL 新增封闭动作 `propose_memory_facts`，允许 Agent 经 `pmdesk_propose_action` 提交候选事实批次；该动作 SHALL 要求会话已加载 `pmdesk-memory` 技能，经内核校验、去重与冲突分组后写入 `proposed` 状态的待确认事实，不得直接确认或渲染为已确认记忆。用户确认仍 SHALL 通过记忆确认台的逐条决策完成。

#### Scenario: 提交事实提案
- **WHEN** 已加载 `pmdesk-memory` 技能的会话提交 `propose_memory_facts` 提案，payload 包含不超过 200 条候选事实
- **THEN** 提案在待确认列表可见并展示事实字段、来源与冲突提示
- **AND** 确认执行后调用 `proposeFacts`，返回 `inserted/duplicates/conflicts/items`
- **AND** 新事实状态为 `proposed`，未确认前不进入可引用集合与机器区渲染

#### Scenario: 技能未加载
- **WHEN** 会话未加载 `pmdesk-memory` 技能即提交 `propose_memory_facts`
- **THEN** 系统拒绝提案并返回所需技能说明
- **AND** 不产生任何事实写入

#### Scenario: 重复与冲突
- **WHEN** 提交的事实与既有待确认或已确认事实内容哈希相同，或同一主题/谓词存在不同陈述
- **THEN** 重复项不插入并计入 `duplicates`
- **AND** 冲突项形成冲突组等待用户选择，不自动覆盖既有事实

#### Scenario: 用户确认与拒绝
- **WHEN** 用户对待确认事实执行确认或拒绝
- **THEN** 确认后按既有规则渲染机器区并进入可引用集合
- **AND** 拒绝保留原因与审计记录
- **AND** Agent 不得通过工具直接调用确认接口

### Requirement: 系统提示瘦身与契约校验（P2）
系统 SHALL 将 pmdesk 静态系统提示限制为身份与角色、范围与权限约束、写入提案闸门、结果诚实性、工具与技能入口和输出纪律；动作参数示例与逐步操作细则 SHALL 迁移到对应技能正文或工具描述。系统 SHALL 提供自动化契约校验，保证提示词和技能中引用的工具名、查询 `kind`、知识库 `op` 与动作名都在运行时契约中。

#### Scenario: 静态提示瘦身
- **WHEN** 构建 `pmdesk:knowledge` 或 `pmdesk:workbench` 系统提示节
- **THEN** 节内保留身份、权限、写入闸门、范围与输出纪律等不可协商规则
- **AND** 不在静态节内维护大段动作 JSON 示例与逐步操作模板
- **AND** 节显式设置 `interpolate: false`

#### Scenario: 契约漂移阻断
- **WHEN** 有人修改提示文本或技能，引用了不存在的 `pmdesk_query kind`、`pmdesk_kb op`、工具名或动作名
- **THEN** 契约测试失败并输出漂移的词与所在位置
- **AND** 测试通过时才允许进入构建与发布

### Requirement: 上下文与记忆观测指标（P2）
系统 SHALL 通过现有追加事件日志记录上下文包注入/跳过/重建/失败、工具调用分页与截断、事实采集与提案、引用校验结果等指标事件，事件载荷 SHALL NOT 包含记忆正文或源文档全文；系统 SHALL 提供项目级指标聚合接口按时间范围返回统计，并保持项目隔离与权限校验。

#### Scenario: 指标聚合
- **WHEN** 具有权限的用户请求项目记忆指标接口
- **THEN** 系统返回上下文注入次数、跳过次数、重建次数、失败次数、平均字符数、截断比例、省略引用数、采集轮次与候选/去重/冲突/拒绝/失败数量、按工具与操作的调用次数及引用类型统计
- **AND** 统计按当前项目与时间范围过滤
- **AND** 不包含任何事实或文档正文

#### Scenario: 空数据与无权限
- **WHEN** 项目尚无相关事件时请求指标
- **THEN** 系统返回各项为 0 的结构化结果
- **AND** 无权限角色请求返回 403

### Requirement: 迭代记忆上下文装配（P2）
系统 SHALL 在需求绑定迭代（`requirements.iteration_id` 非空）或迭代场景下，将当前迭代的已确认迭代记忆（迭代目标、范围变更、延期原因、复盘结论等）装配进上下文包；未绑定迭代时不注入迭代节，不得混入其他迭代记忆。

#### Scenario: 绑定迭代的需求分析
- **WHEN** 需求绑定某迭代且会话处于分析场景
- **THEN** 上下文包包含该迭代已确认的迭代记忆摘要与版本/新鲜度
- **AND** 不包含其他迭代的迭代记忆

#### Scenario: 未绑定迭代
- **WHEN** 需求没有绑定迭代且不处于迭代场景
- **THEN** 上下文包不包含迭代记忆节
- **AND** 不因缺少迭代记忆产生错误或缺口

#### Scenario: 迭代场景装配
- **WHEN** 会话处于迭代说明书或迭代评审场景
- **THEN** 上下文包包含迭代目标、范围变更、延期原因与复盘摘要
- **AND** 仅以内联摘要与读取入口呈现，不重复注入各需求全文
