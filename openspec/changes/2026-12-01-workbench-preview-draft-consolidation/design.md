# 设计：工作台预览统一、环节草稿与项目信息回显

## 1. 根因链

| 现象 | 现状 | 代码位置 | 后果 |
|---|---|---|---|
| 项目信息为空 | 前端把 `{ profile: {...} }` 当画像本体读取 | `client.js` `ProjectInfoPanel`：`profile.data.name / systemScope` | 所有字段初始为空 |
| 项目信息为空 | 创建向导键与画像规范键不一致 | `ProjectWizard` 提交 `systemScope.{enterprise, apps}`、`enterpriseScope.{departments}`；`projects.mjs` 原样落库；`views.mjs` `projectProfile` 只读 `platforms / applications / modules / excluded` | 即使解开外层也读不到系统范围 |
| 查看/编辑无反应 | 编辑面板渲染在右栏 `main` 顶部，卡片在滚动区下方 | `RequirementWorkspace`：`doc ? h(DocPanel) : null` 位于 `stageBody` 之前 | 点击后内容在视野之外，表现为无效果 |
| 预览无反应 | `POST /preview` 之后才 `window.open` | `openArtifactInBrowser`（client.js） | 异步后新开标签被浏览器拦截，静默失败 |
| 迭代说明书预览变下载 | 「预览」链接指向导出路由 | `specRows`：`/iterations/:id/specs/:id/export?format=html`；`v2.mjs` 返回 `content-disposition: attachment` | 浏览器下载文件而非展示 |
| 预览样式不统一 | 知识库与设计环节使用工作台内全屏遮罩 | `ArtifactPreviewOverlay` + `?embed=1` iframe | 标题栏占位、滚动受限，用户多次要求改为新页面 |
| 环节被当门禁 | 状态 `需求分析中` 映射固定环节 `analysis`，设计页签显示「不在本环节」 | `stageFromStatus` / `stageHint` | 用户误以为不能生成流程图与原型 |
| 生成入口畸形 | 「阶段动作」下拉 + JSON 文本域直接 `POST /actions` | `StageActions` + `ACTION_TEMPLATES` | 绕过技能与草稿确认；与业务流程图不符 |
| 无通用草稿 | 只有分析有「分析草稿」卡片，流程图/原型/说明书仍直接落库或直接弹窗确认 | `analysisStage` 之外的 `designStage` / 说明书入口 | 用户无法先审阅再确认，也无「确认更新」 |

## 2. 项目信息回显与编辑

### 2.1 数据契约

`GET /projects/:id/profile` 返回 `{ profile: projectProfile }`。前端读取统一改为 `profile.data.profile`；`POST /projects/:id/profile` 的请求与响应同构。

画像规范形状：

| 分组 | 字段 |
|---|---|
| 标识 | `name`、`code`、`kind`、`parentProjectId`（只读） |
| 基本信息 | `type`、`description`、`background`、`ownerOrg`、`goals[]` |
| 系统范围 | `systemScope.platforms[]`、`applications[]`、`modules[]`、`excluded[]`、`notes` |
| 企业范围 | `enterpriseScope.mode`（`unified`/`personalized`）、`total`、`specialCompanies[]`、`provinceCompanies[]`、`notes` |
| 交付约定 | `conventions.branch`、`conventions.definitionOfDone` |

### 2.2 历史数据兼容

创建向导改为提交规范键；`projectProfile` 读取时对历史数据做一次归一：

- `systemScope.apps` → `applications`
- `systemScope.enterprise` → 作为 `platforms` 的一项（字符串按逗号拆分）
- `enterpriseScope.departments` → `provinceCompanies`
- `ownerName` 保留在 `profile_json.organizations`，不作为画像必填字段

归一在读取层完成，不在启动时批量改库；用户首次在设置页保存时写回规范形状，并递增画像版本与审计。

### 2.3 页面行为

- 页面顶部显示项目名称与编号（只读）与画像版本；分组沿用基本信息、系统范围、企业范围、交付约定。
- 已保存字段全部回显；保存后 `profile.reload()` 并提示新增应用同步结果（沿用现有 `syncApplicationsFromScope`）。
- 保存失败原位提示；不做局部字段保存（整页保存，减少部分写入）。

