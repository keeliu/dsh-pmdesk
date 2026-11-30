# 产品经理工作台（Pmdesk）DSH 插件产品设计方案

> 文档版本：v1.0  
> 日期：2026-11-14  
> 状态：已实施（M3，2026-11-15），待宿主重启验收  
> 适用实现：`pmdesk-dsh/`（`pmdesk-kernel` / `pmdesk-agent` / `pmdesk-workbench` 三个 bundle）  
> 关联文档：`docs/01-产品需求分析.md`（业务需求基线）、`openspec/project.md`、`openspec/changes/2026-11-14-dsh-pm-workbench/`

---

## 1. 文档定位

本文档是 Pmdesk 从「独立站点」改为「DeepSeek Harness（DSH）原生插件」后的整体产品与技术设计，覆盖项目、需求、迭代、交付物、技能五个域，兼顾当前已落地能力与后续分期。

- 第 2–6 章回答**产品要做什么**：用户、场景、信息架构、功能与流程。
- 第 7–13 章回答**系统怎么做**：架构、数据、接口、界面、技能编排、安全与性能。
- 第 14–16 章回答**如何验收与推进**：测试、分期、风险。

设计原则：

1. **会话是唯一对话入口**：需求推进由 DSH 会话中的 Agent 完成，工作台视图只读展示 + 按钮确认。
2. **写操作只有一个闸门**：所有持久化写入必须经过内核 `applyProposal`（UI 直接动作也走同一服务层，但 Agent 只能提案）。
3. **确定性的交给代码**：状态机、门禁、编号、优先级、容量、版本、模板渲染由内核执行；模型只负责分析与提案。
4. **复用 DSH 既有能力**：Agent 会话、工具、技能、MCP、动态脚本、主题 token、槽位系统，不另造一套。
5. **单一实现目标**：只考虑 DSH 插件形态，不考虑迁移到其它 AI 工具。

---

## 2. 背景与问题

旧版 `app/` 是 React + Express 的独立站点，部署在 Qoder Sites，数据在平台托管数据库。它把需求管理、AI 对话、产物预览拆成了多个页面与技术栈，导致：

1. **会话与业务数据割裂**：AI 在聊天里产出结论，需要人工复制到表单；提案、确认、状态推进缺少统一闸门。
2. **技能无法参与业务**：13 个 PRD 技能包只能手工安装到技能目录，无法按项目/环节绑定，也无法在需求推进时自动就位。
3. **多套鉴权与存储**：云端站点、对象存储、数据库各自一套，与 DSH 本地运行模型不匹配。
4. **管理与交付缺失**：项目创建、迭代规划、交付物导出只停留在需求文档，未落到可操作界面。

DSH 提供了 Agent 会话、工具、技能、槽位、MCP 与本地工作区，正好可以把「对话 + 数据 + 产物」收进一个插件：工作台负责结构化数据与确定性流程，会话负责分析与建议，技能负责方法论与文档组装。

---

## 3. 目标与非目标

### 3.1 产品目标

| 编号 | 目标 | 度量 |
|---|---|---|
| G1 | 产品经理在一个 DSH 窗口内完成需求全流程 | 登记→确认→分析→评审→发版，无需切换外部工具 |
| G2 | 项目、迭代、交付物可管理 | 项目四步创建、迭代容量与发布、交付物可预览导出 |
| G3 | 技能可被业务使用 | 13 个内置技能可见、可导入、可按项目与环节绑定 |
| G4 | AI 结论可控可追溯 | 100% 写操作经提案确认；事件与审计可查 |
| G5 | 与 DSH 体验一致 | 沿用宿主主题、槽位、会话与快捷键；无 iframe、无第二套 UI 框架 |

### 3.2 本期非目标

- Word / Excel / PDF 导出（P1；本期 HTML / Markdown / JSON）。
- 多用户真实鉴权、项目成员可见性、分享链接（P2；本期本地单用户 + 角色模拟）。
- 模型密钥管理、成本看板、MCP 管理界面（交给 DSH / P2）。
- RICE 打分、依赖图、拖拽排期、路线图、容量模拟（P1）。
- 旧 `app/` 站点迁移与双轨运行（冻结，仅作参考）。

---

## 4. 用户与角色

| 角色 | 代码 | 主要职责 | 本期能力 |
|---|---|---|---|
| 产品经理 | `pm` | 登记、澄清、确认、评审发起、迭代规划、交付物导出 | 全部业务动作 |
| 评审人 | `reviewer` | 评审、签署、提出建议 | 评审与建议，不能确认需求/发布 |
| 开发人员 | `developer` | 技术评审、开发中→待测试、测试回退 | 受限状态推进 |
| 管理员 | `admin` | 项目、成员、技能包、例外处理 | 全部 + 项目归档/技能导入 |

**本地信任模型**：DSH 以单用户运行，角色通过请求头 `x-pmdesk-role` 模拟，用于验证门禁与权限；不是安全边界。成员表仅记录与展示，不做可见性拦截。真实多用户鉴权列入 P2，并在界面标注「本地角色模拟」。

---

## 5. 信息架构

### 5.1 三层结构（沿用 PRD 2.6）

```
DSH 左侧栏
└─ Pmdesk（sidebar.panellist）
   └─ 主工作台（main[pmdesk]）
      ├─ 概览
      ├─ 项目       项目列表 / 四步新建 / 项目设置
      ├─ 需求       待澄清箱 + 需求池 / 登记 / 过滤
      ├─ 迭代       迭代列表 / 迭代详情 / 迭代说明书
      ├─ 交付物     统一产物列表 / 预览 / 导出
      └─ 技能       技能库 / 项目×环节绑定 / 导入

DSH 会话（conversation）
└─ 会话视图条
   ├─ 对话（chat）        Agent 对话、工具卡片、提案卡片
   └─ Pmdesk（conversation.view[pmdesk]）
        需求头 / 五环节条 / 产物 / 提案 / 事件 / 门禁
```

