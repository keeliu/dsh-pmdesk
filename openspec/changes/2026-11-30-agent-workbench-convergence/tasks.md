# 实施任务

> 规格先行：本文件在评审通过后才开始勾选。实现与规格不一致时先改规格再改代码。

## A. 代理作用域与确认闸门（ai-orchestration）

- [x] A1 在 `bundles/pmdesk-agent/index.js` 抽出 `composeAgent(agentCtx)`，把四个工具、`pmdesk:workbench` 提示词与技能包注册收进该函数；`apply(ctx)` 只保留 `inject`、会话路由与模块初始化。
- [x] A2 `openSession` 的 `createAgent` 与 `resume` 都传入 `setup: (agentCtx) => composeAgent(agentCtx)`；删除全局 `ctx.tools.register` / `ctx.systemPrompt.section` / `ctx.skills.register`。
- [x] A3 为 `pmdesk_confirm_action` 注册作用域内 `tools/pre-execute` 监听，返回 `{ kind: 'ask', reason, displayReason }`；其余工具调用 `next()`。
- [x] A4 调整提示词第 14 条：说明确认会触发宿主审批，审批拒绝时提案保持待确认；删除「确认入口就是本会话、无需页面」的绝对化表述。
- [x] A5 增加 Agent 释放与 `setup` 失败场景的处理，确认无注册泄漏、无半发布 Agent。
- [x] A6 新增 `test/agent-scope.test.mjs`：作用域隔离、恢复重注册、审批拒绝不写库、审批通过只应用一次。

## B. 需求工作台外壳（workbench-shell）

- [x] B1 重构 `RequirementWorkspace` 头部为两行：`r1` 返回/编号/状态/名称 + 右侧需求详情/刷新；`r2` 环节切换 + 环节提示 + 总 token + 确认入池。
- [x] B2 删除 `StatusMenu` 及其状态推进调用；确认状态推进仍可从提案确认与需求详情触达。
- [x] B3 总 token 取 `/cost` 的输入加输出，无调用显示「—」；刷新时同步更新。
- [x] B4 `BindingBar` 收敛为单行（状态点、会话 id、模式、在对话中打开、换绑/新建、绑定已有），绑定输入按需展开。
- [x] B5 `SessionPane` 把 `STAGE_PROMPTS` 移到输入框正上方；输入容器改为 textarea + 底部控制条。
- [x] B6 底部控制条放入角色选择、模型选择、提示文本与发送按钮；Enter 发送、Shift+Enter 换行；禁用条件与现有发送逻辑一致。
- [x] B7 新增 `POST /requirements/:id/session/model`：写 `model_override`；Agent 存在时调用 `agent.model.select`；失败返回 409 并回滚界面选择。
- [x] B8 角色切换继续走 `setRole`，并作为 `x-pmdesk-role` 请求头来源；切换后刷新详情与动作可用性。

## C. 侧栏预览（knowledge-base / specification-publishing）

- [x] C1 新增内核 `POST /requirements/:id/preview`：按 `kind`、`id`、`format`、`page` 物化到 `previews/`，返回 `{ sessionId, relPath, mime, title }`。
- [x] C2 覆盖 output、flowchart、prototype、spec、iteration-spec 五类来源；Word/PDF 物化失败时返回明确错误码。
- [x] C3 客户端增加 `pmdeskPreview` 注册表与解析顺序：`sidebarRight.openResource` → 第三方提供者 → 下载/新标签页。
- [x] C4 删除 `openPreview` 的 `dangerouslySetInnerHTML` 内联路径与原型/流程图内联预览，统一改走 C1 + 侧栏桥接。
- [x] C5 `bundles/pmdesk-workbench/package.json` 增加可选 peer 依赖与 `peerDependenciesMeta.optional`，补 `engines.dsh`；`dsh.client` 声明保持只依赖 slots/locale。
- [x] C6 更新迭代说明书的预览与导出入口：预览走侧栏，导出补 Markdown，四格式按钮齐全。
- [x] C7 新增 `test/preview-materialize.test.mjs`：五类来源物化、越界路径拒绝、Word/PDF 失败原因。

## D. 排期与迭代（release-planning / project-iteration-management / specification-publishing）

- [x] D1 `core.mjs` 把 `ITERATION_ELIGIBLE_INDEX` 改为 `待需求分析`，新增阶段常量；`iterations.mjs` 的 `candidates` 与 `assignRequirement` 改用阶段判断。
- [x] D2 统一错误码与文案：澄清中返回 `REQUIREMENT_NOT_READY`；终态/挂起/未闭环建议分别返回既有错误码。
- [x] D3 `IterationDetailPage` 基本信息改为逐字段查看态；点击进入编辑，保存后只刷新该字段。
- [x] D4 新增/复用迭代字段保存接口：基础字段走 `PUT /projects/:id/iterations/:id`，用途/范围/四角色走 `POST /iterations/:id/meta`；已发布迭代禁用编辑。
- [x] D5 `iteration-spec.mjs` 改为技能选择 + 快照采集两段；记录 `skill_slug`、`skill_version`、`template_hash` 与 `mode=skill|template`。
- [x] D6 生成时固化 HTML/Markdown/Word/PDF；PDF 不可用只固化三种并记录原因。
- [x] D7 新增 `formats_json` 并写迁移；生成、发布与导出优先读取固化文件。
- [x] D8 生成后登记四条（或三条）`output_files`：`iteration_id`、`kind='iteration-spec'`、版本、格式、sha256、技能元数据。
- [x] D9 输出物页面支持按迭代筛选并展示四格式；文件缺失标注不可用。
- [x] D10 新增 `test/iteration-spec-formats.test.mjs`：技能元数据、四格式、失败降级、输出物登记与重生成。
- [x] D11 更新 `test/v2.test.mjs` 或新增用例覆盖「分析阶段可排期、澄清中不可排期」。

