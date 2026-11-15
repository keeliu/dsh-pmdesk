# 实施任务

## 规格覆盖对照

| 能力 | 任务分组 | 覆盖场景 |
| --- | --- | --- |
| `workbench-navigation` | 0、8、9 | 入口与槽位、六分区、状态恢复、空态/错误态 |
| `project-iteration-management` | 1、2、3、6、8 | 四步创建、编号、归档、迭代编辑/关闭、候选分配、容量、说明书 |
| `knowledge-base` | 1、4、6、8 | 交付物读模型、预览、导出、下载、一致性 |
| `ai-orchestration` | 1、5、6、7、9 | 会话 cwd、物化、20 动作、查询扩展、门禁 |
| `access-control` | 2、3、4、5、6、9 | 新动作权限、403、审计、导出/导入留痕 |
| `specification-publishing` | 3、4、6、9 | 迭代说明书生成/发布/预览/导出、版本与 stale |

## 0. 确认与准备

- [x] 0.1 与用户确认范围与关键口径：迭代资格（待开发 vs 开发中，Q-002）、导出仅 HTML/MD/JSON（Q-003）、单用户角色模拟（D7）；确认后冻结本变更范围。
- [ ] 0.2 备份桌面 profile（`~/.dsh/profiles/desktop/{package.json,cordis.patch.yml}`）与 `~/.dsh/pmdesk` 数据库，记录回滚步骤。
- [x] 0.3 把技能包复制到 `pmdesk-dsh/seed/qoder-prd-skill-pack-v1.3.1.zip`，校验 sha256 与字节数（5,588,914）。
- [x] 0.4 跑现有基线：`node --test`（93 单测）与 `node scripts/e2e.mjs`（44 断言），记录结果；环境不可用时记录原因与替代验证。
- [x] 0.5 复核 DSH 槽位/服务契约（`conversation.view` ownerProps、`uiWorkspace.openSession`、`skills` provider），把不确定项写入 `design.md`。

## 1. 数据层

- [x] 1.1 扩展 `db.mjs`：`projects`、`iterations`、`skills`、`project_skills`、`exports`、`iteration_specs` 新列；新增 `skill_imports` 表。
- [x] 1.2 新增索引（`requirements(project_id,status)`、`requirements(iteration_id)`、`events(requirement_id,created_at)`、`exports(project_id,created_at)`、`project_skills(project_id)`、`iteration_specs(iteration_id,version)`）。
- [x] 1.3 新增 `transaction(fn)`，改造需要复合写的服务（项目创建、绑定保存、发布）。
- [x] 1.4 迁移补数：存量项目/迭代编号；`skills` 空时从 seed 导入，失败则用 `skills.mjs` 元数据占位。
- [x] 1.5 扩展 `repo.mjs`：项目、迭代、技能、导出、技能导入的增删改查与分页；保留旧接口。
- [x] 1.6 扩展 `core.mjs`：`ROLE_ACTIONS` 新动作；`ITERATION_MIN_INDEX = 4`；`ELIGIBLE_STATUSES` 辅助。

## 2. 项目域

- [x] 2.1 新建 `services/projects.mjs`：`createProject`（事务：编号、项目行、画像、默认绑定、审计、事件）、`updateProfile`、`archive/restore`、`listProjects`。
- [x] 2.2 项目编号 `PRJ-<3位>` 由 `counters` 分配，唯一约束冲突返回 409。
- [x] 2.3 创建后建目录 `<dataDir>/projects/<id>/{.dsh/skills,requirements,artifacts,exports}` 并物化默认技能。
- [x] 2.4 项目列表返回计数（需求/迭代/交付物）与最近访问；`last_opened_at` 在打开会话/项目时更新。
- [x] 2.5 归档/恢复：`archived_at`，列表默认过滤，详情返回 `archived` 标记；归档项目只读。
- [x] 2.6 新增 4 个 action handler 中的 `create_project`（复用 `createProject`，校验角色/字段/diff）。

## 3. 迭代域

