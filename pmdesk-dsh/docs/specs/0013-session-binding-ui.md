# 0013 需求会话绑定的可见入口

- 状态：待确认（2026-11-29）
- 关联：0008 需求会话绑定、ADR-0003

## 1. 现象

`GET /requirements/:id/session` 已能返回绑定结果；`POST /requirements/:id/session` 支持 `new` / `existing` 两种绑定方式，`existing` 会做占用与换绑校验。但工作台界面里只有一条「会话」标题，用户看不到：当前绑的是哪个会话、是新建还是复用、能否换绑、能否回到 DSH 对话里继续聊。

## 2. 复现步骤

1. 打开任一需求的需求管理页。
2. 看左下会话栏顶部：只有「会话 · 绑定本需求」与 token 数。
3. 没有任何按钮能查看 sessionId、绑定已有会话或在对话中打开。

## 3. 根本原因

- 客户端 `SessionPane` 直接 `POST /session/open`（内核兜底路由，永远用 `pmdesk-<requirementId>`），**从未调用** `GET /requirements/:id/session`；
- 因此 `mode`、`reused`、换绑入口都不存在，界面无法表达绑定状态。

## 4. 修复方案

会话栏头部改为「绑定条」：

| 元素 | 内容 | 来源 |
|---|---|---|
| 状态点 | 已绑定 / 未绑定 | `GET /requirements/:id/session` |
| 会话名 | `sessionId` 后 8 位 + `mode`（new/existing） | 同上 |
| 「在对话中打开」 | `host.sessions.open(sessionId)` | 客户端 `sessions` 服务 |
| 「绑定已有会话」 | 列出宿主会话（`sessions.list` 快照）选择后 `POST …/session {mode:'existing', sessionId}` | 客户端 `sessions` + v2 路由 |
| 「新建会话」 | `POST …/session {mode:'new'}` 后刷新并打开 | v2 路由 |

约束：一需求一会话；已有绑定时「新建会话」禁用并提示需先解绑（内核 `SESSION_BINDING_LOCKED` 兜底）。

## 5. 验收

- A1 打开需求页能看到 sessionId 与绑定方式；
- A2 绑定已有会话成功后，同一会话可复用（`reused:true`），会话栏消息随之加载；
- A3 换绑被内核拒绝时，界面原样展示错误码与文案；
- A4 点「在对话中打开」切到该会话的对话视图。
