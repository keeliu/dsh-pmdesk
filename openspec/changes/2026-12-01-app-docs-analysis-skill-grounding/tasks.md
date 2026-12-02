# Tasks: 应用文档图片、产物卡布局、技能落地与需求内容展示

## A. 设计规范图片上传

- [x] A1 `project-docs.mjs`：`UPLOAD_EXT` 增加 `.png .jpg .jpeg .gif .webp`，不加入 `.svg`；错误信息继续返回 `extensions` 列表
- [x] A2 `walk()` 返回 `previewable`（文本或图片）与 `readable`（仅文本）；`pickDoc` 只挑 `readable`，避免首选文档落到图片
- [x] A3 `listProjectDocs` / `listUploadedDocs` 透出两个标记，前端据 `previewable` 显示「预览」
- [x] A4 上传选择器 `accept` 与提示文案加入图片后缀（设计规范区与功能清单/操作手册一致）
- [x] A5 内核单测：png 上传成功、svg 拒绝、列表标记正确、`/previews/doc` 返回 `image/png`
- [ ] A6 e2e：上传 png → 列表预览 200 且 `content-type: image/png`（内核单测已覆盖，e2e 未加）

## B. 产物卡片布局与缩略图

- [x] B1 `cardGrid` 改为 `repeat(auto-fill, minmax(150px, 1fr))`，窄栏稳定两列、宽栏自动增加
- [x] B2 缩略图容器高 96、`object-fit: cover`；卡片保持标题 / 元信息 / 按钮三段
- [x] B3 新增 `absoluteHostUrl(path)`（页面源优先，否则 `__DSH_TRANSPORT__.streamBaseUrl` 源）
- [x] B4 新增 `Thumb` 组件：绝对地址加载，失败显示「预览图不可用」占位，不留空白
- [x] B5 流程图与原型卡片统一使用 `Thumb`；按钮仍走 `openPreview`

## C. 流程图技能落地

- [x] C1 `generate_flowchart` 新增必填 `basis`：`scenario`（≥10 字）与 `refs`（≥1）；错误码 `FLOWCHART_BASIS_REQUIRED` / `FLOWCHART_BASIS_EMPTY`
- [x] C2 `basis` 写入 `flowcharts.source_json` 并进事件日志
- [x] C3 接受技能产出的 `html`：仅当 `renderer` 对应技能已绑定；新增 `sanitizeSkillHtml` 去 script/iframe/object/embed/base/link、去 `on*` 与 `javascript:`，限 2 MB（`FLOWCHART_HTML_TOO_LARGE` / `FLOWCHART_HTML_NOT_ALLOWED`）
- [x] C4 有 `html` 时入库并记真实 renderer 与技能版本；无 `html` 时沿用内置渲染
- [x] C5 `prd-visuals/SKILL.md`：增加「图类型 → 必读分析字段」表与 `basis` 示例；说明 archify 已产出 HTML 时随提案提交
- [x] C6 `bundles/pmdesk-agent/index.js` 系统提示：生成前先读最新分析并按图类型核对段落，提交 `basis`
- [x] C7 内核单测：缺 basis 拒绝、basis 入库、HTML 清洗、未绑定技能提交 HTML 拒绝

## D. 原型遵循设计规范

- [x] D1 `generate_prototype` 接受 `designSpec.applications[]`（name、sources、tokens）；涉及应用有规范时必须提交，否则 `PROTOTYPE_DESIGN_SPEC_REQUIRED`
- [x] D2 `sources` 必须落在应用或全局「设计规范」目录，复用路径校验；越界 `PROTOTYPE_DESIGN_SPEC_PATH`
- [x] D3 令牌白名单与格式校验（颜色 `#hex`、长度 `px`、字体族字符串）；非法 `PROTOTYPE_DESIGN_TOKEN_INVALID`
- [x] D4 `prototypes` 增加 `design_spec_json` 列（`db.mjs` ALTER 列表），写入设计规范来源与令牌
- [x] D5 `prototype-html.mjs`：默认渲染器 `:root` 合并 `--page-*` 令牌，缺省回退原样式；`page.html` 原样返回
- [x] D6 详情接口返回 `designSpec` 摘要；卡片元信息显示来源数或「无设计规范」
- [x] D7 `pages[].module` 必填（新生成），缺失 `PROTOTYPE_MODULE_REQUIRED`；历史版本不回填
- [x] D8 `prd-prototype/SKILL.md`：输入增加设计规范读取步骤，提交契约加入 `designSpec`，令牌必须取自规范原文
- [x] D9 令牌要求写入 `prd-prototype/SKILL.md`（技能包不含 prd-design-spec）
- [x] D10 内核单测：缺规范/越界/非法令牌拒绝、令牌进入渲染、module 必填

## E. 迭代详情预览与导出

- [x] E1 `specRows`「预览」由相对 `<a href>` 改为 `openPreview(previewPathOf('iteration-spec', { id }))`
- [x] E2 Word/PDF/Markdown 导出 `href` 改为 `absoluteHostUrl(API + …)`
- [x] E3 迭代说明书预览 200 断言（接口侧）
- [ ] E4 手工验证：迭代详情预览开新页、导出为下载（需 DSH 运行）

## F. 分析右屏章节结构

- [x] F1 抽出共享分组函数：应用 → 模块 → 功能说明 / 业务规则说明 / 支撑功能说明；规则与支撑功能按 `module` 归属，未匹配归应用级
- [x] F2 `analysisCards` 重构为：需求描述 → 功能设计（应用/模块/三小节）→ 集成说明 → 关联应用与验收
- [x] F3 历史数据无 `module` 时归入「通用」，仅改分组标题
- [x] F4 `analysis-html.mjs` 同步章节结构与分组
- [x] F5 `prd-analysis/SKILL.md` 要求功能条目填写 `module`，规则/支撑功能尽量携带 `module`
- [ ] F6 分组函数在前端，无法直测；交付物 HTML 的模块小节由 stage-skills 用例断言

## G. 需求详情内容区

- [x] G1 左栏「基本信息」与「过程文档」之间新增「需求内容」：需求目标、功能设计、业务规则说明、支撑功能说明、集成关系
- [x] G2 复用 F1 分组函数，避免两处漂移
- [x] G3 无分析版本空态「还没有分析版本，进入工作台生成后在此查看」；无集成时空态
- [ ] G4 手工验证：有分析/无分析两种需求详情（需 DSH 运行）

## H. 验证

- [x] H1 `node --check` 全部改动文件
- [x] H2 `cd packages/kernel && npm test` 全绿
- [x] H3 `node scripts/serve.mjs` + `host-verify.mjs`：49/53 通过；仅会话目录与权限预设 4 项依赖 DSH 宿主路由，独立 serve 不提供
- [x] H4 `node scripts/e2e.mjs`：全新库 100/101，仅 `knowledge aggregates specs` 依赖演示库预置说明书（种子数据缺失）
