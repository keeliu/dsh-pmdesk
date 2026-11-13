# ADR-0004 工作台的 UI 落点

- 状态：已采纳（2026-11-08）
- 相关：ADR-0002、ADR-0003

## 背景

pmdesk 现有前端是自带 hash 路由 + 全局 CSS 的独立 SPA。DSH 插件的 UI 必须是 slot 里的 React 组件，
不能 iframe 承载页面，不能 `require` 宿主的 Client 包，样式只能用 `--dsw-alias-*` token。
因此"把 `app/src` 整个搬进插件"不可行，需要明确的落点与重写边界。

## 决策

| 界面 | 落点 | 说明 |
| --- | --- | --- |
| 工作台主页（项目/需求池/详情） | `main` 槽，key=`pmdesk` | 与 `conversation`/`plugins`/`schedules` 并列的独立入口 |
| 侧栏入口图标 | `sidebar.panellist`，id=`pmdesk` | 不可用时降级 `sidebar.footer.action` |
| 需求环节视图（澄清/分析/原型/评审） | `conversation.view` | 会话内视图页签，与右侧只读面板对应 |
| 提案卡 | `tool.call.toolview`，key=`pmdesk_propose_action` | 按工具名 keyed，phase 驱动三种渲染 |
| 详情/评审/设置等大页面 | `main` 内自绘子路由（组件内状态） | 不引入 react-router，避免与宿主路由冲突 |

代码复用边界：`status.ts` 的常量表并入内核；`ui.tsx` 的基础组件按 token 重写；
`styles.css` 不迁移（全局类会污染宿主）；`api.ts` 重写（需要取消/超时/错误分层）。

## 证据

- `main` 槽：keyed、scope root、`replaceRisk: shadows-shipped-ui`，已占用 key `conversation`/`plugins`/`schedules`/`zmtgzt-workbench`；
  标准 props 为 `useRemoteAccess/useResource/useContextMenu/useWorkspaces/usePanelInfo/useSessions/useSessionStatus/useSessionRetainInfo/useSessionAccess/useWorkspaceAccess`。
- `sidebar.panellist`：列表槽，注册项 `{ id, order, label }`，点击与 active 由侧栏负责。
- `tool.call.toolview`：keyed、scope session，key 必须等于工具 wire name，拼错永不渲染；ownerProps 含 `callId/toolName/phase` 与三种 phase block。
- 实测：`listSubTree(root:'main')` 出现 `{registrant:'@local/pmdesk-spike-ui', key:'pmdesk', active:true}`；
  `listSubTree(root:'tool.call.toolview')` 出现 `{key:'pmdesk_probe_action', active:true}`。
- 主题 token 可用：`--dsw-alias-bg-base/-bg-layer-1/-bg-layer-2/-bg-overlay/-border-l1/-border-l2/-brand-primary/-label-primary/-label-secondary/-state-error-primary/-state-idle-primary/-state-success-primary/-state-warn-primary`。

## 后果

- 页面需要重写，但**信息架构可保留**：两池 + 五环节 + 左会话右只读。
- 无法在本会话肉眼看渲染效果（`read_browser` 只对团队成员 Bot 开放），像素级验收必须由用户在 GUI 里做，
  插件侧只保证"注册 active + 路由 200 + 数据契约"。

## 追加（2026-11-13）：主界面迁到 conversation.view

用户要求工作台"作为 DSH 插件直接在 DSH 中打开，而不是单独作为一个网站页面"。据此修订落点：

| 面 | 旧 | 新 |
| --- | --- | --- |
| 工作台本体 | `main[pmdesk]` 全量页面（六页签 + 左列表右详情） | `conversation.view[pmdesk]`：一个需求会话内的只读工作台 |
| 侧栏入口 | 同上，点开即整站 | `main[pmdesk]` 退化为需求导航器（列表 + 登记 + 打开会话） |
| 提案确认 | 页面按钮 | 视图按钮 + 聊天卡片按钮，均二次确认，共用 `kernel.applyProposal` |

`conversation.view` 注册契约（实测）：kind=list、scope=session、ownerProps 含 `viewRequest/openView/completeViewRequest`，标准 props 含 `sessionId/useSession/useChat/...`。详见 SPEC-0001。
