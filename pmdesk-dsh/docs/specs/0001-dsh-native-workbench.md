# 规范说明：把 Pmdesk 工作台改造为 DSH 原生插件界面

- 文档编号：SPEC-0001
- 日期：2026-11-13
- 状态：已确认，实施中（P0-1 ~ P1-1 已落地）；2026-11-14 由 `openspec/changes/2026-11-14-dsh-pm-workbench/` 扩展，`main[pmdesk]` 由导航器升级为六分区工作台，见 §11
- 决策记录：主界面迁移到 `conversation.view[pmdesk]`（用户 2026-11-13 确认"按规范执行"）；提案确认需二次确认（用户 2026-11-13 确认）
- 关联：ADR-0001 运行时与存储、ADR-0002 提案闸门、ADR-0003 会话绑定、ADR-0004 UI 落点、ADR-0005 工具化提案卡片

## 1. 问题：现在哪里还像"独立网站"

当前 `@local/pmdesk-workbench` 已经注册进 DSH（`main` + `sidebar.panellist` + `tool.call.toolview`），但它把"网站的工作台"整体搬进了 `main` 槽：

| 现象 | 后果 |
| --- | --- |
| `main[pmdesk]` 里自带六个页签（需求/概览/需求池/跟进/知识库/迭代）、左列表右详情、自绘顶栏 | 点侧栏 "Pmdesk" 进入的是一个自成一体的 Web 应用，DSH 的会话、消息、工具卡片全都在旁边，两套界面并列 |
| 需求的编辑入口在自绘页面里，聊天在另一个 `conversation` 面板里 | "一需求一条会话主线" 被界面割裂：用户在页面填表，在会话里对话，两边状态靠手动刷新对齐 |
| 开发期用 `scripts/serve.mjs` 起 4311 端口 | 给人"这是个独立站点"的错觉；实际生产路径是同源 `/pmdesk/api`，但这个脚本强化了错误心智 |
| 详情页里 `fetch('/pmdesk/api/...')` 拉全量数据再自绘 | 与宿主已有的会话/消息/工具结果三套事实没有交集，页面无法感知"当前会话正在做什么" |

结论：数据与内核已经是插件形态，**界面不是**。要解决的是界面落点与交互范式，不是重写业务逻辑。

## 2. 目标与非目标

### 目标

1. **主界面进入会话内视图**：注册 `conversation.view`（`id: 'pmdesk'`），作为需求在当前会话里的工作区，与"对话""轨迹"并列，随会话切换而切换，不另开窗口、不跳页。
2. **侧栏入口退化为导航器**：`main[pmdesk]` 只保留"需求清单 + 登记 + 打开会话"，不再承载完整工作台。
3. **一条需求 = 一个会话 = 一个视图实例**：视图通过 `sessionId` 反查需求，未绑定会话显示引导态（登记或绑定），不伪造数据。
4. **写操作仍然只有一个闸门**：视图内确认与工具卡片确认走同一个 `kernel.applyProposal`，没有第二条写路径。
5. **去掉独立站心智**：开发期脚本标注为"仅内核调试"，交付说明只描述 DSH 内路径。

### 非目标

- 不改状态机、门禁、编号规则、16 个封闭动作、权限模型。
- 不做多用户登录；仍用 `x-pmdesk-role` 的单机身份切换。
- 不迁 `@pmdesk/presets`（等默认 preset 模块清单确认）。
- 不把 HTTP 路由改成宿主 RPC（列为后续可选项，见 §9）。

## 3. 目标形态

```
DSH 工作区
├─ 侧栏 "Pmdesk"（sidebar.panellist）
│   └─ main[pmdesk] = 需求导航器
│        ├─ 项目切换 / 需求搜索
│        ├─ 需求清单（编号·标题·状态·优先级）
│        ├─ 新建需求（标题 + 材料）→ 建需求并建/开会话
│        └─ 点需求 → 打开该需求的会话（uiWorkspace.openSession）
└─ 会话界面（conversation）
    ├─ 视图条：对话 | 轨迹 | Pmdesk（conversation.view，id=pmdesk）
    └─ Pmdesk 视图内
         ├─ 需求头：编号（未编号则提示）、状态、优先级、成本、角色切换
         ├─ 环节条：澄清 / 分析 / 原型 / 评审 / 变更（只切视图分组，不新开会话）
         ├─ 主区（只读）：澄清表 / 分析版本 / 原型页 / 说明书 / 评审与建议 / 变更 / 事件时间线
         ├─ 操作区：状态推进（门禁 issues）、阶段动作、提案确认（待确认/已写入）
         └─ 底部提示："产物只读，修改请在左侧对话里发起"
```