## 3. 统一预览页

### 3.1 路由

统一入口（全部 `GET`，可直接 `window.open`）：

| 路由 | 来源 | 默认表现 |
|---|---|---|
| `/previews/artifact/:kind/:id` | `spec` / `iteration-spec` / `flowchart` / `prototype` / `analysis` | 返回对应 HTML |
| `/previews/output/:id` | `output_files` 行 | 按扩展名转换 |
| `/previews/doc?projectId=&path=&applicationId=` | 上传文档 | 按扩展名转换 |

- `kind=prototype` 支持 `?page=N`；其余参数忽略。
- 既有分域路由（`/specs/:id/html` 等）保留以兼容旧链接，但前端不再直接使用。
- 默认按顶层页面打开，CSP `frame-ancestors 'none'`；带 `?embed=1` 时仅放宽为 `frame-ancestors 'self'`，供同源页面内嵌时不报错。

### 3.2 响应规则

| 扩展名 | `content-type` | 处理 |
|---|---|---|
| `.html` / `.htm` | `text/html; charset=utf-8` | 原样返回（已由内核生成的产物本身自包含、无脚本） |
| `.md` / `.markdown` | `text/html; charset=utf-8` | 渲染为 HTML 页面：标题、段落、列表、表格、代码块、行内粗体/斜体/链接（链接仅文本化，不生成可点击外链）；全部 HTML 转义 |
| `.docx` | `text/html; charset=utf-8` | 解包 `word/document.xml`，按段落/标题/表格顺序渲染；无法解析时返回原因页 |
| `.xlsx` | `text/html; charset=utf-8` | 解包 `xl/worksheets/sheetN.xml` 与共享字符串，每个工作表一个表格 |
| `.pdf` | `application/pdf` | `content-disposition: inline`，交给浏览器阅读器 |
| 其它 | `text/html; charset=utf-8` | 说明页：类型不支持 + 下载入口，不返回损坏内容 |

- 产物（HTML/Markdown/Word/Excel/PDF）与上传文档共用同一转换器，`services/preview-render.mjs` 为一个纯函数集合，便于单测。
- Markdown 渲染器自写（约 120 行），覆盖工作台产出的常用语法；不引入 `marked` 等依赖。
- Word 表格解析使用 `w:tbl / w:tr / w:tc`；段落使用 `w:p`；标题样式（`w:pStyle` 含 Heading）映射为 `h2`。
- Excel 只保留单元格文本，不解析样式、合并与公式；数值按原值输出。
- 转换结果按内容哈希缓存在进程内（最多 64 页、单页不超过 2MB，命中后提升为最近使用），源内容变化即失效；不写工作区，避免预览缓存文件长期残留。

### 3.3 安全

- 所有生成页面带 `content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'`（`embed=1` 时为 `'self'`）。
- 上传文档路径必须落在项目工作区内，沿用 `readProjectDocFile` 的越界校验；产物路径来自数据库记录，不接受外部路径。
- 页面不含脚本、外部字体、外部样式或图床；Markdown 的链接只渲染为文本，避免钓鱼跳转。

### 3.4 前端打开方式

新增客户端助手 `openPreview(path, title)`：

1. 解析宿主 HTTP 源：页面本身是 `http(s)` 时用 `location.origin`；DSH 桌面内页面是 `dsh-app://`，取 `globalThis.__DSH_TRANSPORT__.streamBaseUrl` 的源。取不到则不猜测地址，原位提示失败。
2. 拼出绝对地址 `源 + /pmdesk/api + path + ?embed=1`。DSH 的窗口控制器只把 `http(s)` 交给系统浏览器，`dsh-app://` 相对地址会被静默丢弃，因此绝不能再用相对 URL。
3. 若屏幕上有会话、右侧栏已注册 `browser` tab，则 `ctx.sidebarRight.openTab('browser', { params: { url } })` 在宿主内打开；否则同步 `window.open(url, '_blank', 'noopener')` 交给系统浏览器。
4. 开窗被拦截时提示「浏览器拦截了新窗口，请允许弹窗后重试」。

