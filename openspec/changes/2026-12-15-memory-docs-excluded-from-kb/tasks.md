# 任务清单

## 规格覆盖

| 任务 | 能力 | 规格 |
| --- | --- | --- |
| 1 | knowledge-base | MODIFIED 知识库入口与分类 / 源文档登记与索引 / 上传文档关联产品 |
| 2 | project-memory | ADDED 记忆文档仅限记忆管理查看 |
| 10 | knowledge-base / project-memory | MODIFIED 源文档登记与索引（历史记忆文件归集与清理）/ ADDED 记忆文档仅限记忆管理查看（历史记忆文档归入记忆管理） |

## 实施

- [x] 1. `project-docs.mjs`：`listUploadedDocs` 读取本项目 `project_memory_docs` 全部 rel_path 并过滤；`saveProjectDoc` 增加 `registerKnowledge` 选项（默认 true）。
- [x] 2. `knowledge.mjs`：`writeBaseline` 透传 `registerKnowledge`；`latestBaseline` 改读 project_memory_docs 中项目级 active 产品基线（按版本取最新）。
- [x] 3. `memory.mjs`：`writeMemoryDoc` 设计规范分支与基线分支传 `registerKnowledge: false`；移除 writeMemoryDoc / reviseMemoryDoc 的 `registerKnowledgeSource` 调用及失败日志与导入。
- [x] 4. `actions.mjs`：`publish_baseline` 动作改为调用 `writeMemoryDoc(kind='baseline')`，返回映射保持 relPath/name/applicationId/bytes/backup。
- [x] 5. `knowledge-base.mjs`：`rescanKnowledgeSources` 移除记忆文档登记循环；`structuredCompile` 移除 memory 来源分支；新增 `purgeMemoryKnowledgeSources(projectId)`（按项目删除记忆来源登记与孤儿分块）。
- [x] 6. `db.mjs`：新增迁移 `2026-12-15-memory-docs-out-of-kb`，启动时按项目清理存量记忆登记与孤儿分块/全文索引。
- [x] 7. 测试：更新 `knowledge-base.test.mjs` 的记忆文档登记用例为「不登记」断言；更新/保持 `knowledge-board.test.mjs` 的 publish_baseline 用例；新增记忆文档排除用例（源文档、交付物、快照、材料清单、清理函数）。
- [x] 8. 回归：kernel 全量测试（基线 404 条全绿 + 新增）、agent 测试（34 条全绿）、client.js `node --check`。
- [ ] 9. 宿主重启后人工验收：知识库源文档/产物不再出现记忆文档；记忆卡片可查看详情；「查看材料」计数不含记忆文档自身。
- [x] 10. `db.mjs`：新增迁移 `2026-12-15-memory-docs-backfill-legacy`，启动时把记忆目录（项目画像/产品基线/设计规范，项目级与应用级）中符合记忆规范命名（项目画像.md、产品基线-*.md、设计规范.md）且未登记的 .md 文件补录进 project_memory_docs（按组排序，最新 active、其余 superseded，写入 sha256 内容哈希）；知识边界清理移至知识表创建之后执行（每次启动幂等）。
- [x] 11. 测试：新增存量补录用例（补录行 kind/application_id/status/version、知识库登记与分块删除、listUploadedDocs 排除、快照基线、记忆卡片可见）；另以临时库双进程验证启动加载时补录与边界清理的先后执行。
- [x] 12. 回归：kernel 全量测试（407 全绿）与 agent 测试（34 全绿）。
