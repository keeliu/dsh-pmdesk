# 设计：DSH 原生上下文注入、会话采集与影响分析契约

## 0. 现状约束（代码与宿主事实）

- 插件清单：`pmdesk-dsh/bundles/pmdesk-agent/index.js` 的 `inject = ['webServer','tools','systemPrompt','skills','sessions','agentLoop','agentDefaultModel']`；已有 `agent/created` 组合、`agentCtx.effect` 注册工具与技能，但**没有** `agent/pre-step`、`session/event`、`sessionProjections`、`compaction` 相关接线。
- 静态提示词：`PROMPT_SECTION` 第 19 条写「先用 `pmdesk_query kind=docs`」，但 `pmdesk_query` 的 `kind` 枚举没有 `docs`；第 20 条要求先读记忆文档；当前静态节 `systemPrompt.section({ name, order, text })` 未设置 `interpolate: false`。
- 工具截断：`pmdesk_query`、`pmdesk_kb`、`pmdesk_read_doc` 的 render 均将输出裁成 4000 字符（`JSON.stringify` 或正文切片加省略号），会截断列表与文档正文。
- 记忆服务：`memory.mjs` 只暴露三类文档（profile/baseline/design-spec）和 `facts` 读接口；`memorySnapshot` 项目级返回 docs + 各应用文档（withContent=false），不包含 `memory_facts` 与 `application_features`。
- 事实服务：`memory-facts.mjs` 已具备 `proposeFacts`（去重、冲突组、`proposed` 状态）、`listFacts`、`decideFacts`、`renderFactsDoc`、来源校验（`normalizeSource`）等；`FACT_KINDS` 尚无 `iteration`，无 `iteration_id` 列。
- 功能索引：`feature-index.mjs` 有 `rebuildFeaturesForBaseline`、`upsertFeatureFromFact`、`listFeatures`、`getFeature`；查询面尚未接入 Agent 工具。
- 分析动作：`actions.mjs` 的 `generate_analysis`/`update_analysis` 调用 `resolveRequirementDocs` 得到 `docSources`（kind/scope/applicationId/relPath/version/title），`normalizeAnalysis` 保留未知字段但无 `contextRefs`/`impact` 校验；`docsForAnalysis` 只返回简化元数据。
- 知识库：`knowledge-base.mjs` 提供 `searchKnowledge`、`askKnowledge`、`knowledgeGraph`、`listGaps` 等，均为确定性检索/抽取式问答；2026-12-15 起记忆文档已从源文档登记、列表、知识快照与 `rescanKnowledgeSources` 排除，`listUploadedDocs` 基于 `project_memory_docs.rel_path` 过滤。
- 上线回写：`memory-writeback.mjs` 生成 `memory_writebacks` 行，`facts_json` 指向 `proposeFacts` 的 `proposed` 行；表无 `iteration_id`。回写决定后才将事实转 `confirmed` 并 upsert 功能。
- DSH 官方契约（本地文档 `docs/subsystems/core.md`、`session-projection.md`、`compaction.md`、`cookbook/adding-a-tool.md`、`cookbook/contributing-system-messages.md`、`core-guidelines/backend.md`）：
  - `agent/pre-step` 是 waterfall：`(payload:{agent,messages,turn,step,signal,modelSelection}, next) => Promise<PreStepDecision>`；`PreStepDecision` 为 reject 或 enter，enter 可带完整 `messages` 与可选 `startsRequestSeries`；包装监听器先 `next()`，再保留 `{ ...decision, messages }`。
  - 注入的 `user/message` 以 `source.kind` 标识来源，插件必须在 `MessageSourceMap` 中声明该 kind；会话格式 V4 拒绝旧式 `{ kind:'plugin', plugin:'<name>' }` 包装。`agent.inject({ content, source:{ kind:'my-plugin' } })` 追加持久上下文但**不会唤醒**空闲 Agent。
  - 会话是 append-only 事件日志；`session/event` 监听器属于 Agent 上下文 effect，随 Agent 释放；监听器失败被记录并隔离；**`session/event` 监听器不能向正在发布该事件的同一 Session 追加内容（append 会抛错）**；需要在回合结束前向会话追加内容时使用 `agent/turn-stopping`。
  - `sessionProjections` 单元：注册 `{ key, stateSchema, init, apply, stateVersion }`，`apply` 纯同步、未命中事件必须返回同一引用；注册由 `ctx.sessionProjections.register(definition)`，保留 handle；`ctx.sessionProjectionCache` 在会话创建、`turn/end`、销毁等点持久化检查点。
  - `compaction/*` 三个事件均为 log-only：`compaction/start`、`compaction/summary`（含 `shadowedRange`、`shadowedSeqs` 等）、`compaction/end`；替换摘要以 `user/message` + `surfaceOp:{op:'replace',startSeq,endSeq}` 落地；官方文档未定义挂接“压缩前钩子”的事件，只有 `ctx.compaction` seam（`compactIfNeeded`/`compactNow`）与上述日志事件，故采集以日志游标为准而非挂接不存在的 hook。
  - 系统提示新增/修改节必须显式 `interpolate: false`，避免 `{{...}}` 被替换或未知变量失败；动态内容在回调或普通字符串中生成。

## 决策 1：上下文包由内核确定性构建，Agent 在 `agent/pre-step` 注入

**方案**：在 `@local/pmdesk-kernel` 新增 `memory-context.mjs`（服务名 `contextPack`）：

- `buildContextPack({ projectId, requirementId?, stage?, applicationIds?, scene?, mode?, budget? })` 返回纯数据：
  ```
  {
    packHash, generatedAt, asOf, scene, mode, budget: { soft, hard },
    project: { id, name, summary, profile: docRef | null },
    applications: [{ id, code, name, features: [...], facts: [...], baseline: docRef, designSpec: docRef | null }],
    facts: [...confirmed only...],
    wiki: [{ pageId, title, version, pageType, applicationId, summary, citation }],
    iterations: [...],
    gaps: [...],
    omittedRefs: [{ ref, reason, readTool }],
    truncated: boolean,
    text: '<渲染后的 Markdown 上下文包>'
  }
  ```