- [x] 3.1 新建 `services/iterations.mjs`：创建/编辑/关闭/候选/分配/移出/发布，复用 `iterationDetail` 读模型。
- [x] 3.2 迭代编号 `ITR-<3位>`（按项目）；创建时校验名称、起止、容量 > 0；重叠仅提示。
- [x] 3.3 候选与分配：资格 = 已确认 + `STATUS_INDEX >= 4` + 非关闭/丢弃/挂起 + 无未闭环建议 + 未属其它迭代；分配/移出写事件与审计。
- [x] 3.4 发布：非空、`plannedDays <= capacityDays`、无阻断；通过后 `released` + `released_at`；锁定编辑/分配。
- [x] 3.5 关闭：`released → closed` + `closed_at`；重复关闭返回 409。
- [x] 3.6 迭代说明书：`generate`（draft/formal，版本递增，`source_json`/`missing_json`）、`publish`、`stale` 检测；HTML/Markdown 渲染复用 `spec-template`。
- [x] 3.7 新增动作 handler：`create_iteration`、`assign_iteration`。
- [x] 3.8 单测：资格、容量、发布阻断、关闭、说明书版本/缺项/stale、权限。

## 4. 交付物域

- [x] 4.1 新建 `services/deliverables.mjs`：`list`（UNION 8 类 + 过滤 + 分页）、`summary`、`detail`、`export`、`download`。
- [x] 4.2 导出渲染器：澄清纪要/分析/说明书/迭代说明书 → HTML/Markdown；原型 → JSON；流程图 → HTML。
- [x] 4.3 落盘：`<项目根>/exports/<exportId>-<name>.<ext>`；计算 size/sha256；失败写 `status/error`。
- [x] 4.4 下载：`Content-Disposition: attachment`、`nosniff`、路径校验、size/sha256 校验、下载审计。
- [x] 4.5 新增 `GET /flowcharts/:id/html`；`GET /specs/:id/html` 保持 CSP；`/knowledge` 兼容别名。
- [x] 4.6 新增动作 handler：`export_deliverable`。
- [x] 4.7 单测：8 类读模型、过滤、导出内容、sha256、路径穿越、403。

## 5. 技能域

- [x] 5.1 新建 `services/zip.mjs`：EOCD/中央目录/本地头解析，store/deflate，安全校验（路径、加密、zip64、条目/大小限制）。
- [x] 5.2 新建 `services/frontmatter.mjs`：解析 `name/description/whenToUse/metadata`，支持引号与多行。
- [x] 5.3 新建 `services/skills.mjs`：`importPack`（解压到 `skill-packs/<pack>@<version>/`、upsert、写 `skill_imports`）、`listSkills`、`setEnabled`、`getBindings`、`saveBindings`、`materialize`。
- [x] 5.4 物化：清空目标目录 → 递归复制 → 标记 `materialized_version`；失败保留绑定并标记待修复。
- [x] 5.5 默认绑定与 seed：首启导入 13 技能；新项目按附录 B 绑定；archify 默认关闭。
- [x] 5.6 路径安全：所有解压/复制/删除 `resolve` 后必须在 `dataDir` 内；拒绝符号链接。
- [x] 5.7 单测：正常包、坏包、路径穿越、超限、加密、frontmatter 引号、绑定保存、物化幂等。

## 6. API 与权限

- [x] 6.1 `api.mjs` 增加项目/迭代/交付物/技能路由，保持 if 链与统一错误映射；新增 `requireCan(role, action)`。
- [x] 6.2 分页统一：默认 20、上限 100；`total` 与 `items` 一致。
- [x] 6.3 错误码：`FORBIDDEN`、`NOT_FOUND`、`INVALID_INPUT`、`CONFLICT`、`GATE_BLOCKED`、`CAPACITY_EXCEEDED`、`IMPORT_FAILED`、`EXPORT_FAILED`。
- [x] 6.4 `/meta` 返回状态、环节、20 动作、技能环节；`/health` 返回版本、数据目录、技能数、导出数。
- [x] 6.5 `/session/open` 扩展：建目录、物化、绑定、返回 `cwd/skillCount`；`/session/skills` 调试端点。
- [x] 6.6 权限测试：pm/reviewer/developer/admin 对新路由的 200/403 矩阵。

## 7. Agent

