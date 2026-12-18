# 实施任务

## knowledge-base

- [x] `deliverables.mjs`：`docDeliverable` 接收 `projectId`，`doc` 子对象新增 `name` 与 `productNames`（查询 `doc_products`）
- [x] `client.js`：`DocProductsModal` 标题兜底 `doc.name || doc.title || doc.relPath`
- [x] 回归：交付物清单其余字段、知识库快照（knowledgeSnapshot）的 productIds/productNames 不变

## project-memory

- [x] `memory.mjs`：`materialsFor` 指定产品时纳入 `doc_products` 关联文档；项目级口径不变
- [x] 回归：`memoryRefreshPrompt` 材料清单与记忆卡片材料计数随关联同步

## 全量验证

- [x] kernel 测试：交付物条目含 name/productNames；产品级材料包含跨目录关联文档，关联清空后回落；断言数不低于基线 402
- [x] agent 全量测试 34/34 绿（本次无 agent 改动）
- [x] `client.js` 通过 `node --check` 语法检查
- [ ] 不重启 DSH 进程；宿主重载后由用户手工验证弹窗标题、列表关联展示与产品材料计数
