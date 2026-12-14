# 设计：项目记忆确认中心与页面交互优化

## 1. 审计明细分页

现状：`GET /projects/:id/audits`（api.mjs:1326）只支持 `?action=&limit=`（默认 50，上限 200），无 offset，无总数；工作台 AuditsPanel（client.js:5240）一次取 100 条渲染「最近 N 条」。

改造：

- 接口增加 `offset` 参数（默认 0，上限 10000）；响应从 `{ audits }` 扩展为 `{ audits, total, limit, offset }`，total 用 `COUNT(*)` 同条件统计（不带 LIMIT）。
- 工作台审计面板接入既有 Pager 组件（client.js:4100），页码/每页条数（10/20/50/100）与服务端 limit/offset 联动，条数选择存 `localStorage('pmdesk.auditsPageSize')`，与知识库分页交互一致（client.js:4644 模式）。
- `action` 筛选与分页组合保留：筛选条件变化时重置到第 1 页。

## 2. 记忆卡片布局（项目三列 / 产品两列）

项目记忆区：一行三列，卡片依次为项目画像、产品基线、设计规范。
产品详情区：移除记忆选项卡，改为一行两列直接展示产品基线与设计规范卡片（沿用项目级兜底标识）。

卡片结构（MemoryCard，项目与产品共用同一组件）：

- 标题行：记忆名称 + 状态 Chip（当前/待更新/未生成，沿用现有 tone）。
- 简介：契约描述（MEMORY_CONTRACTS 文案）。
- 元信息：版本（Vn）、更新时间；产品无专属文档时显示「沿用项目级兜底」。
- 操作行：查看详情 | 待确认记忆（未决数徽标，0 时置灰）；产品卡额外保留上传/登记按钮组（产品基线卡：上传功能清单/操作手册/需求规格说明书；设计规范卡：上传设计文档/截图、登记链接）。

查看详情沿用 `/previews/memory?projectId=&applicationId=&kind=` 独立页预览（宿主 HTTP 绝对地址打开，导出保持下载）。

## 3. 待确认记忆（提案查看与批量决策）

### 3.1 数据来源

记忆内容由会话生成后以提案形式入库（proposals 表，action=`generate_memory_doc`，payload 含 projectId/kind/applicationId/name/content/basis，source='agent'）。现状两个缺口：

- `proposals` 表没有 project_id 列，按项目查询只能扫 payload_json；
- agent 工具 `pmdesk_propose_action` 的 projectOnly 白名单不含 `generate_memory_doc`（bundles/pmdesk-agent/index.js:387），项目会话（无 requirementId）提交记忆提案会被「该动作需要 requirementId」拦截——这是「会话已处理但插件未展示」的根因之一。

改造：

- 数据库：`proposals` 增加 `project_id TEXT` 列（KERNEL_COLUMNS 迁移模式），回填：需求型提案取 requirement 的 project_id，项目型提案取 `json_extract(payload_json, '$.projectId')`；建索引 `(project_id, status)`。
- repo.createProposal：入参增加 projectId 推导——有 requirementId 时取需求项目，否则取 payload.projectId；INSERT 写入该列。
- Agent：`generate_memory_doc` 加入 projectOnly 判定（payload 带 projectId 即可无需求提交），sessionId 使用项目会话；技能门槛（prd-profile/prd-analysis/pmdesk-baseline/prd-design-spec）保持不变。

### 3.2 内核接口

`GET /projects/:id/memory/proposals?applicationId=&kind=&status=&limit=&offset=`

- 过滤：project_id 等于当前项目，action ∈ {generate_memory_doc}（另含 publish_baseline 以兼容历史提案，kind 取 payload.kind），applicationId/kind 可选过滤，status 默认只返回 pending，`status=all` 返回全部状态。
- 返回 `{ total, pending, items }`，item 复用 proposalView 并透出 payload（content/basis/kind/applicationId/name/summary/createdAt/source）。pending 为当前范围未决总数，供卡片徽标。
- 权限：沿用项目详情读取规则（项目成员或 admin），记忆卡片读取不升权。

`POST /projects/:id/memory/proposals/decide`，body `{ ids: [PROP-...], decision: 'apply'|'discard' }`