### 5.2 槽位映射

| 界面 | DSH 槽位 | 说明 |
|---|---|---|
| 左侧插件入口 | `sidebar.panellist` | 已有，`id=pmdesk`、`order=20`、`Icon` |
| 主工作台 | `main`（key `pmdesk`） | 由 Navigator 升级为 Workbench |
| 需求工作台 | `conversation.view`（`id=pmdesk`） | 已有，按 `sessionId` 反查需求 |
| 提案卡片 | `tool.call.toolview`（key `pmdesk_propose_action`） | 已有，两步确认 |
| 全局技能设置 | `settings.section`（`id=pmdesk`） | 新增 |

### 5.3 状态恢复

- 当前分区、项目、迭代、筛选、滚动位置写入 `localStorage`（键 `pmdesk.workbench.v1`）。
- 切换项目后恢复该项目上次分区与筛选；重新打开 DSH 恢复到上次项目。
- 需求工作台滚动位置按需求 id 记录，切换需求不串用。

---

## 6. 功能设计

### 6.1 项目域

**列表**

- 卡片/表格两种视图；字段：名称、编号 `PRJ-001`、编制单位、负责人、需求数、进行中迭代、最近访问。
- 搜索（名称/编号）、排序（最近访问/创建时间/名称）、「显示已归档」开关。
- 空态：欢迎卡 + 「新建项目」+「导入技能包」。

**新建向导（四步）**

1. 基本信息：名称、编制单位、背景、目标（多行）。
2. 组织人员：项目负责人、成员（记录）、涉及部门。
3. 系统范围：涉及应用清单（名称/说明）、企业范围。
4. 交付约定：评审节奏、文档模板、约定说明。
- 任一步可「保存草稿」（localStorage），再次进入回到原步骤并回填。
- 提交后：生成 `PRJ-<3位>` 编号 → 创建项目 → 建工作区目录 → 写入默认技能绑定 → 物化技能 → 设为当前项目。
- 名称重复拒绝；编号由系统生成，不手工输入。

**项目设置**

- 画像编辑：四步字段可改，保存生成画像版本并列出受影响需求（复用 `project_versions` 机制；本期至少记录 `updated_at` 与事件）。
- 成员：列表 + 添加/移除（仅记录，不鉴权）。
- 归档：`admin` 可归档/恢复；归档项目默认不出现在列表与切换器，需求只读。

**项目切换**

- 顶部下拉，最近访问排序；切换后恢复分区与筛选；不存在的项目显示空态而不是报错。

### 6.2 需求域

保留现有能力：登记（进待澄清箱）、澄清（≤4 问、每题 2–4 选项）、确认入池（分配 `REQ-<项目号>-<流水>`）、14 阶段推进/回退、评审、建议闭环、变更处理、批量推进、关联需求。

**列表**

- 双分组：待澄清箱（`需求调研中`）/ 需求池（其余状态）。
- 过滤：状态、环节、迭代、负责人、关键词；分页 20/100。
- 行操作：打开会话、分配迭代、查看详情、推进（按门禁显示可用/不可用原因）。
- 批量：勾选后批量推进（沿用 `advance-batch`），显示逐条结果。

**详情（需求工作台）**

- 头部：编号/标题/状态 chip/负责人/迭代/优先级/「对话」按钮。
- 五环节条：需求澄清 / 需求分析 / 原型输出 / 需求评审 / 需求调整；当前环节高亮，未达环节置灰并给出原因。
- 产物：分析版本、原型、说明书、流程图。
- 提案：待确认提案（确认/放弃，两步）；事件时间线；门禁提示；角色可用动作。
- 写操作仍由会话 Agent 提案，视图只做确认/放弃。

### 6.3 迭代域

**列表**

字段：名称、编号 `ITR-001`、起止、容量、状态（planning/released/closed）、需求数、已完成数、承诺完成率、负责人。

**新建 / 编辑**

- 名称、目标、起止、容量（人日）、负责人；`planning` 状态可编辑。
- 起止重叠仅提示不阻断；容量必须 > 0。
- 编号按项目递增，不手工输入。

**详情**

- 容量卡：容量、已计划（Σ 估算人日）、剩余、超限警告。
- 需求表：编号、标题、状态、负责人、估算、里程碑；支持移出。
- 候选需求弹窗：未分配、可排期需求，多选加入。
- 发布：校验非空、未超容量、无阻断（已关闭/已丢弃需求）；通过后 `released`，锁定范围。
- 关闭：`released → closed`；关闭后历史可查，不可再排期。
- 迭代说明书：生成/预览/发布/下载，见 6.4。

**排期资格（显式决策 D3）**

需求需同时满足：

1. 已确认（有 `REQ-` 编号）；
2. 状态序号 ≥ `待开发`（`STATUS_INDEX >= 4`）；
3. 状态不是已关闭/已丢弃/挂起；
4. 无未闭环评审建议；
5. 当前不属于其它迭代。

> PRD 5.9 写「开发中及之后才可排期」。本设计放宽到「待开发」，否则无法在开发前完成迭代规划。该差异已列入 `design.md` 的待确认项。

### 6.4 交付物域

**统一读模型**

| 类型 | 来源 | 粒度 |
|---|---|---|
| `clarification` | `requirements.clarification_json` | 需求 |
| `analysis` | `requirement_versions` | 需求 × 版本 |
| `prototype` | `prototypes` | 需求 × 版本 |
| `spec` | `specs` | 需求 × 版本 |
| `spec_html` | `specs.html` | 需求 × 版本 |
| `flowchart` | `flowcharts` | 需求 × 分析版本 |
| `iteration_spec` | `iteration_specs` | 迭代 × 版本 |
| `export` | `exports` | 导出文件 |