## E. 需求详情与字段编辑（requirement-detail）

- [x] E1 `DossierPage` 基本信息、提交方信息、时间信息改为分组查看态 + 字段编辑入口。
- [x] E2 新增 `PATCH /requirements/:id`，仅允许 `title`、`description`，带 `baseUpdatedAt`；冲突返回 409 与最新值。
- [x] E3 为 `profile`、`submit-info`、`roles`、`milestones` 补 `baseUpdatedAt` 校验与字段级错误。
- [x] E4 详情页接入字段级保存与取消；保存成功刷新详情，失败保留输入并显示原因。
- [x] E5 详情页新增「澄清与需求分析」分组：展示澄清结论、最新分析版本、历史版本入口与产物预览。
- [x] E6 只读角色隐藏全部编辑入口；服务端写入仍走 `requireAction`。
- [x] E7 新增 `test/requirements-patch.test.mjs`：标题/说明编辑、并发冲突、只读拒绝、提交方同步干系人。

## F. 应用管理（application-management）

- [x] F1 新增 `applications`、`application_sources` 表与迁移；应用工作区目录创建与越界校验。
- [x] F2 新增应用路由：`GET/POST /projects/:id/applications`、`GET/PATCH/DELETE /applications/:id`、来源登记与确认。
- [x] F3 实现 `resolveProjectDoc(projectId, appId, kind)`：应用专属 → 全局 → 空；需求存档记录命中来源。
- [x] F4 扩展 `project-docs.mjs` 支持 `applicationId` 参数与两级目录；保留全局目录兼容。
- [x] F5 新增 `pmdesk-baseline` 技能（含 SKILL 文件与 `skills.mjs` 注册），只记录有来源的已实现功能；技能包版本升级并写迁移说明。
- [x] F6 扩展 `prd-design-spec` 技能输入：文档、截图、公开链接；截图入库与链接许可记录。
- [x] F7 需求分析/澄清读取应用基线与设计规范，命中应用、回落全局、双缺失三种情况写入结果与缺口。
- [x] F8 设置中心新增「应用管理」分区，移除顶层「产品基线」「设计规范」；支持应用/全局切换与侧栏预览。
- [x] F9 新增 `test/applications.test.mjs`：创建、重名、引用停用、两级解析、草稿不参与引用、来源确认。

## G. 回归与验证

- [x] G1 `node --test "test/*.test.mjs"` 全绿，新增用例纳入同一命令。
- [ ] G2 `scripts/serve.mjs` 启动后手工核对：页头、绑定行、输入区、侧栏预览、迭代详情编辑、需求详情编辑、设置应用管理。
- [x] G3 `scripts/e2e.mjs` 增加「分析阶段排期」「四格式生成并登记输出物」「字段级编辑」三条路径并通过。
- [x] G4 `scripts/host-verify.mjs` 增加审批拒绝与 Agent 作用域隔离断言并通过。
- [x] G5 检查宿主发布约束：`engines.dsh` 存在、可选 peer 不导致加载失败、无硬编码产品文案。
- [x] G6 更新 `openspec/project.md` 的技术栈与架构约束条目（Agent 作用域、预览桥接、应用管理）。

## H. 归档

- [ ] H1 评审通过后按 `openspec/AGENTS.md` 把增量合并到 `specs/` 基线。
- [ ] H2 变更目录移入 `changes/archive/`，保留 proposal、design、tasks 与增量规格。

## 规格覆盖对照

| 能力 | 规格要求 | 任务 |
|---|---|---|
| `ai-orchestration` | 提案确认闸门、需求会话代理作用域 | A1–A6、G4 |
| `workbench-shell` | 页头层级、会话绑定单行、输入区、职责边界 | B1–B8、G2 |
| `knowledge-base` | 产物预览、宿主侧栏预览桥接 | C1–C7、G2 |
| `release-planning` | 未排期需求视图 | D1–D2、D11 |
| `project-iteration-management` | 迭代详情 | D3–D4、G2 |
| `specification-publishing` | 迭代说明书组装、在线预览、导出、输出物登记 | C6、D5–D10、G3 |
| `requirement-detail` | 基本信息展示、详情内受控维护、澄清与分析展示 | E1–E7、G3 |
| `application-management` | 应用登记、产品基线、设计规范、两级解析、设置入口 | F1–F9、G2 |