# 设计：项目、需求分层、会话绑定与产物输出

## 1. 关键决策

| 编号 | 决策 | 理由 |
|---|---|---|
| D1 | 工作区是产物的唯一根：`<dataDir>/projects/<projectId>/`，需求子目录为 `requirements/<需求slug>/` | 与技能包 `artifact-contracts.md` 的 `requirements/<主项目>/` 对齐，会话 cwd 也指向项目工作区，DSH 文件工具与侧栏预览才能直接读 |
| D2 | 项目分两级：`master_platform`（主平台）与 `subproject`（子项目），子项目通过 `parent_project_id` 关联 | 一期只有平铺项目，无法表达「一个主平台下多个子项目共享基线」 |
| D3 | 干系人单独建表并按姓名归一为主键，联系方式为二级判据 | 需求登记、会话澄清、迭代角色都会产生人名，必须去重且不覆盖已确认值 |
| D4 | 需求分层用 `level` 字段而非两张表 | 史诗与普通需求共享编号、状态机、会话、权限；分表会让所有查询分叉 |
| D5 | 自定义状态是展示层，映射到五环节（clarify/analysis/design/review/delivery），阶段机仍是 14 阶段 | 满足「状态可自定义」又不破坏既有迁移表与门禁 |
| D6 | 会话绑定落 `requirement_sessions`（1:1），并新增 `session_mode`（new/existing）与 `model_override` | 复用已有会话是用户明确要求；模型按环节覆盖保存在内核，创建 Agent 时读取 |
| D7 | 产物同步改为「按引用指纹增量写」：`output_files.content_hash` 与来源版本号比对，一致则跳过 | 旧实现每次确认全量重写历史版本，写放大随版本数线性增长 |
| D8 | 设置中心单列能力 `workbench-settings`，键存 `settings` 表（`scope = 'global' \| 'project:<id>'`） | 设置横跨多域且需要独立鉴权，与产物契约解耦 |

## 2. 数据模型

### 2.1 新增列

```sql
-- projects
ALTER TABLE projects ADD COLUMN parent_project_id TEXT;
ALTER TABLE projects ADD COLUMN kind TEXT DEFAULT 'master_platform';  -- master_platform | subproject
ALTER TABLE projects ADD COLUMN profile_json TEXT;                    -- 画像快照（结构化）
ALTER TABLE projects ADD COLUMN workspace_path TEXT;

-- requirements
ALTER TABLE requirements ADD COLUMN level TEXT DEFAULT 'story';       -- epic | story
ALTER TABLE requirements ADD COLUMN parent_requirement_id TEXT;        -- story -> epic
ALTER TABLE requirements ADD COLUMN epic_json TEXT;
ALTER TABLE requirements ADD COLUMN status_id TEXT;                    -- 自定义状态
ALTER TABLE requirements ADD COLUMN submit_enterprise TEXT;
ALTER TABLE requirements ADD COLUMN submit_department TEXT;
ALTER TABLE requirements ADD COLUMN submitter_name TEXT;
ALTER TABLE requirements ADD COLUMN submitter_position TEXT;
ALTER TABLE requirements ADD COLUMN submitted_at TEXT;
ALTER TABLE requirements ADD COLUMN submitter_stakeholder_id TEXT;
ALTER TABLE requirements ADD COLUMN roles_json TEXT;
ALTER TABLE requirements ADD COLUMN analysis_fields_json TEXT;

-- iterations
ALTER TABLE iterations ADD COLUMN purpose TEXT;
ALTER TABLE iterations ADD COLUMN scope_json TEXT;
ALTER TABLE iterations ADD COLUMN roles_json TEXT;

-- output_files
ALTER TABLE output_files ADD COLUMN function_id TEXT;
ALTER TABLE output_files ADD COLUMN content_hash TEXT;
ALTER TABLE output_files ADD COLUMN generated_from TEXT;

-- requirement_sessions
ALTER TABLE requirement_sessions ADD COLUMN mode TEXT DEFAULT 'new';   -- new | existing
ALTER TABLE requirement_sessions ADD COLUMN model_override TEXT;
```

### 2.2 新增表

```sql
CREATE TABLE IF NOT EXISTS stakeholders (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  name TEXT NOT NULL, position TEXT, affiliation TEXT, org_id TEXT, company TEXT,
  email TEXT, phone TEXT, tel TEXT, im_json TEXT,
  responsibility TEXT, type TEXT, source TEXT,
  sources_json TEXT, aliases_json TEXT,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS stakeholders_name ON stakeholders (project_id, name);

CREATE TABLE IF NOT EXISTS stakeholder_history (
  id TEXT PRIMARY KEY, stakeholder_id TEXT NOT NULL, field TEXT NOT NULL,
  before TEXT, after TEXT, actor_id TEXT, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS status_definitions (
  id TEXT PRIMARY KEY, project_id TEXT,
  name TEXT NOT NULL, stage TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0, terminal INTEGER NOT NULL DEFAULT 0,
  rollback_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS status_definitions_name ON status_definitions (IFNULL(project_id,''), name);

CREATE TABLE IF NOT EXISTS function_docs (
  id TEXT PRIMARY KEY, requirement_id TEXT NOT NULL, function_id TEXT NOT NULL,
  doc_kind TEXT NOT NULL, doc_id TEXT NOT NULL, anchor TEXT,
  stale INTEGER NOT NULL DEFAULT 0, missing_at TEXT, created_at TEXT NOT NULL
);
```

