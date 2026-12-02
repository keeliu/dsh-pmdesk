# Tasks: 工作台预览统一、环节草稿与项目信息回显

## A. 项目信息回显与编辑

- [x] A1 内核画像读取归一化：`projectProfile` 内用 `legacySystemScope` / `legacyEnterpriseScope` 把 `apps→applications`、`enterprise→platforms`、`departments→provinceCompanies` 等旧结构映射到当前字段，`GET /projects/:id/profile` 返回归一化后的 `profile`
- [x] A2 画像写回：`POST /projects/:id/profile` 接受当前结构，合并保留未提交字段，记录画像版本
- [x] A3 创建向导提交改为当前画像结构，移除旧键名
- [x] A4 设置页 `ProjectInfoPanel` 改为读取 `profile.profile` 并渲染分组只读视图；拥有编辑权限时提供编辑表单与保存
- [x] A5 编辑保存后重新拉取画像并刷新展示；保存失败在表单顶部原位提示服务端原因（项目类型等由内核校验）
- [x] A6 设置页与创建向导共用同一套字段定义（`PROJECT_TYPE_OPTIONS`、`splitListText` / `joinListText`）

## B. 统一预览页（内核）

- [x] B1 新增 `services/preview-render.mjs`：Markdown→HTML（自实现渲染器）、docx→HTML（fflate 解包 + document.xml 段落/表格）、xlsx→HTML（sharedStrings + sheet 表格）、PDF 透传、未知类型说明页
- [x] B2 新增路由 `GET /previews/artifact/:kind/:id`（spec、iteration-spec、flowchart、prototype、analysis），prototype 支持 `?page=N`
- [x] B3 新增路由 `GET /previews/output/:id`（工作台中间产物）
- [x] B4 新增路由 `GET /previews/doc?projectId=&path=&applicationId=`，路径必须落在项目工作区内
- [x] B5 统一 CSP：`default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'`；HTML 类内含协议减少重复；带 `?embed=1` 时放宽为 `frame-ancestors 'self'`，允许同源页面内嵌
- [x] B6 转换结果按内容哈希做进程内缓存（最多 64 页、单页 ≤2MB，命中后提升为最近使用）；不写工作区，避免缓存文件残留
- [x] B7 错误码：`PREVIEW_NOT_FOUND`、`PREVIEW_UNSUPPORTED`、`PREVIEW_CONVERT_FAILED`、`PREVIEW_PATH_INVALID`（文档路径越界/越权统一映射）
- [x] B8 迭代说明书预览改走 B2，不再命中 `content-disposition: attachment` 的导出路由

## C. 入口收敛（前端）

- [x] C1 新增 `openPreview(path, title)`：把预览地址拼成宿主 HTTP 源（页面为 http(s) 时用页面源，否则取 `__DSH_TRANSPORT__.streamBaseUrl` 源）的绝对地址并附加 `embed=1`；优先在拥有屏幕会话时用右侧栏浏览器 tab 打开，否则 `window.open` 交给系统浏览器；取不到 HTTP 源或开窗被拦截时原位提示，不再静默失败
- [x] C2 删除 `openArtifactInBrowser` 的异步先请求后开窗逻辑，全部预览改走 `openPreview`
- [x] C3 产物卡按钮统一为「预览」；移除工作台内「全屏预览」与遮罩预览入口
- [x] C4 `DeliverablePreview` 分析分支保留 HTML 渲染，卡片内只提供「预览」入口
- [x] C5 迭代详情说明书「预览」改指 `/previews/artifact/iteration-spec/:id`，新增 Word 下载入口
- [x] C6 知识库「预览」改走统一预览页，移除全屏遮罩样式
- [x] C7 产物文件「查看/编辑」：预览开新页，编辑改为可见弹框（Markdown）；保存冲突沿用 409 提示
- [x] C8 文档类产物（md/docx/xlsx/pdf）按 `previewKind` 走统一预览页；不可预览类型展示说明页

## D. 环节与门禁

- [x] D1 移除 `StageActions` 组件，以及 RequirementWorkspace 中的「阶段动作」卡片
- [x] D2 移除 `stageHint`/「不在本环节」提示与页签禁用逻辑
- [x] D3 页签保留为浏览与默认落点；默认落点继续按需求状态计算
- [x] D4 生成前置改为分析版本/原型存在性判断，在页与技能入口一致（提示文案随环节变化）
- [x] D5 会话输入栏移除角色下拉（`SessionPane`），保留顶部角色菜单
- [x] D6 技能提示文案更新：流程图优先 archify，图类型可选五类

## E. 环节草稿与确认更新

- [x] E1 统一草稿卡组件：标题、来源技能、基于版本、目标版本号、「确认写入/确认更新」「放弃」
- [x] E2 分析草稿沿用 pending proposal：`decideDraft` 改为读提案；加载详情时合并展示
- [x] E3 流程图草稿：新流程图为草稿卡；确认后写入 `flowcharts`
- [x] E4 原型草稿：新版本为草稿卡；确认后写入 `prototypes`
- [x] E5 说明书草稿：新版本为草稿卡；确认后写入 `specs`
- [x] E6 刷新恢复靠详情接口返回的 pending 提案，不额外写 `localStorage`；提案被决策或失败后草稿卡自然消失
- [x] E7 确认更新前置条件：提案记录起草时 `baseVersion`，确认时与当前最新版本比对；不一致返回 `DRAFT_BASELINE_CONFLICT`，前端草稿卡标注「基于旧版本」
- [x] E8 确认/放弃结果刷新详情，草稿卡同步清除
- [x] E9 技能门禁失败不产生提案并在会话原位返回错误码；确认时校验失败把提案标记 failed，页面显示错误码，草稿不再展示需重新产出

## F. 流程图图类型

- [x] F1 分析 JSON 增加 `diagramType`（business|architecture|function|dataflow|sequence）与各类型图模型（nodes/edges/participants/messages）
- [x] F2 生成入口接受图类型与标题参数；缺省推断为 function
- [x] F3 archify 渲染；缺失时仅 function 允许 builtin，其余返回 `FLOWCHART_RENDERER_REQUIRED`
- [x] F4 同分析多图独立存储与预览；每次确认写入新行，不覆盖历史（与 design 5.3 一致）；`flowcharts` 去掉 `(requirement_id, analysis_version)` 唯一约束，旧库首次启动时就地重建表并保留数据
- [x] F5 空数据与契约校验失败的提示文案

## G. 测试与验证

- [x] G1 内核单测：画像归一化、预览转换器（md/docx/xlsx/pdf/未知）、路径越界、CSP 头、错误码
- [x] G2 内核单测：流程图图类型与 archify 缺失分支、草稿基线冲突
- [x] G3 `scripts/e2e.mjs` 增加：统一预览页 200 + text/html；分析预览含章节标题；迭代说明书预览不再附件；缺失文件 404 码
- [x] G4 `scripts/host-verify.mjs` 增加：`/previews/artifact/*` 与 `/previews/doc` 的 404/400 拒绝
- [ ] G5 手工验证：设置页回显创建信息并保存；预览各格式；分析确认后在流程图/原型环节直接生成；草稿刷新恢复与确认更新（本机 DSH 未运行，待宿主内走查）
- [x] G6 `npm test` 全量通过（258），`node --check` 通过；本地 `serve.mjs` 下 `/previews/*` 与 `?embed=1` CSP 实测通过（会话/权限类用例由宿主 agent bundle 提供，仅宿主内可用）
