# 任务清单

## A 分析草稿与确认

- [x] A1 前端移除生成类动作的 JSON 表单：`StageActions` 仅保留评审/批注/变更/排期/关联/发布/原型确认（`bundles/pmdesk-workbench/client.js`）
- [x] A2 分析环节新增会话提示按钮（复用 `POST /session/say`）与「分析草稿」卡片：渲染最新待确认 `generate_analysis / update_analysis` 提案
- [x] A3 草稿卡片复用 `analysisStage` 区块渲染（描述、业务流程、逐应用功能设计与支撑功能、规则、集成、验收），支持确认/放弃与原位错误
- [x] A4 草稿与已落库版本并存时的标注与排序（草稿置顶、版本标 Vn）
- [ ] A5 测试：草稿渲染字段完整性、确认生成版本、放弃不写库、应用失败保持 pending

## B 流程图/原型卡片与缩略图

- [x] B1 内核 `services/thumbnails.mjs`：浏览器解析、无头截图、哈希缓存、串行队列、超时与错误码
- [x] B2 `GET /requirements/:id/thumbnail` 路由与归属校验（`packages/kernel/src/server/api.mjs`）
- [x] B3 详情接口为流程图/原型补充 `thumbnailUrl`（含内容哈希 `v`）与卡片元信息（`api.mjs` 的 requirementDetail）
- [x] B4 前端 `designStage` 改为卡片网格：缩略图（骨架/占位/失败原因）、名称、应用分组、元信息
- [x] B5 产物 apply 后异步预热最新缩略图（失败静默）
- [x] B6 测试：缓存命中不再启动浏览器、内容变化失效、无浏览器返回占位原因、多页原型独立缩略图

## C 预览入口与侧栏

- [x] C1 内核 HTML 路由支持 `?embed=1`：仅把 `frame-ancestors` 放宽为 `'self'`（`specs / iteration-specs / flowcharts / prototypes`）
- [x] C2 前端全屏预览遮罩组件：iframe + 标题栏（全屏/本机浏览器/会话侧栏/关闭）
- [x] C3 重写 `openInSidebar`：mounted 判定 → `openHostSession` 切会话 → 轮询就绪 → `openResource`，返回 `{ok, reason}` 不再吞错
- [x] C4 `pmdeskPreview` 不再静默降级；调用方按结果提示并保留全屏/浏览器入口
- [x] C5 迭代详情与迭代说明书面板：全屏预览为主入口，`previewArtifact('iteration-spec')` 接侧栏
- [x] C6 知识库 `DeliverablePreview`：html 类型弹框内嵌完整页面 + 全屏/新窗口/侧栏；markdown/json 增加全屏只读
- [ ] C7 测试：`embed=1` 与非 `embed` 的 CSP 差异、预览失败原因文案、全屏遮罩不写入数据

## D 提交方同步

- [x] D1 `services/requester.mjs` 增加 `projectRequester`（归一 `requester_json`，空时回退列值）
- [x] D2 澄清应用（`services/proposals.mjs`）与 `confirmRequirement`（`services/confirm-core.mjs`）同步写 `submit_*` 列
- [x] D3 `saveSubmitInfo`（`services/requirements-v2.mjs`）合并写回 `requester_json`
- [x] D4 `requirementDossier.submitter`、列表行（`views.mjs`）、`core.mjs` 统一走 `projectRequester`
- [x] D5 详情「提交方」增加级别与联系方式展示
- [x] D6 测试：澄清→详情可见、详情改→澄清同步、单侧有值可读、空值不占位

## E 内核技能准入

- [x] E1 内核新增 `SKILL_REQUIRED_ACTIONS` 与 `repo.latestSkillEvidence`（查询 `skill-loaded` 事件，12 小时窗口、需求匹配、可选会话匹配）
- [x] E2 `repo.createProposal` 校验：受控动作要求 `source='agent'` 且证据有效，否则 `SKILL_REQUIRED / SKILL_NOT_LOADED`
- [x] E3 agent `SKILL_GATES` 增加 `generate_spec`，与内核门禁表保持一致
- [x] E4 `specs` 表增加 `skill_slug / skill_version`（`KERNEL_COLUMNS`），`generate_spec` 写入证据来源；详情与知识库展示
- [x] E5 测试：无证据拒绝、过期拒绝、跨需求拒绝、页面旁路拒绝、非受控动作不受影响、说明书留痕

## F 设置合并

- [x] F1 `SettingsHome` 页签收敛为 7 个（`client.js`）
- [x] F2 新增「关于 PmDesk」容器：四组锚点导航 + 分组保存 + 危险操作组内输入「确认」
- [x] F3 版本与更新分组沿用 `VersionPanel` 只读展示
- [ ] F4 测试：页签数量与顺序、分组保存互不影响、危险操作未确认不提交

## H 预览改版：只留浏览器与新页面

- [x] H1 内核新增分析版本 HTML 渲染（描述、流程、逐应用功能、支撑功能、规则、集成、验收），自包含、无外部资源
- [x] H2 `GET /projects/:id/deliverables/:kind/:id/html` 路由：spec / iteration-spec / flowchart / prototype / analysis 返回整页 HTML 与 CSP；不支持的类型返回明确错误
- [x] H3 知识库「预览」直达浏览器：说明书、迭代说明书、流程图、原型、分析版本均在新标签页打开完整 HTML，不再弹框
- [x] H4 移除全部「会话侧栏 / 在侧栏打开」入口：设计卡片、全屏遮罩标题栏、需求详情文档卡、文档编辑器
- [x] H5 需求详情与工作台内产物的打开方式固定为「全屏预览 + 本机浏览器」
- [x] H6 测试：分析版本 HTML 含各分区、交付物 HTML 路由的 kind 校验、不支持类型报错

## G 验证与收尾

- [x] G1 `scripts/e2e.mjs` 更新页面动作用例（生成类改为期望 409），补充缩略图与预览入口
- [ ] G2 `scripts/host-verify.mjs` 增加分析版本与交付物 HTML 预览路由的真实宿主检查
- [ ] G3 重启 DSH 后在真实工作台逐项走查：分析草稿确认、卡片缩略图、两种预览（全屏/浏览器）、提交方、技能旁路、设置页签
- [ ] G4 确认未改动设计令牌与 `app/` 冻结目录；更新任务勾选并归档本变更

## 覆盖对照

| 需求 | 任务 |
|---|---|
| requirement-analysis 右屏只读预览 / 分析草稿与版本并存 | A1–A5、E2、E5 |
| prototype-workbench 交互预览 / 产物缩略图 | B1–B6、C1–C4、G2 |
| knowledge-base 产物预览 | C5–C7 |
| requirement-detail 提交方信息一致 | D1–D6 |
| ai-orchestration 环节技能准入 | E1–E5、G1 |
| workbench-settings 关于 PmDesk 设置分组 | F1–F4 |
| 验收与回归 | G1–G4 |
