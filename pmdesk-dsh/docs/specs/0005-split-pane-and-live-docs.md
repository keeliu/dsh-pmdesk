# SPEC-0005 需求工作页布局改造与文档实时编辑

- 状态：已确认并实现（2026-11-15）
- 已确认口径：可编辑范围=仅 `.md`；保存=只改文件并标记「已手动编辑」，不动业务表；面板固定右栏顶部；范围=P0+P1+P2
- 提出：2026-11-15（用户截图与四条要求）
- 影响面：`bundles/pmdesk-workbench/client.js`、`packages/kernel/src/server/api.mjs`、`packages/kernel/src/server/services/outputs.mjs`、`bundles/pmdesk-agent/index.js`（提示段与查询）
- 上游：SPEC-0004（三段式需求工作页）

## 1. 现状与差距

当前需求管理页已经是「上 / 左下 / 右下」三段式（SPEC-0004），但存在四个具体问题：

| 编号 | 现象 | 根因（代码事实） |
|---|---|---|
| S1 | 左下会话框不是固定高度，消息多了整页一起变长 | 工作区 `root` 只有 `height:'100%'`，插槽容器与 `#right`、`shell` 之间存在未收敛的 `height:auto` 链路；`panes` 用 `flex:1`，父级没有确定高度时退化成内容高度 |
| S2 | 左右宽度不可调 | `SessionPane` 写死 `width:380; minWidth:320; flexShrink:0`，中间没有拖拽把手 |
| S3 | 上部操作区会随内容滚动 | 头部没有独立的固定层；滚动发生在整个 `#right` 而不是右栏内部 |
| S4 | 会话里确认过的内容不能落到文档 | 会话只产出提案（`pmdesk_propose_action`），产物文件只在提案确认后由 `syncRequirementOutputs()` 统一生成；右栏没有「文件内容」的读接口，也没有编辑入口 |

## 2. 目标与非目标

**目标**

1. 工作页自身不滚动，只有「会话消息列表」和「右栏内容」两个区域各自滚动。
2. 左右两栏可用鼠标拖动改变宽度，有最小/最大限制，宽度记住；提供键盘可达的分隔条与双击复位。
3. 顶部操作区（返回 / 需求详情 / 状态跟进 / 刷新 / 花费 / 编号 / 状态 / 环节条）恒定在顶部，不参与任何滚动。
4. 会话中确认过的内容能直接更新对应的 Markdown 文档；右栏实时看到最新内容，并可直接修改保存。

**非目标**

- 不改变提案闸门：凡是写业务事实（澄清字段、状态、版本）仍必须走提案 → 确认。
- 不做多人实时光标协同（非目标，DMS 单机）。
- 不引入第三方编辑器/依赖（保持零依赖 bundle）。
- 不改 `outputs/` 之外的产物路径规则。

## 3. 布局规格

```
┌──────────────────────────────────────────────────────────────┐
│ header（固定，不滚动）                                        │
│  r1: ← 返回 | 需求详情 | 状态跟进▾ | 刷新 | …………… 花费 36693 tokens │
│  r2: 未编号 | 需求调研中 | 停滞 | 标题                         │
│  r3: [需求澄清|需求分析|流程和原型设计|需求评审] 当前环节 | 确认入池 │
├───────────────────────┬──────────────────────────────────────┤
│ 会话（左，固定宽，可拖）│ 结构化产物（右，占满剩余，自身滚动）    │
│ 头：会话 · 绑定本需求   │ 澄清缺口 / 澄清表单 / 产物文件 …        │
│ 快捷指令 chips         │                                      │
│ 消息列表（唯一滚动区）  │                                      │
│ 输入框（底部固定）      │                                      │
└───────────────────────┴──────────────────────────────────────┘
                     ↑ 分隔条（6px，拖动改变左右宽度）
```

- 容器：`root{height:100%; display:flex; flex-direction:column; overflow:hidden}`；`shell` 与 `#right` 全部 `min-height:0`；`panes{flex:1; min-height:0; display:flex}`。
- 会话栏：`flex:0 0 auto; width: splitPx; min-width:280; max-width:min(640, 60%)`；内部 `display:flex; flex-direction:column; min-height:0`；消息列表 `flex:1; min-height:0; overflow-y:auto`；输入区 `flex-shrink:0`。
- 右栏：`flex:1; min-width:360; overflow-y:auto`。
- 分隔条：宽 6px，`cursor:col-resize`，`role="separator"`、`aria-orientation="vertical"`、`tabIndex=0`；命中区比视觉宽 2px；拖动时给 `body` 加 `user-select:none`（本次交互结束即移除）；`←/→` 每次 ±16px，`Home` 复位 380。
- 持久化：`localStorage['pmdesk.splitWidth']`，默认 380，clamp 280–640；窗口变窄时按 `min(640, 60% 容器宽)` 再 clamp（不写回，避免把用户设置压死）。

## 4. 文档实时编辑规格（S4）

### 4.1 数据流

```
用户在会话里说「业务规则改成 X」
        │
        ├─(a) Agent 直接用会话工作区的文件工具改写 outputs/analysis/v1/REQ-…-需求分析-v1.md
        │      右栏轮询 GET /outputs/:id → 内容变化 → 重新渲染（实时）
        │
        └─(b) 用户在右栏编辑 → PUT /outputs/:id {content}
               内核落盘 + 记 output-edit 事件 + 审计 → 右栏立即回显并标记「已手动编辑」
```

