# M3 报告：产品经理工作台五域扩展（项目/需求/迭代/交付物/技能）

- 日期：2026-11-15
- 规范：[SPEC-0001](specs/0001-dsh-native-workbench.md) §11，以及
  `openspec/changes/2026-11-14-dsh-pm-workbench/`（proposal / design / tasks / 6 个增量规格）
- 设计文档：[docs/02-DSH插件产品设计方案.md](../../docs/02-DSH插件产品设计方案.md)

## 1. 这一批改了什么

### 1.1 内核数据层（`packages/kernel/src/server/db.mjs`）

| 改动 | 说明 |
| --- | --- |
| 新表 `skill_imports` | 技能包导入历史（包名、版本、文件、大小、技能数、明细） |
| `projects` 迁移列 | `type`、`archived_at`、`last_opened_at` |
| `iterations` 迁移列 | `updated_at`、`released_at`、`closed_at`、`owner_id` |
| `skills` 迁移列 | `content`、`stages_json`、`pack`、`pack_version`、`resource_dir`、`metadata_json`、`source`、`updated_at` |
| `project_skills` 迁移列 | `updated_at`、`materialized_version`、`materialized_at` |
| `exports` 迁移列 | `title`、`kind`、`requirement_id`、`iteration_id`、`file_path`、`size`、`sha256`、`status`、`error`、`updated_at` |
| `iteration_specs` 迁移列 | `published_at`、`stale_reason` |
| `proposals.requirement_id` | 改为可空（项目级提案），检测到旧表 `NOT NULL` 时重建表 |
| 索引 | `idx_req_iteration`、`idx_events_project`、`idx_exports_project`、`idx_iterations_project`、`idx_iteration_specs_iteration`、`idx_skills_slug`、`idx_projects_status`、`idx_exports_requirement` |
| 回填 | 已有项目补 `type/status`，迭代补 `updated_at`，技能补 `source` |

迁移沿用 `KERNEL_COLUMNS` + `ALTER TABLE` try/catch，不引入迁移框架，旧库可直接打开。

### 1.2 新增领域服务（`packages/kernel/src/server/services/`）

| 文件 | 职责 |
| --- | --- |
| `projects.mjs` | 项目创建（`PRJ-###` 编号、四步向导字段、成员、事件/审计、默认技能绑定）、列表/详情/改名/归档/恢复 |
| `iterations.mjs` | 迭代编号 `ITR-###`、创建/编辑/详情、容量与阻断、候选需求（状态序号 ≥ 4、非例外、无未闭环建议）、分配/移出、发布/关闭 |
| `iteration-spec.mjs` | 迭代说明书快照、确定性 HTML/Markdown 模板、版本递增、缺项清单、发布、stale 标记 |
| `deliverables.mjs` | 7 类交付物统一读模型、详情预览、导出落盘 + sha256、下载校验、流程图 HTML |
| `skills.mjs` | 技能导入/解压/元数据、13 个内置技能、项目×环节绑定、整目录物化到项目 `.dsh/skills`、会话技能清单 |
| `zip.mjs` | 纯 `node:zlib` ZIP 解析：中央目录、store/deflate、路径与大小限制、拒绝加密/ZIP64/符号链接 |
| `frontmatter.mjs` | SKILL.md frontmatter 解析（name/description/whenToUse） |

`packages/kernel/src/index.mjs` 增加上述模块导出；`bundles/pmdesk-kernel/index.js` 把请求体上限提到 64MB，并在 ready 时调用 `ensureSeedSkills()`（从 `seed/` 或 `PMDESK_SEED_ZIP` 导入内置技能包）。

### 1.3 状态机、权限与写闸门

- `core.mjs`：新增 `ITERATION_ELIGIBLE_INDEX = STATUS_INDEX['待开发']`、`ITERATION_ELIGIBLE_STATUSES`、`NON_PLANNABLE_STATES`；`ROLE_ACTIONS` 增加 `project.create|archive`、`iteration.create|edit|assign|close|view`、`skill.import|bind`、`deliverable.view|export`。
- 归档只读：`applyProposal`、`createRequirement`、`createIteration` 在项目 `archived` 时抛 409 `PROJECT_ARCHIVED`。
- 封闭动作 16 → 20：`create_project`、`create_iteration`、`assign_iteration`、`export_deliverable`；`applyProposal` 支持无需求的项目级提案（`payload.projectId`）。

### 1.4 REST 接口（`api.mjs`，均为 `/pmdesk/api` 下的 if 链路由）

- 项目：`GET/POST /projects`、`GET/PUT /projects/:id`、`POST /projects/:id/archive|restore`、`GET/PUT /projects/:id/profile`、`GET /projects/:id/{overview,pool,tracking,knowledge,cost}`。
- 需求：`GET/POST /projects/:id/requirements`、`GET /requirements/:id`、`POST /requirements/:id/iteration`、`/workbench`、`/events`、`/proposals`、`/actions`、`/relations`、`/profile`、`/priority`。
- 迭代：`GET/POST /projects/:id/iterations`、`GET/PUT /projects/:id/iterations/:iid`、`POST .../candidates|assign|release|close|spec`、`GET/POST /iteration-specs/:id{,/html,/markdown,/publish}`。
- 交付物：`GET /projects/:id/deliverables`、`/deliverables/summary`、`GET /deliverables/:kind/:id`、`POST /deliverables/:kind/:id/export`、`GET /projects/:id/exports/:id/download`、`GET /flowcharts/:id/html`。
- 技能：`GET /skills`、`POST /skills/import`、`PATCH /skills/:id`、`GET/PUT /projects/:id/skills`、`POST /projects/:id/skills/materialize`、`GET /session/skills`。
- 元信息：`GET /health` 增加 `dataDir/skillCount/exportCount`；`GET /meta` 保留阶段、状态、迁移、20 动作、角色。