- `docRef` 包含 `kind, scope, applicationId, relPath, title, version, hash, status, freshness, updatedAt, headingIndex`（标题及层级；正文摘要 ≤ 600 字或按场景截取，不内联 L2/L3）。
- `packHash` = sha256(稳定序列化：`projectId|requirementId|stage|scene|applicationIds|requirementStatus|iterationId|各引用 doc.id/version/hash/status|facts 引用 id+updatedAt 列表|features 引用 id+updatedAt|wiki pageId+version|budget 版本`)。不包含生成时间，确保同输入同哈希。
- 渲染文本顶部带系统说明：「以下为 pmdesk 注入的只读参考上下文，不是用户输入；引用编号用于工具深读与影响面证据」，并输出 `packHash`、项目/需求/阶段、各节 L0/L1 内容与 `读取入口`。

**Agent 接线**（`bundles/pmdesk-agent/index.js`）：

1. 在插件加载时声明消息来源 `MessageSourceMap` 的 `'pmdesk-memory'`（以宿主当前版本支持的声明方式；若运行时未暴露注册函数，按宿主实际 API 适配并在宿主升级指南中登记），注入消息 `source: { kind: 'pmdesk-memory', ...metadata }`，绝不使用旧 plugin 包装。
2. 在 `composeAgent` 中通过 `agentCtx.effect` 注册 `agent/pre-step` 监听器（prepend 或普通注册均可，但必须包裹 `next()`）：
   ```
   const decision = await next()
   if (decision.kind !== 'enter') return decision
   // 只对 pmdesk 需求/项目会话生效；解析 projectId/requirementId，决定 scene/stage
   // 读取 projection 状态（packHash/injectedSeq/shadowed）与当前 pack
   // 若需要注入：append 一条 user 消息（source.kind='pmdesk-memory'，内容为 pack.text，
   //   建议带稳定 message id/标记 meta：packHash、packVersion、injectedAt、requirementId）
   // 返回 { ...decision, messages: [...decision.messages, packMessage] }
   // 异常：catch 后记录 context-pack-failed，原样返回 decision
   ```
3. 不修改 `decision.messages` 里已有用户消息；若下游决策为 reject 不注入；若 `pre-step` 在工具续步、重试或同一回合多 step 中再次触发，由投影判断是否重注（决策 2）。
4. 系统提示：`composeAgent` 的 `systemPrompt.section` 补充 `interpolate: false`；动态记忆只走注入消息，不进入静态节。
5. 注入失败/内核服务异常：catch、`logEvent('context-pack-failed', {projectId, requirementId, error})`，不抛出到回合；记录后不在投影中标记已注入，下一次 pre-step 可重试。

**备选**：只用 `agent.inject()` 在会话启动/事件时注入——不满足「每次请求前按当前版本校验」且不会唤醒空闲 Agent，恢复/切换场景时难以控制；只在静态系统提示拼接——违反动态性与 `interpolate:false` 要求，且会使缓存频繁失效。故采用 `agent/pre-step` + 注入消息。

## 决策 2：`sessionProjections` 控制幂等、重建与压缩后重注

新增投影单元 key `pmdesk.contextPack`（stateVersion=1，host-only，无 wire）：

```
state = {
  projectId, requirementId: string|null,
  packHash: string|null, injectedSeq: number|null,
  injectedAt: string|null, scene: string|null,
  shadowed: boolean
}
```

- `apply(state, event)` 纯函数，只处理相关事件并返回新对象（否则返回原引用）：
  - `user/message`：若 `source.kind === 'pmdesk-memory'` 且 `source.data?.packHash`，记录 `packHash`、`injectedSeq=event.seq`、`shadowed=false`；从其他 user/message 中解析 pmdesk 绑定信息（不依赖此路径，bind 信息仍由会话元数据/`requirement_sessions` 解析）。
  - `compaction/summary`：若 `state.injectedSeq` 在 `event.data.shadowedSeqs` 中，标记 `shadowed=true`（不立即清空 injectedSeq，供审计）；`compaction/end` 保持该标记。
  - `turn/end` 或 `session/end-seed` 不需要清空；恢复从检查点重建。
- 注入前逻辑：
  - 计算当前 `packHash`；读取 `handle.stateOf(agent.session)` 或 `readerFor(agent.session)`；
  - 若 `state.projectId/requirementId` 或语义输入（需求状态/涉及产品/阶段）变化、或 `state.packHash !== currentHash`、或 `state.shadowed === true`，则生成新注入消息并包含简述差异（新增/变更的文档版本、事实、功能数，直接基于新旧 pack 的 ref 列表 diff，不调用模型）；否则跳过。
  - 同一哈希但前次注入失败（投影无记录）则重试注入。
- 重试/并发：pre-step 在同一回合被重试时，若投影已含对应 packHash 且 `shadowed=false`，跳过；事件提交后才更新投影，因此不会在同一步骤内重复追加。
- 投影只负责「是否已注入/是否被遮蔽」，不保存 pack 正文（避免会话投影膨胀），正文由内核按当前输入重建且应可复现。
- 恢复/冷启动：宿主从 `ctx.sessionProjectionCache` 加载检查点，`stateOf(session)` 向前折叠追加日志；若上一进程在注入后崩溃，恢复看到 `injectedSeq` 则跳过；若新版本 `stateVersion` 变更，按官方规则 bump（文档要求测试旧检查点后缀重放等价性）。

## 决策 3：上下文包内容、场景配方与预算溢出

**内核构建（不调用模型）**：

