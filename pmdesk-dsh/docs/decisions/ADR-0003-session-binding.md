# ADR-0003 一需求一会话的绑定方式

- 状态：已采纳（2026-11-08）
- 相关：ADR-0002、ADR-0004

## 背景

pmdesk 的工作台是"一需求一条会话主线，切环节不新开会话"。落到 DSH 上就是：
每条需求对应一个 `SessionId`，会话可被再次打开、上下文可重放、环节只切提示段与右栏视图。
这要求插件能**指定**会话 id 创建 agent，而不是只能 `followup` 一条已有会话。

## 决策

1. 需求 ↔ 会话由内核表 `requirement_sessions(requirement_id, session_id, created_at, created_by)` 绑定，
   `session_id` 由 pmdesk 生成（`pmdesk-<requirementId>` 形态），不依赖宿主随机分配。
2. 建会话用 `ctx.agentLoop.createAgent(ctx, { sessionId, meta: { cwd }, agentOptions })`，
   返回的 `AgentHandle.agent.id === sessionId`；会话由插件 ctx 拥有，`handle.dispose()` 即结束。
3. 恢复已有需求会话用 `ctx.agentLoop.resume(ctx, { resumeSessionId: session_id })`（M2 接入）。
4. 环节（澄清/分析/原型/评审/变更/说明书）不新建会话，只切换 systemPrompt 段与客户端视图。

## 证据

Spike 路由 `GET /pmdesk-spike/session` 实测：

```js
const handle = await ctx.agentLoop.createAgent(ctx, { sessionId, meta: { cwd: process.cwd() } })
handle.agent.id === sessionId            // true
ctx.sessions.list() 包含该 id            // true
await handle.dispose()
ctx.sessions.list() 不再包含该 id        // true
```

`CreateAgentOptions = { sessionId, parentAgent?, meta?, inheritedEventCount?, seed?, agentOptions?, signal?, setup? }`；
`SessionHeader` 不可变，`meta` 支持 `{ cwd, parentSession, agentPreset, ... }`。

## 后果

- 会话生命周期由插件控制：插件卸载/需求删除时必须 `dispose`，否则会话残留在 store 中。
- 会话 id 可预测，便于从需求详情页直接跳转（`ctx.sessions.open(sessionId)` 客户端侧）。
- 会话日志（`session/event`）成为对话的可重放事实来源；业务审计仍走 `events` 表，两者以
  `proposals.session_id + call_id` 关联，避免"双日志漂移"。

## 待确认

- Q2 已关闭（插件可指定 session id）。
- 多需求并发会话的资源上限（多少个 agent 同时存活）尚未测量，列入 M2 压测。
