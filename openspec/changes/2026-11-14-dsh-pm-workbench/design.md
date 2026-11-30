# 设计：DSH 原生产品经理工作台

> 关联：`proposal.md`、`tasks.md`、`docs/02-DSH插件产品设计方案.md`、`pmdesk-dsh/docs/specs/0001-dsh-native-workbench.md`

## 1. 上下文

- 运行时：DSH 桌面应用，Cordis Host + Web Client 插件；内核已有 SQLite（`node:sqlite`）、REST `/pmdesk/api`、14 阶段状态机、17 状态、编号、16 个封闭动作、提案闸门。
- 客户端：`pmdesk-workbench/client.js` 单文件，只可 `require('react')`；已注册 `main[pmdesk]`、`sidebar.panellist[pmdesk]`、`conversation.view[pmdesk]`、`tool.call.toolview[pmdesk_propose_action]`。
- 技能：13 个 prd-* 技能包（含 `bin/`、`assets/`、`examples/`）；DSH 有 filesystem skill provider，扫描 `<projectRoot>/.dsh/skills/<slug>/SKILL.md`。
- 运行态：桌面 profile 禁用了 pmdesk 四个条目，且 `dsh.profile.bundles` 未声明三个 bundle；当前会话无 `pmdesk_*` 工具、无 prd-* 技能。

## 2. 决策

### D1：主工作台放 `main[pmdesk]`，需求工作台留 `conversation.view[pmdesk]`

- **选择**：`main[pmdesk]` 承载项目/需求/迭代/交付物/技能/概览；`conversation.view[pmdesk]` 只承载单需求工作台。
- **备选**：全部塞进 `conversation.view`；或把每个分区注册成独立 `main` key。
- **理由**：`main` 是“应用主界面”，适合跨会话的项目与迭代管理；`conversation.view` 天然带 `sessionId`，适合按会话反查需求。两者共享 REST 与组件，不复制状态。
- **代价**：用户在两个界面之间切换需要一次点击；主面板无法直接聚焦 `conversation.view`（见 Q-001）。

### D2：技能用“项目目录物化 + filesystem provider”，不注册 runtime provider

- **选择**：技能包解压到 `<dataDir>/skill-packs/<pack>@<version>/`；项目绑定后整目录复制到 `<项目根>/.dsh/skills/<slug>/`；DSH filesystem provider 扫描并监听。
- **备选**：在 agent bundle 注册 `ctx.skills.registerProvider`，按 `cwd` 返回项目绑定技能。
- **理由**：
  1. `ctx.skills` 对“完整目录”按 cwd/scope/revision 缓存，跨 bundle 的 `invalidate()` 只对精确存活的注册生效，绑定变更后通知不可靠；
  2. filesystem provider 自带目录监听、`resourceBase` 与资源解析，技能脚本可在项目工作区直接运行；
  3. 技能资源（`bin/`、`assets/`）本来就需要落到项目目录，物化后无需再做路径映射。
- **代价**：每项目约 4MB 复制（`archify` 默认关闭）；技能更新需重新物化；外部手改不回写 DB。
- **缓解**：绑定保存后立即重物化；打开会话前幂等物化；提供「重新物化/修复」与 `/session/skills` 调试端点。

### D3：迭代排期资格放宽到“待开发”（`STATUS_INDEX >= 4`）

- **选择**：已确认、状态序号 ≥ 4、非关闭/丢弃/挂起、无未闭环建议、未属于其它迭代。
- **备选**：PRD 5.9 的“开发中及之后”（序号 ≥ 5）。
- **理由**：迭代规划发生在开发前；若要求“开发中”，规划时无法把需求放入迭代，与 PRD 5.10 的迭代规划流程矛盾。
- **代价**：与 PRD 5.9 字面不一致；列入 Q-002 待用户确认，默认按本决策实现。
- **影响**：`iterationDetail` 的候选/分配/发布校验、测试用例、界面提示文案。

### D4：交付物用统一读模型 + `exports` 落盘

- **选择**：`GET /projects/:id/deliverables` 聚合 8 类产物；导出统一写 `exports`（`file_path/size/sha256/status`）并落盘 `<项目根>/exports/`；下载走 `/exports/:id/download`。
- **备选**：为每类产物单独建表；或只在前端拼装。
- **理由**：现有 `knowledge()` 只聚合三类且无导出；单独建表会重复版本信息；前端拼装无法做权限、sha256 与审计。
- **代价**：读模型 SQL 变复杂；导出文件需要清理策略（P1）。
- **一致性**：列表读取实时聚合，不做物化视图；`exports` 记录生成失败原因。

### D5：迭代说明书用确定性模板，遵循 prd-assemble 模板契约

