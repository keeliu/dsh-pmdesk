# 0015 迭代详情独立页面

- 状态：待确认（2026-11-29）
- 关联：0010 迭代详情与说明书

## 1. 现象

迭代列表里点「详情」后，信息以内嵌面板/弹窗展示，没有独立页面，也不能直接分享或刷新到该迭代。

## 2. 根本原因

- 客户端只有一个全局 `view` 状态（`null` / `{mode:'manage'|'dossier'}`），`IterationsPanel` 内部用局部 state 渲染详情，未进入路由状态；
- 因此没有独立页面、没有返回路径，也无法深链。

## 3. 修复方案

- `Workbench` 的 `view` 增加 `{mode:'iteration', id}`，切换到该模式时整页渲染 `IterationDetailPage`。
- 新增 `IterationDetailPage({ iterationId, onBack })`，独立整页、单一滚动区，包含：
  1. 头部：迭代名、状态、起止、容量、人日利用率、返回；
  2. 基本信息与四角色（`purpose` / `scope` / `roles`）；
  3. 关联需求表（编号、标题、状态、人日、优先级）；
  4. 迭代说明书：版本列表、生成、发布、标失效、导出（HTML/MD/Word/PDF）、预览；
  5. 迭代分析（确定性统计 + 风险项）。
- `IterationsPanel` 的「详情」改为 `onOpenIteration(id)` 进入该页面，不再内嵌。
- 数据来源：`GET /iterations/:id/detail-v2`、`/analysis`、`/specs`、`POST /specs`、`…/publish`、`…/export`。

## 4. 验收

- A1 点「详情」进入独立页面（顶层视图切换，不再弹窗）；
- A2 页面内可返回迭代列表；
- A3 能生成说明书、导出 md/docx 并下载；
- A4 无可发布说明书时发布按钮禁用并展示 `details.missing`。