- 逐条调用既有 applyProposal / discardProposal（复用其 creator 校验、skill 门禁与审计），单条失败不回滚已成功的（返回 per-id 结果：`{ results: [{id, ok, status, error?}], applied, discarded }`）。
- apply 的落盘行为沿用 2026-12-02 变更：generate_memory_doc 应用时按 payload.kind/applicationId 写工作区对应 MD（项目画像.md / 产品基线.md / 设计规范.md 及产品子目录），写库后项目记忆列表刷新为新版本。
- discard 只把状态置 discarded（「已拒绝」），不写文件。
- 空 ids、id 不属于本项目、状态非 pending 时逐条报错。

### 3.3 待确认弹框（ConfirmMemoryModal）

- 入口：卡片「待确认记忆」按钮，携带 scope（项目/产品）与 kind。
- 列表：待确认 tab 展示 pending 提案（标题=summary、时间、来源=会话/页面），展开可见正文 content 与 basis 依据清单；单条操作「采纳」「拒绝」。
- 批量：顶部「全部采纳」「全部拒绝」按钮（作用于当前列表全部 pending）。
- 已处理 tab：展示本范围 applied/discarded 提案（只读），采纳的显示版本与时间。
- 操作后调用 decide 接口，成功后刷新列表与卡片徽标；弹框内不直接改文件（落盘由内核 apply 完成）。

## 4. 文档-产品关联

### 4.1 数据库

新表（KERNEL_TABLES 迁移模式）：

```sql
CREATE TABLE IF NOT EXISTS doc_products (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  application_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, rel_path, application_id)
);
```

rel_path 复用知识库/上传接口中的相对路径（如 `功能清单/xx.md`、`应用管理/APP-0001/操作手册/yy.pdf`、`设计规范/assets/links.md`），一条文档可关联多个产品（多行）。

### 4.2 接口

- `POST /projects/:id/docs/upload` 增加可选 `productIds: string[]`。产品范围上传（带 applicationId）自动关联当前产品；项目范围上传按 productIds 落关联行。
- `POST /projects/:id/doc-links` 增加可选 `productIds`，按 productIds 落关联行。
- `GET /projects/:id/doc-products?relPath=` → `{ relPath, products: [{id, name}] }`；关联不存在的产品 id 时忽略并返回当前有效关联。
- `PUT /projects/:id/doc-products`，body `{ relPath, productIds: [] }` → 全量替换该文档的关联（空数组=清除），返回同上。
- 知识库列表条目（knowledge 接口）增加 `productIds`、`productNames` 字段；快照（knowledgeSnapshot）的 uploads 同样携带，供技能与 agent 依据关联挑选阅读材料。

### 4.3 界面

- 上传弹框（功能清单/操作手册/需求规格说明书/设计文档截图）与登记链接弹框增加「关联产品」多选（复选框列表，可选多个或留空=项目级）；产品范围上传时默认勾选当前产品。
- 知识库页上传类条目增加「关联产品」操作，弹框多选后 PUT 保存。
- 记忆整理提示词（memoryRefreshPrompt）补充一句：整理前优先读取与本范围产品关联的上传文档（依据 knowledge 条目 productIds/links.md 的登记行）。

## 5. 创建时目录与记忆落盘

- `createProject`（projects.mjs:113）的 WORKSPACE_DIRS 从 5 项扩展为 8 项：requirements、项目画像、产品基线、设计规范、应用管理、功能清单、操作手册、需求规格说明书（后三项为项目级上传材料目录）。
- `createApplication`（applications.mjs:143）在 `应用管理/<code>/` 下除产品基线、设计规范外，同样创建功能清单、操作手册、需求规格说明书三个目录。
- 记忆 MD 落盘约定不变：项目级 `<workspace>/项目画像.md、产品基线.md、设计规范.md`；产品级 `应用管理/<code>/产品基线/产品基线.md、设计规范/设计规范.md`。上传材料按目录保存（项目级材料在项目根目录下三个上传目录；产品级材料在 `应用管理/<code>/` 下对应目录）。
- 需求分析/迭代管理读取记忆时按「产品目录 → 项目目录」顺序解析（既有 fallback 逻辑不变）。

## 6. 数据迁移与兼容

- 新表 doc_products、新列 proposals.project_id 均走 KERNEL_TABLES/KERNEL_COLUMNS 增量迁移，旧库自动补齐，不回退老数据。
- 历史提案回填 project_id 后即可在弹框可见；回填不到的（payload 无 projectId 且无需求）保持 NULL，不参与项目记忆弹框列表。
- 旧上传条目无关联记录，界面显示「未关联」，可随时补选。
