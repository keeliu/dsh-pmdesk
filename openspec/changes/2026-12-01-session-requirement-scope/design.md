# 设计：绑定需求作用域与会话一对一绑定

## 1. 根因链

| 环节 | 现状 | 后果 |
|---|---|---|
| 组合代理 | `composeAgent(agentCtx, agent, options)` 只读 `options.projectId`（`index.js:276-290`） | 代理不知道服务的需求 |
| 提示词 | 第 9 条只写「当前会话已绑定项目与需求」（`index.js:42`） | 模型需要自己找「当前需求」 |
| 查询 | `kind=requirements` 返回整项目列表，按 `created_at DESC`（`index.js:554-557`，`repo.mjs:74`） | 最新创建的 R-f096 排第一，被当作当前需求 |
| 技能 | `pmdesk_skill` 的 `requirementId` 可省略（`index.js:465-477`） | 模型显式传 R-f096 也会被接受，并记到 R-f096 名下 |
| 提案 | `pmdesk_propose_action` 接受任意 `requirementId`（`index.js:343-354`） | 跨需求写入无人拦截 |
| 确认 | `pmdesk_confirm_action` 只按提案 id 应用（`index.js:415-432`） | 会话可确认别的需求的提案 |
| 恢复 | `agent/created` 用空参数组合（`index.js:686-702`）；新会话绑定行在 `createAgent` 之后写入（`index.js:830`） | 恢复路径组合出无需求上下文的代理，且 `composedAgents` 使其无法再补 |
| 会话标识 | 插件按工作区解析 `pmdesk-<id>-ws`（`index.js:744-748`），内核新建固定 `pmdesk-<id>`（`services/v2.mjs:230`） | 「新建会话」被判定为另一个会话，返回「该需求已绑定其它会话」 |
| 换绑 | 内核拒绝一切与现有绑定不同的会话（`v2.mjs:238-240`）；`repo.bindSession` 只允许同 id 幂等（`repo.mjs:181-204`）；绑定表仅以需求 id 为主键（`db.mjs:510-515`） | 「换绑」永远失败；同一会话可被两条需求绑定 |
| 绑定呈现 | 绑定条挂载即读一次，绑定失败后不重读（`client.js:2395-2415`） | 页面同时显示「未绑定」与「已绑定其它会话」 |

## 2. 作用域来源

优先取「本次打开明确传入」，其次取「绑定表」，最后取「打开中的挂起登记」：

1. `openSession(requirementId)` 已有 `req`（id、code、title、project_id），直接作为作用域传入。
2. `agent/created`：`requirementOfSession(agent.id)` 返回 `requirementId / code / title / projectId`。
3. 新会话在 `bindSession` 之前就可能触发 `agent/created`；`openSession` 在创建/恢复前把作用域写入进程内 `pendingScopes: Map<sessionId, scope>`，绑定完成后删除；`agent/created` 先查挂起表再查绑定表。
4. 附着活动代理（写句柄占用）时同样调用 `composeAgent` 补作用域；已组合则幂等返回。

作用域结构：

```js
{ requirementId: 'R-...', code: 'R-...', title: '需求标题', projectId: 'P-...' }
```

## 3. 组合代理

`composeAgent(agentCtx, agent, options)` 增加 `options.requirement`：

- `boundRequirementId = options.requirement?.requirementId || null`。
- 需求会话在 `PROMPT_SECTION` 后追加一段（同一 section，保证顺序稳定）：

```text
## 本会话绑定需求

- 需求：{code}「{title}」（{requirementId}）
- 项目：{projectId}
- pmdesk_query / pmdesk_skill / pmdesk_propose_action / pmdesk_confirm_action 默认只对这条需求生效；指向其它需求的调用会被拒绝。
- 需要处理其它需求时，提示用户回到需求管理打开那条需求的会话；不要在本会话里代做。
- 需求现状（状态、缺口、字段）以 pmdesk_query kind=requirement 的结果为准。
```

- 项目会话（`mode:'project'`）与未绑定会话保持原样。
- `composedAgents` 语义不变（同一代理只组合一次）；作用域在组合时已确定，避免二次注册工具。

## 4. 工具行为

| 工具 | 缺省 `requirementId` | 显式传入其它需求 | 其它 |
|---|---|---|---|
| `pmdesk_query` | 绑定需求（`requirement / outputs / proposals / events`） | 允许只读，但 `kind=requirement` 等按传入值查询 | `kind=requirements` 返回 `{ requirementId, requirements }`，每行加 `current: true/false`；`kind=projects` 不变 |
| `pmdesk_skill` | 绑定需求 | 拒绝：`400 REQUIREMENT_SCOPE_MISMATCH` | 事件载荷增加 `sessionId`；项目会话仍可按 `projectId` 加载 |
| `pmdesk_propose_action` | 绑定需求 | 拒绝（`create_project`、项目级 `publish_baseline` 除外） | 拒绝文案给出绑定需求与会话提示 |
| `pmdesk_confirm_action` | — | 提案 `requirementId` 必须等于绑定需求（项目级提案除外），否则拒绝 | 拒绝不改变提案状态 |
| `pmdesk_intake` | 项目取绑定需求所属项目 | 显式 `projectId` 不同则按传入执行（登记新需求属于正常操作） | 无绑定会话仍取第一个项目 |

拒绝文案统一为：

```text
本会话绑定需求是 {code}「{title}」（{id}），不能对 {target} 执行该操作。请到该需求的会话中操作。
```

## 5. 兼容与边界

