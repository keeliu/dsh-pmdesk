# 实施任务

## page-annotation

- [x] `client.js`：设计阶段流程图卡「预览」按钮携带 `annotated: true`，并新增「原版」次级按钮
- [x] `client.js`：设计阶段界面原型卡「预览」按钮携带 `annotated: true`，并新增「原版」次级按钮
- [x] 回归：需求详情产物区、交付物视图、最新说明书、迭代说明书预览行为不变

## workbench-home

- [x] `client.js`：OverviewPanel 四个内容区（当前迭代/风险与待办/近期动态/项目摘要）以白底卡片承载标题与正文
- [x] `client.js`：卡片内风险行与摘要行内层底色由 C.bg 调整为 C.layer2
- [x] 回归：KPI 卡、迭代进度、时间线、近7天徽章展示不变；`/overview` 接口与分区布局不变

## 全量验证

- [x] `client.js` 通过 `node --check` 语法检查
- [x] kernel 全量测试 402/402 绿、agent 全量测试 34/34 绿（本次无内核与 agent 改动，保持基线）
- [ ] 不重启 DSH 进程；宿主重载后由用户手工验证设计阶段预览与首页白底