- **选择**：内核 `spec-template` 渲染 HTML + Markdown；版本记录 `skill_binding_id/slug/version` 与 `template_hash`；生成不调用模型、不执行包内脚本；草稿允许缺项，正式版要求缺项为空。
- **备选**：调用会话/模型生成；或直接复用需求说明书 HTML。
- **理由**：与 `ai-orchestration` 的“说明书必须用注册技能、不执行包内脚本”一致；确定性渲染可测试、可版本化；迭代说明书需要稳定的章节与需求索引。
- **代价**：模板表达力有限；Word/PDF 延后。
- **追溯**：`source_json` 记录每条需求引用的分析/说明书版本；需求新版本触发 `stale`。

### D6：本期导出仅 HTML / Markdown / JSON

- **选择**：需求分析、说明书、迭代说明书、澄清纪要支持 HTML/MD；原型支持 JSON；流程图支持 HTML。
- **备选**：直接做 Word/Excel/PDF。
- **理由**：DSH 插件内没有无头浏览器/Office 生成链路；先打通“生成-落盘-校验-下载-审计”，格式扩展只需加渲染器。
- **代价**：不满足 PRD 6.6 的 Word/Excel 首版范围；在 proposal 与设计文档中标注 P1。

### D7：单用户 + 角色模拟，不做成员鉴权

- **选择**：`x-pmdesk-role` 决定权限；`project_members` 仅记录；界面显示“本地角色模拟”。
- **备选**：接 DSH 用户体系做真实鉴权。
- **理由**：DSH 桌面当前是单用户；真实鉴权需要用户/会话/项目成员映射，超出本期；先保证门禁逻辑正确。
- **代价**：PRD 8 的“非成员不可见/访客只读”不满足；列入 P2。

### D8：会话 cwd = 项目根

- **选择**：`meta.cwd = <dataDir>/projects/<projectId>`；需求私有资料在 `requirements/<reqId>/`，产物在 `artifacts/`。
- **备选**：cwd 继续用 `dataDir` 根；或每个需求一个根。
- **理由**：filesystem provider 以 cwd 找 `<cwd>/.dsh/skills`；项目根让同项目需求共享技能，又按项目隔离；需求私有目录避免串用。
- **代价**：项目根需要 `.git` 或直接作为 projectRoot（provider 在无 `.git` 时用 cwd 本身）；需实测确认发现行为。

### D9：新增 4 个 Agent 动作，总 20 个

- **选择**：`create_project`、`create_iteration`、`assign_iteration`、`export_deliverable`；均为提案动作，有确定性 handler、diff、权限与门禁。
- **备选**：让 Agent 只查不写，项目/迭代全由 UI 操作。
- **理由**：用户要求“通过 DSH 推进工作台流程”；项目/迭代/分配/导出是高频流程节点，提案化后可审计、可回退。
- **代价**：动作枚举与 handler 增加；e2e 需覆盖。

### D10：ZIP 解析用 `node:zlib`，不引依赖

- **选择**：解析 EOCD → 中央目录 → 本地头 → `inflateRaw`（method 8）/ store（method 0）；拒绝加密、zip64、超限、危险路径。
- **备选**：`yauzl`/`adm-zip`；系统 `tar`。
- **理由**：DSH 宿主 Node 24 自带 zlib；不新增依赖；可精确控制安全校验。
- **代价**：需自写解析与测试；不支持 zip64/加密（技能包是标准 zip）。

## 3. 架构

### 3.1 模块

```
pmdesk-kernel/
  src/server/db.mjs            迁移、表、索引、事务
  src/server/repo.mjs          仓储（项目/迭代/需求/技能/导出）
  src/server/api.mjs           路由（if 链 + requireCan）
  src/server/views.mjs         读模型（overview/pool/iterationDetail/deliverables/skills）
  src/server/core.mjs          状态机、STAGES、ROLE_ACTIONS
  src/server/services/
    projects.mjs               创建/画像/归档/恢复/编号
    iterations.mjs             创建/编辑/分配/容量/发布/关闭/说明书
    deliverables.mjs           读模型/预览/导出
    skills.mjs                 导入/绑定/物化/启停
    zip.mjs                    ZIP 解析与安全校验
    frontmatter.mjs            SKILL.md frontmatter
    spec-template.mjs          既有需求说明书 + 迭代说明书模板
```

```
pmdesk-agent/index.js          工具、提示词、会话、物化调用、/session/skills
pmdesk-workbench/client.js     6 分区工作台 + 需求视图 + 组件
pmdesk-workbench/locale/*      中英文案
```

### 3.2 写路径

