# 设计

## 决策 1：交付物文档条目补齐 name 与 productNames

`docDeliverable`（deliverables.mjs）在构建上传文档条目时：

- `doc` 子对象新增 `name`（文件名，与条目 `title` 同源），供关联弹窗标题使用；
- `doc` 子对象新增 `productNames`，按 `doc_products` 表以 `rel_path` 关联查询并按时序返回产品名数组。

`listDeliverables` 已持有 `projectId`，将 `docDeliverable(projectId, row)` 显式传参；每个文档条目一次索引查询，量级可忽略。前端交付物行既有「关联产品：…」渲染逻辑复用该字段，无需改动渲染。

## 决策 2：产品级材料纳入关联文档

`materialsFor(projectId, kind, applicationId)` 在指定产品时，材料过滤条件由「目录归属该产品」扩展为「目录归属该产品 或 `doc_products` 存在该产品关联」：

- 先一次查询该产品在 `doc_products` 中的全部 `rel_path` 构建集合；
- 再对 `listUploadedDocs` 结果做 OR 过滤，文档条目天然去重（每份文档只来自其目录），不会重复计数。

项目级（`applicationId` 为空）口径不变。`memoryRefreshPrompt` 与记忆卡片的材料计数复用 `materialsFor`，自动同步修正。

## 决策 3：弹窗标题兜底

客户端 `DocProductsModal` 标题由 `doc.name` 改为 `doc.name || doc.title || doc.relPath`，即使旧数据缺文件名也不会再出现「undefined」。

## 风险与权衡

- 材料清单跨目录纳入关联文档后，产品级「查看材料」会展示目录归属其它产品/项目级的文档——这正是关联语义的预期结果，弹窗提示文案已与此一致。
- 关联关系被事后清空（PUT 空数组）后，材料计数随之回落，无需额外清理逻辑。
