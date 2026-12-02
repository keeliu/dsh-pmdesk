# 设计：环节技能准入、草稿确认与产物预览

## 1. 根因链

| 环节 | 现状 | 后果 |
|---|---|---|
| 分析落库 | 「阶段动作」把 `generate_analysis` 渲染成 JSON 模板，点按钮直接 `POST /actions`；内核 `source:'page'` 建提案并立即应用（`api.mjs:836-852`） | 无会话、无技能、用户手写 JSON；没有「先看内容再确认」 |
| 草稿呈现 | 右屏只展示已落库的 `versions[0]`；待确认提案在「提案」卡片只显示摘要 | 用户无法在确认前审阅分析正文 |
| 产物卡片 | `designStage()` 以文字行列出流程图与原型，仅一个「预览」按钮（`client.js:3007-3065`） | 无缩略图、无功能名称卡片、无多入口 |
| 侧栏打开 | `openInSidebar` 调 `service.openResource(address)`；控制器 `require()` 在无屏上会话时抛错（`sidebarRight: no session surface is mounted`）；工作台注册于 `main` 全局面板，`mounted === undefined` | 异常被 `catch` 吞掉 → 静默 `window.open`，表现为「打不开侧栏」 |
| 侧栏地址 | 已按 `dsh-resource://file/session/<sid>/<path>` 构造，`sessionId` 取绑定会话 | 地址正确；失败点不在地址，而在会话就绪状态 |
| 迭代说明书 | 客户端只 `openInTab('/iteration-specs/:id/html')`；内核 `preview.mjs` 的 `iteration-spec` 处理器从未被调用 | 无侧栏/全屏入口 |
| 知识库预览 | 说明书/迭代说明书在弹框中仅一个「在新标签页打开」；HTML 路由 CSP 为 `frame-ancestors 'none'`（`api.mjs:887-932`） | 弹框看不到全文，也无法内嵌 |
| 提交方 | 澄清只写 `requester_json`；`/submit-info` 只写 `submit_*` 列；详情读列 | 两处各写一半，详情「未填写」 |
| 技能门禁 | `SKILL_GATES` 仅在 agent 进程内 `skillUsage`；`createProposal` 不校验；`generate_spec` 无门禁 | 页面路径与重启后均可绕过；说明书无技能来源 |
| 设置页签 | 10 个页签平铺，其中四个为低频配置（`client.js:5075-5106`） | 常用页签被挤占，低频项与危险操作并列 |

## 2. 分析草稿与确认

### 2.1 阶段动作收敛

`StageActions` 只保留非生成类动作：`start_review`、`add_annotation`、`close_suggestion`、`request_change`、`schedule`、`link_related`、`publish_spec`、`confirm_prototype`。生成类动作（`generate_analysis`、`update_analysis`、`generate_prototype`、`revise_prototype`、`generate_spec`、`generate_flowchart`）从表单移除，改由 `STAGE_PROMPTS` 的会话提示触发（已存在 `POST /session/say`，`client.js:2590-2602`）。

`revise_prototype` 属于自然语言改稿，保留在会话提示中；`confirm_prototype` 是版本确认，保留为按钮。

### 2.2 草稿卡片

- 数据来源：`data.proposals` 中 `status==='pending'` 且 `action` 为 `generate_analysis | update_analysis` 的最新一条；`payload.analysis` 结构已由内核 `normalizeAnalysis` 归一（`services/actions.mjs:44-113`），字段含 `description / flows / functions / rules / supportFunctions / applicationDesigns / integrationSystems / acceptance`。
- 渲染：复用 `analysisStage()` 的区块组件（需求描述、功能设计、业务规则、支撑功能、集成系统、关联应用与验收、业务流程），输入改为提案 payload；顶部标注「草稿 · 未写入」，底部「确认写入 / 放弃」。
- 交互：确认 `POST /proposals/:id/apply`，放弃 `POST /proposals/:id/discard`，成功后刷新 `detail`；失败原位显示服务端原因（含 `SKILL_REQUIRED`、schema、状态门禁）。
- 已落库版本继续由 `versions[0]` 渲染，草稿与版本不并存优先级冲突：有草稿时草稿置顶，版本卡标注「当前版本 Vn」。