```
UI ──POST /projects──▶ api.requireCan('project.create') ──▶ projects.create()
   ──transaction──▶ projects 行 + counters + project_skills + 目录
   ──▶ audit + events

Agent ──pmdesk_propose_action(create_project)──▶ repo.createProposal(pending)
      ──用户确认──▶ applyProposal ──▶ 同一 projects.create()
```

### 3.3 读路径

- `GET /projects/:id/overview`：状态分布、完成率、停滞、当前迭代、最近事件、待确认提案。
- `GET /projects/:id/iterations/:iid`：迭代 + 需求 + 容量 + 阻断 + 说明书摘要。
- `GET /projects/:id/deliverables`：UNION 查询 + 过滤 + 分页。
- `GET /projects/:id/skills`：绑定 + 物化状态（目录存在、版本一致）。

### 3.4 打开会话时序

```
client: POST /session/open {requirementId}
kernel: 解析 requirement/project → mkdir 项目根 + requirements/<rid> + artifacts
      → skills.materialize(projectId)（幂等）
      → requirement_sessions 绑定（若无）
      → 返回 {sessionId, projectId, cwd, skillCount}
agent:  createAgent({sessionId, meta:{cwd}}) 或 resume
client: uiWorkspace.openSession(sessionId) → layout.selectPanel('conversation')
        → 提示切到 Pmdesk 标签
```

## 4. 数据迁移与兼容

- 迁移幂等：`ALTER TABLE` try/catch；`CREATE TABLE IF NOT EXISTS`；索引 `IF NOT EXISTS`。
- 存量数据：`projects` 无 `code` 的补 `PRJ-xxx`；`iterations` 无 `code` 的补 `ITR-xxx`；`skills` 空则 seed 导入。
- 旧技能注册（agent bundle runtime）保留一版作为兜底：若 `skills` 表为空且 seed 缺失，用 `skills.mjs` 元数据占位；不重复注册到 DSH，避免同名冲突。
- 旧 `knowledge()` 保留为兼容别名，内部调用 `deliverables` 读模型；`GET /projects/:id/knowledge` 标记 deprecated。
- 旧提案动作名不变；新增动作只追加，不改既有 enum 顺序（避免历史提案解析失败）。

## 5. 风险与缓解

| 风险 | 概率 | 影响 | 缓解 |
| --- | --- | --- | --- |
| filesystem provider 不扫描项目根 | 中 | 技能不出现 | 项目根建 `.dsh/skills`；`/session/skills` 验证；必要时在项目根放 `.git` 占位（不推荐，优先实测） |
| 物化后 DSH 技能缓存未刷新 | 中 | 会话看不到新技能 | 打开会话前物化；提示重启；调试端点确认 |
| ZIP 解析边界错误 | 中 | 导入失败/安全 | 专门测试：坏 EOCD、路径穿越、加密、超限、store/deflate |
| 读模型查询变慢 | 低 | 列表卡顿 | 索引 + 分页 + 单项目范围 |
| 主工作台单文件过大 | 高 | 维护困难 | 注释分区；组件化函数；后续拆模块 |
| profile 修改影响其它会话 | 中 | DSH 启动异常 | 只改 bundles/禁用项；保留回滚说明；先备份 profile |
| 迭代资格与 PRD 不一致 | 中 | 验收争议 | Q-002 待确认；默认待开发 |

## 6. 开放问题

| 编号 | 问题 | 默认处理 |
| --- | --- | --- |
| Q-001 | 主面板能否在 `uiWorkspace.openSession` 后直接聚焦 `conversation.view[pmdesk]` | 不能则停在 chat 并提示；视图内 `openView('chat')` 可返回 |
| Q-002 | 迭代排期资格是否按“待开发”而非 PRD 的“开发中” | 按待开发实现，待用户确认 |
| Q-003 | Word/Excel 导出何时做 | P1；本期导出记录预留 `format` |
| Q-004 | 每项目复制技能（约 4MB）是否可接受 | 是；archify 默认关闭，可全局停用 |
| Q-005 | 存量数据库无项目编号时如何补 | 迁移时按创建时间顺序补 `PRJ-xxx`，写事件 |
| Q-006 | 技能包更新后是否自动升级项目绑定 | 默认不自动；项目设置提供“更新到最新版” |

## 7. 回滚

- 代码：`git revert` 本次提交；数据库迁移为追加列/表，旧代码可忽略新列。
- 技能：删除 `~/.dsh/pmdesk/projects/*/.dsh/skills` 即可停止发现；`skills` 表保留元数据不影响旧流程。
- profile：恢复 `cordis.patch.yml` 的 disabled 列表与 `package.json` 的 bundles 快照；重启 DSH。
- 导出文件：删除 `exports` 记录与文件即可；不影响需求数据。