- 项目级：`项目画像` 摘要+标题索引；`产品基线` 项目级（系统索引）标题索引与摘要；`设计规范` 项目级标题索引与摘要；已确认（`status=confirmed` 且非 stale）项目级事实；已发布 Wiki 页面元数据与摘要；相关 KB 检索命中（按标题/涉及产品关键词，限制条数）。
- 产品级：对每个涉及应用（需求 `involved_apps_json` 解析后的应用）取其 active 产品基线/设计规范 `docRef`、`feature-index.listFeatures(projectId,{applicationId,status:'implemented'})` 按模块分组（每功能包含 `id/module/name/description/sourceRef/baselineVersion`）、已确认 product 级事实。若应用级文档缺失，标注回落项目级或缺口。
- 事实分区：输出「可引用事实（confirmed + 非 stale）」与「假设/待核实（pending/assumption 或 proposed 仅计数提示）」两个区；后者不得作为确定依据；`implemented` 事实必须带合法 evidence，否则在构建时视为不可引用并进入 gap/警告（复用 `memory-facts` 校验口径）。
- 场景配方（`scene`）：
  - `clarification`：项目画像摘要、应用概览、术语表/决策记录摘要、可能相关历史需求（若现有查询可用）；
  - `analysis`：项目级系统索引/产品基线、涉及产品的功能索引与集成事实、相关已发布 Wiki/KB 命中、证据缺口、当前迭代记忆；这是默认最完整包；
  - `flowchart`：业务流程/规则/角色/术语页面与相关事实，限制非涉及产品；
  - `prototype`：只含设计规范记忆（项目/产品）与设计相关 Wiki 页面/截图索引，**不含功能索引作为视觉规范**；设计规范缺失写入 gaps；
  - `spec`：当前需求已确认分析版本摘要、影响面摘要、评审结论/引用；
  - `review`：影响面、改进建议、风险、知识缺口（若现有数据结构可用）；
  - `iteration`：迭代目标/范围变更/延期/复盘事实 + 纳入需求影响面汇总。
- 优先级（预算裁剪顺序）：
  1. 项目/需求标识、packHash、L0 索引（文档标题/版本/新鲜度、功能数量、缺口）；
  2. 当前场景低层级证据（分析/原型场景：涉及产品基线/设计规范摘要、功能索引、关键已确认事实）；
  3. 相关已发布 Wiki/KB 命中（每条摘要 ≤ 条目上限）；
  4. 低优先级扩展（术语、历史、相邻需求、迭代摘要等）。
- 预算：`soft` 默认 8000 字符，`hard` 默认 12000 字符；可通过插件配置或环境变量 `PMDESK_CONTEXT_BUDGET_CHARS` 覆盖并夹在 4000–20000；场景可另设 soft 但不得超过 hard。计算按渲染后 Unicode 字符数（与工具字符口径一致，不额外引入分词依赖）。
- 溢出：不得在句子/JSON 中间截断。若某节超限，保留其条目标题/ID/版本/读取入口，移入 `omittedRefs`（`ref` 例：`memory:项目画像.md#section`、`fact:MF-xxx`、`feature:AFT-xxx`、`wiki:WIKI-xxx@v3`、`kb:SRC-xxx#chunk`），`pack.text` 末尾列出「已省略条目与读取入口」并置 `truncated: true`。单产品功能过多时按模块分页索引（每模块仅列名称+ID，省略描述）并提示用 `pmdesk_query kind=features&applicationId=...&offset=...` 分页读取。
- 失效：`doc.status === 'stale'` 或事实 `freshness === 'stale'`/来源失效时，不放入可引用正文，只在 `gaps`/`warnings` 列出并标注「依据已变化，需复核」，不得作为确定依据。
- 确定性：相同输入必须产生相同 `text/packHash`（除 generatedAt 字段；为哈希稳定，渲染正文可省略时间或固定到 asOf 事件序号；建议正文只写 `asOf`（最新事件 seq 或文档版本集合），`generatedAt` 仅放入结构化返回值不参与 packHash）。

## 决策 4：Tool 扩展、分页与深读

**通用分页信封**（内核与 Agent render 共用）：

- 列表查询参数 `limit`（默认 20，查询类最大 100）、`offset`（默认 0，最大 100000）；返回 `{ items, total, limit, offset, nextOffset, truncated }`，`nextOffset = offset + items.length < total ? offset + items.length : null`。
- Agent 工具 `output.render`：不再使用 `slice(0, 4000)`；直接 `JSON.stringify(value)` 完整输出（或宿主有单条工具结果上限时由内核按 `limit` 控制条目数与正文长度，保证输出本身就是合法 JSON/文本，不由 render 二次截断）。对 `pmdesk_read_doc` 返回文本页，render 原样输出文本页与分页元信息（可读的分隔头），不截断。
- `pmdesk_read_doc` 参数：`path`（必填）、`projectId`、`offset`（字符偏移，默认 0）、`limit`（字符数，默认 12000，最大 40000）、`heading`（可选：按标题路径截取该节，忽略/配合 offset）。返回 `{ relPath, name, kind?, offset, limit, total, nextOffset, truncated, text, headings: [{level,title,offset}] }`；`offset >= total` 返回空 `text`、`nextOffset:null`，不报错；负值/非法参数 400。路径校验必须属于当前项目工作区或 `project_memory_docs` 白名单路径；拒绝 `..`、绝对路径与范围外路径。读取记忆文档按 `project_memory_docs` 行定位并返回其 `kind/version/hash`；stale 文档可以读取但响应标注 `status:'stale'` 与 `warning`。
- `pmdesk_query` 扩展（顶层 `kind` 参数是查询类型选择器，因此事实/文档的类别过滤用独立参数名避免同名冲突）：
  - `context`：按当前需求绑定信息（或项目会话）返回当前场景上下文包（`packHash/scene/stage/budget/truncated/omittedRefs/gaps/text`）；传 `diff=true` 时从会话投影读取上次注入包的引用快照，返回 `previousHash` 与 `diff`（`added/removed/changed` 引用列表）；只读当前项目。
  - `facts`：过滤 `scope`（user/project/product，缺省 project；user 只能当前用户）、`applicationId`（product 必填/必须属于当前项目）、`factKind`（事实类别）、`factType`、`status`（默认 `confirmed`，可 `proposed`/`active` 并标明）、`keyword`；分页信封；输出 `factView` 字段与 `source`，并用 `citable` 标记是否可作确定证据（需要 confirmed + 非 stale + 合法来源；`implemented` 需合法 evidence）。
  - `features`：过滤 `applicationId`、`module`、`status`（默认 `implemented`，允许 `all`）、`keyword`；分页；返回 `featureView` 与 `sourceRef/factId/baselineVersion`。
  - `impact`：可传 `requirementId`（默认绑定需求）或 `applicationIds`；调用 `impactPrecheck` 返回候选复用/改造/新增点、证据与缺口；只读。
  - `docs`：列出项目/产品记忆文档索引（支持 `docKind` 过滤：`profile/baseline/design-spec/facts/decision/glossary`，`applicationId`，返回 `version/status/summary/relPath/headings`，不内联全文）；修复提示词第 19 条引用；全文用 `pmdesk_read_doc`。若给 `applicationId` 只允许应用级允许的 kind，其它回退/说明。
  - 兼容旧 `kind=memory`：仍返回 `memorySnapshot`（扩展字段见决策 6），保留 `hint`。
