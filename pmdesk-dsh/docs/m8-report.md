# M8 报告：会话内确认 + 详情多列

日期：2026-11-15

## 1. 本轮目标（用户四条）

1. 不再要求用户到 Pmdesk 视图里点确认：在会话中直接回复确认即可写入，右侧字段作为预览。
2. 整份澄清确认后才生成编号、进入需求池、进入需求分析。
3. 需求澄清环节不显示「阶段动作」。
4. 需求详情改为多列布局，展示澄清/分析/流程图/原型，操作日志放右下。

## 2. 改动

### Agent（`bundles/pmdesk-agent/index.js`）

- 新增工具 `pmdesk_confirm_action {proposalId, note}`：只接受 pending 提案，走 `kernel.proposals.applyProposal`，权限与门禁由内核再次校验。
- 提示段更新：第 8 条改为「确认入口就是本会话」；新增 14（用户明确确认才可调用）、15（待确认内容实时显示在右栏，确认入池后才分配编号）。
- `pmdesk_propose_action` 的返回提示改为「等待用户在本会话回复确认」。

### 内核（`packages/kernel/src/server/services/proposals.mjs`）

- `confirm_requirement` 增加门禁：若该需求还有 pending 的 `update_clarification`，拒绝并提示「会话里还有待确认的澄清内容，请先在会话中确认，再确认入池分配编号」（`details.pending` 带提案 id）。
- 新增测试 `confirmation waits for the pending clarification to be confirmed first`：先失败且需求仍是「需求调研中」，确认澄清后重试成功拿到编号。

### 客户端（`bundles/pmdesk-workbench/client.js`）

- `ClarifyForm` 接受 `pending`：把 pending 提案的 `values` 预填进表单，并在顶部显示「会话里还有一份待确认的澄清（字段…）：在左侧会话里回复「确认」即可写入；确认前这些值只是预览」。
- `RequirementWorkspace` 计算 `pendingClarify` 并传入；详情每 8 秒轮询一次（拖动分隔条时暂停），这样会话里确认后右栏会自动刷新。
- 澄清环节隐藏「阶段动作」区块（`stageKey === 'clarify'` 返回 null）。
- `DossierPage` 改为两列网格：基本信息 | 需求澄清；需求分析跨两列；流程图 | 界面原型；产物文件 | 操作日志（日志限高 260 滚动）。标题行跨两列。

## 3. 验证

| 项目 | 结果 |
|---|---|
| `node --check`（agent / client） | 通过 |
| `packages/kernel` 单测 | **150 pass / 0 fail** |
| e2e（干净数据目录，4311） | **95 passed / 0 failed** |
| 宿主 `/pmdesk/api/health` | 200（端口 55271） |
| workbench bundle 重装 | `application: applied`，`main[pmdesk]` 仍 active |

## 4. 需要人工确认 / 重启

- 客户端与 agent 侧已生效（刷新页面即可）。
- 内核门禁（pending 澄清阻止入池）改动在 `packages/kernel`，HTTP 侧由 `@local/pmdesk-kernel` 承载，**需要重启 DSH** 才能确认生效。
- 像素级效果仍需用户在 GUI 里确认：待确认提示、字段预填、澄清环节无阶段动作、详情两列布局。

## 5. 遗留

- 右侧「提案」区块仍保留手动确认按钮（作为兜底入口，不再是主路径）。
- 会话内确认目前依赖模型正确调用 `pmdesk_confirm_action`；若模型未调用，用户仍可在提案区块手动确认。
