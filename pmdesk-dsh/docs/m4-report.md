# M4 报告：SPEC-0002 改版（批次 1–2）

日期：2026-11-15
范围：按 `docs/specs/0002-pm-workbench-redesign.md` 的 P0 推进；P1/P2 尚未开始。

## 一、已交付

### 1. 设计系统（截图提取）
`bundles/pmdesk-workbench/client.js` 顶部新增 token 常量 `T`：

| 组 | 值 |
|---|---|
| 圆角 | chip 6 / control 8 / box 10 / card 12 / overlay 16 / pill 999 |
| 间距 | 4 / 8 / 12 / 16 / 24 |
| 字号 | meta 11 / small 12 / body 13 / sub 15 / title 17 / page 20 / hero 28 |
| 控件高度 | tab 32 / button 32 / button-sm 28 / input 36 / icon 32 / avatar 24 |
| 布局 | topbar 56 / contentMax 1200 / session 320 / context 420 |

组件：`SegmentedTabs`（胶囊轨道，激活为黑底白字）、`Btn`（主按钮黑底）、`Chip`（22px 高）、`Section`（15px/600）、`Card`（12 圆角 + 轻阴影）。颜色沿用宿主 `--dsw-alias-*`。

### 2. 信息架构
`main[pmdesk]` 从「148px 左导航 + 6 个 section」改为：
- 顶栏 56px：品牌 / 居中六页签 / 右侧搜索框 + 项目选择（含「＋ 新建项目」）+ 身份 + 刷新
- 内容区单列，`maxWidth 1200` 居中

页签：`PM 工作台 / 需求澄清 / 需求池 / 迭代 / 输出物 / 设置`。没有独立「项目」页签，项目通过顶栏切换器进入，新建也在切换器内。

### 3. 设置
`SettingsHome` 四个子页签：项目信息（读写项目画像）、技能管理（沿用技能库）、用户及角色（只读矩阵）、审计（项目审计流水）。

### 4. 需求工作页（会话内视图）
`conversation.view[pmdesk]` 增加环节栏：`需求澄清 / 需求分析 / 流程和原型设计 / 需求评审`。
- 环节由需求状态推导，允许手动切换；与当前状态不一致时显示「当前状态是「X」，不在本环节」
- 澄清：澄清缺口、澄清表单、状态推进、确认入池
- 分析：功能设计说明、业务规则说明、支撑功能/集成/关联应用/验收口径
- 流程和原型设计：流程图清单（预览）、原型页面清单（逐页预览）
- 评审：评审问题清单 + 每条问题「可能影响的功能 / 规则」（确定性匹配）
- 提案、事件时间线始终可见

### 5. 内核新增
| 接口 | 说明 |
|---|---|
| `GET /users` | 用户 + 角色 + 角色权限矩阵 |
| `GET /projects/:id/audits` | 审计流水（limit ≤ 200） |
| `GET /prototypes/:id/html?page=` | 确定性原型页渲染（自包含、无脚本、CSP 锁定） |
| `detail.flowcharts` | 流程图清单 |
| `detail.suggestions[].impact` | 评审问题的确定性影响（功能/规则匹配） |

`overview.dimensions`：需求（按环节/优先级）、迭代、输出物、项目维度的计数。

### 6. 原型渲染器
`packages/kernel/src/server/services/prototype-html.mjs`：单页渲染，含默认/空/加载/错误/无权限五态；HTML 全转义；不引入脚本与外部资源。

## 二、验证
- `node --test "test/*.test.mjs"`（`packages/kernel`）= **136 pass / 0 fail**
- `node scripts/e2e.mjs`（干净数据目录，dev server 4311）= **87 passed / 0 failed**
- 手工验证：`GET /prototypes/:id/html?page=0` → 200 `text/html`，无 `<script`，CSP `default-src 'none'`
- `node --check` 通过（client.js / api.mjs / views.mjs / prototype-html.mjs）

修掉的历史缺陷：`test/domains.test.mjs` 用 `path.resolve('seed', …)` 依赖 cwd，改为 `skills.seedZipPath()`（此前 6 条技能测试在任何 cwd 下都可能失败）。

## 三、未完成 / 待确认
1. **宿主重启**：内核新路由（`/users`、`/projects/:id/audits`、`/prototypes/:id/html`）在 `http://127.0.0.1:62784` 仍 404，需重启 DSH；客户端页面同样需刷新。
2. **像素级验证**：本会话无浏览器控制，页签、三栏比例、胶囊页签的视觉效果需人工确认。
3. **P1**：需求澄清/需求池的差异化视角（当前共用 `RequirementsPanel`）、需求页与侧栏会话的联动刷新（当前靠手动刷新）、概览四维 KPI 卡的视觉细化。
4. **P2**：自绘会话栏（`POST /sessions/:id/say` + `GET .../messages` 的 spike 未做）、评审影响的模型增强、可配置快捷指令。
5. 四个 agent preset 仍未创建（缺默认 preset 模块清单）；已记为待确认。