- 提示词契约校验：新增测试解析 `PROMPT_SECTION` 中所有 `pmdesk_query kind=<x>`、`pmdesk_kb op=<x>`、`pmdesk_propose_action` 动作名与工具名，逐一断言存在于运行时枚举/注册表；在 `AGENTS.md`/测试命名中记录，失败即红。
- 系统提示瘦身（P2）：`PROMPT_SECTION` 保留：身份与角色（项目支持顾问工作台）、范围约束（项目/需求绑定、只读工具）、写入闸门（只能 `pmdesk_propose_action`，确认后才算保存）、结果诚实性、工具选择入口（静态列表 + 何时用哪个技能）、输出要求；把每个动作的大段 JSON 示例与步骤清单迁入对应技能（`prd-*`、`pmdesk-baseline`、`pmdesk-memory`、`pmdesk-wiki`）或工具 description（用短字段 schema 说明）。迁移不改技能正文来源规则，避免双份漂移。

## 决策 5：会话事实采集与压缩兼容

**数据路径**：

- 监听器：`agent.ctx.on('session/event', handler)`（Agent 上下文 effect，随 Agent dispose；仅收到该 Agent 的会话）。handler 只做轻量路由与入队（不得 await LLM、不得向发布事件的 Session append），异常用 try/catch 记录 `memory-harvest-error`。
- 会话识别：复用 `requirement_sessions` / 会话 id 前缀解析 `projectId`/`requirementId`；项目会话（`pmdesk-project-*`）只产 project 级候选（无 requirementId），个人/非 pmdesk 会话不采集。
- 事件与游标：
  - `turn/end`：turn 完成后入队；不依赖 model surface 推导，直接读取会话 append-only log 事件（`session.events` / 宿主提供的日志读取接口；若 API 仅提供事件流则以 `seq` 累积缓存，保证重放可重建）。
  - `compaction/summary`：其 `shadowedSeqs` 中的原始事件在日志里仍存在（log-only 事件，不被删除）；采集按日志游标仍可读取被遮蔽范围，因此只需确保 `shadowedSeqs` 最大 seq 之前的轮次已处理或在 `compaction/end` 后补入队列。`compaction/start` 仅用于标记正在压缩、避免并发重复入队；不假设存在未公开的“压缩前钩子”。
  - 采集范围：只取 user/assistant 文本消息（跳过系统提示、注入的 `pmdesk-memory` 上下文消息、工具调用大块 JSON）；`tool/result` 仅作为引用来源或证据线索，不直接产已实现结论。
- 投影单元 `pmdesk.memoryHarvest`（host-only）：记录 `{ watermarkSeq, pendingRanges: [{fromSeq,toSeq}], processedTurnIds, lastRunAt, lastStatus }`；`apply` 在 `session/event` 上推进已见 seq 并记录 `turn/end`/`compaction/*` 边界（纯同步）；但真正的「已处理」水位只在蒸馏/提案成功回写后通过受控途径更新？投影是日志折叠，不能直接由外部写状态；设计为：投影只计算「截至当前已封闭的可采集边界」，内核 DB 表（如 `session_harvest_state` 或复用投影检查点 via 事件）保存已经成功采集到的 `seq`，二者分离：
  - 推荐：新增 `session_harvest_state(session_id, project_id, requirement_id, last_harvested_seq, updated_at)`（db 迁移）或在现有会话表中记录；每次成功采集后推进；投影 `pmdesk.memoryHarvest` 仅记录当前日志边界供 pre-step/状态查询；采集 worker 用 DB 水位避免重复。
  - 或使用 `agent.turn-stopping` 在回合结束前把采集结果写为提案（不向会话 append，只写内核 DB，所以无需 turn-stopping；`turn/end` 的 session/event listener 即可写内核 DB）。为避免 `session/event` 回调过长，入队异步任务后立即返回，worker 串行处理同一 session 的队列。
- 蒸馏：使用宿主 `ctx.llm` 或 `ctx.get('llm')` 走现有模型适配（当前插件已有 `ctx.get('llm')` 用法；单次调用、不重试或有限重试，失败记录并保留水位等待下次）。Prompt 要求模型只输出候选事实 JSON（符合 `memory_facts` 契约），禁止输出已实现除非提供 `requirement|baseline|code|manual` evidence 并可在会话找到原话；分析稿/原型对话内容只能为 `assumption`/`pending`。对每条候选：
  - 校验 `quote` 必须为对应消息文本的连续子串（统一换行/首尾空白后严格子串；否则丢弃该候选并记录 `memory-harvest-rejected`）；
  - source 写入 `{type:'session', sessionId, messageId, turnId, quote}`，归属用内核当前项目/需求；
  - 调 `proposeFacts(projectId, actorUserId, role, facts)` 落为 `proposed`；经去重/冲突组；绝不调用 `decideFacts`。
- 若 `ctx.llm` 不可用/无模型配置：不产出候选、记录 `memory-harvest-failed`、水位不前进（或记录失败退避），不阻断会话；下次可重试。上下文包不受采集失败影响。
- 提案动作路径（Agent 主动）与自动采集共用 `proposeFacts`，区别仅入口与 actor。