- 旧会话恢复：`agent/created` 从 `requirement_sessions` 取作用域，与本次打开一致。
- 换绑（`rebind`）：新会话 id 重新组合，`pendingScopes` 覆盖旧值。
- 项目会话（`pmdesk-project-*`）与普通宿主会话不带作用域，工具行为不变。
- 一个需求的会话只服务该需求；跨需求只允许「提示用户去对应会话」，不提供绕过参数。
- 历史消息、提案与事件不改写；旧提案仍可通过所属需求的会话确认。

## 6. 会话标识与一对一绑定

### 6.1 唯一标识函数

新增 `sessionIdForRequirement(projectId, requirementId)`（放在内核 workspace 服务，插件与 v2 接口共用）：

```
项目工作区根 === 旧工作区根 ? `pmdesk-${requirementId}` : `pmdesk-${requirementId}-ws`
```

- 插件 `openSession` 与该函数结果一致，并保留既有「绑定存在且 cwd 过期 → 重新绑定」的处理。
- 内核 `POST /requirements/:id/session` 的 `mode:'new'` 用同一函数解析，不再硬编码。

### 6.2 接口语义

| 情形 | 处理 |
|---|---|
| 未绑定，`mode:'new'` | 绑定规范标识 |
| 已绑定，`mode:'new'` 且解析结果等于现有绑定 | 幂等返回现有绑定，`mode` 不变 |
| 已绑定，`mode:'new'` 且解析结果不同 | `409 SESSION_BINDING_LOCKED` + 现有会话 id + 「如需更换请用换绑」 |
| 未绑定/已绑定，`mode:'existing'`，目标会话已被其它需求占用 | `409 SESSION_ALREADY_BOUND` + 占用需求 id |
| 已绑定，`mode:'existing'`，目标会话未绑定任何需求 | 换绑：替换绑定，`output_files.session_id` 同步，写 `session-rebind` 事件与审计 |
| 未绑定，`mode:'existing'`，目标会话未绑定 | 首次绑定，写 `session-bind` |

- 首次绑定走 `bindSession`（同 id 幂等），换绑走 `rebindSession`；两者在仓库层都先做「会话是否被其它需求占用」校验。
- `rebindSession` 保留给工作区迁移与显式换绑两类调用；工作区迁移仍不产生 `session-rebind` 事件（现状），显式换绑产生。

### 6.3 唯一性

- `db.mjs` 增加 `CREATE UNIQUE INDEX IF NOT EXISTS requirement_sessions_session ON requirement_sessions(session_id)`；建索引前先检查存量重复，发现重复时跳过并记录警告，不阻塞启动（存量重复需人工处理，本变更不自动清理）。
- 仓库层写入前再次校验，数据库索引作为最后防线。

### 6.4 前端

- `BindingBar.load()` 在 `/session/open` 完成后调用一次（成功与失败都调用），并在 `bind()` 失败后调用。
- 已绑定时只显示「在对话中打开 / 换绑」；未绑定时显示「新建会话 / 绑定已有」。
- 换绑成功后工作台沿用现有会话区刷新逻辑；失败原因直接显示（会话被占用 / 需求已绑定）。
- 409 文案区分两型：需求已绑定（给出现有 id，提示换绑）与会话已被占用（给出占用需求）。

## 7. 方案取舍

- **只改提示词 vs 提示词 + 工具约束**：提示词能降低误选概率，但不能保证；工具默认值与会话级拒绝才是确定性防线，两者都做。
- **跨需求拒绝 vs 允许并提示**：允许会保留串写风险，且与「一需求一会话」模型冲突；选择拒绝，错误信息给出下一步。
- **在数据库加 session 维度 vs 进程内闭包**：代理与需求一一对应，闭包足够；重启恢复由 `agent/created` 查绑定表补全。
- **改造 `composedAgents` 允许补组合 vs 挂起登记**：宿主的贡献注册不可撤销，补组合会重复注册工具；用挂起登记在首次组合前拿到作用域更稳。
- **只读查询放开 vs 全部拒绝**：只读放开便于模型参考同项目其它需求；写入类（技能登记、提案、确认）严格限制在绑定需求。
- **让内核兼容两套会话 id vs 统一解析函数**：兼容两套会留下长期歧义；统一函数一次修正，旧绑定按 cwd 过期规则在下次打开时收敛。
- **换绑时删旧行 vs 原地替换**：原地替换保持「一需求一行」，旧会话自然释放；历史会话仍在宿主中可查看。
- **唯一约束失败即阻断启动 vs 跳过并告警**：存量数据可能已有重复，阻断会让工作台整体不可用；选择跳过告警，写入路径仍由两层校验兜底。

## 8. 风险

- 宿主在 `createAgent` 返回前触发 `agent/created` 且挂起登记缺失：作用域退化为「无」，工具默认值不生效；以单测固定「挂起登记先于创建写入」的顺序。
- 用户在需求会话里确实想登记另一条需求：`pmdesk_intake` 仍允许，新需求进入同一项目但不改变本会话绑定。
- 旧代理（升级前进程内已组合）：需重启 DSH 加载新 bundle；重启后按绑定表组合。
- 错误信息变长：仅在模型跨需求调用时出现，正常路径无感。
- 统一会话标识后，已有 `pmdesk-<id>` 旧绑定在下次打开时按 cwd 过期规则重绑为 `-ws`，宿主侧旧会话保留但不再是该需求的会话。
- 数据库唯一索引因存量重复被跳过时，仅靠接口校验兜底；需在日志中明确提示存量重复的会话 id。
