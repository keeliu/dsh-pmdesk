# 0014 创建项目时选择工作区

- 状态：待确认（2026-11-29）
- 关联：0006 项目与工作区绑定

## 1. 现象

建项目时无法选择工作区：`createProject` 固定把工作区写到 `<dataDir>/projects/<projectId>`，用户不能指定已有目录，也不显示最终落盘位置。

## 2. 根本原因

- `packages/kernel/src/server/services/projects.mjs` 的 `createProject` 没有 `workspacePath` 入参；
- 客户端 `ProjectWizard`（`client.js` 的「新建项目」四步）没有目录选择控件；
- 内核虽已把 `workspace_path` 写入 `projects` 表，但永远是默认路径。

## 3. 修复方案

- 内核：`createProject({ workspacePath })`：
  - 绝对路径校验（`path.isAbsolute`，否则 400 `WORKSPACE_PATH_INVALID`）；
  - 目录不存在则 `mkdir -p`，并补 `requirements/ 项目画像/ 产品基线/ 设计规范/` 四个子目录；
  - 落库 `workspace_path`，返回 `workspacePath`。
- 客户端：向导第 3 步（系统范围）增加「工作区」字段：
  - 「选择目录」调客户端 `uiWorkspace.pickDirectory()`；
  - 显示所选绝对路径；留空则用默认目录并在提交前提示「将使用默认工作区 <dataDir>/projects/<id>」。
- 兼容：已存在项目不改动其 `workspace_path`；产物仍写入该工作区。

## 4. 验收

- A1 选目录后创建成功，`GET /projects` 返回的 `workspacePath` 等于所选路径；
- A2 目录下生成四个子目录，产物写入其中；
- A3 传相对路径返回 400 `WORKSPACE_PATH_INVALID`；
- A4 不选目录时行为与当前一致。