**备选**：在 `session/event` 内直接同步抽取并写 `memory_facts` 为 confirmed——违反提案闸门与「监听器不能 append/阻塞」；在 `agent/turn-stopping` 中向同一会话 append 采集中间结果——不必要且会把记忆写入会话日志；均弃用。

## 决策 6：记忆快照、来源校验与迭代/决策术语

**快照扩展**（`memory.mjs` + `api.mjs`）：

- `memorySnapshot(projectId,{withContent,applicationId})` 在保留现有 docs/stale/applications 结构外，新增：
  - `facts`: `confirmed` 且非 stale 的事实（`factView` + `citable` 标志）；项目 scope 返回 scope=project 的事实，`applicationId` 时返回该应用 product 级事实；`pendingCount`（proposed 计数）、`staleFactIds`；按上限截断并带总数（或只返回计数，完整列表用 `facts` 查询分页；为避免快照过大，建议快照包含 `facts` 摘要最多 100 条+`total`，全文用工具查询）。
  - `documents`: 各文档新增 `hash`（数据库已有 content_hash 则输出；否则按读文件内容哈希计算并返回）、`freshness`/`status`、`updatedAt`、`headings`。
  - `features`: 仅当 `applicationId` 或项目快照带 `applications[].featureCount` 与前 N 条（或摘要计数）；完整功能查询走 `features`。
- 确认事实不变：`proposeFacts` 产 `proposed`；`decideFacts` 确认后触发 `renderFactsDoc`；快照只取 confirmed。

**会话来源校验**（`memory-facts.mjs` `normalizeFact`/来源验证 + 新 `verifyFactSource`）：

- `source.type === 'session'` 时必须 `sessionId` 且（`messageId` 或 `turnId`）+ `quote`；对已接入的 pmdesk 会话，内核读到该会话日志后验证 `quote` 是消息文本子串（去首尾空白、统一 `\r\n` 为 `\n` 后 `includes`；过短 quote 如 <4 字视为无效 `FACT_SESSION_QUOTE_TOO_SHORT`）；验证会话归属于同一 `projectId`（需求会话通过 `requirement_sessions` 映射，项目会话通过项目会话前缀/id 表）；不匹配抛 `FACT_SESSION_SOURCE_UNVERIFIED`。手动/API 提案无宿主会话日志时，只做字段完整性校验并在 `source.verified=false` 标记，不得把该事实用于确定证据（除非用户确认时补充其他来源）。自动采集路径必须 verified=true。
- 查看事实（API/list facts 输出）保留 source 字段，前端/工具可返回 `sessionRef:{sessionId,turnId,messageId}` 作为跳转定位；不要求本次改 UI 跳转实现细节，但 API 字段必须存在。

**迭代记忆**：

- 迁移 `2026-12-18-memory-iteration`：`memory_facts` 增 `iteration_id TEXT`；`memory_writebacks` 增 `iteration_id TEXT`；索引用 `(project_id, iteration_id)`（按需）。`FACT_KINDS` 增 `'iteration'`（label `迭代记忆`）；`normalizeFact` 接受 `iterationId`（校验迭代属于当前项目；`iteration` 类事实 scope=project；非 iteration 事实可带 iterationId 作为来源语境但不强制）；`factView`/`listFacts` 输出/过滤 `iterationId`。`normalizeSource` 可继续存 `source` 细节；iteration 归属单独列字段便于查询。
- `memory-writeback.mjs`：`generateLaunchWriteback` 读取 `requirements.iteration_id` 写入 `memory_writebacks.iteration_id` 与事实 `iterationId`；`writebackView` 返回 `iterationId`；上线决定保持原行为；回写事实 `factType` 仍走 proposed→确认。`listWritebacks` 可按 iterationId 过滤（可选参数）。
- 上下文包 `iterations` 节：当需求 `iteration_id` 非空或 scene=iteration 时，读取该迭代的 `iteration` 事实（confirmed）与迭代摘要；无迭代时不注入；跨迭代不混入。

**决策/术语记忆文档**：

- `MEMORY_KINDS` 增加 `decision: { label:'决策记录', dir:'决策记录', file:'决策记录.md' }`、`glossary: { label:'术语表', dir:'术语表', file:'术语表.md' }`；仅项目级（加入 `APPLICATION_MEMORY_KINDS` 不包含它们；`readMemory`/`writeMemoryDoc` 对 app scope 仍拒绝）。`UPLOAD_SECTIONS` 增加对应人工/机器分区定义（machine zone 渲染）。
- `renderFactsDoc` 支持目标 kind 映射：默认 facts 文档保持 `facts`；当确认/变更 kind 为 `decision`（或 `glossary`）的项目级事实时，同时/改为渲染到对应 `decision`/`glossary` 文档的机器区，保留人工区与版本（写入 `project_memory_docs`，不登记知识库）；生成记忆文档提案仍可按新 kind 走 `writeMemoryDoc`。为避免重复，方案：按事实 kind 决定目标文档——`profile/system-index/baseline/integration/design-spec/preference/iteration` 仍汇总在 `facts` 文档（或既有对应文档），`decision`→`decision` 文档，`glossary`→`glossary` 文档；重渲染时只更新对应文档机器区，版本规则与现有 `renderFactsDoc` 一致。实施时以现有 `renderFactsDoc` 为基座抽取 `targetDocKindForFact(kind)`，不改人工区语义。
- `memorySnapshot`/`readMemory`/`listMemory`/`docs` 查询支持 `decision`/`glossary`；上下文包按场景装配其标题索引与摘要（分析/澄清/流程图等）。

## 决策 7：分析契约与门禁

**`docSources` 与 `contextRefs`**：

