# 环节技能准入、草稿确认与产物预览

## Why

1. **分析阶段用 JSON 表单落库，与「技能产出、人工确认」的模型相反。** 工作台「阶段动作」把 `generate_analysis` 等动作渲染成一份 JSON 模板，用户点「提交提案并确认」后直接 `POST /requirements/:id/actions`，内核以 `source:'page'` 建提案并立即应用（`api.mjs:841` 附近）：既没经过会话，也没经过技能，用户还要手写 JSON。真正的分析内容（业务流程、涉及应用、逐应用的功能点与核心逻辑、支撑功能如功能/数据权限、通知消息、审批、大流量导入导出）本应由 prd-analysis 技能产出并展示给用户确认，现在却没有「先看内容再确认」的界面。

2. **流程图与原型在右屏只是文字行，没有卡片与预览图；右侧边栏打开始终无效。** `designStage()`（`client.js:3007` 起）只列「技能 · 分析版本」和「预览」按钮；预览走 `previewArtifact → pmdeskPreview → openInSidebar`（`client.js:66-75`、`136-152`）。DSH 右侧栏的 `openResource` 要求「屏幕上有一个会话」且该会话的 store 已 adopt（`sidebarRight.require()`，无会话时抛 `sidebarRight: no session surface is mounted`）；而 PmDesk 工作台注册为 `main` 全局面板，恰好替代了会话，`mounted` 为 `undefined`。`openInSidebar` 把异常吞掉并返回 `false`，于是静默退化为 `window.open`，用户看到的是「一直打不开侧栏」。

3. **迭代说明书与知识库预览不完整。** 内核已有 `iteration-spec` 预览处理器（`services/preview.mjs:110-126`），客户端从不调用；迭代说明书只能 `openInTab` 新开浏览器标签；知识库产物打开的是弹框，说明书/迭代说明书在弹框里只剩「在新标签页打开」按钮，看不到整篇文档；HTML 路由统一带 `frame-ancestors 'none'`（`api.mjs:887-932`），因此也无法内嵌预览。

4. **详情页提交方为空，与澄清结果脱节。** 澄清（`proposals.mjs:181`、`confirm-core.mjs:45`）只写 `requester_json`；详情「提交方」读的是 `submit_enterprise / submit_department / submitter_name / submitter_position`（`api.mjs:212-218`、`client.js:5696-5699`）；`saveSubmitInfo`（`services/requirements-v2.mjs:57-88`）又只写列、不写 `requester_json`。两条写入路径互不同步，详情自然显示「未填写」。

5. **技能准入只存在于会话工具的内存里。** `SKILL_GATES`（`pmdesk-agent/index.js:99-104`）只在 `pmdesk_propose_action` 执行时校验进程内 `skillUsage`；内核 `createProposal`（`repo.mjs:97-129`）无任何技能校验，`POST /actions` 页面路径可绕过；`generate_spec` 没有门禁，且规格版本不记录技能来源。重启或换会话后记录也消失。

6. **设置页签过散。** 「状态字典 / 版本与更新 / 输出策略 / 危险操作」四个低频页签各占一格（`client.js:5075-5106`），与「关闭产品、重置配置」这类低频动作并列展示，挤占常用配置页签。

## What Changes

- **分析阶段改为「会话产出 → 右屏草稿 → 确认落库」。** 移除分析/原型/说明书等生成类动作的 JSON 表单；阶段区提供会话提示按钮（复用 `POST /session/say`）。存在待确认的 `generate_analysis / update_analysis` 提案时，右屏新增「分析草稿」卡片：按四段结构渲染提案内容（含逐应用功能设计、核心逻辑、支撑功能、集成系统、验收），底部只有「确认写入 / 放弃」。确认走既有 `/proposals/:id/apply`。
- **流程图与原型改为卡片。** 每个流程图、每个原型页面一张卡片：预览图（PNG 缩略图）、名称（流程图标题 / 页面名 · 所属应用）、元信息（渲染器或技能版本）、三个操作：工作台内全屏预览、本机浏览器打开、在会话侧栏打开。
- **预览体系补全。** 内核新增同源内嵌路由（`frame-ancestors 'self'`，其余 CSP 不变）供工作台全屏预览使用；新增缩略图服务（无头 Edge 截取 HTML，按内容哈希缓存，队列串行，缺失时返回占位与原因）。迭代说明书与知识库说明书增加「全屏预览 / 本机浏览器 / 会话侧栏」三种入口，不再只有弹框。
- **右侧边栏打开修复。** `openInSidebar` 改为：屏幕已是目标会话则直接打开；否则切到该需求会话并等待 `sidebarRight.mounted` 就绪后打开；失败时返回原因并提示，不再静默退回浏览器。宿主未提供侧栏时明确告知。
- **提交方同步。** 澄清落库与 `/submit-info` 双向同步 `requester_json` 与 `submit_*` 列；详情「提交方」优先取 `requester_json`、列作为回退，并展示级别与联系方式。
- **技能准入下沉到内核。** 新增内核级 `SKILL_REQUIRED_ACTIONS`：`generate_analysis / update_analysis → prd-analysis`、`generate_flowchart → prd-visuals | archify`、`generate_prototype → prd-prototype`、`generate_spec → prd-assemble`。校验依据是需求下近期的 `skill-loaded` 事件（内核已持久化），并要求提案 `source='agent'`；页面 `POST /actions` 对受控动作一律拒绝（`409 SKILL_REQUIRED`）。`generate_spec` 版本记录技能 slug 与版本。
- **设置合并。** 设置页签收敛为「项目信息 / 人员与角色 / 应用管理 / 技能管理 / 模型与凭据 / 审计 / 关于 PmDesk」；「关于 PmDesk」内按分组展示版本与更新、输出策略、状态字典、危险操作，危险操作仍要求输入「确认」。

