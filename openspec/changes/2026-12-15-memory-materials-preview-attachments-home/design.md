# 设计决策

## 1. 记忆材料查看：复用 materialsFor，新增只读路由

**决策**：内核 `memory.mjs` 已有 `materialsFor(projectId, kind, applicationId)`（列出该记忆类型已上传材料：名称、相对路径、来源区、可否提取正文）。新增 `GET /projects/:pid/memory/:kind/materials`，直接返回该函数结果；权限与 `GET /projects/:pid/memory/:kind` 一致（读接口不要求 `project.edit`）。

**前端**：记忆卡片操作行对所有状态显示「查看材料（N）」（N>0 时）；未生成卡片由此获得查看入口。点击打开 `MemoryMaterialsModal`：列表展示材料名称、来源区标签、不可提取正文标注；每项提供「原文」（复用知识库 `openSourceFile` → `/previews/doc`）与「下载」（`/projects/:pid/docs/file`）。无材料时弹窗提示「尚无上传材料，先上传或点立即整理」。

**为什么不合并进 readMemory**：`readMemory` 的响应形状已由多端消费（预览页、测试），把材料列表塞进去会放大无关变更面；独立子路由（`parts[4] === 'materials'`）不与既有 `parts.length === 4` 的 GET/POST 冲突。

## 2. 主预览默认标注版：只改前端入口，内核零改动

**决策**：内核 `annotated=1` 能力已完备（`preview.mjs`/`page-annotation.mjs`：标注副本缺失时回退原版）。本次只改 `client.js` 全部 HTML 产物主预览入口，统一在 `previewPathOf` 载荷上加 `annotated: true`：

- 知识库交付物视图 `preview()` 的 `HTML_KINDS` 分支；
- 需求详情产物区（分析/流程图/原型/说明书/迭代说明书）；
- 需求详情最新说明书、迭代详情说明书入口；
- 原「标注版」次级按钮改为「原版」，打开不带 `annotated` 标志的预览（保持普通版可达）。

**回退语义**：标注副本尚未生成（如旧产物、历史补登记）时内核返回原版内容；前端不额外判断。

**为什么不在内核改缺省**：把缺省行为改在内核会连带影响所有 `annotated` 未传的调用方（含既有测试与导出链路）；前端是唯一发起预览的消费方，收敛入口更小。

## 3. 附件上传与提取：materials 区 + requirement_docs 关联 + 正文并入原始材料

**决策**：

- **上传类型**：`project-docs.mjs` 的 `UPLOAD_EXT` 增加 `.ppt`、`.pptx`；新增上传区 `materials: '需求原始材料'`。附件复用 `saveProjectDoc`（安全文件名、50MB 上限、类型校验、同名历史备份、知识库源登记）。
- **抽取**：`knowledge.mjs` 的 `EXTRACTABLE_EXT` 增加 `.pptx`，新增 `pptxText`（解包读取 `ppt/slides/slideN.xml` 按序收集 `a:t` 文本）；`.ppt` 二进制不可提取，登记为「不可提取正文」（与图片同类）。
- **需求关联**：新增表 `requirement_docs(id, project_id, requirement_id, rel_path, name, section, created_at)`。`POST /projects/:pid/requirements` 接受 `attachments: [{ name, contentBase64 }]`：逐个保存到 `materials` 区并写 `requirement_docs`；对可提取附件调 `readDocContent` 抽取正文，按「附件《名称》正文」小节并入 `sourceText`，使既有澄清流程（prd-discovery 读取原始材料）天然获得附件内容。
- **可见性**：需求详情聚合（dossier）的文档汇总增加附件列表（名称/来源区/可否提取/上传时间），支持「原文」预览与下载。
- **前端入口**：需求澄清页表单与需求池「登记需求」弹窗的「原始材料」下方增加附件区：多选文件（accept 限定五类扩展），逐个展示名称与大小、可移除；提交时 base64 编码随 `POST /requirements` 一并上传（需求创建失败则附件一并失败，无孤儿文件）。
- **Agent**：`pmdesk-agent` 提示词规则补充——澄清环节（prd-discovery）开工前先读需求附件：`pmdesk_query kind=requirements` 返回的当前需求带 `attachments`（内核透出），可提取正文的用 `pmdesk_read_doc` 按 relPath 深读，从中提炼诉求要点与澄清问题；不可提取的以文件名作出处。`prd-discovery` SKILL.md 同步补充该步骤。

**为什么附件不先落盘再绑定**：两段式（先传文件后建需求）会留下无主文件与孤儿清理问题；需求创建是唯一入口，一次请求原子完成。

## 4. 首页视觉重构：只动 OverviewPanel 渲染

**决策**：`client.js` `OverviewPanel` 纯渲染改造，不改 `/overview` 接口、不改分区结构：

- **KPI 卡**：标签小字 + 主数值 28px 粗体 + 状态色（待澄清/未闭环建议 > 0 用警示色）+ 顶部 3px 色条；hover 微浮起。
- **当前迭代**：名称与日期一行、进度条加分段色与百分比文案、人天与需求数用 meta 标签行；超出容量警告条样式统一。
- **风险与待办**：每条卡片化（左侧层级色边 + 层级徽章 + 编号 + 标题/停滞天数），不再平铺。
- **近期动态**：时间线化——左侧固定时间列 + 竖线与圆点，事件类型着色（登记/提案/技能/状态变更）。
- **项目摘要**：分节排版（规模/迭代/风险/近况），近 7 天数据用 meta 徽章行。
- 统一 Section 卡片的圆角、边框与内边距；空态文案统一。

不引入新依赖、不加图标库（用现有 Chip/颜色体系与内联 SVG 圆点）。

## 风险与边界

- pptx 抽取只覆盖幻灯片文本（不含备注、SmartArt 内嵌图形），抽不到内容时按「不可提取」处理即可。
- 附件正文并入 `sourceText` 会放大澄清上下文字段，`readContent`/截断逻辑沿用既有上限，超长附件只并入首段并注明截断。
- 主预览改标注版后，标注运行时需宿主浏览器允许内联脚本——标注版预览路由已按此要求由内核处理（`preview.mjs` 对标注版走内联脚本通道），无新增风险。
- 不重启 DSH 进程；前端与内核改动由用户在宿主重载后手工验证。