调用点全部改为传路径（不再先请求再开窗），错误在点击处可见。

### 3.5 入口清理清单

| 位置 | 现在 | 改为 |
|---|---|---|
| 工作台流程图/原型卡片 | 全屏预览（遮罩）+ 本机浏览器 | 一个「预览」新页面 |
| 工作台产物文件 | 查看/编辑（面板在视野外）+ 预览（异步拦截） | 「预览」新页面；Markdown 另给「编辑」弹框 |
| 需求详情过程文档 | 全屏预览 + 本机浏览器 | 「预览」新页面 |
| 知识库列表/详情 | 弹框内嵌 + 全屏 + 侧栏 | 「预览」新页面 |
| 迭代说明书 | 导出路由（附件下载） | 「预览」新页面；Word/PDF/Markdown 仍下载 |
| 交付物详情弹框 | iframe 内嵌 | 元信息 + 导出按钮，不再内嵌 |

`ArtifactPreviewOverlay`、`usePreviewOverlay`、`?embed=1` 的客户端使用一并移除；内核 `htmlCsp` 的 `embed` 分支保留但不再由前端调用，待后续清理。

## 4. 环节模型

### 4.1 页签与默认落点

- `stageFromStatus` 只决定打开工作台时的默认页签；页签可自由切换。
- 删除「不在本环节」提示与随之而来的禁用逻辑。
- 终态需求（已关闭/已丢弃）仍只读。

### 4.2 生成准入（内核不变，前端对齐）

| 动作 | 前置 | 会话 | 技能证据 |
|---|---|---|---|
| 分析 | 状态分析中/评审中（沿用） | 必须 | `prd-analysis` |
| 流程图 | 存在最新分析版本；状态分析中/评审中 | 必须 | `archify` 或 `prd-visuals` |
| 原型 | 存在最新分析版本；状态分析中/评审中 | 必须 | `prd-prototype` |
| 说明书 | 分析版本 + 已确认原型 | 必须 | `prd-assemble` |

前端只在缺少前置产物时提示「先生成分析/确认原型」，不再以页签或状态文案阻止操作。

### 4.3 移除项

- `StageActions` 组件与 `ACTION_TEMPLATES` 渲染：删除。动作清单 API 保留给会话工具使用。
- `SessionPane` 输入栏角色下拉：删除；`role / setRole` 仍用于顶部角色菜单与请求头。
- 输入栏保留权限预设（宿主支持时）、模型选择与发送。

## 5. 环节草稿与确认更新

### 5.1 草稿来源与缓存

- 会话技能产出的新内容或调整以**待确认提案**进入内核 `proposals`（`status='pending'`），这是草稿的权威副本。
- 前端不单独缓存草稿：刷新后由详情接口返回的 pending 提案直接恢复草稿卡，提案被确认、放弃或判为失败后自然消失，避免本地缓存与服务端提案出现两套状态。
- 提案在创建时记录当时的版本号（`payload.baseVersion`），前端据此在草稿卡标注「基于 V n」；当前版本已前进时标注「基于旧版本」。
- 未确认草稿绝不写入版本表；`proposals` 行不是版本。

### 5.2 草稿卡片

每个环节的右栏在最新版本卡之上增加草稿卡：

| 环节 | 草稿来源 action | 确认写库 | 放弃 |
|---|---|---|---|
| 分析 | `generate_analysis` / `update_analysis` | 新 `requirement_versions` V n+1 | 提案置为 discarded |
| 流程图 | `generate_flowchart` | 新 `flowcharts` 行（含图类型与技能） | 同上 |
| 原型 | `generate_prototype` / `revise_prototype` | 新 `prototypes` 版本（`status=draft`） | 同上 |
| 说明书 | `generate_spec` | 新 `specs` 版本（`status=draft`） | 同上 |

