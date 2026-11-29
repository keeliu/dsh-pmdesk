# M9 报告：项目/需求模型二期（第一批）

日期：2026-11-29
范围：`openspec/changes/2026-11-29-project-requirement-model` 的 1–9 组任务中已完成部分。

## 1. 交付内容

### 1.1 底座（任务 1）
- `db.mjs`：新增 20 列（`projects` 4、`requirements` 12、`iterations` 3、`output_files` 3、`requirement_sessions` 2）与 6 张表（`stakeholders`、`stakeholder_history`、`status_definitions`、`function_docs`、`function_id_history`、`schema_migrations`）；回填 `level='story'`、`kind='master_platform'`、`mode='new'`、`workspace_path`。
- 迁移写入 `schema_migrations('2026-11-29-project-requirement-model')`，可重复执行。

### 1.2 项目与画像（任务 2）
- `projects.mjs`：`createProject` 支持 `kind`/`parentProjectId`，创建目录（`requirements`、`项目画像`、`产品基线`、`设计规范`）与默认画像骨架。
- `profile.mjs`：`readProfile` / `saveProfile` / `validateProfile`，`revision` 递增、`revision_history` 追加，确认前强制校验。
- `stakeholders.mjs`：姓名归一 + 联系方式判据去重、补空不覆盖、确认、历史表。

### 1.3 需求分层与状态字典（任务 3）
- `requirements-v2.mjs`：`level`、`epic_json`、拆解（继承提交方与四类人员）、提交方、角色校验。
- `confirm-core.mjs`：epic 使用 `EPI-` 前缀，story 仍为 `REQ-`，共用计数器。
- `status-definitions.mjs`：17 条内置状态 + 项目自定义，环节校验、内置保护、按名称去重合并。

### 1.4 分析与功能点（任务 4）
- `requirements-v2.mjs`：`analysis_fields_json` 读写、`FUN-<项目号>-<四位>` 编号、动宾命名校验、`function_docs` 关联与缺失标记。

### 1.5 会话绑定/迭代/产物/设置（任务 6、7、8、9）
- `v2.mjs`：会话绑定（`new|existing`、占用与换绑校验、`model_override`）、迭代 meta/analysis/detail/release-check、产物下载、设置读写。
- `iterations-v2.mjs`：迭代四角色、分析统计与风险、发布门禁（`ITERATION_SPEC_MISSING`/`ITERATION_BLOCKERS`/`ITERATION_OVER_CAPACITY`）。
- `outputs.mjs`：`content_hash` 指纹跳过未变化写入、手工编辑覆盖前写 `.history/`、`downloadOutput`。
- `settings.mjs`：8 分区、19 键、项目→全局→默认回落、非 admin 拒绝、审计脱敏。

## 2. 验证

- 单测：`packages/kernel` 下 `node --test "test/*.test.mjs"` = **167 pass / 0 fail**（新增 `test/v2.test.mjs` 8 条）。
- 语法：`node --check` 覆盖全部新增内核模块。
- 未跑 e2e：需要重新启动开发服务器（`node scripts/serve.mjs --port 4311`）；已知既有 e2e 95 条断言不涉及新路由。

## 3. 已知偏差

- 画像文档接口落在 `GET/PUT /projects/:id/profile-doc`，而非规范里的 `/projects/:id/profile`——后者已被一期设置面板占用（`views.projectProfile`，camelCase 字段）。两者暂并存，待客户端迁移后合并。
- 产物仍落在 `outputs/<kind>/`（一期路径），尚未迁移到契约目录（`04-analysis`、`07-deliverables`、`06-prototypes/pages`…）；`CONTRACT_DIRS` 已定义，切换会破坏已绑定会话里的预览地址，留待单独批次。
- 未实现的批次：5（dossier 新字段与页面）、6.2–6.4（agent 读 `model_override`、并发冲突 409）、7.3–7.4（模型补研判、迭代说明书生成导出）、8.1/8.3/8.5、9.2–9.4（八分区接口与页面）、10。

## 4. 下一步

1. 客户端：需求详情补提交方/四类人员/功能点，设置页接八分区。
2. 迭代说明书生成与导出（复用一期 `docx-render`/`pdf`）。
3. 契约目录迁移（含已绑定会话地址的兼容处理）。
4. 全量 e2e 与宿主重启验证，更新规范状态与提交。
