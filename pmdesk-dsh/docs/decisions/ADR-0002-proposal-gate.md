# ADR-0002 提案闸门的实现方式

- 状态：已采纳（2026-11-08），替代"使用宿主原生 actionCards 卡片"的原始设想
- 相关：ADR-0003、ADR-0004

## 背景

pmdesk 的六条架构约束里最硬的一条是：**模型只能产提案，确认前不写任何持久化实体**。
原始方案打算用 DSH 的 `actionCards` 服务（`register(ActionCardKind)` + `propose_action` 工具 + `act(agent, callId, verb)`）
来承载"提案 → 确认/放弃"，因为它和 pmdesk 的提案模型天然同构。

## 决策

1. **不依赖 `actionCards`**（本 profile 不可达，见证据）。
2. 提案闸门改为三段式，全部由 pmdesk 自己实现：
   - 模型通过工具产出提案：工具名 `pmdesk_propose_action`，参数含封闭动作枚举 + payload，`execute` 只写 `proposals(status='pending')`；
   - 聊天里的提案用 `tool.call.toolview` 卡片渲染（按工具名 keyed 的客户端槽）；
   - 确认/放弃走工作台页面 → `/pmdesk/api/proposals/:id/apply|discard` → 内核 `applyProposal`，这是唯一的写入口。
3. 内核契约与 `ActionCardKind` 保持同构（action / payload / diff / verbs / 幂等），
   将来宿主开放 `actionCards` 时只需换渲染层，不改内核。

## 证据

同一 spike bundle 用 `ctx.inject([name], () => ...)` 探测服务可达性（注入成功才执行回调）：

| 服务 | 可达 |
| --- | --- |
| sessions / agentLoop / agents / skills / tools / systemPrompt / storage / sessionQuery / tokenMeter / subagents / commands / clientModules / settings / credentials / userQuestions / approval / spillStore / agentPresets | 是 |
| **actionCards** | **否** |
| **workflowEngine** | **否** |

`ctx.get('actionCards')` 返回 `undefined`；`ctx.tools.definitions()` 中也没有 `propose_action`。
反例教训：`cordis_inspect_list` 的 host Service 目录**列出**了 actionCards，但这只代表"宿主装了该服务"，
不代表"插件上下文能注入它"——能力必须用 spike 实测。

兜底方案实测（`GET /pmdesk-spike/tool`）：注册 `pmdesk_probe_action` 后
`totalVisibleTools = 57`，该工具在模型可见工具清单中；`ctx.tools.execute({calls:[...]})` 返回 `isError:false`，
`content` 为 `render()` 产出的文本，`value` 为结构化提案对象。
客户端 `tool.call.toolview` 以 `key='pmdesk_probe_action'` 注册后，槽位 occupants 出现
`{registrant:'tk', key:'pmdesk_probe_action', active:true}`。

## 后果

- 提案卡的交互（三态、并发点击、幂等）要自己实现，不能白拿宿主的 `act` 幂等与并发合并。
- 工具数量会增长（每个动作或一个枚举工具），需要在 systemPrompt 段里写清"动作清单是封闭的"。
- 如果宿主后续开放 actionCards，切换成本集中在渲染层与 `verbs` 映射，内核不变（这也是选同构契约的原因）。

## 待确认

- Q4（提案卡在会话内的可发现性、模型是否稳定优先调 `pmdesk_propose_action`）：需要在 M3 用真实会话回归。