- [x] 7.1 `bundles/pmdesk-agent/index.js`：`pmdesk_query` 扩展 `projects/project/iterations/iteration/deliverables/skills`；`requirementId` 可省略按会话解析。
- [x] 7.2 `pmdesk_propose_action`：enum 16 → 20；schema 校验；权限/门禁错误原样返回。
- [x] 7.3 `openSession`：cwd 改为项目根；调用物化；返回 `projectId/cwd/skillCount`；保持 `pmdesk-<reqId>` 稳定。
- [x] 7.4 系统提示词：新增项目/迭代/交付物上下文、技能已物化、一次一步、确认措辞。
- [x] 7.5 会话绑定：`requirement_sessions` 幂等；会话被删后可重建。
- [x] 7.6 单测/集成：工具参数校验、动作创建提案、门禁失败不落库。

## 8. 客户端 UI

- [x] 8.1 重构 `client.js` 骨架：API client、localStorage 状态、Workbench 布局、六分区路由、错误/加载/空态。
- [ ] 8.2 组件：Modal（焦点陷阱/Esc）、Table、Stepper、Drawer、Markdown、Empty、Spinner、Toast；沿用主题 token。
- [x] 8.3 项目：列表/卡片、四步向导（草稿）、项目设置、归档/恢复、切换器。
- [x] 8.4 需求：双分组列表、过滤、登记、行操作、批量、打开会话（`uiWorkspace.openSession`）。
- [x] 8.5 迭代：列表、新建/编辑、详情容量卡、候选弹窗、分配/移出、发布/关闭、说明书预览/导出。
- [x] 8.6 交付物：列表、过滤、详情抽屉、Markdown/HTML 预览、导出、下载。
- [x] 8.7 技能：技能库、导入（文件选择 + base64）、全局启停、项目×5 环节矩阵、重新物化、状态提示。
- [x] 8.8 需求视图：头/五环节条/产物/提案/事件/门禁；`openView('chat','')`；保留提案两步确认。
- [x] 8.9 概览与 `settings.section[pmdesk]`；localStorage 恢复；深色模式与键盘可达。
- [ ] 8.10 文案与 locale：中英文案补齐；错误文案可操作。

## 9. 测试与验证

- [x] 9.1 单测新增 6 个文件，目标 ≥128；`node --test` 全绿。
- [x] 9.2 e2e 扩展：项目→登记→确认→迭代→分配→说明书→发布→交付物→导出→下载→技能→403，目标 ≥80 断言。
- [x] 9.3 安全测试：ZIP 恶意路径/加密/超限；导出路径穿越；HTML CSP；403 不泄露数据。
- [ ] 9.4 手工 UI 验收：六分区、空态/错误/加载、深色、键盘、窄屏；截图存档。
- [ ] 9.5 安装验证：profile 三个 bundle、重启、`pmdesk_*` 工具、prd-* 技能、五槽位、`/session/skills`。
- [x] 9.6 回归：既有 16 动作、14 阶段、提案闸门、编号规则不变；旧测试全绿。

## 10. 安装、文档与归档

- [x] 10.1 修改桌面 profile：`dsh.profile.bundles` 加入 `@local/pmdesk-kernel`、`@local/pmdesk-agent`、`@local/pmdesk-workbench`；移除 disabled 中的 pmdesk 条目与 spike。
- [x] 10.2 更新 `pmdesk-dsh/docs/specs/0001-dsh-native-workbench.md`：主界面变化、20 动作、A1–A9 修订、非目标更新。
- [x] 10.3 新增 `pmdesk-dsh/docs/m3-report.md`：完成项、测试数、遗留、安装步骤、截图。
- [x] 10.4 旧变更 `2026-11-05-integrate-planning-skill-workbench` 标注 superseded（不删除）。
- [ ] 10.5 归档本变更：合并 6 个 delta 到 `openspec/specs/`，移动目录到 `changes/archive/`。
- [x] 10.6 更新 `docs/02` 状态为「已实施」并回填实测差异。

## 11. 分期（不在本变更）

- [ ] 11.1 P1：Word/Excel/PDF 导出、RICE、依赖图、拖拽排期、路线图、原型完整预览。
- [ ] 11.2 P2：多用户鉴权、成员可见性、分享链接、模型/成本看板、MCP 管理、项目模板。
