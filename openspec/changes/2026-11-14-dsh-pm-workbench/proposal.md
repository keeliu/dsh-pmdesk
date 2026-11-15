# DSH 原生产品经理工作台（项目 / 迭代 / 交付物 / 技能）

## Why

1. 现有 `pmdesk-dsh` 只覆盖「需求登记 → 会话 → 确认」主链路：`main[pmdesk]` 仍是需求导航器，项目无法创建/归档，迭代只有列表与发布接口，交付物没有统一视图，技能表与绑定表空转，13 个技能只能硬编码注册。
2. 旧版 `app/` 的项目、迭代、知识库、技能管理能力停留在 PRD 与旧站点，未迁入 DSH 插件；用户要求的「项目/需求/迭代/输出物全流程」在插件内不可完成。
3. 技能包（`qoder-prd-skill-pack-v1.3.1`）已确认包含 13 个 SKILL.md 及 `bin/`、`assets/` 资源，但当前只能在 agent bundle 内注册，无法按项目/环节绑定、无法让技能脚本在需求工作区运行，也无法让用户导入新技能包。
4. 运行态复核发现桌面 profile 禁用了 pmdesk bundle 且未在 `dsh.profile.bundles` 中声明，当前 DSH 会话看不到 `pmdesk_*` 工具与 prd-* 技能；安装与验证必须纳入交付。

## What Changes

**新增能力**

- **工作台主界面**：`main[pmdesk]` 从导航器升级为单页工作台，含概览 / 项目 / 需求 / 迭代 / 交付物 / 技能六个分区；需求详情仍在 `conversation.view[pmdesk]`；新增 `settings.section[pmdesk]`。
- **项目域**：项目列表、四步创建向导（草稿可恢复）、`PRJ-` 编号、画像编辑、归档/恢复、项目切换与状态恢复、默认技能绑定与物化。
- **迭代域**：迭代新建/编辑、候选需求分配与资格校验、容量校验、发布、关闭、迭代说明书确定性生成/发布/预览/导出、stale 标记。
- **交付物域**：统一读模型（澄清/分析/原型/说明书/流程图/迭代说明书/导出文件）、过滤、详情、预览、HTML/Markdown/JSON 导出、落盘、sha256、下载审计。
- **技能域**：技能库、zip 导入（保留全部资源）、项目×5 环节绑定、物化到 `<项目根>/.dsh/skills/`、全局启用/停用、重新物化/修复。
- **主工作台与需求视图**：共用组件（Modal/Table/Stepper/Drawer/Markdown/Empty/Spinner/Toast），主题 token 与深浅色适配，错误/空态/加载态齐全。
- **Agent 能力**：`pmdesk_query` 扩展项目/迭代/交付物/技能查询；`pmdesk_propose_action` 动作 16 → 20（新增 `create_project`、`create_iteration`、`assign_iteration`、`export_deliverable`）；会话 cwd 改为项目工作区；打开会话前物化技能；新增 `GET /session/skills` 调试端点。
- **内核**：新增 `services/{projects,iterations,deliverables,skills,zip,frontmatter}.mjs`；扩展 `db/repo/api/views/core/actions`；新增 7 张表字段与 `skill_imports` 表；新增索引与事务助手。
- **安装**：把三个 bundle 写回桌面 profile 的 `dsh.profile.bundles`，移除禁用项与 spike 条目；重启后验证工具、技能、槽位。

**修改既有行为**

- 迭代发布校验从「不超容量」扩展为「非空 + 不超容量 + 无阻断需求」，并锁定范围；新增关闭流转 `released → closed`。
- 项目创建从「仅画像编辑」扩展为「创建 + 编号 + 工作区 + 技能物化」。
- 技能从「agent bundle 内 runtime 注册」改为「技能库 + 项目绑定 + 目录物化」，DSH 通过 filesystem provider 发现。
- 需求工作台从「六页签平铺」改为「单需求工作台」；主工作台承载跨需求视图。
- 打开会话的客户端调用从无效的 `host.sessions.open` 改为 `uiWorkspace.openSession`。

## Impact

### 受影响能力

| 能力 | 改动类型 | 说明 |
| --- | --- | --- |
| `workbench-navigation` | ADDED | 左侧入口、主工作台六分区、槽位映射、状态恢复 |
| `project-iteration-management` | MODIFIED | 项目创建/编号/归档、迭代编辑/关闭/候选分配、说明书生成口径 |
| `knowledge-base` | MODIFIED | 交付物统一读模型、导出文件登记与预览/下载 |
| `ai-orchestration` | MODIFIED | 会话 cwd/物化、20 动作、查询工具扩展 |
| `access-control` | MODIFIED | 新动作权限、单用户角色模拟、导出/物化审计 |
| `specification-publishing` | MODIFIED | 迭代说明书 V1 确定性渲染、HTML/Markdown 导出、Word/PDF 延后 |

### 影响范围

- **代码**：`pmdesk-dsh/packages/kernel/src/server/*`、`pmdesk-dsh/bundles/pmdesk-agent/*`、`pmdesk-dsh/bundles/pmdesk-workbench/*`、`pmdesk-dsh/scripts/e2e.mjs`、`pmdesk-dsh/seed/`。
- **数据**：SQLite 增量迁移（新增列、索引、`skill_imports`）；存量项目首次开会话惰性物化；不改需求状态机与编号规则。
- **兼容**：现有 16 个动作、14 阶段、17 状态、提案闸门保持不变；已有测试基线（93 单测 / 44 e2e）必须全绿。
- **运行环境**：桌面 profile 需一次重启；数据目录仍为 `~/.dsh/pmdesk`。
- **不在本期**：Word/Excel/PDF、RICE/依赖图/拖拽排期/路线图、多用户鉴权与分享、模型密钥/成本看板、MCP 管理页、旧 `app/` 迁移。

## Out of Scope

- 多用户与成员可见性、访客分享链接。
- Word、Excel、PDF 导出。
- 模型凭据管理、成本看板、MCP 服务器管理界面。
- RICE 打分、依赖图、拖拽排期、容量模拟、路线图。
- 旧 `app/` 站点功能对齐与双轨运行。
- 项目模板（PRJ-06，P2）。

## 与既有变更的关系

`openspec/changes/2026-11-05-integrate-planning-skill-workbench/` 面向旧站点的「技能管理 / 项目技能绑定 / 需求描述固定区」，其目标已被本变更吸收并改为 DSH 插件实现。本变更不删除该目录，归档时在 `archive/` 中保留，并在其 `proposal.md` 顶部标注 superseded 指向本变更。
