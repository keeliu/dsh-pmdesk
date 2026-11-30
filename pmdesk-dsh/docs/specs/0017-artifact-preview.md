# 0017 产物 HTML / Markdown 预览

- 状态：待确认（2026-11-29）
- 关联：0011 输出物、0008 会话绑定

## 1. 现象

`OutputsCard` / `KnowledgePanel` 里点「侧栏预览」没有任何反应；Markdown 与 HTML 都打不开。

## 2. 根本原因（三处叠加）

1. **绑定信息缺失**：`packages/kernel/src/server/services/outputs.mjs` 的 `writeOutput` 把 `session_id` 固定写 `NULL`，`listOutputs` 也不返回 `sessionId`。客户端拿不到会话，无法构造 `dsh-resource://file/session/<sessionId>/<relPath>` 地址 → `openInSidebar` 直接返回 false，界面只显示一句失败提示。
2. **绑定后不回填**：`bindSession` 只写 `requirement_sessions`，不更新已有 `output_files.session_id`，所以先同步产物、后建会话的顺序下地址永远为空。
3. **地址与目录**：文档预览的 `canOpen` 只接受 **Session 作用域**地址，且文件必须真实存在于会话工作区；产物目录已切到契约目录（`04-analysis/`、`07-deliverables/`、`06-prototypes/pages/`、`05-visuals/rendered/`），旧 `outputs/<kind>/` 行仍留在库里。

## 3. 修复方案

- 内核 `writeOutput`：写入时用 `requirement_sessions.session_id` 填 `session_id`；
- `listOutputs` / `listProjectOutputs` 返回 `sessionId`；
- `bindSession` 成功后 `UPDATE output_files SET session_id = ? WHERE requirement_id = ?`，让历史产物也能预览；
- 客户端 `OutputsCard` / `KnowledgePanel`：
  - 有 `sessionId` → 调 `sidebarRight.openResource(sessionFileAddress(sessionId, relPath))`；
  - 无 `sessionId` → 提示「先为该需求建立会话」并提供「去建立会话」入口；
- 客户端新增**应用内预览兜底**（不依赖侧栏服务）：Markdown 走 `markdownToHtml` 渲染，HTML 走 `dangerouslySetInnerHTML`（内容由内核 `assertSpecSafety` / 原型渲染器保证无脚本、无外链），保证侧栏不可用时也能看；
- 兼容旧路径：`relPath` 原样使用，不迁移旧行。

## 4. 验收

- A1 已绑定会话的需求，Markdown 产物点「侧栏预览」在 DSH 右侧栏打开；
- A2 HTML 说明书/原型同样可打开；
- A3 未绑定会话时给出明确提示且能一键去建会话；
- A4 侧栏服务不可用时，应用内预览仍能显示内容；
- A5 e2e 覆盖：产物写库带 `session_id`、绑定后回填。