要点：

- **视图不是网站**：没有自己的项目导航、没有顶栏、没有路由。它只渲染"当前会话对应的那条需求"。
- **聊天是唯一对话入口**：视图只读 + 按钮，写操作 = 生成提案；用户在聊天里说"确认入池""生成分析"，模型调 `pmdesk_propose_action`，卡片出现在对话流中。
- **卡片与视图共享同一份提案**：对话里的 `tool.call.toolview` 卡片点"确认写入"→ `POST /pmdesk/api/proposals/:id/apply`；视图里的提案列表点"确认"→ 同一路由；两边以 `proposalId` 对齐，一端确认后另一端刷新即消失。

## 4. 关键交互与数据流

### 4.1 打开一条需求

```
用户点侧栏 Pmdesk → main[pmdesk] 导航器
  → 选中需求 R-xxx → POST /pmdesk/api/session/open { requirementId }
      → 内核返回 sessionId（pmdesk-R-xxx，已有则复用）
      → 客户端 uiWorkspace.openSession(sessionId)
  → 会话打开，视图条出现 "Pmdesk"，切过去即渲染该需求工作台
```

若宿主未创建过该会话，`session/open` 会 `createAgent` 建好；视图首次挂载时 `GET /pmdesk/api/sessions/:sessionId/requirement` 反查需求（新增接口，见 §5.3）。查不到 → 引导态。

### 4.2 视图内的一次写操作

```
视图点「生成分析」→ 填参数（JSON 或表单）
  → POST /pmdesk/api/requirements/:id/actions { action, payload }
      → 建提案（pending）并立即 apply
      → 返回 proposal{status} 与最新 detail
  → 视图刷新；若失败（门禁/权限）展示 issues，不写库
```

### 4.3 对话内的一次写操作

```
用户在聊天说「把边界改成只支持内部员工」
  → 模型调用 pmdesk_propose_action{requirementId, action:'update_clarification', payload, summary}
  → 工具返回 proposalId（pending）
  → 对话流渲染 toolview 卡片（提案摘要 + 确认/放弃）
  → 点确认 → POST /proposals/:id/apply → 内核 applyProposal → 写库 + 事件 + 审计
  → 视图轮询/重进入时看到已更新
```

### 4.4 状态流转

视图只展示 `transitions[{to,allowed,issues}]` 与按钮；点击 → `advance_status` 提案 → apply。门禁不通过时按钮禁用并显示 issues 文案（不隐藏，保持原产品约束）。

## 5. 开发范围

### 5.1 新增：`conversation.view` 注册（`bundles/pmdesk-workbench/client.js`）

```js
ctx.slots.inject('conversation.view', () =>
  ctx.slots.register({ name: 'conversation.view', id: 'pmdesk', order: 20, label: 'Pmdesk' }, RequirementView))
```

`RequirementView` 从标准 props 取 `sessionId`，其余数据走 `/pmdesk/api`。卸载时清定时器（`ctx.effect`）。

### 5.2 改造：`main[pmdesk]` 收敛为导航器

保留：项目下拉、需求列表、登记表单、打开会话。
移除：六页签、详情渲染、动作面板、产物预览（全部移入视图）。
概览/需求池/跟进/知识库/迭代：改为视图内的"环节分组"或后续独立视图（P1 再定，不做网站式平铺）。

### 5.3 内核新增接口（`packages/kernel/src/server/api.mjs`）

| 接口 | 用途 |
| --- | --- |
| `GET /sessions/:sessionId/requirement` | 视图用 sessionId 反查需求（返回 `{requirementId, code, title, status}` 或 404） |
| `GET /requirements/:id/workbench` | 视图一次性拿"头 + 环节 + 产物 + 提案 + 事件 + 门禁"，聚合现有 detail 字段，减少 3 次往返 |