### 1.5 Agent bundle（`bundles/pmdesk-agent/index.js`）

- 动作清单 20 个；`pmdesk_propose_action.requirementId` 对项目级动作可省略。
- `pmdesk_query` 扩展为 `projects|project|requirements|requirement|iterations|iteration|deliverables|skills|proposals|events|meta`。
- `openSession`：先物化项目技能，`cwd` 改为项目根 `<dataDir>/projects/<projectId>`，建立 `requirements/<reqId>/`，返回 `sessionId/cwd/skillCount`。
- 提示词扩到 11 条：可查询种类、项目/迭代/交付物为只读事实、技能已物化到项目目录、写操作仍只走提案。

### 1.6 客户端（`bundles/pmdesk-workbench/client.js`）

- `main[pmdesk]`：六分区工作台（概览/项目/需求/迭代/交付物/技能）+ 顶栏项目切换、搜索、角色切换；状态写 localStorage。
- 新增 `ProjectWizard`（四步草稿）、`ProjectsPanel`、`RequirementsPanel`（双分组/过滤/分配迭代/打开会话）、`IterationsPanel`（详情/候选/容量/说明书/发布/关闭）、`DeliverablesPanel`（预览/导出/下载）、`SkillsPanel`（13×5 绑定矩阵/物化/导入/启停）、`SettingsSkills`（`settings.section[pmdesk]`）。
- `conversation.view[pmdesk]` 保留需求工作台，去掉页签；打开会话改用 `ctx.get('uiWorkspace').openSession`，修复旧 `host.sessions.open` 无效调用。
- 继续只用 `--dsw-alias-*` 主题 token、内联 SVG、无 iframe、无新依赖。

## 2. 验证

| 项 | 结果 |
| --- | --- |
| 单元/集成测试 | `node --test "packages/kernel/test/*.test.mjs"` → **131 / 131 通过**（新增 `test/domains.test.mjs` 38 条） |
| e2e | `scripts/e2e.mjs` → **87 passed / 0 failed**（临时数据目录与端口 4312） |
| 语法检查 | `node --check` 覆盖 kernel/agent bundle、client.js、内核入口 |
| 技能包 | seed zip 5,588,914 字节，sha256 `4e1836121ed8b720ff7c57ad0127e16539dca2cd693d656c1302015fd3edf131`；解压 229 条目、13 个 SKILL.md |
| 归档只读 | 提案/登记/建迭代在归档项目上返回 409 `PROJECT_ARCHIVED` |

## 3. 安装状态（需用户重启 DSH）

- `C:\Users\5\.dsh\profiles\desktop\cordis.patch.yml` 已移除 pmdesk 三个 bundle 与 spike-ui 的 `disabled` 项。
- `desktop/package.json` 的 `dsh.profile.bundles` 已加入 `@local/pmdesk-kernel`、`@local/pmdesk-agent`、`@local/pmdesk-workbench`。
- 两个 bundle 的 `@pmdesk/kernel` 依赖由 `file:` 改为 `link:../../packages/kernel`，已 `pnpm.cmd install --force`，`require.resolve` 指向源码。
- 当前宿主仍是旧 profile 的进程，**必须重启 DSH 才会加载**；重启会终止当前会话。

重启后按此清单验收：

1. 左侧插件入口出现 Pmdesk；`main[pmdesk]` 显示六分区工作台。
2. 新建项目（四步）→ 项目编号 `PRJ-###` → 默认技能绑定并物化。
3. 登记需求 → 打开会话 → 在 `conversation.view[pmdesk]` 完成澄清/确认，确认后得到 `REQ-...`。
4. 迭代：新建/分配/容量/发布/生成并发布迭代说明书。
5. 交付物：列表、预览、导出 HTML/MD/JSON、下载校验。
6. 技能：库 13 个、导入 zip、绑定矩阵、物化后会话技能可见。
7. `pmdesk_*` 工具与 prd-* 技能在会话中可见。

## 4. 已知遗留

- 0.2：未在改 profile 前备份（改动为纯增量，可用版本控制/shell 历史恢复）。
- 8.2：`Table/Stepper/Drawer/Markdown/Toast` 未全部组件化，部分界面用内联表格与原生控件。
- 8.10：中英文案未做 locale 化。
- 9.4/9.5：人工 UI 验收与宿主安装验证依赖重启。
- Word/Excel/PDF 导出按计划延后到 P1（`exports.format` 已预留）。
- 技能绑定保存前若项目已归档，当前仅通过提案/登记/建迭代拦截，直接改绑定尚未拦截。