### 2.3 内核侧配合

`POST /requirements/:id/actions` 对受控动作返回 `409 SKILL_REQUIRED`（见 §5），因此即使旧前端仍提交也不会写库。

## 3. 产物卡片、缩略图与预览入口

### 3.1 卡片模型

| 环节 | 卡片单位 | 标题 | 元信息 | 预览地址 |
|---|---|---|---|---|
| 流程和原型设计 | 每个 `flowcharts` 行 | 流程图标题（steps 首节点前的 `title`，缺省「分析版本 Vn 流程图」） | `skill v版本` 或 `renderer` | `/pmdesk/api/flowcharts/:id/html` |
| 流程和原型设计 | 每个原型页面 | `page.name` + `page.module` | 原型 Vn 状态 · 技能 | `/pmdesk/api/prototypes/:id/html?page=N` |

缩略图 URL：`/pmdesk/api/requirements/:id/thumbnail?kind=flowchart|prototype&artifactId=..&page=N&v=<htmlSha1前12位>`。
`v` 由详情接口计算（对 `html` 取 sha1），客户端原样带在 `img` 地址上；`html` 变化即 URL 变化，天然失效。

### 3.2 缩略图服务（内核）

- 新增 `services/thumbnails.mjs`：
  - 缓存目录 `<projectWorkspace>/previews/thumbs/`，文件名 `<kind>-<artifactId>[-<page>]-<hash>.png`；命中直接返回。
  - 未命中：从产物行取 HTML（流程图 `flowcharts.html`；原型用 `renderPrototypePage(pages, page)` 重新渲染），写入临时 `.html`，调用无头浏览器截图。
  - 浏览器解析顺序：`PMDESK_BROWSER_PATH` → `%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe` → `%ProgramFiles%\Microsoft\Edge\Application\msedge.exe` → `%ProgramFiles%\Google\Chrome\Application\chrome.exe`；均不存在返回 `503 THUMBNAIL_RENDERER_MISSING`。
  - 参数：`--headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1280,900 --screenshot=<png> file:///<tmp html>`；超时 15s。
  - 并发：全局串行队列（最多 1 个进程），避免打开多份浏览器；排队超过 20s 的请求返回 `503 THUMBNAIL_BUSY`。
  - 生成成功后异步预热（产物 apply 后 fire-and-forget）：只预热最新一张，失败静默，不影响主流程。
- 路由 `GET /requirements/:id/thumbnail`：校验需求归属、`kind` 合法、`artifactId` 属于该需求；返回 `image/png` 与 `cache-control: private, max-age=3600`；失败返回 JSON 错误并附 `code`。

### 3.3 三种预览入口

1. **工作台内全屏预览**（默认，不依赖会话）
   - 新增同源内嵌路由：`/specs/:id/html?embed=1`、`/iteration-specs/:id/html?embed=1`、`/flowcharts/:id/html?embed=1`、`/prototypes/:id/html?page=N&embed=1`。
   - `embed=1` 只把 CSP 的 `frame-ancestors` 从 `'none'` 放宽为 `'self'`，其余（`default-src 'none'; style-src 'unsafe-inline'; img-src data:`）不变；不新增脚本能力。
   - 前端新增全屏遮罩组件：`iframe` 占满窗口、标题栏含文档名与「本机浏览器 / 会话侧栏 / 关闭」；`sandbox` 不授予 `allow-same-origin`，`referrerpolicy="no-referrer"`。
