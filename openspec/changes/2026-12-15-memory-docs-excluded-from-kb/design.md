# 设计：记忆系统生成的文档与知识库隔离

## 决策 1：以 project_memory_docs 登记行界定「记忆系统生成的文档」

记忆系统生成的三种文档（项目画像、产品基线、设计规范）在 `project_memory_docs` 中都有登记行（含被替代的历史版本）。因此「记忆生成的文档」= 相对路径出现在 `project_memory_docs` 的文件，而不是按目录名猜测。这样：

- 用户手动上传到「产品基线 / 设计规范」目录的文件仍属上传资料，保留在知识库；
- 记忆文档无论处于 active 还是 superseded 状态都被识别，历史版本文件同样排除。

## 决策 2：在 listUploadedDocs 统一排除，一处过滤覆盖全部下游

`listUploadedDocs` 是交付物文档行（docDeliverable）、知识快照（knowledgeSnapshot.uploads）、知识库重扫（rescanKnowledgeSources 上传域）、记忆材料清单（materialsFor）的共同数据源。在该函数开头读取本项目 `project_memory_docs` 的全部 rel_path 组成集合并过滤，上述四类界面与接口一次到位，且无需改动各调用方。

## 决策 3：停止登记，而不是登记后过滤

- `writeMemoryDoc`、`reviseMemoryDoc` 移除 `registerKnowledgeSource` 调用（及对应的 knowledge-register-failed 日志）。
- `saveProjectDoc` 增加 `registerKnowledge` 选项（默认 true），记忆流程写入设计规范与产品基线时传 false，避免以「上传」来源登记。
- `writeBaseline` 透传该选项。
- `rescanKnowledgeSources` 移除遍历 `project_memory_docs` 的登记循环；由于决策 2 已把记忆文档从 listUploadedDocs 排除，上传域循环也不会再把它们按「上传」登记回来。
- 保留 `SOURCE_ORIGINS` 中的 memory 值，保证 API 兼容；不再有新行以该来源产生。

## 决策 4：publish_baseline 提案确认统一归入记忆文档

产品基线提案（action=publish_baseline）在记忆确认台展示，其产物同样是记忆系统的产品基线。确认动作改为调用 `writeMemoryDoc(kind='baseline')`：文件照旧写入，同时产生 project_memory_docs 登记行。这样：

- 该基线文件因决策 2 不再出现在知识库任何清单；
- 记忆管理的产品基线卡片能看到该基线（此前提案确认的基线在记忆管理不可见）；
- 版本号、人工修订（reviseMemoryDoc）、内容去重（同内容 no-op）语义一致。

备选方案：保持 writeBaseline 直写并单独为 publish_baseline 建立登记行——需复制 supersede/版本/去重逻辑，两处维护，弃用。

## 决策 5：存量数据清理（启动迁移）

新增迁移 `2026-12-15-memory-docs-out-of-kb`，删除 `knowledge_sources` 中 origin='memory' 的行，以及 rel_path 命中本项目 `project_memory_docs` 的行（覆盖历史上以「上传」来源登记的设计规范记忆文档），并清理失去来源的分块与全文索引行。删除条件按 project_id 关联子查询限定，避免跨项目同名相对路径误删。

已发布的 Wiki 页面保留：页面正文与主题是用户发布的内容；其引用的记忆源文档登记被清理后，引用展示为失效，与既有「引用失效」行为一致。

## 决策 6：知识快照的基线感知改读记忆登记

`latestBaseline` 原本从 `listUploadedDocs` 挑最新产品基线文件。记忆基线被排除后，改为读取 project_memory_docs 中项目级、active 的产品基线登记行（按版本取最新）。知识会话仍能感知当前基线并避免重复提案，而基线文件本身不再以源文档或交付物身份出现。

## 决策 7：结构化编译移除记忆来源分支

`structuredCompile` 中按 `source.origin === 'memory'` 推断页面类型的分支在清理后无行可达，删除。

## 决策 8：记忆材料清单不再包含记忆文档自身

materialsFor 基于 listUploadedDocs，决策 2 生效后，设计规范类记忆文档不再被算作它自己的「材料」；上传的设计文档/截图等真实材料不受影响。

## 决策 9：记忆登记表上线前的历史文件启动归集（补录迁移）

记忆文档的文件名由记忆系统固定生成（项目画像.md、产品基线-*.md、设计规范.md），而设计规范目录同时还存放用户上传的设计材料。因此只把「位于记忆目录、未登记进 project_memory_docs、且符合记忆规范命名」的文件判定为记忆登记表上线前的历史产物，避免误吞用户上传。新增迁移 `2026-12-15-memory-docs-backfill-legacy`：

- 启动时遍历各项目工作区的记忆目录（项目级与应用级，跳过 .history 等点目录与子目录），把符合规范命名且未登记的 .md 文件补录为记忆文档行；应用级文件按「应用管理/<code>」匹配 applications.code 得到 application_id；
- 同一（项目、类型、产品）分组按文件修改时间排序，最新版本为 active、其余 superseded；写入与 writeMemoryDoc 相同口径的 sha256 内容哈希，保证人工修订的乐观锁可用；
- 补录后由本文件末尾的知识边界清理（见下）删除其知识库登记与孤儿分块/全文索引；
- 设计规范目录下用户上传的设计文档、截图等材料文件不匹配规范命名，保持知识库登记不变；
- 迁移按 schema_migrations 幂等，宿主重启后一次性生效。

按命名判定只用于这一次存量补录；后续写入全部走 writeMemoryDoc 产生登记行，运行时过滤仍以 project_memory_docs 为准（决策 1、2 不变）。

## 决策 10：知识边界清理移到知识表创建之后

knowledge_sources / knowledge_chunks 等表在本文件的迁移区块之后才创建，原迁移把 DELETE 写在迁移区块内会因表不存在而静默失败（异常被 try/catch 吞掉）。改为在 db.mjs 末尾、所有表创建完成后执行幂等清理：每次启动删除 origin='memory' 的登记行，以及 rel_path 命中本项目 project_memory_docs 的登记行，并清理失去来源的分块与全文索引。schema_migrations 仍保留迁移标记用于追溯。

## 风险与缓解

- **跨项目误删**：迁移删除条件用 project_id 关联子查询限定（见决策 5）。
- **知识会话基线感知丢失**：由决策 6 缓解。
- **历史记忆文件残留**：记忆登记表上线前的文件由决策 9 的补录迁移归集并清理；新写入全部产生登记行，不再出现无登记行的记忆文件。
- **版本语义变化**：publish_baseline 确认改走 writeMemoryDoc 后，产品基线记忆版本随之递增；同内容确认返回 unchanged 且不重复落盘。
