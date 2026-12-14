# 任务清单：项目记忆确认中心与页面交互优化

## 1. 内核：审计分页

- [x] 1.1 `api.mjs` GET /projects/:id/audits 增加 offset 参数与 total 统计（COUNT 同条件），响应 `{ audits, total, limit, offset }`
- [x] 1.2 单测：分页返回、筛选组合、越界收敛（test/audits.test.mjs 或并入既有测试）

## 2. 内核：记忆提案查询与批量决策

- [x] 2.1 `db.mjs` KERNEL_COLUMNS 增加 `proposals.project_id`；迁移回填（需求型取 requirement.project_id，项目型取 payload_json 的 projectId）；建 `(project_id, status)` 索引
- [x] 2.2 `repo.mjs` createProposal 推导并写入 project_id
- [x] 2.3 新增 `services/memory-proposals.mjs`：listMemoryProposals（projectId/applicationId/kind/status/limit/offset，返回 total/pending/items）与 decideMemoryProposals（逐条 apply/discard，复用 applyProposal/discardProposal，返回逐条结果）
- [x] 2.4 `api.mjs` 新增 `GET /projects/:id/memory/proposals` 与 `POST /projects/:id/memory/proposals/decide`，权限同项目详情读取
- [x] 2.5 单测：列表过滤与计数、批量采纳写 MD、批量拒绝标记、跨项目/非 pending 拒绝、逐条失败不互相影响

## 3. 内核：文档-产品关联

- [x] 3.1 `db.mjs` KERNEL_TABLES 增加 doc_products 表（含 UNIQUE(project_id, rel_path, application_id)）
- [x] 3.2 `services/project-docs.mjs`：saveProjectDoc 与 registerDocLink 支持 productIds 落关联；新增 listDocProducts / replaceDocProducts
- [x] 3.3 `api.mjs`：POST /docs/upload、POST /doc-links 接受 productIds；新增 `GET/PUT /projects/:id/doc-products`
- [x] 3.4 知识库列表条目与 knowledgeSnapshot uploads 增加 productIds/productNames
- [x] 3.5 memoryRefreshPrompt 补充「优先读取与本范围产品关联的文档」提示
- [x] 3.6 单测：上传/链接关联落库、替换与清空、快照携带关联、非法产品 id 忽略

## 4. 内核：创建时目录

- [x] 4.1 `services/projects.mjs` WORKSPACE_DIRS 扩展为 8 项（含功能清单、操作手册、需求规格说明书）
- [x] 4.2 `services/applications.mjs` createApplication 在产品目录下建齐 5 目录
- [x] 4.3 单测：创建项目/产品后目录存在

## 5. Agent

- [x] 5.1 `bundles/pmdesk-agent/index.js` pmdesk_propose_action：generate_memory_doc 在 payload 带 projectId 时纳入 projectOnly 放行；sessionId 取项目会话
- [x] 5.2 agent 测试：项目会话 generate_memory_doc 放行、技能闸门仍拦截
- [x] 5.3 记忆提示词（内核 memoryRefreshPrompt 产物）确认包含依据清单与关联读取说明

## 6. 工作台前端

- [x] 6.1 AuditsPanel 接入 Pager：limit/offset 查询、条数选择存 localStorage('pmdesk.auditsPageSize')、筛选重置页码
- [x] 6.2 MemoryCard 组件：名称/简介/版本时间/状态 Chip + 查看详情 + 待确认记忆（计数徽标）+ 产品卡上传/登记按钮组
- [x] 6.3 ProjectMemoryPanel：项目记忆三列；产品详情两列并移除右侧平铺编辑，产品卡增加「编辑」按钮与 EditProductModal（PATCH /applications/:id）
- [x] 6.4 ConfirmMemoryModal：待确认/已处理两个分区，正文展开与依据清单，单条采纳/拒绝 + 全部采纳/全部拒绝，操作后刷新徽标与记忆卡
- [x] 6.5 上传/登记弹框增加关联产品多选（产品范围默认当前产品）；知识库上传条目「关联产品」操作
- [x] 6.6 node --check 通过；手动联调并入 7.4

## 7. 验证

- [x] 7.1 内核全量测试 `node --test test/*.test.mjs` 全绿
- [x] 7.2 agent 测试 8+ 全绿
- [x] 7.3 e2e 全量（含 1 条已知失败）与新增覆盖核对
- [ ] 7.4 宿主重启后实机核对：三列/两列卡片、待确认弹框、批量采纳落盘、上传关联、审计分页
