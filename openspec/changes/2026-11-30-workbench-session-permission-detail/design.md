# 设计：会话权限、右屏呈现与需求详情

## 1. 根因

| 现象 | 根因 | 证据 |
|---|---|---|
| 切权限必报「权限切换失败」 | 插件把宿主 `permissionPresets` 当成另一种接口：`catalog()` 不存在；`current()` 接收 `sessionId` 而宿主接收事件数组；`set()` 接收 `(sessionId, name)` 而宿主接收 `(Session, name)` | `bundles/pmdesk-agent/index.js:227-301`；`packages/interaction/permission-presets/src/index.ts:300-390` |
| 权限下拉中文标签与实际不符 | 中文标签来自插件内置常量；宿主组合只给了 `read-only / workspace-write / danger-full-access` 三个键，没有 `name`，`optionOf` 只会回显英文键 | `packages/bundle/base/cordis.patch.yml` 权限段 |
| 点「在对话中打开」无反应 | `sessions.open` 对未进入客户端列表的会话抛 `unknown session`，调用处无 `try/catch`，也不刷新列表 | `packages/client/runtime/src/client/sessions/manager.ts:185-190`；`client.js` 的 `openInChat` |
| 右屏样式随环节变化 | 分析/设计用 `CardBlock`；澄清/评审用 `Section`、裸边框块；澄清表单固定四列；各块字号、间距、空态写法不统一 | `client.js` `analysisStage` / `designStage` / `reviewStage` / 澄清区 / `ClarifyForm` |
| 详情页信息散落 | 两列卡片平铺，过程文档没有四类卡片，追踪信息分在「时间信息」和「操作日志」 | `client.js` `DossierPage`；`api.mjs` `requirementDossier` |

## 2. 权限适配层

新增 `bundles/pmdesk-agent/permission.mjs`（纯函数，可在 node 下单测），`index.js` 只做接线。

### 2.1 读取目录

1. 优先 `service.names`（`readonly string[]`），逐项 `service.optionOf(name)` 得到 `{ value, name, description }`。
2. 以 `PERMISSION_LABELS` 覆盖已知三项的中文标签与说明：`read-only`、`workspace-write`、`danger-full-access`；未知键使用宿主 `name`，再退化为键名。
3. 服务缺失时退回内置三条目录，`supported=false`。
4. 风险与二次确认仍按档位判定：`danger-full-access` 需 `ackRisk`，前端只做一次确认，后端以 `ackRisk` 为准。

### 2.2 读取当前值

1. 取会话对象：`handle.agent.session`；没有句柄时用 `resolveSession(sessionId)`（`ctx.sessions.get` 或先 `openSession(requirementId)` 再取）。
2. `service.current(session.events)` 得到档位键；`custom` 显示为「自定义」。
3. 无会话对象时返回 `null`，由前端退回 `defaultPreset`；不把字符串 id 传给 `current`。

### 2.3 写入

1. 与读取相同的方式取得 `Session`。
2. 调 `service.set(session, preset)`；该方法同步完成事件追加与 sandbox/approval 写入，适配层用 `await` 包一层以兼容未来异步实现。
3. 失败按三型返回：
   - 无权限服务：`PERMISSION_UNSUPPORTED`（501）。
   - 无会话对象：`PERMISSION_SESSION_MISSING`（409），并附「先打开需求会话」。
   - 宿主拒绝：`PERMISSION_SET_FAILED`（500），`detail` 带宿主错误原文。
4. 成功后重新读 `current(session.events)` 返回；审计事件保留现有 `session-permission` 与 `session.permission`。
5. 选中值未变化时不重复写入，直接返回当前值。

### 2.4 前端控件

- 下拉值使用档位键；显示中文标签；`title` 显示说明。
- `supported=false` 时禁用并显示「当前宿主未提供权限服务」。
- 失败时把服务端 `error` 原文写到会话错误条，保留上一次成功值；不再只显示固定文案。
- 切档过程中禁用下拉，防止并发写入。

## 3. 「在对话中打开」

新增 `openHostSession(sessionId)`：

1. 若 `host.sessions.open` 不存在，返回「当前宿主不支持会话切换」。
2. 首次 `sessions.open(sessionId)`。
3. 抛错时：若 `host.sessions.refresh` 存在，`await refresh()` 后重试一次。
4. 仍失败：返回可读原因（含会话 id），由按钮旁的内联提示展示；同时不改变当前会话。
5. 成功后由宿主选择该会话；工作台不需要自行切换主视图。

