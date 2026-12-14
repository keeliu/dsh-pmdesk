# 设计文档：评审门禁修正、详情页追踪布局与交互式原型

## 1. R1 评审进入门禁修正（services/status.mjs）

### 1.1 现状

`gateIssues(req, to)` 对「需求评审中」执行两条检查：

- 原型：`prototypes` 表存在 `status='confirmed'` 的记录 —— 与工作台 `confirm_prototype` 动作一致，保留。
- 说明书：`specs` 表（需求级说明书）存在 `status='published'` 的记录 —— 问题所在。实际流程生成的是 `iteration_specs` 表（迭代说明书，生成即存在、`status='draft'`）；需求级 `publish_spec` 是另一条独立动作链，与迭代流程脱节，导致门禁永远不放行。

### 1.2 方案

`gateIssues` 对「需求评审中」改为三条检查，依次是：

1. 存在已确认原型（不变），缺失时提示「原型未确认，无法进入需求评审」。
2. 需求已排入迭代（`requirements.iteration_id` 非空），否则提示「需求未排入迭代，无法进入需求评审」。
3. 该迭代存在至少一份迭代说明书（`iteration_specs` 表任意 `status`，含草稿），否则提示「迭代说明书未生成，无法进入需求评审」。

实现要点：

- 复用既有查询模式：`iteration_specs` 按 `iteration_id` 计数即可，不区分草稿/已发布（草稿行永不标记失效，语义稳定）。
- `requirementDetail` / dossier 已按目标状态调用 `gateIssues` 并返回 `transition.issues`，接口形状不变，前端提示语随内核返回自动更新，无前端改动。
- 迭代说明书**发布**语义不动：`assertReleasable`（发布门禁）、迭代分析风险、指标仍要求 `published` 且未失效。
- 需求级说明书 `specs` 表与 `publish_spec` 动作保留原样，不影响 specification-publishing 既有链路。

### 1.3 测试

- 更新 `status.test.mjs` 既有断言（原期望两条 issue 的场景改为按新条件构造）。
- 新增：草稿迭代说明书即放行进入评审；未排入迭代被阻断；原型未确认仍被阻断。
- `proposals.test.mjs` 中「原型未确认阻断 advance_status」用例保持不变（条件未变）。

## 2. R2 详情页追踪布局（bundles/pmdesk-workbench/client.js DossierPage）

### 2.1 现状

详情页右栏（`key:'rail'`，`flex: 0 0 300px`）内一个卡片同时包含「需求追踪」里程碑表与「状态事件」时间线（约 7018–7068 行）。左栏（`key:'main'`）依次是「基本信息」「需求内容」。

### 2.2 方案

- 把里程碑部分（卡片标题「需求追踪」+ 表格 + 编辑与逾期样式）整体移到左栏，「需求内容」卡片之后（约 6891 行后插入）。
- 右栏保留「状态事件」时间线，独立成卡，标题「状态事件」。
- 数据仍来自 dossier 的 `milestones` 与 `events`，无接口与数据库变化；里程碑编辑（`PATCH /requirements/:id/milestones`）行为不变。
- 左栏更宽，表格横向滚动需求减弱，但保留 `overflowX: 'auto'` 兜底。

## 3. R3 原型交互化

### 3.1 现状链路

1. `prd-prototype` 技能读分析（`kind=requirement` 的 `applicationDesigns[].functions` 的 `fields/states/interactions`）与设计规范，输出 `generate_prototype` 结构化载荷（页面 + 功能 + 状态 + 交互 + 8 项设计令牌）。
2. 内核 `generate_prototype` 动作校验并落库 `prototypes.pages_json / design_spec_json`。
3. 预览时 `prototype-html.mjs` 默认渲染器把数据画成「功能与内容卡片 / 页面交互列表 / 页面状态框」的说明书式页面；统一 CSP `default-src 'none'`，无脚本。

### 3.2 方案：技能产出交互页面，内核渲染器交互化，预览 CSP 分区

**A. 技能契约（prd-prototype SKILL.md 重写）**