`repo.mjs` 增 `requirementOfSession(sessionId)`（`requirement_sessions` 反查）。

### 5.4 卡片与视图的一致性

- `tool.call.toolview` 卡片保留，补"确认写入/放弃"两个动作（调用同一 apply/discard 路由）。
- 卡片确认后触发视图刷新：视图用 3 秒轮询（仅在可见时）+ 手动刷新按钮；不引入全局事件总线（待确认宿主是否有跨插件事件，见 §9 Q3）。

### 5.5 角色与权限

视图头部保留身份切换（pm/reviewer/developer/admin），写入 `x-pmdesk-role`；内核 RBAC 不变。切换后视图重载。

### 5.6 开发脚本定位

`scripts/serve.mjs` 保留但改名说明为"内核本地调试服务器（不参与交付路径）"；`scripts/e2e.mjs` 默认打宿主 `http://127.0.0.1:<port>/pmdesk/api`。

## 6. 验收标准

| 编号 | 断言 | 方式 |
| --- | --- | --- |
| A1 | `conversation.view` 的 occupants 出现 `{registrant: pmdesk-workbench, id: pmdesk, active: true}` | `cordis_inspect_query client/Slots listSubTree {root:'conversation.view'}` |
| A2 | 侧栏 Pmdesk 打开的是导航器：无六页签、无详情面板 | 人工核对 |
| A3 | 选中需求→打开会话→切到 Pmdesk 视图→显示该需求编号与状态 | 人工核对 + 截图 |
| A4 | 视图内「确认入池」成功分配 `REQ-<项目>-0001`，事件含 `proposal-apply` | e2e 断言 |
| A5 | 门禁不通过时按钮禁用且 issues 可见；直接调接口返回 400 且不写库 | e2e 断言 |
| A6 | 对话内 `pmdesk_propose_action` 卡片可确认，确认后视图数据更新 | 人工核对 |
| A7 | 未绑定需求的会话打开 Pmdesk 视图显示引导态，不报错 | 人工核对 |
| A8 | 单元测试全绿（当前 90 → 预计 92+），e2e 全绿（当前 39 → 预计 42+） | `node --test`、`node scripts/e2e.mjs` |
| A9 | 视图不引入 iframe、不 require 宿主 Client 包、样式只用 `--dsw-alias-*` | 代码审查 |

## 7. 分阶段任务

| 阶段 | 内容 | 产出 | 预估 |
| --- | --- | --- | --- |
| P0-1 | Spike S5：验证 `conversation.view` 注册后是否自动出现在视图条、`label` 是否生效、`sessionId` props 是否可用 | spike 结论 + 截图 | 0.5 天 |
| P0-2 | 内核：`requirementOfSession` + 两个接口 + 单测 | 代码 + 测试 | 0.5 天 |
| P0-3 | 客户端：抽出 `RequirementView`（复用现有详情组件），注册视图，未绑定引导态 | 代码 | 1 天 |
| P0-4 | 客户端：`main[pmdesk]` 收敛为导航器 | 代码 | 0.5 天 |
| P1-1 | 卡片补确认/放弃动作 + 视图刷新 | 代码 | 0.5 天 |
| P1-2 | 视图内环节分组（概览/池/跟进/知识库去留） | 设计 + 代码 | 1 天 |
| P2 | （可选）HTTP → 宿主远程服务调用 | 设计 | 待确认 |

## 8. 风险与回退

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| `conversation.view` 不会自动出现在视图条 | 用户找不到入口 | 回退：保留 `main[pmdesk]` 完整工作台，只把它标为"过渡"；同时在侧栏入口加"打开会话视图"说明 |
| 视图在无会话上下文时无法挂载 | 只能从会话进入 | 导航器负责开会话；不接受"无会话视图" |
| 视图与对话数据不同步 | 用户看到旧数据 | 可见时 3s 轮询 + 手动刷新；提案确认后强制刷新 |
| 注册的 view 对所有会话可见（包括无关会话） | 噪音 | 未绑定显示引导态；若宿主支持按会话条件注册（待确认 Q2），改为条件注册 |
| 现有 90 单测/39 e2e 回归 | 交付质量 | 每阶段跑全量；新增视图逻辑尽量放内核侧以便测试 |

## 9. 待确认问题

