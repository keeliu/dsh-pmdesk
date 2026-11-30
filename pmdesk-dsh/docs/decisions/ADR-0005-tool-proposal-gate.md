# ADR-0005：提案确认用「工具 + toolview 卡片 + 页面」，不依赖宿主 actionCards

- 状态：已采纳
- 日期：2026-11-08
- 关联：ADR-0002（提案闸门）

## 背景

pmdesk 的硬约束是「模型只产提案，确认后才写库」。DSH 有一个天然的同类机制：`actionCards` 服务（`register(kind)` / `record` / `act`），能够把模型动作渲染成带 verb 的卡片，并保证同一动作只结算一次。

W0-S2 实测结果：`ctx.inject(['actionCards'], cb)` 的回调不触发，`ctx.get('actionCards')` 返回 undefined；`Tool.listTools` 也确认当前 Agent 没有 `propose_action`。也就是说，inspect 的 host 服务目录里列出 `actionCards`，并不代表插件可达（同 batch 中 `workflowEngine` 亦然）。

## 决策

提案闸门改为三段式，全部使用实测可达的能力：

1. **提案产出（agent 侧）**：注册工具 `pmdesk_propose_action`，参数 `{requirementId, action(enum 16), payload, summary}`；执行时只调 `repo.createProposal`，返回 `{proposalId, action, status:'pending', summary}`，不写任何业务实体。
2. **提案呈现（client 侧）**：`tool.call.toolview` 按工具名 keyed 注册卡片（key=`pmdesk_propose_action`），渲染差异摘要与 payload；工作台页面同时有「提案」列表。
3. **提案确认（用户动作）**：确认按钮走 `POST /pmdesk/api/proposals/:id/apply`（或页面的 `POST /requirements/:id/actions` 直连），由 `kernel.applyProposal` 执行同一套 handler；放弃走 `/discard`，零变更。

内核契约与 `ActionCardKind` 同构（action / payload / verbs / 幂等 / 状态位），将来宿主开放 actionCards 时可平移，不需要改内核。

## 后果

- 提案幂等、权限（只有作者或 admin 能确认）、失败置 `failed` 并记录错误码，全部在 `applyProposal` 一处实现，页面与工具共用。
- 代价：卡片是自绘的，没有宿主原生卡片的外观与统一交互；确认按钮必须经过 HTTP 路由。
- 已验证：工具进入模型工具清单（`totalVisibleTools: 57`，含 `pmdesk_probe_action`），`tool.call.toolview` 注册 active；页面确认链路在 4311 上跑通 32 项 e2e。