## 3. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/projects` | 列表 / 创建（带 `kind`、`parentProjectId`，创建即建工作区） |
| GET/PUT | `/projects/:id/profile` | 画像读写（含 organizations / stakeholders / systems / scope / confirmation） |
| GET/POST | `/projects/:id/stakeholders` | 干系人列表 / 登记（按姓名去重，命中则补空不覆盖） |
| POST | `/projects/:id/stakeholders/:sid/confirm` | 确认干系人 |
| GET/POST | `/projects/:id/status-definitions` | 状态字典读写（校验 `stage` 属于五环节） |
| GET/POST | `/requirements` | 支持 `level` / `parentRequirementId` 过滤与创建 |
| POST | `/requirements/:id/decompose` | 史诗拆解为故事（继承提交方与四类人员） |
| POST | `/requirements/:id/submit-info` | 写提交方字段并归档干系人 |
| POST | `/requirements/:id/roles` | 写四类人员 |
| GET/POST | `/requirements/:id/functions` | 功能点读写（`FUN-` 编号） |
| POST | `/requirements/:id/session` | 绑定会话 `{mode:'new'\|'existing', sessionId?, model?}` |
| GET | `/iterations/:id/detail` | 迭代详情（角色、范围、规划需求、分析、说明书） |
| POST | `/iterations/:id/analyze` | 迭代分析（确定性 + 可选模型） |
| POST | `/iterations/:id/spec` | 生成迭代说明书 |
| POST | `/iterations/:id/spec/:sid/export` | 导出 Word / PDF / HTML |
| POST | `/iterations/:id/release` | 发布（校验说明书 published 且 stale=0） |
| GET | `/outputs/:id` `PUT /outputs/:id` | 读 / 保存（仅 `.md`） |
| GET | `/outputs/:id/html` `GET /outputs/:id/download` | 预览 / 下载 |
| GET/PUT | `/settings/:scope` | 设置读写（分区鉴权） |

## 4. 关键流程

### 4.1 创建项目

1. 校验 `kind` 与 `parentProjectId`（子项目必须有主平台父级）。
2. 生成 `PRJ-` 编号与 `projects/<id>/` 工作区（`requirements/`、`项目画像/`、`产品基线/`、`设计规范/`）。
3. 写默认画像骨架（`confirmation.status = pending_confirmation`）与 `revision = 1`。
4. 事件 `project-create` + 审计。

### 4.2 史诗拆解

1. 校验 `level = epic` 且状态允许（需求调研中 / 待需求分析）。
2. 逐条创建 story，继承 `submit_*`、`roles_json`、`project_id`，写 `parent_requirement_id`。
3. epic 状态不变；story 从「需求调研中」开始，编号在各自确认时分配。
4. 事件 `epic-decompose`。

### 4.3 会话绑定

1. `mode = new`：`sessionId = pmdesk-<reqId>`，已存在则复用。
2. `mode = existing`：校验会话未被其他需求占用（`requirement_sessions` 唯一），否则 409。
3. `model` 写入 `model_override`；创建 Agent 时 `agentOptions = model_override ?? agentDefaultModel.currentSelection()`。
4. 冲突检测：页面保存产物时若 `output_files.updated_at` 与提交的 `baseUpdatedAt` 不一致且内容不同，返回 409 `OUTPUT_CONFLICT`。

### 4.4 产物增量同步

1. 计算来源指纹（分析版本号 / 原型版本号 / 说明书版本号 / 功能点列表哈希）。
2. 与 `output_files.generated_from` 比对，一致则跳过。
3. 不一致则写入文件并更新 `content_hash` / `generated_from` / `updated_at`。
4. 手工编辑过的文件（`edited_at` 非空）仍按来源重写前先备份到 `.history/`。

### 4.5 迭代发布

1. 校验存在 `specs` 行：`iteration_id = 本迭代`、`status = published`、`stale = 0`。
2. 校验容量与阻断（沿用一期）。
3. 置 `released`，写 `iteration-release` 事件与审计。

## 5. 迁移

- 一次事务内执行所有 `ALTER TABLE`，写 `schema_migrations`（`id = '2026-11-29-project-requirement-model'`），重复执行跳过。
- 存量需求 `level` 兜底为 `story`；存量项目 `kind` 兜底为 `master_platform`，`workspace_path` 按 `projects/<id>` 回填。
- 存量 `output_files` 补 `content_hash`（读取文件计算），失败置空不阻断。

## 6. 风险与取舍

| 风险 | 应对 |
|---|---|
| 两份规范（0007 自定义状态 / 14 阶段）口径冲突 | 自定义状态只做展示层，阶段机不改；写测试固定映射 |
| 复用已有会话后上下文串味 | 绑定前校验未被占用；复用时不重放历史，仅追加 `developer/message` 说明当前需求 |
| 产物按契约目录落盘影响既有预览路径 | 保留 `relPath` 作为唯一键，前端只改展示，不改寻址方式 |
| 迭代说明书生成依赖 Chrome 导出 PDF | 导出失败只降级为 HTML 下载，不阻断发布 |