## Impact

| 能力目录 | 变更类型 | 摘要 |
|---|---|---|
| `requirement-analysis` | MODIFIED | 右屏只读预览扩展为「草稿渲染 + 行内确认」，生成类动作不再由页面表单直接写库 |
| `prototype-workbench` | MODIFIED / ADDED | 交互预览改为卡片 + 三入口；新增缩略图与全屏内嵌预览 |
| `knowledge-base` | MODIFIED | 产物预览支持全屏内嵌、本机浏览器与会话侧栏，弹框不再是唯一入口 |
| `requirement-detail` | ADDED | 提交方以澄清结果为准，与 `submit_*` 列双向同步 |
| `ai-orchestration` | ADDED | 环节技能准入在内核生效，页面旁路关闭，说明书纳入门禁并留痕 |
| `workbench-settings` | ADDED | 状态字典、版本与更新、输出策略、危险操作合并为「关于 PmDesk」 |

> 依赖：`workbench-settings` 基线由 `2026-11-30-workbench-pages-refresh` 建立（含「版本与更新」需求），本变更合并前须先归档该变更；`ai-orchestration` 的会话作用域改动见 `2026-12-01-session-requirement-scope`，两者对 `pmdesk_skill` 事件的约定须一致（事件载荷含 `sessionId`）。

## Non-goals

- 不改变动作清单与各动作的业务校验（状态门禁、权限、schema 校验保持原样）。
- 不新增模型调用点：分析内容仍由会话中的 prd-analysis 技能产出，内核只做确定性校验、渲染与落库。
- 不引入 puppeteer/Playwright 等新运行时依赖；缩略图使用本机已安装的 Edge/Chrome 无头模式。
- 不做前端富文本编辑：右屏仍为只读，修改只能描述给会话。
- 不改设计令牌、颜色与字体；新增卡片沿用现有 `C.*` / `T.*` 变量。
- 不为迭代说明书新增 Word/PDF 能力（既有能力不动）。
- 不自动重启 DSH，不写 DSH 安装目录。

## Acceptance

- 分析环节不再出现 JSON 文本域与「提交提案并确认」按钮；会话中按提示完成分析后，右屏「分析草稿」完整展示业务流程、逐应用功能设计（含核心逻辑与支撑功能）、集成系统与验收口径，点「确认写入」后生成分析版本，点「放弃」不写库。
- 流程和原型设计环节，每个流程图与原型页面以卡片展示预览图、名称与三个操作；缩略图在产物变化后自动失效重生成；缩略图不可生成时显示占位与原因，不出现破图。
- 「工作台内全屏预览」在分析、流程和原型设计、知识库、迭代详情四处都能打开整篇 HTML；「本机浏览器」在新标签打开同一文档；「会话侧栏」在会话已就绪时打开侧栏标签，未就绪时给出可读原因。
- 迭代说明书与知识库中的说明书可全屏预览，不再只能看弹框摘要。
- 澄清确认后，需求详情「提交方」显示企业、部门、姓名、职务（及级别/联系方式），需求池与导出中的提交方字段一致；在详情修改提交方后，澄清结果同步更新。
- 未经技能加载的 `generate_analysis / generate_flowchart / generate_prototype / generate_spec` 提案被内核拒绝（`SKILL_REQUIRED` / `SKILL_NOT_LOADED`）；页面 `POST /actions` 不再能生成这四类产物；说明书版本记录生成技能 slug 与版本。
- 设置页只剩一个「关于 PmDesk」页签承载版本与更新、输出策略、状态字典与危险操作；危险操作仍需输入「确认」。
- 内核单测、`scripts/e2e.mjs` 与 `scripts/host-verify.mjs` 全绿；新增断言覆盖内核技能门禁、提交方同步与缩略图缓存。
