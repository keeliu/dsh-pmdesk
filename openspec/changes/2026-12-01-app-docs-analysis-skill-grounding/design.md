# 设计：应用文档图片、产物卡布局、技能落地与需求内容展示

## 1. 现状与根因

| 现象 | 现状实现 | 根因 |
|---|---|---|
| 设计规范上传 png 被拒 | `project-docs.mjs` 的 `UPLOAD_EXT` 不含图片；`listProjectDocs` 的 `previewable` 只看 `TEXT_EXT` | 白名单与可预览标记都没有图片；预览转换器其实已支持 |
| 右栏卡片只剩一列、缩略图空白 | `designStage` 的 `cardGrid` 固定 `minmax(240px, 1fr)`；`thumbUrl` 返回 `/pmdesk/api/...` 相对地址 | 窄栏放不下 240px 两列；相对地址在 `dsh-app://` 下加载失败 |
| 流程图未真正用 archify | `generate_flowchart` 只查绑定与技能证据，HTML 一律由 `flowchart-html.mjs` 生成，`renderer=archify` 仅记标签 | 技能产出的图模型没有进入内核产物 |
| 原型不读设计规范 | `generate_prototype` 只落 pages；`prototype-html.mjs` 使用写死的 `STYLE` | 没有设计规范输入、没有令牌字段、没有校验 |
| 迭代详情预览无反应 | `<a href={API + '/previews/artifact/iteration-spec/' + id}>` 相对地址 | 桌面壳把相对地址解析为 `dsh-app://`，非 http(s) 被窗口控制器拒绝 |
| 分析右屏与应用详情内容缺章节 | `analysisCards` 平铺四张卡；`RequirementDetail` 左栏无分析内容 | 纯展示结构问题 |

## 2. 文档区图片上传与预览

### 2.1 内核

- `UPLOAD_EXT` 增加 `.png .jpg .jpeg .gif .webp`；`.svg` 不加入。
- 新增 `IMAGE_EXT` 集合；列表项同时返回：
  - `previewable`：文本类或图片（决定 UI 是否给「预览」）
  - `readable`：仅文本类（决定能否作为分析输入/首选文档）
- `pickDoc` 筛选条件从 `previewable` 改为 `readable`，保证产品基线首选与回落不会选到图片。
- `readProjectDoc` 不变（只返回文本）；图片预览走 `/previews/doc` → `readProjectDocFile` → `renderFilePreview`（已有 `IMAGE_MIME` 分支，`kind:'raw'`）。
- 上传校验错误信息中的允许列表随白名单变化，前端直接展示服务端返回的 `extensions`。

### 2.2 前端

- 上传文件选择器 `accept` 与提示文案加入图片后缀（设计规范区提示：`≤50 MB，md/txt/html/json/csv/docx/xlsx/png/jpg/jpeg/gif/webp`）。
- 列表行对图片仍显示「预览」，点击走已修复的 `openPreview`（宿主 HTTP 绝对地址）。

### 2.3 安全

- 图片以原始字节返回，`content-type` 为 `image/png|jpeg|gif|webp`；统一预览路由对非 HTML 响应不附加 CSP，因此拒绝 svg（顶层 svg 可执行脚本）。raster 图片无脚本能力。
- 上传路径沿用 `safeDocName` 与目录约束，不新增路径入口。

## 3. 产物卡片布局与缩略图

- `cardGrid` 改为 `repeat(auto-fill, minmax(150px, 1fr))`；右侧栏默认宽度（约 360–420px）稳定两列，宽屏自动三列以上。
- 缩略图容器高度 132 → 96，`object-fit: cover`；卡片正文保持标题、元信息、按钮三段。
- 新增 `absoluteHostUrl(path)`：与 `hostHttpOrigin()` 同源规则（页面为 http(s) 用页面源，否则用 `__DSH_TRANSPORT__.streamBaseUrl` 源）；取不到时原样返回。
- 新增 `Thumb` 组件：`<img>` 使用绝对地址；`onError` 后切换为「预览图不可用」占位（12px，居中，`C.sub`），不再保留空白块。
- 流程图与原型缩略图共用该组件；卡片按钮仍调用 `openPreview`。

## 4. 流程图技能落地

### 4.1 提交契约（`generate_flowchart`）

```json
{
  "action": "generate_flowchart",
  "payload": {
    "title": "用券核销业务流程",
    "diagramType": "business",
    "basis": {
      "scenario": "移动收银在结算前查券并核销，超时降级为不展示券",
      "refs": ["flows:进入结算→查券→核销", "functions:查询可用优惠券", "rules:核销后金额回写订单"]
    },
    "steps": [{ "name": "进入结算", "kind": "start" }],
    "renderer": "archify",
    "html": "<!doctype html>…（archify 产出的自包含页面，可选）"
  }
}
```