两条通道都只碰 `outputs/` 下的产物文件，不写 `requirements` 表，因此不触犯「模型只产提案」的硬约束。

### 4.2 内核新增接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/outputs/:id` | `{id, kind, label, relPath, version, updatedAt, editable, content}`；`editable` 仅 `.md` 为 true；文件缺失返回 404 `OUTPUT_MISSING` |
| `PUT` | `/outputs/:id` | body `{content}`；仅 `.md`、仅 `pm/admin`、≤512KB；写盘 + 更新 `output_files.updated_at` + `logEvent('output-edit')` + `recordAudit('output.edit')`；返回同 `GET` |
| `GET` | `/requirements/:id/outputs` | 已有，补 `edited: boolean`（文件 mtime 晚于 `updated_at` 判定不可靠，改为表列 `edited_at`） |

约束：路径必须由 `output_files.abs_path` 反查并校验在 `projectWorkspace(projectId)` 之内（`path.relative` 不含 `..`），不接受客户端传路径。

### 4.3 客户端

- `OutputsCard` 行增加「查看 / 编辑」：选中后右栏顶部出现 **文档面板**（`DocPanel`），包含
  - 标题行：label + `relPath` + 状态（`最新` / `已手动编辑`）+ 保存按钮 + 「在侧栏打开」
  - 正文：Markdown 走「预览 / 源码」两个分段（`SegmentedTabs`）；预览用轻量渲染（标题、列表、表格、代码块、引用），源码用 `textarea`（等宽、行高 1.6）
  - 保存：`PUT /outputs/:id`；未保存时切走或关闭弹确认
- 轮询：面板打开时每 2000ms `GET /outputs/:id`；`content` 与本地不一致且本地未修改 → 直接替换并提示「文档已更新」；本地有未保存修改 → 只标记「有新版本，未覆盖」。
- 会话侧新增一条提示：当 `onActivity` 触发且文档面板打开时，立即刷新一次（不用等 2s）。

### 4.4 Agent 侧

- `systemPrompt.section` 追加规则：会话里确认过的内容要**直接落到对应 Markdown 产物文件**（路径以 `pmdesk_query kind=outputs` 返回的 `relPath` 为准），改完用一句话说明改了哪些段落；不要只复述结论，也不要声称已改而实际没写。
- `pmdesk_query` 增加 `kind: 'outputs'`（按 `requirementId` 返回 `outputs` 列表，含 `relPath`），agent 用它在写文件前定位路径。
- 会话 `cwd` 已经是 `projects/<projectId>`，`outputs/...` 是相对路径，agent 的读写工具可直接命中。

## 5. 验收

| 编号 | 验收 |
|---|---|
| A1 | 消息 200 条时工作页整体不出现滚动条，只有消息列表滚动；顶部三段始终可见 |
| A2 | 拖动分隔条：会话栏 280–640 之间变化，右栏不小于 360；刷新页面后宽度保持 |
| A3 | 分隔条可用键盘聚焦并用 ←/→ 调整，双击回到 380 |
| A4 | 窗口宽度 900px 时布局不塌陷（会话 280、右栏仍可读） |
| A5 | 右栏打开 `…-需求分析-v1.md`，会话里让 agent 改一段规则 → 2s 内右栏内容更新并提示 |
| A6 | 右栏编辑保存 → 磁盘文件内容与界面一致；事件流出现 `output-edit`，审计出现 `output.edit` |
| A7 | 试图 `PUT` 一个 `.html` 产物 → 400 `OUTPUT_READONLY`；guest/developer → 403 |
| A8 | 断网/接口 404 时文档面板显示错误文案而不是空白 |
| A9 | 单测 ≥149 全绿；e2e 增加 outputs 读写断言后 ≥95 全过 |

## 6. 风险

| 编号 | 风险 | 处置 |
|---|---|---|
| R1 | 宿主 `main` 插槽容器高度不确定，`height:100%` 仍可能塌陷 | 用 `ResizeObserver` 兜底取容器高度；最外层另给 `min-height: 520px` |
| R2 | agent 直接写文件绕过提案闸门 | 仅允许写 `outputs/**/*.md`，且在提示段明确「产物文件 ≠ 业务事实」 |
| R3 | 轮询与手写内容冲突 | 未保存态优先，只提示不覆盖 |
| R4 | 拖动分隔条与文本选择冲突 | 拖动期间禁用选择，结束恢复 |
| R5 | 文档面板体积 | 只读当前选中文件，≤512KB，超出提示并在侧栏打开 |

## 7. 分期

| 阶段 | 内容 | 估时 |
|---|---|---|
| P0 | 固定高度 + 固定头部 + 拖动分隔条 + 宽度持久化（S1–S3） | 0.5 天 |
| P1 | `/outputs/:id` 读写 + 文档面板 + 轮询 + agent 提示段与 `outputs` 查询（S4） | 1 天 |
| P2 | Markdown 预览增强、未保存态提示、侧栏打开入口 | 0.5 天 |

## 8. 待确认

- Q1 可编辑范围：仅生成的 `.md`（推荐）还是也允许改 `.html` 产物？
- Q2 右栏编辑是否要同步回分析版本（生成新版本提案），还是只改文件并标记「已手动编辑」？
- Q3 文档面板位置：右栏顶部固定（推荐），还是作为右栏内的一屏（替换当前环节内容）？
