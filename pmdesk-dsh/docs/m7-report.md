# M7：需求工作页布局改造与文档实时编辑（SPEC-0005）

对应规范：[0005-split-pane-and-live-docs.md](specs/0005-split-pane-and-live-docs.md)

## 1. 四条要求的落地方式

| 要求 | 实现 |
|---|---|
| 左下会话框高度固定、内容滚动 | 页面根容器 `height:100%; overflow:hidden`，只有会话消息列表和右栏各自滚动；`header` 与环节条 `flexShrink:0` |
| 左右宽度可拖动 | 会话栏与右栏之间插入 `Splitter`（6px，`cursor:col-resize`）；拖动范围 280–640（同时受「右栏至少 360」约束），双击或 `Home` 复位，`←/→` 每次 16px；宽度存 `localStorage['pmdesk.splitWidth']` |
| 上方内容固定在顶部 | `shell` 为列 flex，header 固定，`panes` 区域 `flex:1; minHeight:0; overflow:hidden` |
| 会话确认后更新 MD 并在右下查看/修改 | Agent 用文件工具直接改写 `outputs/**.md`；右栏顶部 `DocPanel` 2.5s 轮询同一文件，可预览 / 改源码 / 保存；侧栏预览仍然可用 |

## 2. 数据流

```
用户在会话里说「确认：范围只覆盖华东区」
        ↓  agent（prompt 第 12 条）
文件工具改写 <workspace>/outputs/analysis/v1/REQ-xxx-需求分析-v1.md
        ↓  DocPanel 2.5s 轮询 GET /outputs/:id
右栏显示新内容（本地未改则自动替换；本地已改则提示「有新版本，未覆盖」）
        ↓  用户可继续编辑
PUT /outputs/:id → 写盘 + edited_at/edited_by + 事件 output-edit + 审计 output.edit
```

产物文件与业务事实严格分层：改 `.md` 不改 `requirements`、`requirement_versions`，也不触发任何提案；要改业务字段仍走提案 + 确认。

## 3. 内核

- `output_files` 增 `edited_at`、`edited_by`（`KERNEL_COLUMNS` 追加）
- `outputs.mjs`：`getOutput` / `readOutput` / `saveOutput` / `editableOutput`
  - 仅 `.md` 可编辑（HTML/PDF 等一律只读，`OUTPUT_READONLY`）
  - 路径必须落在项目 workspace 内（`path.relative` 校验，`OUTPUT_UNSAFE`）
  - 单文件上限 512KB（`OUTPUT_TOO_LARGE`）
- 路由 `GET|PUT /outputs/:id`：写操作要求 pm/admin，成功写 `output-edit` 事件与 `output.edit` 审计，返回带 `edited` 标记的 `output`

## 4. 客户端

- `markdownToHtml`（标题/列表/引用/代码块/行内码/加粗，先转义再渲染）用于预览态；源码态是纯 `textarea`
- `DocPanel` 状态：`dirty`（本地未保存）、`stale`（服务端有新版本但本地已改）、`edited`（已手动编辑过）
- `OutputsCard` 的 `.md` 行多一个「查看/编辑」入口，直接在同一右栏打开 `DocPanel`

## 5. 验证

| 项 | 结果 |
|---|---|
| `node --check`（kernel / agent / workbench） | 通过 |
| 单测 `packages/kernel` | **149 pass / 0 fail**（`outputs.test.mjs` 12 条） |
| e2e（干净数据目录，4312） | **95 passed / 0 failed** |
| bundle | workbench / agent 需重装；内核路由需重启 DSH |

新增单测/断言覆盖：读回原文、HTML 只读、保存后文件内容与 `output-edit` 事件 + `output.edit` 审计、developer 403 / admin 200、重新 sync 后仍保留 `edited`、513KB 拒绝、guest 不能改。

## 6. 需要人工确认

1. 重启 DSH（内核新增 `GET|PUT /outputs/:id`）。
2. 打开任一需求：确认顶部三段不随内容滚动、会话区高度固定、拖动分隔条时左右变化且刷新后保持。
3. 在会话里说「把范围改成只覆盖华东区」，等 Agent 改完 `.md`，看右栏是否自动出现新内容；再手动改一处并保存，确认出现「已手动编辑」。

## 7. 遗留

- 拖动只支持鼠标/触控笔（`pointermove`），键盘只有 `←/→` 与 `Home`，没有完整的方向键焦点环。
- `.md` 之外的产物（HTML 原型、说明书 HTML）仍然只读，需要在代码里改或在会话里让 Agent 重生成。
- `DocPanel` 轮询是 2.5s 固定间隔，没有做增量 diff。