**列表与详情**

- 过滤：类型、项目、需求、迭代、关键词、时间范围；分页 20/100。
- 详情抽屉：类型、归属需求/迭代、版本、状态、生成时间、技能 slug/版本、缺失项、stale 标记。
- 预览：
  - 说明书/迭代说明书/需求分析：服务端返回 Markdown，客户端轻量渲染（标题/列表/表格/代码/链接）。
  - 说明书 HTML、流程图、迭代说明书 HTML：`GET /specs/:id/html`、`/flowcharts/:id/html`、`/iteration-specs/:id/html`，新标签页打开（`inline` + CSP，不用 iframe）。
  - 原型：显示页面/组件摘要与版本元数据；完整预览打开 JSON 或后续接原型 HTML（P1）。
  - 澄清纪要：结构化展示。

**导出**

- 支持格式：`html`、`markdown`、`json`（按类型限制）。
- 流程：生成内容 → 写 `exports` 记录 → 落盘 `<projectRoot>/exports/<exportId>-<name>.<ext>` → 计算 size/sha256 → 返回下载地址。
- 下载：`GET /exports/:id/download`，`Content-Disposition: attachment`，校验路径与记录一致，写下载审计。
- 文件名净化：仅保留中英文、数字、`-`、`_`，长度 ≤ 120。
- Word/Excel 待 P1；本期导出记录中标注 `format`，为后续扩展留位。

### 6.5 技能域

**技能库**

- 13 个内置技能（来自 `seed/qoder-prd-skill-pack-v1.3.1.zip`）+ 用户导入技能。
- 字段：名称、slug、版本、所属包、环节、启用、描述、资源状态（完整/缺失）。
- 全局启用/停用：停用后任何项目不可绑定；已物化的项目在下次打开会话时移除。

**导入**

- 选择 zip → 服务端校验 → 解压到 `skill-packs/<pack>@<version>/` → 解析每个 `SKILL.md` frontmatter → upsert 技能。
- 同名同版本重复导入：覆盖资源、更新元数据；不同版本并存时以 slug 最新版为默认，绑定保留历史版本引用。
- 导入记录写 `skill_imports`（包名/版本/文件名/大小/技能数/详情）。
- 失败原因明确：不是 zip、无 SKILL.md、路径不安全、超限、加密/zip64。

**项目绑定**

- 矩阵：行=技能，列=5 环节（clarify/analysis/prototype/review/spec），单元格勾选。
- 行级启用 + 环节多选；`prd-pipeline` 默认全环节。
- 保存：全量替换 `project_skills`（事务），然后重新物化。
- 默认绑定：见附录 B；`archify` 默认关闭（16.6MB，用户按需开启）。

**物化**

- 目标：`<projectRoot>/.dsh/skills/<slug>/`，整目录复制（含 `bin/`、`assets/`、`examples/`）。
- 由 DSH filesystem skill provider 自动发现与监听；项目会话的 `cwd` 指向项目根，因此技能只在该项目可见。
- 解绑/停用：删除目标目录；技能文件被外部修改不回写 DB，以 DB 为准。
- 「重新物化」按钮：清空并重建，返回复制数量与总大小。

### 6.6 概览

- 17 状态分布（横向条形）。
- 完成率（全国推广中 + 已关闭 / 总数）。
- 停滞 > 7 天需求列表（可点开）。
- 当前迭代进度卡（需求数/完成率/容量）。
- 最近事件（10 条）与待确认提案（5 条）。
- 快捷入口：登记需求、新建迭代、导入技能、导出周报（P1）。

### 6.7 关键流程

**流程 A：从零到需求确认**

```
新建项目（四步） → 建工作区 + 默认技能物化
  → 登记需求（待澄清箱，无编号）
  → POST /session/open（pmdesk-<reqId>，cwd=项目根）
  → 客户端 uiWorkspace.openSession + 切到会话
  → Agent 用 prd-discovery/grill-me 澄清 → 提案 update_clarification
  → 用户确认 → 提案 confirm_requirement
  → applyProposal 分配 REQ-xxx 并写入需求池
```

**流程 B：迭代规划与发布**

```
需求池筛选（待开发及之后、未排期）
  → 新建迭代（名称/起止/容量）
  → 候选需求弹窗 → 分配（校验资格/无未闭环建议）
  → 容量卡检查（Σ 估算人日 ≤ 容量）
  → 生成迭代说明书（草稿允许缺项）
  → 发布迭代（非空、不超容量、无阻断）→ released
  → 关闭（released → closed）
```

**流程 C：交付物导出**

```
交付物列表 → 选择类型/版本 → 预览
  → 导出（html/md/json）→ 内核渲染 → 写文件 + sha256
  → exports 记录 → 下载 → 审计
```

---

## 7. 架构设计

### 7.1 总体架构

```
┌──────────────────────────── Web 客户端 ────────────────────────────┐
│ pmdesk-workbench/client.js（单文件 React，槽位注册）               │
│  main[pmdesk]  Workbench   conversation.view[pmdesk]  RequirementView │
│  sidebar.panellist  settings.section  tool.call.toolview             │
└───────────────▲──────────────────────────────────▲──────────────────┘
                │ fetch /pmdesk/api                │ host.call 服务
┌───────────────┴──────────────────────────────────┴──────────────────┐
│                       DSH 宿主（Cordis）                             │
│  webServer  tools  skills  sessions  agentLoop  systemPrompt         │
└───────▲──────────────────────▲──────────────────────────────────────┘
        │                      │
┌───────┴────────┐   ┌─────────┴──────────┐   ┌──────────────────────┐
│ pmdesk-kernel  │   │ pmdesk-agent       │   │ 文件系统              │
│ SQLite + REST  │   │ 3 工具 + 提示词     │   │ ~/.dsh/pmdesk/...     │
│ 领域服务/读模型 │   │ 会话打开/技能物化   │   │ 项目根/.dsh/skills    │
└────────────────┘   └────────────────────┘   └──────────────────────┘
```

