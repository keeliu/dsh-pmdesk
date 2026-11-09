# M1 进展报告：内核闭环 + agent 工具 + 工作台页面

日期：2026-11-08
范围：`packages/kernel`、`bundles/pmdesk-kernel`、`bundles/pmdesk-agent`、`bundles/pmdesk-workbench`、`scripts/`、`test/`

## 1. 本批完成的功能

### 1.1 内核：16 个封闭动作全部有确定性 handler

| 动作 | 关键规则 |
| --- | --- |
| `update_clarification` | 仅「需求调研中」；字段白名单；`requester` 五要素校验；写 `clarification_json` + 历史（source=ai） |
| `confirm_requirement` | 仅 PM；缺口/应用范围/提出方三重校验；事务内分配 `REQ-<项目号>-<4 位流水>` |
| `advance_status` | 权限 + 迁移表 + 门禁；返回逐条 issues |
| `generate_analysis` | 功能名不得等于标题、不得短于 2 字；写新版本；`待需求分析 → 需求分析中` |
| `update_analysis` | 仅「需求分析中」；合并写新版本 |
| `generate_prototype` | 每页必须有功能说明；关联最新分析版本 |
| `revise_prototype` | 需已有原型 + 改稿指令；生成新版本 |
| `confirm_prototype` | 幂等；确认后才允许组装说明书 |
| `generate_spec` | 需已确认原型；六章自包含 HTML；安全断言 + 结构自检 |
| `publish_spec` | 幂等发布；写事件与审计 |
| `start_review` | 需已发布说明书；≥2 评审人；推进到需求评审中 |
| `add_annotation` | 仅评审中；批注可同时生成改进建议 |
| `close_suggestion` | 需已发布说明书；记录消除版本 |
| `request_change` | 仅评审中/待开发/开发中；自动分级（重大/中等/一般） |
| `schedule` | 迭代必须属于本项目；已发布迭代拒绝 |
| `link_related` | 依赖成环拒绝、自关联拒绝、幂等 |

封闭清单在仓储层（`repo.createProposal`）强制执行：清单外动作抛 `动作不在封闭清单中：<action>`，未注册 handler 抛 501 `ACTION_NOT_MIGRATED`（当前不存在）。

### 1.2 四项既有缺陷已修

- `priority.mjs` 反刷分规则改为在分值上限内可达（63 分可被压到 P2）。
- `milestones.mjs` 的 `milestoneGate()` 实装：顺序冲突、未来日期、未回填上线日期不得关闭。
- `link_related` 真正写 `dependencies` 表（含成环检测）。
- `spec-template.mjs` 增加 `data:` 内联资源拦截。

### 1.3 宿主 bundle

- `bundles/pmdesk-kernel`：`webServer` 前缀路由 `/pmdesk/api`，数据目录 `~/.dsh/pmdesk`（`PMDESK_DATA_DIR` 可覆盖），先设 env 再动态 import 内核。
- `bundles/pmdesk-agent`：3 个工具（`pmdesk_propose_action` / `pmdesk_query` / `pmdesk_intake`）、13 个技能、系统提示段、`/pmdesk/api/session/open`（一需求一会话，`createAgent(ctx,{sessionId})`）。
- `bundles/pmdesk-workbench`：`main[pmdesk]` 页面、`sidebar.panellist` 入口、`tool.call.toolview`（key=`pmdesk_propose_action`）。

### 1.4 工作台页面

左侧：项目切换、需求列表、登记表单。右侧顶部六个页签：**需求 / 概览 / 需求池 / 跟进 / 知识库 / 迭代**。

- 需求页：需求头（编号/状态/成本/身份切换/打开会话）、澄清缺口、澄清表单、状态推进（门禁 issues）、阶段动作（13 个动作 + JSON 参数 + 迭代下拉）、产物与进展（分析版本/原型/说明书/评审/建议/变更/关联/迭代）、操作区（优先级重算/人工改级、说明书预览、评审通过或不通过、变更应用/评审确认/驳回）、提案确认、事件时间线。
- 概览页：四张 KPI（总数/参与统计/完成率/停滞>7 天）+ 17 张状态卡 + 停滞清单 + 近 7 天。
- 需求池页：关键字/状态/优先级筛选，按优先级排序（`priorityGrade · 分数`），点行跳需求。
- 跟进页：pm/reviewer/developer 待办 + 17 个状态桶。
- 知识库页：原型/说明书/流程图计数与条目，说明书「预览」直接渲染自包含 HTML（CSP 含 `frame-ancestors 'none'`，因此用 `dangerouslySetInnerHTML` 而非 iframe）。
- 迭代页：新建迭代、查看计划人日/容量/超容量/阻断、发布（服务端校验容量与阻断）。

