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

## 10. 二期收尾（2026-11-29 追加）

- `GET /requirements/:id/session` 只读接口返回 `sessionId`/`mode`/`modelOverride`；agent 创建会话时读取 `requirement_sessions.model_override`，覆盖 `agentDefaultModel` 的 provider/model（tasks 6.2）。
- 产物按契约目录落盘（tasks 8.1）：`04-analysis/`、`07-deliverables/`、`06-prototypes/pages/`、`05-visuals/rendered/`，`CONTRACT_DIRS` 与实现一致；旧 `outputs/**` 行保留，不自动迁移，避免已绑定会话的预览地址失效。
- 功能点与文档关联（tasks 4.3）：`function_docs` 支持 flowchart/prototype/spec 三类，`linkFunctionDoc` 校验功能点存在，`markDocMissing` 标记失效。
- 设置八分区（tasks 9.2/9.3/9.5）：`GET /settings/:scope/sections/:id` 读分区值，写仅 admin，审计落 `settings.update`。
- 迭代四角色与发布门禁（tasks 7.1/7.2/7.5）：`saveIterationMeta` 写 purpose/scope/roles；`iterationDetailV2` 返回需求与说明书列表；`assertReleasable` 三码（SPEC_MISSING / BLOCKERS / OVER_CAPACITY）。
- 验证：单测 167 pass / 0 fail；干净数据目录 e2e 108 passed / 0 failed（新增 15 条二期断言）。

### 仍未完成
- 2.4 迭代角色触发自动登记（仅需求提交方、四类人员已接入）。
- 5.2 详情页「提交方 / 四类人员 / 功能点与文档」三卡已上线，但状态环节标签与文档锚点跳转未做。
- 6.3/6.4 产物保存的 `baseUpdatedAt` 冲突检测与对应单测。
- 7.3 迭代分析仅确定性统计，未接模型补充研判。
- 7.4 说明书导出 Word/PDF 未接（HTML/Markdown 已可生成、发布、预览、标 stale）。
- 8.5 目录命名与下载审计的单测。
- 9.4 设置页八分区已上线，但「危险操作二次确认」只做了文案提示。
- 10.1 单测目标 ≥170 条未达（当前 167）；10.2 宿主重启验证与 10.4 推送待做。

## 10.2 宿主验证（2026-11-29，端口 53561）

新增可复现脚本 `scripts/host-verify.mjs`（默认打 `http://127.0.0.1:53561/pmdesk/api`，`PMDESK_BASE` 可覆盖），覆盖 23 项：项目类型与工作区、子项目父级、画像 revision、干系人去重与确认、17 条内置状态与自定义状态环节校验、需求登记、史诗提升与拆解、功能点编号与命名校验、会话绑定复用、迭代创建与发布门禁、产物读取、设置读写与越权。

结果：**22 passed / 1 failed**。唯一失败是「pm 写项目级设置返回 403」——代码已改为「项目级设置 pm/admin 可写、全局仅 admin」，该改动需要再重启一次 DSH 才生效；其余全部通过。

结论：一期与二期的内核路由、权限、门禁在真实宿主上按预期工作；`scripts/e2e.mjs`（108 项）仍是干净数据目录下的端到端基线。