### 7.2 三个 bundle 的职责

**`pmdesk-kernel`（Host）**

- 数据库迁移与连接（`node:sqlite`）。
- 领域服务：项目、需求、迭代、交付物、技能、ZIP、frontmatter。
- REST `/pmdesk/api`（Node `http` 适配）。
- 文件：技能包仓库、项目工作区、导出文件。
- 交付物读模型与导出渲染。
- 唯一写闸门 `applyProposal` 与直接动作服务。

**`pmdesk-agent`（Host）**

- 注册 3 个工具：`pmdesk_propose_action`、`pmdesk_query`、`pmdesk_intake`。
- 系统提示：工作台规则、写操作走提案、一次一步。
- 会话：`pmdesk-<reqId>`、`meta.cwd=<项目根>`、`requirement_sessions` 绑定。
- 打开会话前调用内核物化服务。
- `GET /pmdesk/api/session/skills?requirementId=` 调试端点（列出当前 cwd 下 DSH 可见技能）。

**`pmdesk-workbench`（Web）**

- 注册 5 个槽位；单文件 React；不引第三方 UI 库。
- 所有网络请求走 `/pmdesk/api`；状态存 localStorage。
- 只读展示 + 明确按钮；不直接访问数据库。

### 7.3 数据流与写闸门

```
UI 按钮 ──REST──▶ api.mjs ──▶ 领域服务 ──▶ transaction ──▶ audit + events
Agent 工具 ──▶ repo.createProposal(pending) ──▶ 卡片/视图确认
                                   └─▶ applyProposal ──▶ 领域 handler ──▶ audit + events
```

- Agent 工具只创建提案，不直接写业务表。
- UI 的确定性动作（新建项目、分配迭代等）可直接调服务，但仍经过同一服务层的权限与校验；不绕过 `applyProposal` 的规则（提案动作与 UI 动作共用 handler）。
- 每个写操作记录：操作人、时间、对象、前后状态、来源（ui/agent）、会话/提案 id。

### 7.4 会话与工作区

- 会话 id：`pmdesk-<requirementId>`；元数据 `{cwd: <dataDir>/projects/<projectId>}`。
- 项目根目录即 Agent 工作目录，保证：
  - `.dsh/skills/<slug>/` 被 DSH filesystem provider 发现；
  - Agent 生成的脚本/图表写入 `artifacts/`，不污染源码仓库；
  - 需求私有资料放 `requirements/<reqId>/`。
- 打开顺序：建目录 → 物化技能 → 绑定会话 → create/resume → 返回 `{sessionId, projectId, cwd, skillCount}`。
- 客户端打开会话：`ctx.get('uiWorkspace').openSession(sessionId)` → `layout.selectPanel('conversation')`；由于主面板无法直接聚焦 `conversation.view[pmdesk]`，打开后停在 `chat` 并提示「切到顶部 Pmdesk 标签」。视图内「对话」按钮调用 `openView('chat','')`。

### 7.5 技能发现机制（决策 D2）

**方案**：不注册 runtime provider，改为「项目目录物化 + DSH filesystem provider」。

- 理由：
  1. `ctx.skills` 对完整目录有缓存，跨 bundle 的 `invalidate()` 通知不可靠；
  2. filesystem provider 自带目录监听、资源基路径与 `SKILL.md` 解析；
  3. 技能脚本需要在项目工作区运行，物化后路径自然可用。
- 代价：每项目约 4MB 复制（`archify` 默认关闭）；技能更新需重新物化。
- 兜底：`skills` 表为权威元数据；物化失败时保留绑定并标记「待修复」，下次打开会话重试。

### 7.6 扩展点

| 需求 | 扩展方式 |
|---|---|
| 新技能 | 导入 zip；无需改代码 |
| 新交付物类型 | `deliverables` 读模型加分支 + 导出渲染器 |
| Word/Excel | 新增导出渲染器与 `format`，不改编排 |
| MCP 工具 | 由 DSH 会话直接调用，工作台不代理 |
| 模型/成本 | P2 接 DSH 模型与调用记录，不在本期 |

---

## 8. 数据设计

### 8.1 存储位置

```
~/.dsh/pmdesk/
  workbench.db                     # node:sqlite
  skill-packs/<pack>@<version>/    # 技能包原始资源
  projects/<projectId>/
    .dsh/skills/<slug>/            # 物化技能（DSH 发现）
    requirements/<reqId>/          # 需求私有资料
    artifacts/                     # 图表/脚本产物
    exports/                       # 导出文件
```

`PMDESK_DATA_DIR` 可覆盖根目录；`WORKBENCH_DB` 可覆盖数据库路径。

### 8.2 核心表

**既有（保留）**：`users`、`projects`、`project_members`、`iterations`、`requirements`、`requirement_versions`、`prototypes`、`specs`、`flowcharts`、`reviews`、`annotations`、`suggestions`、`changes`、`events`、`notifications`、`chat_messages`、`proposals`、`skills`、`project_skills`、`llm_calls`、`audits`、`share_links`、`exports`、`settings`、`counters`、`dependencies`、`similarity_ignores`、`iteration_specs`、`batch_operations`、`project_messages`、`project_proposals`、`requirement_sessions`、`project_cost`。

**本期新增/扩展**