- `resolveRequirementDocs` 增强（`project-docs.mjs`）：对每个文档（来自 `project_memory_docs` / 既有文档解析）返回 `{kind, scope, applicationId, applicationName, relPath, version, title, hash, status, freshness, updatedAt, headings}`；`hash` 按文件内容 sha256（或已有 `content_hash`）；`status` 为 active/stale/missing；无法读取时保留条目并给 `hash:null,status:'missing',error`，不静默丢弃（同时记 `gaps`）。
- `normalizeAnalysis`：对 `contextRefs` 规范化保留：
  ```
  contextRefs: {
    docs: [{ relPath, kind, scope, applicationId, version, hash, title }],
    facts: [{ factId, updatedAt, factType, kind }],
    features: [{ featureId, applicationId, name }],
    pages: [{ pageId, version }],
    citations: [{ id?, type, ref, version?, quote? }]
  }
  ```
  缺省可以空数组（向后兼容旧分析）；未知字段保留现有行为。`impact` 规范化为：
  ```
  impact: {
    applications: [{
      applicationId, applicationName?,
      changes: [{ module, functionName, changeType, description, featureId?, evidence: [{ type, ref, version?, quote? }], status }],
      externalSystems: [{ name, direction, changeType, description?, evidence: [...], status }],
      noImpactReason?, evidence?: [...]
    }],
    risks: [{ description, impact?, status? }],
    pending: [{ description, reason?, applicationId? }]
  }
  ```
  `normalizeAnalysis` 保存并补全缺省数组；不把旧版未知 analysis 字段删除。
- 校验（`generate_analysis`、`update_analysis` 均在写入新版本前调用）：
  1. `contextRefs.docs`：按 `project_memory_docs`/解析文档最新 active 版本比对 `version/hash`；若引用的版本已被替代、当前文档为 stale/missing 或 hash 不匹配 → 抛 `ANALYSIS_MEMORY_STALE`（409，details 含 `relPath, referencedVersion, currentVersion, currentHash, status`）；若文档属于其他项目/非当前解析文档 → `ANALYSIS_REF_INVALID`。
  2. `contextRefs.facts`：逐条查 `memory_facts`：不存在/项目不符/未确认被替代/`freshness==='stale'` 或来源失效 → `ANALYSIS_REF_INVALID`（details factId/reason）；`factType==='implemented'` 无合法 evidence 同样拒绝。
  3. `contextRefs.features`：查 `application_features` 存在、project 一致、application 在涉及产品内、`status==='implemented'`（复用/改造/下线需 implemented；新增不要求）；否则 `ANALYSIS_FEATURE_INVALID`。
  4. `contextRefs.pages`：查询已发布 Wiki 页面存在且版本一致/未归档；否则 `ANALYSIS_REF_INVALID`。
  5. `impact`：见下节；当 `impact` 缺省但历史/旧客户端未提供时：不强制旧格式立即失败（兼容现有测试），但若任一 `contextRefs.facts/features` 或 `applicationDesigns` 声称复用/改造，仍按对应校验；新契约生成时要求提交（可在后续门禁需求 `影响面门禁` 中强制，本文提供稳定错误码）。为保证本变更可测，定义：`impact` 存在时执行完整校验；`update_analysis` 合并旧版本时保留旧 `impact`/`contextRefs` 并按当前版本重新校验（若旧引用已失效则要求更新）。
  6. 引用失效时不得自动回退到新版本；错误返回后 Agent 通过 `pmdesk_query kind=context/docs/facts/features` 取最新并重新提交。
- 版本留存：`requirement_versions.analysis_json` 保存当次 `contextRefs`/`docSources`（含 hash/状态快照）；历史读取不重解析、不替换为当前内容（已有 `analysisVersion` 存储天然满足，测试覆盖）。

**`impact` 校验**（`checkAnalysisImpact`）：

- 涉及产品集合来自 `req.involved_apps_json`（解析后）加上 `analysis.applicationDesigns` 中出现的应用；未登记的新应用按现有 `registerAnalysisApplications` 规则处理后再校验；最终应用集合 A。
- 每个 `app` in A 必须有一个 `impact.applications` 条目，或提供 `noImpactReason` + 至少一条可解析证据（否则 `ANALYSIS_IMPACT_COVERAGE`/`ANALYSIS_IMPACT_EVIDENCE_REQUIRED`；`noImpactReason` 无证据时作为 pending 提示或阻断？规则：无依据的 noImpact 不让通过确定声明，记为 `status:'pending'` 并在响应返回 warning；若 `noImpactReason` 为空且无 changes → 阻断 `ANALYSIS_IMPACT_COVERAGE`）。
- `changeType` 限 `new/modify/reuse/deprecate`；`reuse/modify/deprecate` 必有 `featureId` 且该 feature 属于该 app、project、状态 implemented（否则 `ANALYSIS_FEATURE_INVALID`）；`new` 不得带不匹配 `featureId`，需 `functionName`/`module`/`description`；若与现有 implemented 功能同名/高度相似，响应 `warnings`（不阻断）。
- 证据解析（`resolveImpactEvidence`）：
  - `feature`：featureId 存在且 app 一致；
  - `fact`：fact 存在、confirmed、非 stale、项目一致、可 citable；
  - `wiki`：pageId 存在、published、版本匹配（若给出 version）；
  - `doc`：relPath 在当前项目解析文档中且 hash/version 匹配当前（或引用记忆文档 active 版本，不允许 stale）；
  - `kb`/`qa`：引用必须带可解析的页面/源 chunk/记忆引用（`ref`）与必要 `version/hash`，QA 证据需 `confidence >= 0.6` 否则降级为 pending；解析失败 → `ANALYSIS_IMPACT_EVIDENCE_INVALID`。
- `status:'confirmed'` 至少一条有效证据；无证据的确定条目 → `ANALYSIS_IMPACT_EVIDENCE_REQUIRED`；`status:'pending'` 允许无证据但必须说明原因，且不参与“已确认影响”展示与回写。
- 证据越权（跨项目/无权页面）视为不可解析。
- 历史版本对比/评审/说明书引用均从 `analysis_json.impact` / `contextRefs` 读取，不改写。

**影响预检**：