`BindingBar` 与侧栏 `Navigator` 共用该助手；按钮在请求期间显示忙碌态，失败不清空绑定信息。

### 3.1 单写者恢复

宿主会话日志同一 id 只允许一个写句柄。工作台打开需求会话时若收到「已被活动写句柄占用」，说明宿主对话（或早前 fiber）已在驱动该会话：

1. 通过 `ctx.get('agents').get(sessionId)` 查找进程内已注册的活动代理。
2. 找到则直接附着该代理继续发言、读取消息与切换权限，不重复申请写句柄，也不在拆卸时 dispose 它。
3. 找不到则返回 409（`SESSION_OWNED_ELSEWHERE`），提示先关闭占用窗口或换绑。
4. 句柄表中的旧句柄若已不在会话存储中，先丢弃再重新获取，避免向已销毁的代理发言。

权限控件改为挂载即加载，不再等待会话打开成功，避免会话异常时整条工具条消失。

## 4. 右屏统一呈现

### 4.1 结构

```
右屏
└─ 固定头部（返回 / 编号 / 状态 / 标题 / 环节页签 / 刷新）
└─ 滚动区（padding 16，gap 12，单一滚动）
   ├─ 环节内容（四个环节都输出 CardBlock 列表）
   ├─ 状态推进（CardBlock）
   ├─ 阶段动作（CardBlock）
   ├─ 产物与进展（CardBlock）
   ├─ 产物文件（CardBlock）
   ├─ 操作（CardBlock）
   ├─ 提案（CardBlock）
   └─ 事件时间线（CardBlock）
```

- 所有块统一 `CardBlock`：白底 `layer1`、`1px border`、`radius.card`、`shadow`、`padding 14/16`、块间 `space.md`。
- 澄清环节也使用同一套卡片：澄清缺口、澄清信息（表单按「澄清结论 / 提出方 / 涉及应用」分块）、状态推进。
- 评审环节每条建议放进同一个卡片内的行容器，不再用无标题的裸边框块。
- 环内小标题统一 `font.sub`，正文 `font.body`，辅助信息 `font.meta + sub`。

### 4.2 溢出与自适应

- 所有横向容器 `minWidth: 0`；长文本 `overflowWrap: 'anywhere'`、`wordBreak: 'break-word'`。
- 标签容器 `flexWrap: 'wrap'`，不用省略号截断关键信息。
- 固定四列改为 `gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))'`；窄宽度自动降为两列或一列。
- 会话区、右屏、分栏容器保持 `minHeight: 0`，只允许内容区纵向滚动。

### 4.3 状态

| 状态 | 呈现 |
|---|---|
| 加载 | 卡片内灰字「加载中…」，不改变卡片高度太多 |
| 空 | 卡片内空态说明 + 下一步建议（如「在左侧说生成分析初稿」） |
| 错误 | 顶部错误条 + 卡片内保留可重试入口 |
| 生成中 | 对应按钮忙碌文案，其他块可继续浏览 |
| 部分数据缺失 | 该字段显示「未填写」，不隐藏整个分组 |

## 5. 需求详情改版

### 5.1 版式

```
┌ 头部：返回 · 标题 · 编号 · 状态 · 进入工作台 ┐
├ 主栏（flex 1 1 560px）                ┬ 右栏（flex 0 0 300px） ┤
│ ① 基本信息（逐字段就地编辑）          │ ④ 状态推进             │
│ ② 过程文档（2×2 卡片）                │ ⑤ 负责人               │
│   流程图 / 原型 / 需求说明书 / 迭代说明书 │ ⑥ 下一步               │
│ ③ 需求追踪（里程碑 + 事件）           │                        │
└───────────────────────────────────────┴────────────────────────┘
```

- 主栏与右栏用 `display:flex; flexWrap:wrap`，右栏 `flex: 0 0 300px`；窄屏时右栏整体落到主栏下方。
- 每块使用详情页统一的 `card` 令牌，块间 `space.lg`。

### 5.2 基本信息