- 顶部标注「草稿 · 未写入」与来源技能；底部「确认写入 / 放弃」。
- 已有最新版本时，草稿标题显示「基于 V n」，并提供「确认更新」文案（语义相同，按钮文案区分首次写入与更新）。
- 确认走既有 `POST /proposals/:id/apply`，成功后刷新详情（草稿卡随提案状态消失）；失败原位显示 `code` 与原因，草稿与提案保持 pending 或标记失败。
- 放弃走 `POST /proposals/:id/discard`，随后刷新详情。

### 5.3 版本与并发

- 分析、原型、说明书版本号在确认时按当前最大版本 +1；流程图每次生成新行，不覆盖历史。
- 确认时携带提案创建时的 `baseVersion`；若确认前已有更新版本，服务端拒绝并返回「请先载入最新版本」，前端刷新后把草稿标注为「基于旧版本」，再次确认需重新由会话产出。
- 同一需求同一环节同时只有一张草稿卡（取最新 pending），旧 pending 提案在详情中折叠为历史提案。

## 6. 流程图图类型

### 6.1 契约

`generate_flowchart` 载荷扩展：

```
{
  diagramType: 'business' | 'architecture' | 'function' | 'dataflow' | 'sequence',
  title,
  renderer: 'archify' | 'prd-visuals',   // 可选，缺省按绑定优先级
  graph: {
    nodes: [{ id, name, kind, lane?, app?, note? }],
    edges: [{ from, to, label? }],
    participants?: [{ id, name }],        // sequence
    messages?: [{ from, to, label, order }] // sequence
  },
  steps: [...]                            // 兼容旧载荷，diagramType=function 时映射为节点链
}
```

### 6.2 渲染

- `business`：泳道式节点/边（按 `lane` 分组）。
- `architecture`：分层容器（平台/应用/集成系统）内的节点与依赖箭头。
- `function`：从左到右的步骤链，条件节点分叉。
- `dataflow`：节点 + 有向数据流，边上标数据对象。
- `sequence`：参与者纵轴、消息横线，按时序自上而下。

- 内核确定性渲染自包含 SVG + 内联样式，`frame-ancestors 'none'`；记录 `renderer=archify`（技能证据为 archify 时）或 `builtin`（降级），并附 `skill_slug / skill_version` 与 `diagramType`。
- archify 缺失时：`function` 仍可用内置步骤清单降级；其余类型返回明确失败原因（`FLOWCHART_RENDERER_REQUIRED`），不产出半成品。
- 图类型与标题写入 `source_json`，知识库与详情展示类型标签；缩略图沿用现有哈希缓存。

## 7. 测试策略

- 内核单测：
  - 画像：旧键读取归一、保存规范键、保存后回显、新增应用同步。
  - 预览：md/docx/xlsx/pdf 的 `content-type` 与首屏文本、路径越界拒绝、缺失文件原因页、CSP。
  - 草稿：确认生成新版本、放弃不写库、并发基线冲突、版本单调递增、流程图新行不覆盖。
  - 流程图：五种 `diagramType` 的渲染与技能记录、archify 缺失降级/拒绝。
- 端到端：`scripts/e2e.mjs` 增加画像回显、统一预览路由、迭代说明书预览、草稿确认链路断言；`scripts/host-verify.mjs` 增加真实宿主上的预览路由与画像回显检查。
- 手工验收：重启 DSH 后按 proposal.md 的 Acceptance 逐条走查，覆盖截图 1–5 的场景。

## 8. 决策与取舍

- **预览用新浏览器页面而非工作台内页面**：工作台本身已是 DSH 面板，再叠加遮罩与 iframe 会受宿主尺寸与 CSP 限制；新页面能做打印、缩放、另存，且不受弹窗之外的宿主状态影响。
- **同步 URL 而非 POST 物化**：POST 物化再打开会被弹窗拦截，且产生预览副本；直接 GET 按内容转换，URL 稳定可复用。
- **草稿权威在提案表**：纯前端缓存无法在刷新与多端之间保持一致，也无法携带技能证据；前端缓存只解决「刷新后仍看到草稿」的体验。
- **Word/Excel 只读转换**：在线编辑成本高且易损坏原文件；预览满足查阅，编辑仍以下载后本地处理为准。