- 新服务 `impactPrecheck(projectId,{requirementId?, applicationIds?, limit})`（放在 `actions.mjs` 或新 `impact.mjs` 供 `pmdesk_query` 与 API/上下文包复用）：
  - 解析涉及应用（传入或需求的 `involved_apps_json`）/需求标题与澄清摘要关键词；
  - 每应用返回 `features`（`listFeatures(projectId,{applicationId,status:'implemented'})`，分页/截断上限）、`facts`（confirmed `baseline`/`integration`/`decision` 等相关 kind）、`pages`（已发布 Wiki：按应用 + 标题关键词调用现有 `searchKnowledge`/`listWikiPages` 过滤）、`gaps`（无基线记忆、无功能索引、无相关页面/事实）；
  - 提供 `candidates: {reuse, modify, possibleNew, relatedExternalSystems}` 仅作为候选（不做最终判定）；候选每条带 `evidence` 引用；若产品无任何底座，`gaps` 明确「缺失功能索引/基线，无法预检」。
  - 只读、确定性、不调用模型；供 `pmdesk_query kind=impact` 与 P1 上下文/分析会话使用。

## 决策 8：知识库只读记忆桥

**边界不变**：

- `project_memory_docs` 文件继续被 `listUploadedDocs` 排除；`rescanKnowledgeSources` 不登记记忆文档；`registerKnowledgeSource` 不因读桥被调用；`knowledge_sources` 不新增 memory 行；`knowledgeSnapshot.uploads`、交付物列表、`knowledgeCoverage` 源统计、Wiki 编译任务源选择都不含记忆文档。测试需断言调用读桥后上述集合与行数不变。
- 编译源选择：`createWikiJob`/`startWikiJob` 若传入的 `sourceIds`/路径指向记忆文档登记（理论上已不存在行），返回 `SOURCE_NOT_FOUND`/忽略；按 `relPath` 选择源时拒绝 `project_memory_docs.rel_path` 命中项，返回 `SOURCE_NOT_COMPILABLE`（若 API 接受路径）。

**虚拟检索**（新 `memory-search.mjs` 或 `knowledge-base.mjs` 内）：

- `memoryCorpus(projectId,{applicationId})` 读取 active/stale 的 `project_memory_docs`（project 级 + 应用级/回退）与 confirmed facts；对每个文档做 Markdown 标题切分/片段（按标题与行，内存计算，不写 `knowledge_chunks`；也可复用文本抽取纯函数），对事实以 statement 作为检索单元；返回 `{type:'memory-doc', ref:{relPath,kind,version,hash,heading}, text, status, applicationId}` 与 `{type:'memory-fact', ref:{factId,kind,factType,updatedAt,source}, text, status}`。
- `searchKnowledge` 增加结果分区/字段：原有 `pages`/`sources` 结果保持不变语义，新增 `memory: { docs: [...], facts: [...] }`（或统一 `hits[].origin='memory'` 但必须带 `virtual:true`；为减少 UI/API 破坏，采用向后兼容的 `memoryHits` 数组且不写入 `knowledge_sources` 列表）；每项带 `citation` 结构。筛选 `origin`：`origin='memory'` 时只返回记忆虚拟命中（不查 `knowledge_sources` memory 行），其他 origin 不含记忆（或 search 默认含 memoryHits）。`limit/offset` 与命中上限一致。
- `askKnowledge` 检索顺序：1) 已发布 Wiki 页面（页面优先）；2) 图谱邻居页面；3) 记忆虚拟命中（confirmed facts 与 active memory docs 片段；排除 stale/来源失效项；若仅命中 stale，则记录 gap，不给结论）；4) 源文档 chunks 回退；5) 会话最近上下文 fallback。引用结构：
  - `type:'page'`：`pageId,title,version,quote`
  - `type:'chunk'`：`sourceId,title,relPath,heading,quote`
  - `type:'memory-doc'`：`relPath,kind,version,hash,heading,quote`
  - `type:'memory-fact'`：`factId,kind,factType,updatedAt,source,quote`
  - 每条 `citation.id = C1..Cn`、`citation.stale=false`；`answer` 编辑摘要片段来自命中文本（≤70字/句，延续现有风格），`confidence` 按来源类型与新鲜度设置；无任何非 stale 命中 → `covered:false, answer:'知识库未覆盖…'` 并记录 gap/能力问题（现有 `recordGap`）。检索参数 `applicationId` 过滤项目/产品范围，严格按当前项目。
- `knowledgeGraph`：现有 `kg_nodes/kg_edges` 不新增持久节点；在图查询结果中合并只读虚拟节点：已发布页面/源文档已有；新增 `feature`（来自 `application_features` implemented，meta: sourceRef/baselineVersion）与 `fact`（confirmed memory facts，meta: kind/factType/updatedAt/source）以及关系（feature→application/模块 或 fact→document 通过 ref；可选），仅在 seed/type 显式包含相关类型或返回 `virtual` 区块，不落库、不改变 `kg_nodes` 行数。UI/Agent 可从图谱打开只读引用。
- 指标/覆盖：`knowledgeCoverage` 的 `sources` 不因读桥增加；可选增加 `memoryBridge: {docs, facts, staleDocs}` 统计但不改变源统计语义。

## 决策 9：问答综合与引用编号

- 内核 `askKnowledge` 保持确定性抽取（不调用 LLM），每次生成稳定 `citations[].id`（`C1..`，按命中顺序）与 `covered/confidence/gaps`；`knowledge_qa` 表与对话记录保存确定性 `answer` 与 citations（结构含新类型）。
- `pmdesk_kb op=ask` 输出完整结构（不再截断 4000），并在 `synthesis` 字段给出 `{ allowed: covered, citationIds:[...], instruction:'仅可基于 citations 综合，每句标注 [C#]，证据不足回复未覆盖' }`；Agent 在回复中综合时使用引用编号；不把 Agent 生成文本写回 `knowledge_qa` 的确定性 answer（可另存会话消息由 DSH 日志记录）。
- 提示词/技能契约（`pmdesk-wiki` / 分析技能）加入引用标注规则；自动化测试断言 `askKnowledge` 两次相同输入返回相同 citations/answer，且 tool schema 含 `synthesis/citationIds`；不要求内核校验自然语言综合文本的引用完整性（无法确定性判定），但 UI 与 Agent 输出展示可点击引用。