2. **本机浏览器**：`window.open(API + 原路由)`，保持 `frame-ancestors 'none'` 的顶层打开。
3. **会话侧栏**：
   - 若 `sidebarRight.mounted.getSnapshot() === sessionId` → `openResource(address)`。
   - 否则调用既有 `openHostSession(sessionId)`（`client.js:82-110`）切到该会话，轮询 `mounted`（100ms，最长 4s），就绪后 `openResource(address)`。
   - 失败返回 `{ok:false, reason}`，由调用方提示：「会话未在 DSH 主栏就绪 / 宿主未提供右侧栏 / 地址未被任何标签页认领」，并保留全屏与浏览器入口；不再静默降级。
   - 说明：工作台是全局面板，切到会话会离开工作台，这是宿主限制而非缺陷；按钮文案为「在会话侧栏打开」。

### 3.4 迭代说明书与知识库

- 迭代详情、迭代说明书面板：主按钮改为「全屏预览」（iframe `/iteration-specs/:id/html?embed=1`），次按钮「本机浏览器」「会话侧栏」；`previewArtifact('iteration-spec', {id, format:'html'})` 用于侧栏路径。
- 知识库 `DeliverablePreview`：`type==='html'` 时在弹框内直接嵌入同源 iframe（高度 60vh），并保留「全屏 / 新窗口 / 侧栏」；`type==='markdown' | 'json'` 原样保留，另加「全屏」把 markdown 渲染为只读 HTML 弹层。

## 4. 提交方同步

- 单一映射：`requester_json` 为真相，`submit_enterprise / submit_department / submitter_name / submitter_position` 为投影。
- 新增 `services/requester.mjs` 辅助 `projectRequester(req)`：从 `requester_json` 归一后返回四个投影字段；`requester_json` 为空时用列值合成，保证旧数据可读。
- 写入点：
  - `update_clarification` 应用后（`services/proposals.mjs:181` 附近）同时 `UPDATE requirements SET submit_*`。
  - `confirmRequirement` 写 `requester_json` 后同样投影（`services/confirm-core.mjs:45`）。
  - `saveSubmitInfo` 写列的同时合并进 `requester_json`（保留 `level / contact / external`）。
- 读取点：
  - `requirementDossier.submitter`（`api.mjs:212-218`）、列表行 `views.mjs:866-871`、`core.mjs:335-341` 统一用 `projectRequester`。
  - 详情「提交方」增加「级别」「联系方式」两行（只读来源 `requester_json`），未填写显示「未填写」。
- 冲突：同一请求里显式传入的字段优先于既有值；两边都为空时保持空，不生成占位。

## 5. 内核技能准入

### 5.1 门禁表

```js
SKILL_REQUIRED_ACTIONS = {
  generate_analysis:  { any: ['prd-analysis'], label: '需求分析' },
  update_analysis:    { any: ['prd-analysis'], label: '需求分析' },
  generate_flowchart: { any: ['prd-visuals', 'archify'], label: '流程图' },
  generate_prototype: { any: ['prd-prototype'], label: '界面原型' },
  generate_spec:      { any: ['prd-assemble'], label: '说明书' },
}
```

### 5.2 证据来源

- 已有事件 `skill-loaded`（`pmdesk-agent/index.js` 的 `pmdesk_skill` 写入 `logEvent`，payload 含 `slug / pack / version / at`）。内核查询：

```sql
SELECT * FROM events
 WHERE requirement_id = ? AND type = 'skill-loaded'
 ORDER BY created_at DESC LIMIT 20
```

再在内存中筛 `payload.slug ∈ gate.any` 且 `created_at` 距今 ≤ 12 小时；若载荷带 `sessionId`，必须等于提案会话。

- 新增 `repo.latestSkillEvidence(requirementId, slugs)`，供 `createProposal` 与 `generate_spec` 共用。

### 5.3 校验位置

- `repo.createProposal`：
  - `source !== 'agent'` 且动作受控 → `409 SKILL_REQUIRED`（页面不可直接生成产物）。
  - `source === 'agent'` 且无近期证据 → `409 SKILL_NOT_LOADED`（文案给出应加载的技能名与 `pmdesk_skill` 调用方式）。
  - 项目级动作（`create_project`、项目级 `publish_baseline`）不受控。