- 需求名称、需求说明：`InlineField` 就地编辑。
- 只读字段：编号、状态、环节、创建时间、更新时间。
- 可编辑字段：所属迭代（跳工作台排期，不在详情直改）、优先级（只读，由工作台维护）、提交方四项、涉及应用（只读展示）。
- 所有编辑仍带 `baseUpdatedAt`，冲突返回 409 并保留输入。

### 5.3 过程文档四卡

| 卡片 | 数据 | 预览 | 生成 |
|---|---|---|---|
| 流程图 | `flowcharts[0]` | `previewArtifact('flowchart', {id})` | `POST actions {action:'generate_flowchart'}`；无分析版本或未绑定图表技能时禁用并说明 |
| 原型 | `prototypes[0]` + 页数 | `previewArtifact('prototype', {id, page:0})` | 进入设计环节工作台（原型需会话生成） |
| 需求说明书 | `specs[0]` | 打开 `/specs/:id/html` | `POST actions {action:'generate_spec'}`；无分析版本时禁用 |
| 迭代说明书 | 当前迭代最新 `iteration_specs` | 打开 `/iteration-specs/:id/html` | `POST /projects/:projectId/iterations/:iterationId/spec`；未排期时禁用并提示先排期 |

- 每张卡显示：状态（未生成 / 草稿 / 已发布 / 过期）、版本、时间、技能来源（有则显示）。
- 「生成」按钮在请求期间忙碌并禁用；失败在卡片内显示原因，不影响其它卡片。
- 访客或无权限角色只保留预览，隐藏生成。

### 5.4 需求追踪

- 里程碑表格：六个完成日期字段，列「节点 / 计划 / 实际 / 状态」；逾期行用 `err`，自动记录字段标注「由状态推进自动记录」。
- 事件时间线：按时间倒序，时间、类型、说明三列；空态显示「尚无状态事件」。
- 两块合并为一张「需求追踪」卡，内部用分隔线分组。

### 5.5 右栏

- **状态推进**：当前状态、可推进项按钮、每项门禁原因；不可推进项禁用。确认入池按钮保留在「需求调研中」状态。
- **负责人**：产品经理、技术负责人、测试负责人、实施负责人四个下拉，就地保存，复用现有 `/roles`。
- **下一步**：按顺序推导并只显示一条主建议：
  1. 有阻断推进的门禁项 → 显示门禁原因与修复入口；
  2. 有逾期或最近未完成里程碑 → 显示节点与日期；
  3. 否则显示下一个可推进状态与「推进」按钮；
  4. 都没有时显示「当前阶段已完成」。

## 6. 接口补充

`requirementDossier()` 增加：

```json
{
  "transitions": [{ "to": "...", "label": "...", "allowed": true, "issues": [] }],
  "gaps": ["goal"],
  "gapLabels": ["目标与价值"],
  "iteration": {
    "id": "IT-...",
    "name": "迭代名称",
    "spec": { "id": "...", "version": 1, "status": "published", "stale": false, "createdAt": "..." }
  }
}
```

- `transitions` 复用 `requirementDetail` 的状态机计算。
- `iteration.spec` 取该迭代最新一份 `iteration_specs`（含草稿），预览按 `id` 打开。
- 不新增写接口；生成动作继续走 `/requirements/:id/actions` 与 `/projects/:pid/iterations/:iid/spec`。

## 7. 方案取舍

- **只改标签 vs 适配真实契约**：只改标签能消除「英文下拉」，但写入仍失败；必须按 `Session` 对象与事件数组适配。
- **在插件内保存权限状态 vs 读会话事件**：本地状态会在重启、换端、回放后不一致；以会话事件为唯一来源。
- **详情页直接生成全部产物 vs 复用现有动作**：分析与原型依赖会话与提案，不能在详情页静默生成；只对确定性动作提供「生成」，其余跳工作台。
- **四卡平铺 vs 一个总表**：截图要求可操作的四卡，且每类产物状态不同，分卡更利于显示预览/生成与失败原因。

## 8. 风险

- 宿主旧版本没有 `permissionPresets`：`supported=false`，控件禁用，不影响会话其它能力。
- 客户端会话列表刷新失败：按钮显示原因，用户仍可从左侧会话列表手动选择。
- 迭代说明书生成可能较慢：按钮忙碌、卡片内提示，不阻塞其它块。
- 详情接口新增字段对旧前端无影响；旧详情字段全部保留。
- 新卡片样式只在工作台与详情页生效，不改设计令牌，不影响其它页面。