身份切换（pm/reviewer/developer/admin）通过 `x-pmdesk-role` 头驱动内核 RBAC；这是单机单用户的显式替代，不伪造多用户登录。

### 1.5 本批新增的内核接口

`GET /sessions?projectId=`、`GET /batches?projectId=`、`GET /projects/:id/cost`、`GET /specs/:id/html`（raw + CSP）、`POST /reviews/:id/conclude`、`POST /changes/:id/handle`、`POST /requirements/:id/priority`、`GET|POST /requirements/:id/profile`、`GET|POST /projects/:id/profile`、`POST /projects/:id/intake`、`POST /projects/:id/advance-batch`、`GET /projects/:id/overview|pool|tracking|knowledge`、`GET|POST /projects/:id/iterations`、`GET /projects/:id/iterations/:iid`、`POST /projects/:id/iterations/:iid/release`。批量操作现在落 `batch_operations` 表（success/failed JSON 明细），可用于审计与复盘。

## 2. 验证结果

- 单元/契约测试：`node --test "test/*.test.mjs"` → **90 pass / 0 fail**（约 4s）。
  覆盖：状态机 11、里程碑 7、优先级 8、确认 5、模板 5、提案 12、API 10、动作 10、会话 2、视图 16（含批量落库、说明书 raw+CSP、概览/池/跟进/知识库/迭代/优先级/评审结论/变更处理）。
- 端到端（开发服务器 4311）：`node scripts/e2e.mjs` → **39 passed / 0 failed**。
  链路：登记 → 澄清补齐 → 确认分配编号 → 分析 V1 → 原型未确认被拒 → 原型确认 → 说明书组装/发布 → 发起 2 人评审 → reviewer 批注生成建议 → 关闭建议 → 变更自动判「重大」 → 关联需求 → 创建迭代 → 排期 → 概览/需求池/跟进/知识库/会话/成本/批量 七个只读接口。
- 宿主侧：`/pmdesk/api/health`、`/projects` 200；`main`/`sidebar.panellist`/`tool.call.toolview` 三个 slot active。

## 3. 未完成 / 需人工核对

1. **宿主进程仍加载旧内核模块**（profile junction 不被 HMR 监视，ESM 缓存不失效）。需要用户在 GUI 重启一次 DSH，然后跑 `node scripts/e2e.mjs`（默认指向 `http://127.0.0.1:53855/pmdesk/api`）确认宿主侧也是 39 passed。
2. **像素级效果未验证**：本会话无法控制浏览器，只能证明 slot active + 路由 200 + 数据契约正确。请用户在侧栏确认 “Pmdesk” 入口，并逐页点一遍（需求/概览/需求池/跟进/知识库/迭代）。
3. `@pmdesk/presets`（analyst/prototyper/reviewer/qa 四个 agent preset）未建：`agentPresets.register({id,name,plugins})` 已确认存在，但 `plugins` 必须复刻默认 preset 的完整模块清单，该清单未取得，注册残缺 preset 会产出坏 Agent，**待确认后再做**。
4. `conversation.view` 会话内视图未接入（目前用「打开需求会话」跳到宿主会话）；`conversation.view` 的 props 契约尚未实测，**待确认**。
5. 规划/跟踪的批量动作仅覆盖「批量状态更新」（`POST /projects/:id/advance-batch`）；迭代进展查询与迭代说明书组装（原 `iteration-spec` 服务）未迁移。
6. 两个 W0 spike bundle（`@local/pmdesk-spike-env`、`@local/pmdesk-spike-ui`）仍启用：`remove_bundle` 返回 `bundle-in-use`，其插件条目 `unaddressable` 无法先禁用，需重启后由用户在插件管理里移除（或手工编辑 profile patch）。

## 4. 复现命令

```powershell
# 单测
cd D:\pmdesk\pmdesk-dsh\packages\kernel
node --test "test/*.test.mjs"

# 开发服务器（无需重启 DSH，直接跑内核最新代码）
cd D:\pmdesk\pmdesk-dsh
node scripts/serve.mjs --port 4311

# 端到端（默认打宿主 53855，可覆盖）
$env:PMDESK_BASE = "http://127.0.0.1:4311/pmdesk/api"
node scripts/e2e.mjs
```