- agent 侧 `SKILL_GATES` 保留（快速失败，文案更早），并新增 `generate_spec: prd-assemble`；内核为准。
- `generate_spec` 应用时读取证据并写入版本来源：`specs` 增加 `skill_slug / skill_version` 列（`KERNEL_COLUMNS`），详情与知识库展示「生成技能 slug@版本」；历史版本保持空并标注「模板生成」。

### 5.4 与页面动作的关系

`POST /requirements/:id/actions` 对受控动作直接拒绝，不再 `createProposal + applyProposal` 一气呵成；页面按钮改为会话提示，正常路径无需页面动作。`POST /requirements/:id/proposals`（待确认）同样受 `createProposal` 校验。

## 6. 设置合并

- 页签：`项目信息 / 人员与角色 / 应用管理 / 技能管理 / 模型与凭据 / 审计 / 关于 PmDesk`。
- 「关于 PmDesk」内部为二级锚点导航：
  - **版本与更新**：沿用 `VersionPanel`（bundle 版本、路径、链接状态、待重启提示、重新检查）。
  - **输出策略**：原 `outputs` 分区键值表单。
  - **状态字典**：原 `statuses` 分区键值表单。
  - **危险操作**：原 `danger` 分区；仍要求输入「确认」后保存，文案并列说明影响范围。
- 保存语义不变：各分组独立保存，只提交本组 `values`；危险操作二次确认弹窗改为组内输入框，不再 `window.prompt`。

## 7. 方案取舍

- **只改前端确认按钮 vs 移除页面生成表单**：前者仍允许手写 JSON 绕过技能；选择移除，生成只走会话。
- **草稿单独建表 vs 渲染待确认提案**：提案已是唯一写入口；另外建草稿表会产生第二份真相，选择直接渲染 `proposals.payload`。
- **工作台内 iframe 预览 vs 仅侧栏**：侧栏受「全局面板无会话」限制且宿主渲染行为不可控；同源 iframe 可控、可测，作为默认。
- **放宽 CSP 到 `'self'` vs 新开页面**：只对内嵌路由放宽 `frame-ancestors`，且仍禁止脚本与外部资源，风险可控；不整站放宽。
- **缩略图用 puppeteer vs 系统浏览器无头**：不新增依赖、本机已验证可用；用 hash 缓存与串行队列抵消成本。
- **切会话打开侧栏 vs 直接报错**：切会话能满足「在侧栏看」的诉求；失败时明确原因并保留其它入口，不静默换行为。
- **提交方双向同步 vs 只改读取**：只改读取会让列表、导出等读列的位置继续为空；双向同步保证一个真相。
- **事件作为技能证据 vs 新表**：`skill-loaded` 事件已在生产写入；复用避免迁移，且事件本身可审计。
- **页面动作全部拒绝 vs 允许带技能证据**：页面没有会话上下文，无法证明技能；受控动作一律拒绝，非受控动作不受影响。

## 8. 风险

- **切会话离开工作台**：用户点「会话侧栏」后主栏切到对话，工作台的滚动位置丢失；按钮文案已说明，且默认入口是全屏预览。
- **缩略图首次生成慢**（1-2s/张）：卡片先显示骨架与「生成预览图…」，队列串行；同一产物只生成一次。
- **无 Edge/Chrome 的环境**：返回 `THUMBNAIL_RENDERER_MISSING`，卡片显示占位与原因，不阻断列表。
- **CSP 放宽**：仅 `?embed=1` 生效，且只放宽 `frame-ancestors`；需在测试中确认未携带 `embed` 的地址仍为 `'none'`。
- **技能证据过期**：12 小时窗口可能让长时间挂起的提案失败；错误文案要求重新加载技能并重新提案，不自动放行。
- **旧前端缓存**：旧 bundle 仍可能调用页面生成动作；内核拒绝并返回可读原因，不产生脏数据。
- **提交方投影冲突**：两个入口同时写时以最后一次为准，审计记录前后值；投影只覆盖四个字段，不动 `level/contact/external`。
- **`skill-loaded` 事件量**：每次加载都写事件，查询按需求 + 类型过滤并 `LIMIT 20`，不会全表扫描增长。