- 输入不变；同时修正既有漂移（技能引用不存在的 `kind=docs`，统一为 `kind=knowledge` + `pmdesk_read_doc` 读设计规范文档）。
- 输出：`generate_prototype` 每个页面在既有数据字段（`name/app/module/functions/states/interactions`）之外新增 `html`——自包含交互页面 HTML，契约如下：
  - **界面结构**：系统框架（顶栏、应用与模块名）、页面标题、功能区块以真实控件呈现（表单字段、列表、按钮，取自分析 `fields/interactions`）、状态切换控件（默认/空/加载/错误/无权限，取自 `states`）、页间导航（`?page=N` 相对链接）。
  - **设计令牌**：颜色、圆角、字号、字体一律使用内核注入的 CSS 变量（`--page-accent/text/muted/bg/border/radius/font/font-size`），组件形态参考设计规范文档的「组件（状态）」「交互与反馈」章节；不得硬编码其它品牌色。
  - **自包含**：无任何外部资源——禁止 `http(s)` 的 `src/href`、`@import`、外部字体；图形用 `data:` 或纯 CSS。
  - **交互纪律**：交互只能写内联 `<script>`（无 `src`）并 `addEventListener`；禁止 `on*` 属性与 `javascript:` URL。
  - **缺项纪律**：分析未提供的字段/交互以占位控件呈现并标注「分析未提供」。

**B. 内核：默认渲染器交互化（prototype-html.mjs）**

- 对没有 `html` 的页面（历史数据、技能未产出），默认渲染器从「说明书式」升级为「交互界面式」：字段渲染为表单控件、交互渲染为可点击按钮并模拟反馈、状态以切换控件演示、页间导航栏、内联脚本实现切换；令牌注入保持不变。
- 说明书附录 A 与原型静态截图继续使用该渲染器的静态形态（脚本不执行）；说明书 HTML 中原型章节每页附「打开交互原型」链接，指向确认版本对应页面的预览地址（`target="_blank"`，独立新页面打开）。

**C. 内核：authored HTML 净化与校验（actions.mjs generate_prototype）**

- 新增 `sanitizePrototypeHtml`：允许内联 `<script>`；剥离 `<script src>`、`iframe/object/embed/base`、`on*` 属性、`javascript:` URL、外部 URL 的 `src/href`。
- 校验：净化后仍为自包含（无外部资源引用）、单页长度上限（如 200KB）、必须含页面容器元素。
- 违规时整单拒绝：`PROTOTYPE_HTML_INVALID` 并指出违规页面（不静默降级）。
- `page.html` 透传通道（`PROTOTYPE_SKILL_HTML`）改为走同一净化路径后落库/预览。

**D. 预览 CSP 分区（api.mjs）**

- 原型预览路由（`/requirements/:id/prototypes/:pid/html`、`/previews/artifact/prototype/:id`）改用原型专用 CSP：`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'`——允许内联样式与脚本，仍禁止一切外部请求（`connect-src` 回落 `default-src 'none'`）与页面嵌入。
- 其它预览（说明书、记忆、产物）CSP 保持不变。
- 预览继续走独立新页面（宿主 HTTP 绝对地址打开），不内嵌 iframe。

### 3.3 测试

- `prototype-html.test.mjs`：更新为交互版断言（默认渲染器含内联脚本、原型专用 CSP 值、仍无外部资源）；新增 `sanitizePrototypeHtml` 用例（内联脚本保留、`script src`/`on*`/外部 URL 剥离、超长拒绝）。
- `actions.test.mjs`：新增 `generate_prototype` 携带 `page.html` 落库与违规整单拒绝场景。
- agent 测试：技能源契约断言（SKILL.md 要求每页 `html` 字段与设计契约条款）。

## 4. 接口与数据结构清单

| 变更 | 位置 |
| --- | --- |
| `gateIssues` 需求评审中门禁条件替换 | packages/kernel/src/server/services/status.mjs |
| DossierPage 左栏插入需求追踪卡、右栏保留状态事件 | bundles/pmdesk-workbench/client.js |
| 默认渲染器交互化、令牌注入保留 | packages/kernel/src/server/services/prototype-html.mjs |
| `sanitizePrototypeHtml` + `generate_prototype` 接受 `page.html` | packages/kernel/src/server/services/actions.mjs |
| 原型预览路由 CSP 分区 | packages/kernel/src/server/api.mjs |
| `prd-prototype` 技能重写（交互页面契约） | bundles/pmdesk-agent/skills/prd-prototype/SKILL.md |
| 单测更新与新增 | packages/kernel/test/、bundles/pmdesk-agent/test/ |

无数据库结构变更：页面 HTML 存入既有 `prototypes.pages_json`；无新增路由。

## 5. 验证策略

- 内核全量测试与 agent 测试全绿；`node --check` 全过。
- 宿主重启后实机核对：评审门禁三种阻断与放行路径、详情页新布局、交互原型「生成—预览交互—确认」闭环、说明书内原型仍静态呈现。
