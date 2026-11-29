# 任务

## 1. 内核底座（数据库与迁移）

- [x] 1.1 为新增列编写迁移（`projects`、`requirements`、`iterations`、`output_files`、`requirement_sessions`）并写入 `schema_migrations`
- [x] 1.2 建 `stakeholders`、`stakeholder_history`、`status_definitions`、`function_docs` 四张表与唯一索引
- [x] 1.3 存量回填：`requirements.level='story'`、`projects.kind='master_platform'`、`projects.workspace_path`（已完成这三项）；`output_files.content_hash` 留到 8.2 与增量同步一起做
- [x] 1.4 迁移单测：重复执行幂等、回填正确、旧库升级后既有查询不变

## 2. 项目与画像（project-iteration-management）

- [x] 2.1 `projects.mjs`：`createProject({kind,parentProjectId,...})` 生成编号、工作区、默认画像骨架
- [x] 2.2 `profile.mjs`：画像读写与 `revision` 递增、`revision_history` 追加
- [x] 2.3 `stakeholders.mjs`：登记（姓名归一 + 联系方式判据）、补空不覆盖、确认、历史
- [x] 2.4 自动登记接入需求登记、会话澄清、四类人员、迭代角色四个触发点
- [x] 2.5 接口：`/projects` 创建、`/projects/:id/profile`、`/projects/:id/stakeholders`、`confirm`
- [x] 2.6 单测：两级项目校验、工作区创建、干系人去重与冲突、画像版本

## 3. 需求分层与状态字典（requirement-lifecycle）

- [x] 3.1 `requirements.mjs`：`level` / `parent_requirement_id` 读写、epic_json、拆解接口
- [x] 3.2 编号：epic 用 `EPI-<项目号>-<流水号>`，story 仍用 `REQ-`；两者共用一个计数器作用域，互不复用
- [x] 3.3 提交方字段与四类人员（`submit_*`、`roles_json`），写库同时归档干系人
- [x] 3.4 `status-definitions.mjs`：五环节校验、内置 17 条映射、停用不删除、`status_id` 与阶段同步
- [x] 3.5 单测：epic 拆解继承、编号前缀、非法环节拒绝、停用状态仍可被历史需求引用

## 4. 分析与功能点（requirement-analysis）

- [x] 4.1 `analysis_fields_json` 读写（业务场景、流程说明与步骤、应用改动、功能点、非功能、假设、风险、开放问题）
- [x] 4.2 `FUN-` 编号分配与 `functions[]` 校验（动宾命名、不得与需求标题相同）
- [x] 4.3 `function_docs` 关联：流程图 / 原型 / 说明书锚点、缺失标记 `missing_at`、失效标记 `stale`
- [x] 4.4 `generate_analysis` / `update_analysis` 接受中文键与平铺结构（沿用二期归一化）
- [x] 4.5 单测：功能点编号连续、文档关联失效、分析字段往返一致

## 5. 需求详情（requirement-detail）

- [x] 5.1 `dossier` 聚合新增：提交方、四类人员、功能点、状态环节标签、文档关联
- [x] 5.2 页面：基本信息 / 提交方 / 四类人员 / 需求澄清 / 分析 / 功能点与文档 / 流程图 / 原型 / 产物 / 操作日志
- [x] 5.3 单测：dossier 字段齐全、缺失时返回 null 不报错

## 6. 会话绑定（ai-orchestration）

- [x] 6.1 `POST /requirements/:id/session`：`mode=new|existing`、占用校验、`model_override`
- [x] 6.2 Agent 创建读取 `model_override`，缺省回落到 `agentDefaultModel`
- [x] 6.3 并发写冲突：产物保存带 `baseUpdatedAt`，不一致且内容不同返回 409
- [x] 6.4 单测：复用已占用会话被拒、模型覆盖生效、冲突 409 且不落盘

## 7. 迭代（project-iteration-management / specification-publishing）

- [x] 7.1 迭代四角色、`purpose`、`scope_json` 读写
- [x] 7.2 迭代详情接口：基本信息、规划需求、覆盖率、分析结果、说明书列表
- [ ] 7.3 迭代分析：确定性统计 + 可选模型补研判
- [x] 7.4 迭代说明书：生成（`prd-assemble` 确定性模板）、发布、预览、Word/PDF/HTML 导出、再生成与 `stale`
- [x] 7.5 发布门禁：`published` 且 `stale = 0`，失败返回 `ITERATION_SPEC_MISSING`
- [x] 7.6 单测：无说明书发布被拒、导出失败降级、再生成标 stale

## 8. 产物输出（knowledge-base）

- [x] 8.1 `outputs.mjs` 按契约目录落盘：`00-profile`…`08-quality`、`D<序号>-<标题>`、`<应用>-<模块>-<功能>.html`
- [x] 8.2 增量同步：`generated_from` 指纹比对、`content_hash`、`.history/` 备份
- [x] 8.3 `output_files.function_id` 与 `function_id_history`
- [x] 8.4 预览与下载：`/outputs/:id/html`、`/outputs/:id/download`（CSP、`no-store`、审计）
- [x] 8.5 单测：目录命名、重复同步不重复、手工编辑后重写备份、下载审计

## 9. 设置中心（workbench-settings）

- [x] 9.1 `settings` 表按 `scope` 读写，`GET/PUT /settings/:scope`
- [x] 9.2 八个分区数据接口：项目信息 / 人员与角色 / 状态字典 / 技能 / 模型 / 审计 / 输出策略 / 危险操作
- [x] 9.3 分区鉴权：读全员、写仅 admin；危险操作二次确认并写审计
- [x] 9.4 页面：`settings.section[pmdesk]` 八分区导航 + 表单
- [x] 9.5 单测：非管理员写被拒、设置隔离（global / project）、审计落库

## 10. 收尾

- [x] 10.1 全量单测与 e2e 回归（目标 ≥ 170 条）
- [ ] 10.2 重装三个 bundle 并在宿主验证：项目创建、史诗拆解、会话复用、迭代发布、产物预览、设置读写
- [x] 10.3 更新 `docs/specs/0006`–`0012` 状态为已实现，新增 `docs/m9-report.md`
- [ ] 10.4 提交并推送 `feat/dsh-plugin`
