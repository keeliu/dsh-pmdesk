# 设计

## 1 工作区与会话

### 1.1 现状

- `projects.workspace_path` 在创建项目时写入；`workspace.projectWorkspaceRoot` 优先使用它，否则回落到 `<dataRoot>/projects/<id>`。
- 需求会话：`sessionIdForRequirement` 在工作区不同于旧目录时返回 `pmdesk-R-<id>-ws`；`openSession` 用工作区作为 cwd，并在绑定的 cwd 与当前工作区不一致时换绑。
- 项目会话：`openProjectSession` 固定使用 `pmdesk-project-<id>`，只在首次创建时写入 `meta.cwd`；已有会话 resume 时沿用文件里的 cwd。
- 结论：需求会话已贯通；项目会话是缺口，且工作区在会话创建后变化时没有失效机制。

### 1.2 方案

- `workspace.mjs` 新增 `workspaceSessionSuffix(projectId)`：工作区等于旧目录时为空；否则返回 `-ws-<8位哈希>`，哈希取自解析后的绝对路径，保证同一工作区稳定、不同工作区不同。
- `sessionIdForRequirement` 使用该后缀。已有绑定的 cwd 与工作区一致时保持不变，避免无谓换绑；工作区变化后 cwd 不匹配，绑定判定为 stale 并换绑到新 id。
- 新增 `sessionIdForProject(projectId)`：`pmdesk-project-<id>` + 同一后缀。`openProjectSession` 使用它，项目记忆整理与知识库基线因此天然落在当前工作区。
- 旧会话文件不删除：旧 id 的会话仍可在宿主侧打开，但工作台不再复用它们。
- 会话接口同时返回 `cwd`；需求绑定接口的 GET 也返回 `cwd`，界面可显示当前工作区。

### 1.3 边界

- 工作区在设置页只读展示，本次不提供修改入口；如后续支持修改，后缀机制会自动切换到新会话。
- 不尝试修改已存在会话的 cwd（宿主不提供该能力），只通过新 id 规避。

## 2 项目信息展示工作区

- `projectProfile` 输出 `workspacePath`（`projects.workspace_path`）。
- 设置 → 项目信息「基本信息」增加只读行：工作区路径；为空时显示「未配置，使用默认数据目录」。
- 提示文案说明：需求会话、项目记忆会话、知识库会话与产物文件都落在该目录；目录移动不会自动同步，需要重新配置（后续能力）。

## 3 应用级记忆文档

### 3.1 数据

- `project_memory_docs` 增加 `application_id TEXT`（NULL 表示项目级）。
- 类型约束：
  - 项目级：`profile`、`baseline`、`design-spec`。
  - 应用级：`baseline`、`design-spec`；`profile` 仅项目级。
- 文件位置沿用 `docDirs`：
  - 项目级：`<工作区>/产品基线`、`<工作区>/设计规范`。
  - 应用级：`<工作区>/应用管理/<应用编号>/产品基线`、`.../设计规范`。
- 写入复用 `writeBaseline`（增加 `applicationId`）与 `saveProjectDoc`；应用目录在创建应用时已初始化。

### 3.2 读取与兜底

- `memoryRow(projectId, kind, applicationId)` 按作用域查询活动版本。
- 应用级读取：先查应用行；没有时改用项目级行，返回 `resolvedFrom: 'project'` 与 `fallback: true`。
- `memorySnapshot`：
  - `docs`：项目级三类文档（不变）。
  - 新增 `applications: [{ id, code, name, docs: [{ kind, status, version, content, resolvedFrom, fallback }] }]`，供分析按应用读取并感知兜底。
- `pmdesk_query kind=memory` 原样返回快照；系统提示与分析技能补充：涉及具体应用时优先读应用级，项目级仅作兜底。

### 3.3 整理与确认

- `memoryRefreshPrompt(projectId, { applicationId })`：应用级只提示基线、设计规范，并在指令中带上应用名与 `applicationId`。
- `generate_memory_doc` 载荷增加可选 `applicationId`；动作校验应用归属与类型范围后写入。
- `listMemory` 增加 `applicationId` 参数；应用级返回基线、设计规范两行，并附带项目级兜底信息。

## 4 应用字段与创建流程

- `applications.mjs` 新增 `APPLICATION_TYPES`：
  `ios`/iOS、`android`/安卓、`miniprogram`/小程序、`pc-web`/PC web端、`pc-client`/PC 客户端、`sdk`/SDK、`h5`/H5、`other`/其它。
- 创建与更新校验类型：允许空值或枚举值；旧数据中的 `platform`/`application` 迁移为空。
- `syncApplicationsFromScope` 只登记名称，不再把 `platform`/`application` 写进类型。
- 项目创建向导移除「涉及应用」输入，也不再提交 `systemScope.applications`；应用统一在设置 → 项目画像的系统范围或应用管理中补充。
- 应用管理支持编辑名称、类型与说明；创建表单同时收集名称、类型、说明。

## 5 分析自动登记应用

- `generate_analysis` 与 `update_analysis` 在作用域校验后，对 `applicationDesigns[].name` 逐个查找；未登记的自动创建应用（名称必填，类型与说明为空）。
- 结果写入分析 JSON：
  - `autoRegisteredApplications`：本次自动创建的应用名。
  - `unknownApplications`：自动登记后仍未匹配的名称（正常为空）。
- 自动登记失败（如名称超长）不阻断分析，该名称保留在 `unknownApplications`。

## 6 知识库统计与分页

### 6.1 统计

- `listDeliverables` 始终收集全部类型的条目（指定 `kind` 时除外），关键词/产品经理/时间筛选后统计 `counts`，最后才按 `category` 过滤展示。
- 页签数字因此与当前分类无关，切换页签不再把其它页签置 0。

### 6.2 分页

- 前端 `pageSize` 状态，默认 20，可选 10/20/50/100；改变每页条数时回到第 1 页。
- `Pager` 增加可选的每页条数选择与页码输入跳转；未传新属性时保持现有「上一页/下一页」行为，其他调用方不受影响。