| 编号 | 问题 | 现状 | 验证方式 |
| --- | --- | --- | --- |
| Q1 | `conversation.view` 注册后是否自动生成视图条 tab、`label` 是否作为 tab 文案 | 已确认 slot 存在且 bili-context 占用；未验证第三方注册的呈现 | Spike S5：装最小 bundle 观察 header |
| Q2 | 是否支持"按会话条件注册/隐藏"视图（避免对无关会话显示） | 未知 | 查 `slots.register` 的 `store`/`when` 能力；不行则引导态兜底 |
| Q3 | 跨插件/跨端刷新机制：宿主是否有会话事件可订阅（如 `session/event`）供客户端监听提案变化 | 未知 | 查 client Event 目录 |
| Q4 | `ConversationViewRequest`/`openView(view, focus)` 的 focus 语义，能否用于"从导航器直达某需求" | 仅见类型名与 `openView(view: string, focus: string)` 签名 | Spike S5 试调用 |
| Q5 | 视图内能否调用宿主 Client 服务（如 `sessions`） | `ctx.sessions` 在 client 存在（retain/using/scope） | 视图内实测 |
| Q6 | 提案卡片的"确认"是否需要二次确认（防误点） | 设计选择 | 产品决策 |

## 10. 与既有文档的关系

- 本规范只改"界面落点与导航"，不改 ADR-0001~0005 的运行时、闸门、会话绑定决策。
- ADR-0004 的 UI 落点结论需要追加一条：主界面由 `main[pmdesk]` 迁移到 `conversation.view[pmdesk]`，`main` 降级为导航器。
- 完成后更新 `docs/m1-report.md` 的 1.4 节，并新增 `docs/m2-report.md`。

## 11. 2026-11-14 扩展：从导航器到六分区工作台

`openspec/changes/2026-11-14-dsh-pm-workbench/` 在 SPEC-0001 的槽位与写闸门基础上扩展了业务范围，本节的结论覆盖 SPEC-0001 §5.2、§5.3 与 §5.5 中与之冲突的部分：

| 主题 | SPEC-0001 | 2026-11-14 起 |
| --- | --- | --- |
| `main[pmdesk]` | 需求导航器 | 六分区工作台（概览/项目/需求/迭代/交付物/技能）+ 项目切换 + 角色切换 + 全局搜索 |
| `conversation.view[pmdesk]` | 需求工作台 | 保持，仍按 `sessionId` 反查需求；增加「对话」按钮调用 `openView('chat','')` |
| `settings.section` | 未使用 | 新增 `pmdesk` 设置页（技能库、默认绑定、数据目录） |
| 打开会话 | `host.sessions.open`（Client 服务中不存在） | `ctx.get('uiWorkspace').openSession(sessionId)` + `layout.selectPanel('conversation')` |
| 会话工作目录 | 数据目录 `~/.dsh/pmdesk` | 项目根 `<dataDir>/projects/<projectId>`，使 `.dsh/skills/` 被文件系统技能提供方发现 |
| 技能注册 | 13 个 runtime 技能硬编码 | 13 个内置 + zip 导入；项目绑定后物化整目录到 `<项目根>/.dsh/skills/<slug>/` |
| 封闭动作 | 16 个 | 20 个（新增项目创建/归档、迭代创建/分配、技能绑定、交付物导出） |
| 交付物 | 知识库只聚合三类产物 | 统一读模型 + 导出文件落盘 + sha256 下载校验 |
| 迭代说明书 | 无 | 确定性模板生成 HTML/Markdown，草稿/发布两态，stale 标记 |
| 角色 | pm/reviewer/developer/admin 模拟 | 保持，成员表只记录不鉴权 |

新增能力目录与增量规格见 `openspec/changes/2026-11-14-dsh-pm-workbench/specs/`，实施任务见同目录 `tasks.md`；完成后由 `docs/m3-report.md` 记录验收结果。

截至 2026-11-15，§11 所述扩展已落地：内核数据层、项目/迭代/交付物/技能服务、REST 接口、20 个封闭动作、Agent 提示与查询工具、六分区客户端全部完成；单测 131/131、e2e 87/87 通过。宿主侧仍需重启 DSH 使三个 bundle 生效，之后在 Pmdesk 面板做一次人工验收。
