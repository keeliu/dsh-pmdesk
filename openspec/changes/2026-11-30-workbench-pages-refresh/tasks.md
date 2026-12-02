# 任务清单

## A 需求池列表

- [x] A1 `requirementRows` 补 `productManager`、`involvedApps`、`openSuggestions`、`updatedAt`，新增 `app` 筛选
- [x] A2 `/projects/:id/requirements` 透传 `app` 与 `ownerId`
- [x] A3 前端 `PoolPage` 改为表格：列、状态标签、应用标签折叠、优先级、最近里程碑逾期、未闭环建议
- [x] A4 筛选栏：回车检索、全部状态、全部应用、全部负责人、共 N 条；分页 20 条
- [x] A5 行内「查看详情 / 需求管理」与空态、错误态

## B 输出物中心

- [x] B1 `listDeliverables` 支持 `category/pm/from/to/page` 与固定 `counts/options`
- [x] B2 产物行补 `productManager` 与所属应用/全局标注
- [x] B3 扫描全局与应用文档目录，投影为功能清单、操作手册、设计规范条目
- [x] B4 前端 `DeliverablesPanel` 改为页签 + 表格 + 四类筛选 + 分页
- [x] B5 预览/下载：生成产物走既有交付物通道，上传文档走 docs/file

## C 项目信息、应用同步与文档上传

- [x] C1 `projectProfile` 空值归一（列表默认空数组、备注默认空串）
- [x] C2 `updateProjectProfile` 保存后调用 `syncApplicationsFromScope`，返回同步结果
- [x] C3 前端 `ProjectInfoPanel` 四组字段 + 标签增删组件 + 保存提示
- [x] C4 文档上传接口：`POST /projects/:id/docs/upload`（大小、扩展名、文件名净化、审计）
- [x] C5 `listProjectDocs` 增加功能清单、操作手册两个目录，不影响分析引用解析
- [x] C6 前端 `DocsPanel` 增加上传入口与四类文档展示

## D 版本与更新

- [x] D1 `GET /pmdesk/api/version`：bundle 版本、入口 mtime、安装链接状态、startedAt、pendingRestart
- [x] D2 设置新增「版本与更新」页签与版本卡片、待重启提示、重新检查
- [x] D3 版本读取失败与未安装时降级展示

## E PM 工作台首页

- [x] E1 `overview` 补 `totals`、`activeIteration`、`risks`、`recentEvents`、`summary`
- [x] E2 前端 `OverviewPanel` 重写：页头与两个入口、九宫格、当前迭代、风险与待办、近期动态、项目摘要

## F 验证与收尾

- [x] F1 内核单测：需求池列、概览、输出物分类、文档上传、画像同步、版本接口
- [x] F2 `npm test` 全绿（断言数不低于 207）
- [x] F3 `scripts/e2e.mjs` 补主流程，全绿（断言数不低于 116）
- [x] F4 `scripts/host-verify.mjs` 补接口断言，全绿（断言数不低于 33）
- [ ] F5 手工核对五个页面（需求池、输出物、项目信息、版本、首页）
- [ ] F6 先归档 2026-11-29 与 2026-11-30-agent-workbench-convergence，再合并本变更