## 决策 10：观测与指标

- 事件日志已有 `logEvent({projectId, requirementId, type, message, payload, actorId})`；新增事件类型（payload 只含范围/数量/哈希/耗时/结果码，不含正文）：
  - `context-pack-built` / `context-pack-injected` / `context-pack-skipped` / `context-pack-rebuilt` / `context-pack-failed`；
  - `context-tool-call`（tool, kind/op, limit/offset, resultCount, truncated, durationMs）；
  - `memory-harvest` / `memory-harvest-failed` / `memory-harvest-rejected` / `memory-fact-proposed`（已有 `memory-fact-proposed`）；
  - `analysis-ref-invalid` / `analysis-impact-invalid`（可在门禁失败时记录）；
  - `kb-citation`（可选，记录 ask 引用类型数量与 hash 校验结果，不含正文）。
- 指标 API：`GET /projects/:id/memory/metrics?from=&to=`（角色 pm/admin/reviewer 按现有权限）聚合事件：`context`（injected, skipped, rebuilt, failed, avgChars, truncatedRate, omittedRefsCount）、`harvest`（turnsProcessed, proposed, duplicates, conflicts, rejected, failed）、`tools`（by tool/kind/op, count, truncatedRate）、`citations`（by type, staleFiltered, invalid）。空数据返回 0；无权限 403；事件查询按项目隔离。注意事件日志只追加不修改，指标是派生查询。

## 风险与缓解

- **注入消息污染会话/重复注入**：只通过 `source.kind='pmdesk-memory'` 的 user/message 注入，不改原消息；投影按 packHash+遮蔽状态去重；注入失败不写投影；测试覆盖重试/恢复/压缩。
- **MessageSourceMap 声明方式随宿主版本差异**：实施前按当前宿主 `docs/subsystems/llm-streaming.md` 与 `cookbook/adding-a-tool.md` 的实现确认注册入口（类型声明 vs 运行时扩展）；不得回退旧 `{kind:'plugin'}` 包装；若宿主版本不支持自定义 kind 声明，记录升级阻塞并作为任务先验证。
- **`session/event` 监听器追加抛错**：规定监听器只入队/写内核 DB（经 API/服务契约），不触碰当前 Session append；需要向会话写入时改用其它宿主机制（本变更不向会话写采集结果）。
- **压缩后上下文缺失**：投影检测 `shadowedSeqs` 后下一次 pre-step 重新注入；采集按 append-only 日志游标保证被遮挡轮次仍可处理（不依赖派生 surface）。
- **上下文预算/性能**：上下文构建只读 DB/文件元数据+摘要，不读全文；对文档标题索引做缓存可按版本/hash 缓存；构建失败降级并在事件中记录。
- **知识库边界回退**：读桥不写 `knowledge_sources`/`knowledge_chunks`，不改 `listUploadedDocs` 过滤；测试显式断言行数、列表、快照、覆盖率、编译源不含记忆文档。
- **分析门禁破坏旧流程**：`impact`/`contextRefs` 缺省时不强行失败（兼容旧分析），仅对其内声明的引用与影响校验；新生成/更新若包含失效引用立即阻断；现有 kernel 测试与 e2e 基线全量回归。
- **提示词瘦身丢失关键规则**：先补契约测试锁定工具/枚举一致性，再迁移示例；保留写入闸门、权限、范围与真实性规则；技能资源仍从内核物化目录加载，单一来源。

## 未决问题（实施时确认）

1. 宿主当前版本 `MessageSourceMap` 的插件注册入口（运行时 API 名称）需在实现首日确认并补最小注入测试；若接口不可用，升级宿主或采用宿主认可的等价声明方式，不绕过来源校验。
2. `pmdesk_query kind=impact` 与上下文包共用 `impactPrecheck` 的候选相似度算法：首版使用关键词精确/包含匹配（不引第三方分词），是否扩展中文分词在本轮之外。
3. `renderFactsDoc` 拆分到 `decision`/`glossary` 文档时，既有 `facts` 文档的历史数据迁移策略：保留原 `facts` 文档行不删除，后续确认的决策/术语事实增量渲染到新文档；是否需要一次性从 `facts` 迁移决策/术语条目由实施时备份并在迁移脚本中幂等处理。
4. 指标 API 的 UI 展示位置不在本次必做（先提供接口与工具/事件）；如需记忆管理页展示，沿用现有前端卡片直接读取接口。

### 实施结论

1. **注入来源声明方式**：当前宿主版本无 `MessageSourceMap` 注册入口，插件不注册来源。上下文包经宿主 `agent/pre-step` 钩子在 `decision.messages` 中追加用户消息，消息自带 `source.kind='pmdesk-memory'` 与元数据（packHash/projectId/requirementId/stage/scene/mode/budget/injectedAt/refs），见 `context-projection.mjs` 的 `packMessageOf`。采集监听器按 `source.kind` 过滤跳过注入消息（`memory-harvest.mjs`），最小注入测试在 `bundles/pmdesk-agent/test/context-injection.test.mjs`。无需升级宿主。
2. **影响候选匹配**：`impactPrecheck` 采用关键词精确/包含匹配（`impact.mjs`），不引第三方分词；中文分词扩展不在本轮。
3. **facts 文档迁移**：不删除原 `facts` 文档行，不做一次性历史迁移；确认的决策/术语事实增量渲染到 决策记录/术语表 专用文档（`renderFactsDoc` 中 `FACT_DOC_EXTRA_KINDS` 循环），人工区保留、外部改动阻断覆盖（`manualZoneOf`）。
4. **指标 UI**：本轮仅提供 `GET /projects/:id/memory/metrics` 接口与事件/工具统计，不做 UI 页面；后续记忆管理页可直接读取该接口。