| 表 | 字段 | 说明 |
|---|---|---|
| `projects` | `type`、`archived_at`、`last_opened_at` | 项目类型、归档、最近访问 |
| `iterations` | `updated_at`、`released_at`、`closed_at`、`owner_id` | 迭代生命周期 |
| `skills` | `content`、`stages_json`、`pack`、`pack_version`、`resource_dir`、`metadata_json`、`source`、`updated_at` | 技能正文/环节/资源 |
| `project_skills` | `updated_at`、`materialized_version` | 绑定与物化状态 |
| `exports` | `title`、`kind`、`requirement_id`、`iteration_id`、`file_path`、`size`、`sha256`、`status`、`error`、`updated_at` | 导出文件 |
| `iteration_specs` | `published_at`、`stale_reason` | 发布与过期原因 |
| `skill_imports`（新） | `id`、`pack_name`、`pack_version`、`file_name`、`file_size`、`skill_count`、`detail_json`、`created_by`、`created_at` | 导入记录 |

### 8.3 索引

```sql
CREATE INDEX IF NOT EXISTS idx_requirements_project_status ON requirements(project_id, status);
CREATE INDEX IF NOT EXISTS idx_requirements_iteration ON requirements(iteration_id);
CREATE INDEX IF NOT EXISTS idx_events_requirement_time ON events(requirement_id, created_at);
CREATE INDEX IF NOT EXISTS idx_exports_project_time ON exports(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_project_skills_project ON project_skills(project_id);
CREATE INDEX IF NOT EXISTS idx_iteration_specs_iteration_version ON iteration_specs(iteration_id, version);
```

### 8.4 迁移策略

- 新表用 `CREATE TABLE IF NOT EXISTS`；新列追加到 `KERNEL_COLUMNS`，逐条 `ALTER TABLE ... ADD COLUMN` + try/catch（列已存在忽略）。
- 迁移在 `ensureBootstrap()` 内执行，幂等；失败记录日志并抛出，不静默降级。
- 新增 `transaction(fn)`：`BEGIN` / `COMMIT` / `ROLLBACK`，供项目创建、绑定保存、发布等复合写使用。
- 首次启动：
  1. 若 `skills` 为空且有 seed zip → 导入；
  2. 若仍为空 → 用 `skills.mjs` 元数据占位（`resource_dir` 为空，标记「资源缺失」）；
  3. 已有项目在首次开会话时惰性物化。

### 8.5 编号与生命周期

| 对象 | 规则 | 时机 |
|---|---|---|
| 项目 | `PRJ-<3位>`，全局递增 | 创建时 |
| 迭代 | `ITR-<3位>`，按项目递增 | 创建时 |
| 需求 | `REQ-<项目号>-<流水>`，项目内递增 | **确认入池时** |
| 导出 | `EXP-<yyyymmddHHMMSS>-<4位随机>` | 导出时 |
| 说明书版本 | `<需求或迭代> v<N>` | 生成时 `max+1` |

迭代状态：`planning → released → closed`。需求状态沿用 17 状态与 14 阶段，不改状态机。

### 8.6 迭代说明书

- 生成模式：`draft`（允许缺项）/ `formal`（要求全部纳入需求有分析版本与已发布说明书）。
- 版本：`version = max+1`；`source_json` 记录每条需求引用的分析/说明书版本。
- 缺失项：`missing_json`（需求编号 + 原因）；发布要求为空。
- 过期：需求产生新版本后，已有迭代说明书标记 `stale=1`、`stale_reason`；不自动合并。
- 发布会：`status='published'`、`published_at`；发布后只读。
- 渲染：内核确定性模板（HTML + Markdown），使用项目绑定的 `prd-assemble` 技能模板契约与版本号；不调用模型，不执行包内脚本。

---

## 9. 接口设计

### 9.1 约定

- 基址：`/pmdesk/api`；请求头 `x-pmdesk-role`（默认 `pm`）。
- 请求/响应 `application/json`；分页参数 `limit`（默认 20，上限 100）、`offset`。
- 成功：`200`/`201`，响应体为资源或 `{items,total}`。
- 失败：`{error, code, details?}`；`400` 参数/门禁、`403` 权限、`404` 不存在、`409` 冲突（编号重复/已发布）、`422` 业务规则（容量/缺项）。
- 错误码稳定，前端据此显示文案。

### 9.2 路由清单

**项目**

| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/projects?includeArchived=&keyword=&limit=&offset=` | 列表 + 计数 | 登录 |
| POST | `/projects` | 四步创建，返回项目 + 默认绑定 | `project.create` |
| GET | `/projects/:id` | 详情 + 计数 | 登录 |
| PUT | `/projects/:id/profile` | 编辑画像 | `project.edit` |
| POST | `/projects/:id/archive` / `/restore` | 归档/恢复 | `project.archive` |

**需求**

| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/projects/:id/requirements?status=&stage=&iterationId=&keyword=` | 双分组/过滤 | 登录 |
| POST | `/projects/:id/requirements` | 登记（无编号） | `requirement.create` |
| GET | `/requirements/:id/workbench` | 工作台聚合 | 登录 |
| POST | `/requirements/:id/iteration` | `{iterationId|null}` | `iteration.assign` |
| POST | `/actions` | 16+4 动作统一入口（既有） | 按动作 |

**迭代**

| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/projects/:id/iterations` | 列表 + 进度 | 登录 |
| POST | `/projects/:id/iterations` | 新建 | `iteration.create` |
| GET | `/projects/:id/iterations/:iid` | 详情（容量/需求/缺失） | 登录 |
| PUT | `/projects/:id/iterations/:iid` | 编辑（planning） | `iteration.edit` |
| GET | `/projects/:id/iterations/:iid/candidates` | 可分配需求 | 登录 |
| POST | `/projects/:id/iterations/:iid/release` | 发布 | `iteration.publish` |
| POST | `/projects/:id/iterations/:iid/close` | 关闭 | `iteration.close` |
| GET/POST | `/projects/:id/iterations/:iid/spec` | 读取/生成说明书 | `iteration.publish` |
| POST | `/iteration-specs/:id/publish` | 发布说明书 | `iteration.publish` |
| GET | `/iteration-specs/:id/html` / `/markdown` | 预览/下载 | 登录 |

**交付物**

| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/projects/:id/deliverables?kind=&requirementId=&iterationId=&keyword=` | 统一列表 | `deliverable.view` |
| GET | `/projects/:id/deliverables/summary` | 类型计数 | 登录 |
| GET | `/deliverables/:kind/:id` | 详情/预览数据 | `deliverable.view` |
| POST | `/deliverables/:kind/:id/export` | `{format}` 生成文件 | `deliverable.export` |
| GET | `/exports/:id/download` | 下载 | `deliverable.export` |
| GET | `/specs/:id/html` | 说明书 HTML（既有） | 登录 |
| GET | `/flowcharts/:id/html` | 流程图 HTML | 登录 |

