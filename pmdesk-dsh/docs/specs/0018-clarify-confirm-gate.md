# 0018 澄清确认与入池门禁（已确认，已实现）

## 症状

右侧「澄清缺口」已显示「澄清清单已齐全，可以确认入池」，但点击「确认入池（分配编号）」时顶部报错：

> 会话里还有待确认的澄清内容，请先在会话中确认，再确认入池分配编号

而会话里早已回复过「确认」，右栏字段也已填充。

## 根因

`packages/kernel/src/server/services/proposals.mjs` 的 `confirm_requirement` 只判断「是否存在 pending 的 `update_clarification` 提案」：

```js
const openClarify = listPendingProposals(req.id).filter(item => item.action === 'update_clarification')
if (openClarify.length) throw new ProposalError('会话里还有待确认的澄清内容…')
```

它没有比较「提案内容」与「库里已写入内容」。于是出现两种情况都会永久卡住：

1. 同一份澄清被模型重复提交（内容与已写入的完全一致），旧提案仍是 `pending`；
2. 模型一次提交里既包含已写入的旧值，也包含新值，用户确认后新值写入，但**旧提案不会被作废**，仍然 pending。

右侧缺口由 `gapsOf(req)` 计算，读的是库里的真实值，所以显示「已齐全」——两边口径不一致，就出现「说可以入池，点了却报错」。

## 规范

- 门禁按**内容差异**判断，而不是按「存在 pending 行」判断。
- 若所有 pending 澄清提案与已写入内容一致（无差异）→ 不拦截，并把它们置为 `superseded`，写事件 `proposal-superseded`。
- 若存在真实差异 → 拦截，错误信息必须列出**哪些字段**未确认，`details.pending` 带 `[{id, fields}]`，`details.fields` 去重后的字段名。
- `GET /requirements/:id` 的 `pendingClarify` 增加 `fields`（与已写入内容有差异的字段），右侧据此区分「需先确认」与「可直接入池」。
- 前端文案：
  - `pendingClarify.fields` 为空 → 「会话里待确认的那份澄清与已写入内容一致，不会再拦截入池」；
  - 非空 → 「…在左侧会话里回复「确认」即可写入」；
  - 缺口齐全时若仍有差异 → 提示「澄清清单已齐全，但会话里还有未确认的修改；先回复「确认」，再入池」。

## 改动

- `proposals.mjs`：新增 `clarifyFieldsWithChanges(values, req)`（比较五个澄清字段、提出方七个子字段、涉及应用名单）；`confirm_requirement` 改为差异判断 + 自动作废重复提案。
- `api.mjs`：`pendingClarify` 增加 `fields`。
- `client.js`：`ClarifyForm` 与缺口提示按 `fields` 分支显示。
- `test/proposals.test.mjs`：原有拦截用例改断言新文案；新增「重复的澄清不再拦截确认」用例（确认成功、提案 `superseded`、需求进入「待需求分析」）。

## 验收

- A1 pending 与已写入一致 → 可以直接入池，编号正常分配。
- A2 pending 有真实差异 → 仍拦截，错误里列出字段名。
- A3 单测全绿（178 条），客户端刷新后文案与行为一致。
