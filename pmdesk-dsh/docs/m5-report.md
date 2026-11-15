# M5 交付报告：SPEC-0003 登记入口、需求管理页与顶部栏收敛

日期：2026-11-15
分支：feat/dsh-plugin

## 1. 本轮完成的内容

| 需求 | 落点 | 结果 |
| --- | --- | --- |
| 需求澄清成为登记唯一入口 | `ClarifyPage`（client.js） | 左右布局：左 380px 待澄清箱 + 需求池，右登记表单；按钮改「澄清需求」，登记后直接进入需求管理页，不再新开会话 |
| 需求池新增改弹框 | `PoolPage`（client.js） | 「新增需求」开 `Modal`，确认后在待澄清箱出现 |
| 迭代新增改弹框 | `IterationsPanel`（client.js） | 「新增迭代」开 `Modal`（名称/目标/起止/容量） |
| 需求池行内动作 | `PoolPage` | 「需求管理」进入管理页，「详情」进入只读档案页 |
| 只读档案页 | `DossierPage` + `GET /requirements/:id/dossier` | 基本信息、需求澄清、需求分析、流程图预览、界面原型预览、操作日志 |
| 顶部栏收敛 | `Workbench`（client.js） | 胶囊页签移到左上角；去掉顶部需求搜索；人员下拉改成右上头像菜单（身份切换 / 数据目录 / 关于）；刷新改为图标按钮 |
| 移除会话内页签 | `client.js` 注册块 | 删除 `conversation.view[pmdesk]` 与 `RequirementView`，会话顶部不再出现 “Pmdesk” 页签 |

## 2. 内核改动

- `packages/kernel/src/server/api.mjs`：新增 `GET /requirements/:id/dossier`（`requirementDossier()` 聚合基本信息、澄清、提出方、涉及应用、最新分析、流程图、原型、说明书、评审、建议、变更、关联、里程碑、事件、提案）；复用已有 `/users`、`/projects/:id/audits`。
- 上一轮新增的 `dimensions()` 已挂到 `overview().dimensions`，供 PM 工作台四维卡使用。

## 3. 验证

- `node --check bundles/pmdesk-workbench/client.js` 通过；`node --check packages/kernel/src/server/api.mjs` 通过。
- `node --test "test/*.test.mjs"`（在 `packages/kernel` 下）：**137 pass / 0 fail**，新增 `the dossier exposes one requirement end to end`。
- 干净数据目录下 `node scripts/e2e.mjs`：**87 passed / 0 failed**（全部走 4311 开发服务器）。
- 宿主侧：`/pmdesk/api/users` 已返回 5 个角色；`/pmdesk/api/requirements/:id/dossier` 在宿主上仍返回 `{"error":"接口不存在"}` —— 宿主进程里的 ESM 模块缓存未失效，需要重启 DSH 才能加载新内核代码（客户端 bundle 已通过重装生效：`conversation.view` 的 occupant 已无 pmdesk）。

## 4. 需要人工确认

1. 重启 DSH 后，在侧栏点 “Pmdesk” 打开工作台，确认：胶囊页签在左上角、无顶部搜索、右上角是头像菜单、刷新是图标。
2. 需求澄清页左右布局、登记后直接进入管理页。
3. 需求池「新增需求」「详情」「需求管理」三个入口。
4. 会话顶部已无 “Pmdesk” 页签。

## 5. 追加：顶部栏对齐设计稿（2026-11-15 第二轮）

- 移除顶栏左侧的品牌文字块，六个页签的胶囊组成为左上角第一个元素；胶囊轨道改为白底、1px 细边框、全圆角，激活项黑底白字（对齐设计稿的分段控件）。
- 右上角操作区按设计稿重排为三件：圆形描边图标按钮（刷新）、胶囊容器内的项目下拉（无边框 select + chevron）、胶囊头像按钮（24px 圆头像 + 当前角色名 + 展开个人中心菜单）。
- 文件：`bundles/pmdesk-workbench/client.js`（`SegmentedTabs` 样式与 `Workbench` 顶栏）；`node --check` 通过；bundle 已 remove + install（`application: applied`），客户端热更新生效，无需重启 DSH。
- 仍需人工确认：胶囊组与右侧三件在浅色/深色主题下的对齐与高度（本会话无浏览器控制）。

## 6. 遗留

- 概览四维 KPI 卡的 UI 尚未接 `dimensions`（数据已就绪）。
- 会话与右栏的实时联动仍为手动刷新。
- agent preset 仍未建；spike bundle 已移除。

## 7. 配色：浅色/深色两套 + 跟随 DSH 主题

- `bundles/pmdesk-workbench/client.js` 的 `C` 由单一常量改为 `PALETTES.{light,dark}` + 模块级 `C` 指针；`usePalette()` 订阅并在主题切换时重渲染（`Workbench`、`SettingsSkills`、`ProposalToolView` 三处根组件各调用一次）。
- 取色来源：参考截图（暖白画布 `#fafaf9`、纯白卡片、`#1d1d1f` 近黑文字、`#ececea` 细边、`#3b6ef6` 蓝强调）。深色为对应值：画布 `#161617`、卡片 `#1e1e20`、文字 `#f2f2f4`、边 `#2b2b2f`、蓝 `#7d9dff`。
- 主题来源：客户端 `theme` 服务（`ctx.theme.getTheme().active.colorScheme`）+ `theme/change` 事件；服务不可用时保持浅色。**不跟随 `prefers-color-scheme`**，以用户在 DSH 中选择的主题为准。
- 主按钮/激活页签的文字色改为 `C.onPrimary`（浅色白字、深色近黑字），避免深色下白底白字。
- 已验证：`node --check` 通过；bundle remove + install `application: applied`；`listSubTree(main)` 中 `pmdesk` 仍 active。
- 待人工确认：在 DSH 设置里切浅色/深色，观察面板是否即时切换（热点：状态胶囊淡底、点阵网格、卡片阴影）。