**技能**

| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/skills?keyword=&enabled=` | 技能库 | 登录 |
| POST | `/skills/import` | `{filename,dataBase64}` | `skill.import` |
| PATCH | `/skills/:id` | 全局启用/停用 | `skill.manage` |
| GET | `/projects/:id/skills` | 绑定 + 物化状态 | 登录 |
| PUT | `/projects/:id/skills` | 全量保存绑定 | `skill.bind` |
| POST | `/projects/:id/skills/materialize` | 重新物化 | `skill.bind` |
| GET | `/session/skills?requirementId=` | 调试：DSH 可见技能 | 登录 |

**其它**

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 状态 + 版本 + 数据目录 |
| GET | `/meta` | 状态/环节/动作/技能环节枚举 |
| GET | `/projects/:id/overview` | 概览聚合 |
| GET | `/sessions/:sid/requirement` | 会话反查需求（既有） |
| POST | `/session/open` | 打开/复用会话（既有，扩展） |

### 9.3 关键响应示例

```json
// GET /projects?limit=20
{
  "items": [
    {
      "id": "p_...",
      "code": "PRJ-001",
      "name": "客户中心",
      "type": "product",
      "ownerOrg": "产品部",
      "requirementCount": 12,
      "activeIteration": {"id": "it_...", "name": "2026-Q4 迭代 1"},
      "lastOpenedAt": "2026-11-14T12:00:00.000Z",
      "archivedAt": null
    }
  ],
  "total": 1
}
```

```json
// GET /projects/:id/iterations/:iid
{
  "iteration": {
    "id": "it_...", "name": "2026-Q4 迭代 1", "code": "ITR-001",
    "goal": "完成客户中心首版", "startDate": "2026-11-01",
    "endDate": "2026-11-30", "capacityDays": 40,
    "status": "planning", "ownerId": "u_..."
  },
  "requirements": [
    {"id": "r_...", "code": "REQ-001-0001", "title": "客户检索", "status": "待开发",
     "estimateDays": 5, "ownerId": "u_...", "milestones": []}
  ],
  "plannedDays": 12,
  "remainingDays": 28,
  "overCapacity": false,
  "blockers": [],
  "spec": {"id": "is_...", "version": 2, "status": "draft", "stale": false,
           "missing": [{"requirementId": "r_...", "reason": "缺少分析版本"}]}
}
```

```json
// GET /projects/:id/deliverables
{
  "items": [
    {"kind": "spec", "id": "s_...", "title": "REQ-001-0001 需求分析说明书",
     "requirementId": "r_...", "requirementCode": "REQ-001-0001",
     "version": 3, "status": "published", "updatedAt": "2026-11-13T09:00:00.000Z",
     "skillSlug": "prd-assemble", "skillVersion": "1.3.1"}
  ],
  "total": 1
}
```

---

## 10. 界面设计

### 10.1 视觉规范

- 颜色：只用 `--dsw-alias-bg-base`、`bg-layer-1`、`bg-layer-2`、`border-l1`、`border-l2`、`brand-primary`、`label-primary`、`label-secondary`、`state-error-primary`、`state-success-primary`、`state-warn-primary`、`state-idle-primary`。
- 字体：继承宿主；正文 13/14px；标题 16/18px；不用外部字体。
- 间距：4/8px 栅格；卡片圆角 8px；阴影仅用宿主层级色，不加外部阴影。
- 图标：16px 内联 SVG，`currentColor`；不引图标库。
- 深浅色：自动适配；不使用硬编码 hex。
- 动效：仅 120–160ms 透明度/位移；`prefers-reduced-motion` 关闭。

### 10.2 主工作台布局

```
┌──────────────────────────────────────────────────────────────┐
│ Pmdesk   [项目切换 ▾]   [角色 ▾]   [搜索…]        [+ 新建]  │
├────────────┬─────────────────────────────────────────────────┤
│ 概览        │                                                 │
│ 项目        │                 内容区                          │
│ 需求   12   │                                                 │
│ 迭代    3   │                                                 │
│ 交付物  28  │                                                 │
│ 技能   13   │                                                 │
└────────────┴─────────────────────────────────────────────────┘
```

- 左侧 200px；窄屏（<960px）折叠为顶部标签。
- 内容区最大宽度 1200px，列表可横向滚动。
- 顶部固定，内容区独立滚动。

### 10.3 关键组件

| 组件 | 用途 | 要点 |
|---|---|---|
| `Modal` | 新建项目、导入、候选需求、确认 | 焦点陷阱、Esc、`aria-modal`、遮罩点击关闭 |
| `Table` | 需求/迭代/交付物/技能 | 表头吸顶、空态、行 hover、键盘可达 |
| `Stepper` | 四步项目向导 | 步骤可回退、草稿提示 |
| `Drawer` | 交付物详情/预览 | 右侧滑出、宽度 480、Esc 关闭 |
| `Markdown` | 说明书/分析预览 | 标题/列表/表格/代码/链接；链接 `target=_blank` |
| `Empty` / `Spinner` / `Toast` | 空态/加载/反馈 | 错误 `aria-live=polite`，Toast 3s 自动消失 |
| `Btn` / `Chip` / `Section` / `Notice` | 复用既有 | 不改视觉语言 |

### 10.4 需求工作台

- 头部：编号（等宽）、标题、状态 chip、负责人、迭代、优先级、按钮「对话」。
- 环节条：5 段；当前高亮；未达环节灰色 + tooltip 原因。
- 左 60% 产物与提案，右 40% 事件/门禁/动作（窄屏纵向堆叠）。
- 提案卡：标题、动作名、摘要、diff（字段级）、「确认写入」「放弃」；确认需二次点击（armed）。
- 事件：时间线，按日分组；只读。

### 10.5 可访问性与错误

- 所有交互元素可 Tab 聚焦，焦点环用 `brand-primary`。
- Modal/Drawer 打开时焦点移入，关闭后还原。
- 表单错误就地显示 + `role=alert`；提交按钮 loading 禁用。
- 技能物化失败、导出失败、容量超限给出可操作提示，不只报错码。

---

## 11. 技能与 AI 编排

### 11.1 环节与技能

| 环节 | 默认技能 |
|---|---|
| 需求澄清 `clarify` | prd-discovery、grill-me、grilling、prd-profile |
| 需求分析 `analysis` | prd-context、prd-analysis、prd-visuals、prd-design-spec、archify（可选） |
| 原型输出 `prototype` | prd-prototype、prd-design-spec |
| 需求评审 `review` | prd-quality |
| 说明书 `spec` | prd-assemble |
| 全流程 `pipeline` | prd-pipeline |

### 11.2 Agent 提示词要点

1. 写操作只能调用 `pmdesk_propose_action`；提案在用户确认前不写库。
2. 状态机、门禁、编号、优先级、容量、版本由代码执行；模型只给建议。
3. 先 `pmdesk_query` 读取当前项目/需求/环节，再决定下一步；一次只推进一个环节。
4. 澄清一次最多 4 个问题，每题 2–4 个选项。
5. 确认前明确说明「确认后才会写库」。
6. 项目技能已物化到 `.dsh/skills`；需要方法论时调用对应技能。
7. 项目/迭代/交付物是只读上下文，不要臆造编号。
8. 工作台在会话顶部 Pmdesk 视图；用 `openView` 切回对话。

### 11.3 工具

**`pmdesk_propose_action`**

- 入参：`requirementId?`、`action`（20 个枚举）、`payload`、`summary`。
- 行为：校验动作/参数/权限 → 计算 diff → 创建提案（status=pending, source=agent, session_id）→ 返回 proposalId。
- 门禁未通过时返回 `{error, code, details}`，不创建提案。

**`pmdesk_query`**

- kind：`projects`、`project`、`requirements`、`requirement`、`iterations`、`iteration`、`deliverables`、`skills`、`proposals`、`events`、`meta`。
- `requirementId` 可省略，按会话绑定解析；默认只返回摘要字段，详情按需。

**`pmdesk_intake`**

- 入参：`title`、`sourceText`、`projectId`。
- 行为：进待澄清箱（无编号），返回 requirementId。

### 11.4 新增动作

| 动作 | 入参 | 结果 |
|---|---|---|
| `create_project` | 四步字段 | 创建项目 + 编号 + 默认绑定 + 物化 |
| `create_iteration` | 名称/目标/起止/容量 | 创建迭代 + 编号 |
| `assign_iteration` | 需求 id + 迭代 id/null | 分配/移出 + 资格校验 |
| `export_deliverable` | 类型/id/格式 | 生成文件 + exports 记录 |

### 11.5 MCP 与动态脚本

- MCP：由 DSH 会话直接调用；工作台只展示工具调用卡片，不建 MCP 管理页。
- 动态脚本：Agent 在项目根写/跑脚本，产物落 `artifacts/`；工作台可列出与下载（P1）。

---

## 12. 安全与审计

### 12.1 ZIP 导入

- 只接受 `skills/<slug>/...` 路径；拒绝 `..`、绝对路径、盘符、符号链接。
- 拒绝加密条目、zip64、条目数 > 1000、解压总量 > 50MB、单文件 > 10MB。
- 每个技能目录必须含 `SKILL.md`；frontmatter 必须有 `name`、`description`。
- 解压使用 Node 内置 `node:zlib`（store/deflate），不引入依赖。
- 解压目标先写临时目录，校验通过后原子重命名；失败清理。

### 12.2 路径与下载

- 所有文件路径 `path.resolve` 后必须位于 `dataDir` 内。
- 下载校验 `exports.file_path` 与 `id` 一致，文件存在且 size/sha256 匹配。
- `Content-Disposition` 文件名净化；`X-Content-Type-Options: nosniff`。

### 12.3 HTML 预览

- CSP：`default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`。
- 不执行脚本；不引用外部资源；新标签页打开，不 iframe。
- 说明书 HTML 生成时移除 `<script>`、事件属性、外链。

### 12.4 审计

- 记录：项目创建/归档、迭代创建/编辑/分配/发布/关闭、技能导入/绑定/物化、导出/下载、提案确认/放弃。
- 字段：actor、role、action、objectType、objectId、before/after、source、sessionId、proposalId、time。
- 审计只追加；敏感字段（密钥）不落库。

---

## 13. 非功能

| 项 | 目标 | 实现 |
|---|---|---|
| 首屏 | 主工作台 ≤ 2s | 概览 + 列表首屏，按需加载详情 |
| 列表 | 1000 条流畅 | 分页 20/100 + 索引 |
| 会话首 token | ≤ 3s | 沿用 DSH；技能物化在打开会话前完成，不阻塞对话 |
| 并发 | 50 | 单机 SQLite WAL；写事务短 |
| 可靠性 | 崩溃可恢复 | SQLite + 幂等迁移；导出先临时文件再落盘 |
| 可观测 | 可排障 | `/health`、事件、审计、agent 调试端点 |
| 兼容 | DSH 升级 | 只用公开槽位/服务；client 只依赖 `react` |

---

## 14. 测试与验收

### 14.1 单元测试（目标 ≥128）

- `projects`：编号、重复名、归档/恢复、默认绑定、权限。
- `iterations`：编号、编辑限制、候选资格、容量、发布阻断、关闭、说明书版本/缺项/stale。
- `deliverables`：各类型读模型、过滤、导出、sha256、路径穿越拒绝。
- `skills`：zip 导入、frontmatter、绑定、物化、解绑、停用、版本更新。
- `zip` / `frontmatter`：恶意路径、超限、加密、坏包。
- `api`：新路由、错误码、分页、角色 403。

### 14.2 e2e（目标 ≥80 断言）

```
health → 建项目 → 项目列表 → 登记需求 → 澄清 → 确认(REQ) → 门禁
→ 打开会话 → 建迭代 → 分配 → 容量 → 生成说明书 → 发布 → 关闭
→ 交付物列表 → 导出 → 下载 → 技能列表 → 导入 → 绑定 → 物化 → 角色 403
```

### 14.3 人工验收

- 主工作台六个分区可用；空态/加载/错误/深色模式正常。
- 需求工作台环节条、提案确认、事件、门禁提示正确。
- 技能物化后，项目会话的技能目录出现 prd-*；archify 未绑定不出现。
- 导出文件可打开，HTML 无脚本、无外链。

### 14.4 安装验收

- 修改桌面 profile：`dsh.profile.bundles` 加入三个 bundle，移除禁用项与 spike。
- 重启 DSH 后：左侧 Pmdesk 出现；`pmdesk_*` 工具可见；`conversation.view` 有 Pmdesk；技能目录含 prd-*。
- `read_browser` 截图检查主工作台与需求视图。

---

## 15. 分期计划

| 阶段 | 内容 | 交付 |
|---|---|---|
| P0（本次变更） | 项目/迭代/交付物/技能四域 + 主工作台重构 + 技能物化 + 4 新动作 | 可运行插件、测试、openspec 归档 |
| P1 | Word/Excel/PDF 导出、RICE、依赖图、拖拽排期、路线图、原型完整预览、需求清单导出 | 增强版 |
| P2 | 多用户/成员鉴权、分享链接、模型与成本看板、MCP 管理、项目模板 | 团队版 |

---

## 16. 风险与开放问题

| 编号 | 风险/问题 | 影响 | 应对 |
|---|---|---|---|
| R1 | 迭代资格与 PRD 5.9 不一致（待开发 vs 开发中） | 验收口径 | 已在 design.md 列为待确认；默认按待开发 |
| R2 | 主面板无法直接聚焦 `conversation.view[pmdesk]` | 打开会话后停在 chat | 提示切标签；视图内可 `openView('chat')` |
| R3 | DSH 技能缓存导致物化后未即时可见 | 技能不出现 | 打开会话前物化；`/session/skills` 调试；必要时重启 |
| R4 | 项目复制技能占空间（约 4MB/项目） | 磁盘 | archify 默认关闭；可全局停用 |
| R5 | ZIP 仅支持标准格式 | 导入失败 | 明确报错；不支持加密/zip64 |
| R6 | 单用户角色模拟不是鉴权 | 安全预期 | 界面标注；P2 做真实鉴权 |
| R7 | 旧 `app/` 与新插件并存 | 维护混淆 | 冻结旧站，README 标注 |
| R8 | 主工作台单文件变大（约 2600 行） | 可维护性 | 注释分区；后续评估拆模块 |

---

## 附录 A：状态与环节

- 14 阶段（序号 0–13）：需求调研中、待需求分析、需求分析中、待需求评审、需求评审中、待开发、开发中、待测试验证、测试验证中、待UAT、UAT中、待上线发版、上线发版中、全国推广中。
- 3 个非阶段状态：已关闭、挂起、已丢弃。
- 5 个视图环节：需求澄清（0–1）、需求分析（2–4）、原型输出（5–6）、需求评审（7–9）、需求调整（10–13）。环节是视图分组，不改变状态机。

## 附录 B：默认技能绑定

| 技能 | 环节 | 默认 |
|---|---|---|
| prd-pipeline | 全部 | 开 |
| prd-profile | clarify | 开 |
| prd-discovery | clarify | 开 |
| grill-me | clarify | 开 |
| grilling | clarify | 开 |
| prd-context | analysis | 开 |
| prd-analysis | analysis | 开 |
| prd-visuals | analysis | 开 |
| prd-design-spec | analysis、prototype | 开 |
| prd-prototype | prototype | 开 |
| prd-quality | review | 开 |
| prd-assemble | spec | 开 |
| archify | analysis | 关 |

## 附录 C：动作清单（20）

`update_clarification`、`confirm_requirement`、`generate_analysis`、`update_analysis`、`generate_prototype`、`revise_prototype`、`confirm_prototype`、`generate_spec`、`publish_spec`、`start_review`、`add_annotation`、`close_suggestion`、`request_change`、`advance_status`、`schedule`、`link_related`、`create_project`、`create_iteration`、`assign_iteration`、`export_deliverable`。

## 附录 D：术语

- **待澄清箱**：未确认需求的暂存区，无编号。
- **需求池**：已确认、已分配编号的需求集合。
- **环节**：工作台视图分组，共 5 个，不等于状态。
- **提案**：Agent 提出的写操作，需用户确认。
- **物化**：把技能目录复制到项目工作区，供 DSH 发现。
- **迭代说明书**：按迭代聚合需求分析内容的文档，独立版本序列。