- `basis` 必填：`scenario` 非空（≥10 字）、`refs` 至少一条；缺失分别返回 `FLOWCHART_BASIS_REQUIRED` / `FLOWCHART_BASIS_EMPTY`。
- `basis` 原样写入 `flowcharts.source_json` 并进事件日志，便于追溯「生成时理解了什么」。
- 各图类型的取数要求（写入技能正文，不硬编码在门禁）：
  - business：`flows` 与角色/分支；
  - function：`applicationDesigns[].functions` 的交接点；
  - architecture：`applicationDesigns` 与 `integrationSystems` 的层次与依赖；
  - dataflow：数据对象、来源、去向与触发时机；
  - sequence：参与方与消息顺序（含异常/回退）。
- 仍要求 `steps` 非空，保证图模型可被内置渲染器兜底。

### 4.2 技能 HTML

- `html` 只在 `renderer` 对应技能已绑定（archify 或 prd-visuals）时接受，否则 `FLOWCHART_HTML_NOT_ALLOWED`。
- 清洗（`sanitizeSkillHtml`）：
  1. 移除 `<script>`、`<iframe>`、`<object>`、`<embed>`、`<base>`、`<link>` 标签；
  2. 移除所有 `on*` 事件属性与 `javascript:` 值；
  3. 长度上限 2 MB，超限 `FLOWCHART_HTML_TOO_LARGE`；
  4. 清洗后为空则按未提供处理。
- 入库：`html` 为清洗结果，`renderer` 记为技能 slug，`source_json.skillTrace` 记录技能与版本；预览仍走 `/previews/artifact/flowchart/:id`，CSP `default-src 'none'` 兜底（外部资源与脚本即使残留也不会加载）。
- 未提供 `html`：沿用 `renderFlowchartHtml`，`renderer` 记录 `builtin`（或已绑定的 prd-visuals 但标注「按步骤清单渲染」）。

### 4.3 会话与技能正文

- `bundles/pmdesk-agent/index.js` 系统提示：生成流程图前先读最新分析版本，按图类型核对对应段落，再提交 `basis`；archify 产出的 HTML 随 `html` 提交，不得只写 `renderer`。
- `prd-visuals/SKILL.md`：新增「生成前必读段落」表（图类型 → 分析字段）与 `basis` 示例；保留「不手写 HTML」改为「archify 已产出 HTML 时随提案提交，未产出时由内核按 steps 渲染」。
- `archify/SKILL.md`（如存在本地副本）：提交前校验「业务场景/功能逻辑/数据流程/架构/时序」中与本图类型对应的一项已核对。

## 5. 原型遵循设计规范

### 5.1 提交契约（`generate_prototype`）

```json
{
  "action": "generate_prototype",
  "payload": {
    "designSpec": {
      "applications": [
        {
          "name": "移动收银",
          "sources": ["应用管理/APP-0002/设计规范/设计规范.md"],
          "tokens": { "accent": "#2b6cff", "text": "#1f2329", "muted": "#646a73",
                      "background": "#f7f8fa", "border": "#dee0e3", "radius": "10px",
                      "fontFamily": "-apple-system, \"Microsoft YaHei\", sans-serif", "fontSize": "13px" }
        }
      ]
    },
    "pages": [
      { "name": "结算页-用券", "app": "移动收银", "module": "收银结算",
        "functions": ["查询可用优惠券"], "states": [], "interactions": [],
        "html": "<!doctype html>…（可选，技能产出的页面）" }
    ]
  }
}
```

- 校验：
  - 每个涉及应用若存在设计规范（`resolveRequirementDocs` 返回的 `kind=design`），`designSpec.applications` 必须包含该应用，否则 `PROTOTYPE_DESIGN_SPEC_REQUIRED`（details 指出应用名）；
  - `sources` 必须落在该应用或全局「设计规范」目录内（复用 `resolveDocPath` 与设计目录约束），否则 `PROTOTYPE_DESIGN_SPEC_PATH`；
  - `tokens` 只接受白名单键，颜色须 `#rgb/#rrggbb`、长度类须 `数字+px`、字体族为字符串；非法值 `PROTOTYPE_DESIGN_TOKEN_INVALID`。
- 无任何设计规范时：允许提交，事件与结果标注「未找到设计规范」，不阻断。
- `pages[].module` 必填（新生成入口），缺失 `PROTOTYPE_MODULE_REQUIRED`；历史版本不受影响。

### 5.2 存储与渲染

- `prototypes` 增加 `design_spec_json TEXT`（沿用 `db.mjs` 的 ALTER 列表）。
- 详情接口返回 `designSpec` 摘要（来源数量与路径），卡片元信息显示「设计规范 · N 个来源」或「无设计规范」。
- `prototype-html.mjs`：默认渲染器的 `:root` 变量由 `designSpec` 合并：
  - `--page-bg`、`--page-text`、`--page-muted`、`--page-border`、`--page-accent`、`--page-radius`、`--page-font`、`--page-font-size`；
  - 缺省回退现有 `STYLE` 值；
  - 页面级 `page.html`（技能产出）原样返回，令牌不注入（技能已自行遵循规范）。
- 原型预览路由与缩略图逻辑不变。

### 5.3 技能正文

- `prd-prototype/SKILL.md`：输入增加「`pmdesk_query kind=docs` 读取当前应用的设计规范；无应用专属规范时读全局规范」；提交契约加入 `designSpec`；硬规则第 6 条改为「令牌必须来自设计规范原文，不得自拟颜色与圆角」。
- `prd-design-spec/SKILL.md`：产出规范时输出可机读的令牌块（上述键名），供原型引用。

## 6. 迭代详情预览与导出

- 迭代详情 `specRows` 的「预览」由 `<a href>` 改为 `Btn onClick={() => openPreview(previewPathOf('iteration-spec', { id }))}`。
- Word/PDF/Markdown 导出链接的 `href` 改为 `absoluteHostUrl(API + …)`，保留 `target="_blank"`；不可用状态逻辑不变。
- 预览路由 `/previews/artifact/iteration-spec/:id` 已存在；若某版本 `html` 为空，仍返回 404 原因页（不生成占位）。补一条迭代说明书预览 200 的接口断言。

## 7. 分析右屏章节结构

### 7.1 数据

- 功能对象保留可选 `module`（`{ name, module, description, acceptance }`）；规则与支撑功能为字符串或 `{ name, module }`。
- `normalizeAnalysis` 已透传对象字段，无需改 schema；`prd-analysis/SKILL.md` 要求每条功能填写 `module`，规则/支撑功能能归属模块时携带 `module`。

### 7.2 渲染

右屏卡片顺序：

1. **需求描述**：`description`。
2. **功能设计**（章节）：
   - 按 `applicationDesigns` 逐个应用；应用标题 + `summary`；
   - 功能按 `module` 分组（未标注 → 「通用」，全部未标注时只显示「通用」组）；
   - 每个模块块内三小节，缺失小节显示行内空态（不折叠）：
     - 功能说明：功能名 + 说明 + 验收；
     - 业务规则说明：`module` 匹配的规则；未匹配规则归入应用级「其它规则」，置于模块块之后；
     - 支撑功能说明：`module` 匹配的支撑功能；其余归应用级。
3. **集成说明**（章节）：`integrationSystems` 按系统列出方向、说明与集成点；无结构化集成时回退 `integration` 文本。
4. **关联应用与验收**：保持现状（应用标签、验收口径、业务流程摘要）。

`analysis-html.mjs`（分析版本预览页）同步：功能设计章节按应用 → 模块 → 三小节输出；集成说明独立章节。

### 7.3 兼容

- 历史分析无 `module`：全部归入「通用」，不改变可见内容，只改变分组标题。
- 章节空态文案沿用现有 `emptyLine`。

## 8. 需求详情内容区

- 左栏在「基本信息」与「过程文档」之间新增「需求内容」区，数据来自详情接口的 `clarification` 与 `analysis`：
  - **需求目标**：`clarification.goal`（澄清快照「目标与价值」）；
  - **功能设计 / 业务规则说明 / 支撑功能说明**：与第 7 节相同的分组渲染（抽出共享渲染函数，避免两处实现漂移）；
  - **集成关系**：`integrationSystems`（系统名、方向、集成点），无则空态「未识别到范围外集成系统」。
- 无分析版本：显示一个空态「还没有分析版本，进入工作台生成后在此查看」。
- 只读展示；修改入口仍为会话。

## 9. 测试

- 内核单测：
  - 图片扩展名上传成功、svg 被拒、列表 `previewable/readable` 标记正确、`/previews/doc` 返回 image mime；
  - `generate_flowchart` 缺 `basis` 拒绝、`basis` 入库、技能 HTML 清洗（script/on*/外链被移除）、未绑定技能提交 HTML 被拒；
  - `generate_prototype` 设计规范缺失/路径越界/令牌非法拒绝；令牌进入渲染 CSS；`module` 必填；
  - 分析分组函数（纯函数）输出应用 → 模块 → 三小节。
- `scripts/e2e.mjs`：上传 png → 列表可预览 → 预览 200 且 `image/png`；迭代说明书预览 200；缩略图 URL 为宿主绝对地址时 200。
- `scripts/host-verify.mjs`：新增图片上传与预览、流程图 basis、原型 designSpec 的拒绝路径。
- 前端：`node --check`；手工验证窄栏两列、缩略图显示、迭代详情预览与导出。

## 10. 决策记录

- **图片白名单排除 svg**：预览路由对非 HTML 响应不加 CSP，顶层 svg 可执行脚本；引入净化器成本高于本期收益。
- **流程图保留 steps 为必填**：技能 HTML 可能失败或缺失，steps 保证内置渲染器兜底与缩略图可用。
- **设计规范令牌只作用于默认渲染器**：技能产出 HTML 视为已遵从规范，内核不再二次改写，避免破坏技能布局。
- **`module` 不设为分析硬校验**：历史版本与技能产出节奏不同，硬校验会阻断已有分析；新原型生成要求 `module`，分析侧只做技能指引。
