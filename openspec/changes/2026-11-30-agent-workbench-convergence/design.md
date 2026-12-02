# 设计：需求工作台收敛与体验优化（三期）

## Context

当前实现的关键事实：

- `pmdesk-dsh/bundles/pmdesk-agent/index.js` 在插件 `apply(ctx)` 里直接 `ctx.systemPrompt.section`、`ctx.skills.register`、`ctx.tools.register`，注册落在插件所属的全局层；任何宿主会话都能看到这些工具。
- `pmdesk_confirm_action` 的 `execute` 直接调用 `kernel.proposals.applyProposal`，没有审批事件；提示词第 14 条要求模型自律。
- `bundles/pmdesk-workbench/client.js` 的 `RequirementWorkspace` 页头是三行混合布局，`StatusMenu` 下拉占一行；`SessionPane` 的快捷按钮在会话区顶部、发送按钮在输入框下方；角色切换在面板顶部；模型覆盖只保存到 `requirement_sessions.model_override`，创建/恢复 Agent 时生效。
- 预览有三种路径：`openInSidebar`（产物文件）、`openPreview`（内核 HTML 路由 + `dangerouslySetInnerHTML` 内联）、`openInTab`（新标签页）。Word/PDF 只有下载。
- `core.mjs` 的 `ITERATION_ELIGIBLE_INDEX = STATUS_INDEX['待开发']`；`iterations.mjs` 的 `candidates` 与 `assignRequirement` 都按该常量拦截。
- `iteration-spec.mjs` 用 `builtin-iteration-template@1.0.0` 确定性渲染，写入 `iteration_specs.html/markdown`，`mode='template'`；`spec-export.mjs` 在导出时临时渲染 docx/pdf；只有 `materialize` 才写入 `output_files` 一份文件。
- `requirementDetail` / `requirementDossier` 已返回 `clarification`、`analysis`、`submit`、`roles`、`functions`；写接口已有 `profile`、`submit-info`、`roles`、`milestones`、`people`，但标题没有编辑接口，也没有 `baseUpdatedAt` 并发校验。
- 产品基线与设计规范由 `project-docs.mjs` 从工作区根目录 `产品基线/`、`设计规范/` 读取；`settings.mjs` 只有八个分区，前端设置页把两者作为顶层 tab。

## Decisions

### D1 工具、技能、提示词收敛到需求 Agent 作用域

用 `createAgent(ownerCtx, { setup(agentCtx) })` 与 `resume(ownerCtx, { setup(agentCtx) })` 注册，`setup(agentCtx, agent)` 在 Session 入库后、Agent 发布前执行，注册内容先于第一次提示词组装存在。把现有的四个工具、`pmdesk:workbench` 提示词段落、技能包注册统一抽成 `composeAgent(agentCtx)`；`apply(ctx)` 只保留 `inject` 与 session/webServer 路由。

- 技能仍需物化到项目工作区（`<项目根>/.dsh/skills/`），供文件型技能目录加载；Agent 作用域注册负责 DSH 技能清单与调用，两者不互相替代。
- 技能注册不能直接 `agentCtx.skills.register`：Agent 的上下文由 `agentLoop` 派生，其注入的服务不包含 `skills`，直接访问会抛 `cannot get property "skills" without inject`。改为在 `agentCtx.inject(['skills'], (skillCtx) => …)` 上挂一个声明依赖的消费插件，注册进入该 Agent 的技能层，随 Agent 释放一起撤销（与 preset 的 standing mount 同一机制）。
- `openSession` 的 `createAgent` 与 `resume` 都传同一个 `setup`；`resume` 也会重新执行 `setup`，因此热恢复不丢工具。
- 不采用「agent preset」方案：preset 是 YAML 声明式组合，无法按需求 id 动态绑定会话与工作区；`setup` 更直接，且两处创建入口都能复用。

**风险**：宿主技能选择器不再全局显示 pmdesk 技能。可接受，因为技能只在需求会话内使用；工作台里有独立的「Pmdesk 技能库」设置页做项目级绑定。

### D2 确认走 `tools/pre-execute` + `ctx.approval`

保留 `pmdesk_confirm_action`，在 `composeAgent` 中为它注册一个作用域内的 `tools/pre-execute` 监听：当 `exec.name === 'pmdesk_confirm_action'` 时返回 `{ kind: 'ask', reason: '应用 pmdesk 提案', displayReason: { en: 'Apply this pmdesk proposal?', zh: '是否应用这条 pmdesk 提案？' } }`，其余调用 `next()`。

- `ask` 由工具流水线交给 `ctx.approval.request`，只有 `allowed-once` 才执行工具体；`rejected` / `cancelled` / `unavailable` 都按拒绝处理，提案保持 `pending`，模型收到拒绝原因。
- 审批策略 `never` 在服务内先行生效，监听无法绕过。
- 不采用「删除工具、只留卡片」方案：会话里用户回复「确认」后还要切到卡片点按钮，交互断裂；审批闸门保留了会话确认，同时把「模型是否听话」换成宿主强制。
- 页面卡片确认路径（`POST /proposals/:id/apply`）保持不变，它是显式人工操作，不需要二次审批。

**验证**：审批事件必须成对出现在会话日志（`approval/asked`、`approval/decided`），拒绝场景下 `requirements` 与相关表无写入。

### D3 预览统一走宿主侧栏

新增内核预览物化接口 `POST /requirements/:id/preview`：

```json
{ "kind": "output|flowchart|prototype|spec|iteration-spec", "id": "...", "format": "html|md|docx|pdf", "page": 0 }
```

内核把目标渲染成会话工作区文件（`previews/<kind>-<id>-v<version>.<ext>`），返回 `{ sessionId, relPath, mime, title }`。客户端拿到地址后按顺序解析：

1. 内置 `sidebarRight.openResource('dsh-resource://file/session/<sessionId>/<relPath>')`；
2. 第三方预览提供者（`ctx.pmdeskPreview.registerProvider({ id, version: 1, open })`），用于 `DSH-better-sidebar` 之类的插件适配；
3. 都没有时提示「宿主侧栏不可用」，提供下载或新标签页按钮，不再 `dangerouslySetInnerHTML` 渲染 HTML。

插件依赖：

- `bundles/pmdesk-workbench/package.json` 增加 `peerDependencies`：`@deepseek-ai/dsh-client-ui-sidebar-right`，并在 `peerDependenciesMeta` 标 `optional: true`；`dsh-better-sidebar`（若以包名发布）同样标可选。客户端不静态 `import` 它们，只做运行时 capability 探测，避免硬依赖。
- 同时补 `engines.dsh` 版本范围，满足发布校验。

**未决**：`DSH-better-sidebar` 的实际包名与服务方法需要在实施前用其公开接口核对一次；本设计只约束「通过注册提供者接入」，不猜测其内部 API。

### D4 排期准入提前到需求分析

把 `core.mjs` 的 `ITERATION_ELIGIBLE_INDEX` 改为 `STATUS_INDEX['待需求分析']`（索引 1），并新增 `ITERATION_ELIGIBLE_STAGES = ['analysis', 'review', 'change']` 作为语义常量。`candidates` 与 `assignRequirement` 改为按阶段判断：

- 允许：`待需求分析`、`需求分析中`、`需求评审中`、`待开发` 及之后的正常状态；
- 拒绝：`需求调研中`（尚未澄清完成）、`已关闭`、`已丢弃`、`挂起`；
- 仍保留：项目一致、无未闭环评审建议、迭代处于 `planning`。

不改变容量校验、发布门禁与迭代状态机。

### D5 迭代说明书技能化与四格式输出

`generateIterationSpec` 改为两段：

1. 采集快照（现有 `collectIterationSnapshot`，补 `04-analysis` 的完整分析 JSON 与澄清结论）；
2. 选择说明书技能：显式 `skillBindingId` → 上一版本技能 → 项目内唯一可用「说明书」技能 → 内置模板兜底。技能负责整合章节与校验，内核只做确定性兜底并在 `mode` 记录 `skill` / `template`。

存储与输出：

- `iteration_specs` 继续保存 `html`、`markdown` 与 `source_json`；新增 `formats_json` 记录本次固化的格式、文件名、sha256 与技能元数据。
- 生成或发布后，把 HTML/Markdown/Word/PDF 四种文件写入工作区并登记 `output_files`（`iteration_id`、`kind='iteration-spec'`、版本、格式、摘要）。PDF 不可用时只登记其余三种，并在结果中标注原因，不伪造文件。
- 导出接口在保留现有 `html|md|docx|pdf` 的基础上，优先返回已固化的文件；历史版本仍可即时渲染。

### D6 需求详情字段级查看/编辑

不引入新的表单框架，沿用现有卡片布局：

- 每个字段渲染为「标签 + 值 + 编辑图标」；点击值切换为输入控件，保存调用既有接口；取消恢复展示态。
- 基本信息：`title`、`description`、`involvedApps`；提交方信息：`submitEnterprise`、`submitDepartment`、`submitterName`、`submitterPosition`；时间信息：里程碑计划日期（复用 `milestones` 接口）与提交时间（只读）。
- `code`、`status`、`createdAt` 不可就地编辑；状态仍通过状态机或详情页的受控推进入口变更。
- 新增 `PATCH /requirements/:id`，仅允许 `title`、`description`，带 `baseUpdatedAt`；冲突返回 409 `REQUIREMENT_CONFLICT` 并返回最新值。其余字段复用 `profile`、`submit-info`、`roles`、`milestones`，这些接口补 `baseUpdatedAt` 校验。
- 所有保存写审计与事件；无权限角色不显示编辑入口，服务端复用 `requireAction`。

澄清与分析展示直接读取 `dossier.clarification` 与 `dossier.analysis`，不新增聚合接口；展示时标注分析版本、更新时间与来源需求编号。

### D7 应用登记与两级基线/规范

新增表：

| 表 | 字段 |
|---|---|
| `applications` | `id`（APP-）、`project_id`、`code`、`name`、`kind`（internal/external）、`description`、`status`、`workspace_path`、`created_at`、`updated_at` |
| `application_sources` | `id`、`application_id`（空表示全局）、`doc_kind`（baseline/design）、`source_type`（doc/feature_list/manual/source_code/screenshot/link）、`title`、`location`、`captured_at`、`status`（draft/confirmed） |

文件布局：

- 应用专属：`<项目工作区>/应用管理/<应用code>/产品基线/`、`.../设计规范/`；
- 全局兜底：`<项目工作区>/产品基线/`、`.../设计规范/`（沿用现有目录，不迁移历史文件）。

解析规则 `resolveProjectDoc(projectId, appId, kind)`：应用专属存在且非空 → 应用；否则全局；否则返回 `null` 并给出缺口。需求档案的 `involvedApps` 按名称/编号匹配应用；匹配失败按外部应用处理，回落到全局。

技能：

- `pmdesk-baseline@1.0.0`：输入历史文档、功能清单、操作手册、源代码目录；输出 `产品基线.md` 与 `features.json`，每条功能必须有来源文件/章节/代码路径；未找到证据的功能不得写入；产出为草稿，经确认后 `application_sources.status='confirmed'`。
- `prd-design-spec` 扩展输入：既有规范文档、系统截图、第三方公开规范链接；截图复制到 `设计规范/assets/`，链接记录抓取时间与许可说明；输出 `设计规范.md` 与 token/组件清单。

新增路由：`GET/POST /projects/:id/applications`、`GET/PATCH/DELETE /applications/:id`、`GET/POST /applications/:id/sources`、`POST /applications/:id/sources/:sid/confirm`、`GET /projects/:id/docs?applicationId=...`。设置分区新增 `applications`。

### D8 需求管理页外壳

只改 `client.js`，不新增依赖：

- `RequirementWorkspace` 页头拆成 `r1`（返回、编号、状态、名称；右侧需求详情、刷新）与 `r2`（环节切换、环节提示、总 token、确认入池）；删除 `StatusMenu`。
- `BindingBar` 保留一行：状态点、会话 id、模式 chip、`在对话中打开`、`换绑` / `新建会话`、`绑定已有`；绑定输入行按需展开。
- `SessionPane`：`STAGE_PROMPTS` 移到输入框正上方；输入容器改为「textarea + 底部控制条」，控制条内含角色选择、模型选择、提示文本与发送按钮。
- 模型选择调用新增 `POST /requirements/:id/session/model`：写 `model_override`，若 Agent 已存在则 `agent.model.select({ provider, model, reasoningEffort })`，下一步生效；失败返回 409 并保留原选择。
- 角色切换复用 `setRole`，同时作为 `x-pmdesk-role` 请求头来源；切换后刷新详情与可用动作。
- 总 token 取 `GET /cost` 的 `tokens`（输入 + 输出），没有会话时显示「—」。

### D9 迭代详情就地编辑

`IterationDetailPage` 的基本信息卡片改为字段查看态：名称、目标、起止日期、容量、用途、范围。点击字段进入编辑，保存调用 `PUT /projects/:id/iterations/:id`（基础字段）或 `POST /iterations/:id/meta`（用途/范围/四角色）；已发布迭代禁用编辑入口。字段级校验失败只回滚该字段。

## Risks

- **审批体验**：每次会话确认都会弹一次宿主审批，可能比卡片确认更打断；通过 `displayReason` 提供中英文短句，并把「本次会话」粒度控制在单次调用。
- **技能不可用**：说明书技能缺失时回落到内置模板，必须在文档与输出物元数据里明示 `mode=template`，避免把模板产物当成技能产物。
- **PDF 环境**：无头浏览器不可用时只能交付三种格式；输出物页面要显示原因，不能显示空文件。
- **侧栏能力差异**：不同宿主版本对 docx/pdf 的标签支持不同；提供者契约返回 `false` 时必须回退，不允许假装成功。
- **基线证据**：技能梳理容易把「计划中功能」写进基线；用「每条功能必须带来源」与人工确认双重约束。
- **前端单文件体量**：`client.js` 已接近 4800 行，本次只做局部替换，不拆分模块；后续单独建模块化变更。

## Open Questions

1. `DSH-better-sidebar` 的正式包名、服务标识与 `open` 签名需要在实施前核对其公开文档；未确认前只实现提供者注册与内置侧栏。
2. 模型列表来源：优先使用宿主 `agentDefaultModel` 暴露的候选；若宿主没有列表服务，先提供文本输入 provider/model，不硬编码模型清单。
3. 角色切换只影响请求头与界面权限，是否需要在审计里记录「模拟角色」需要产品确认；当前设计记录在 `x-pmdesk-role` 请求头与事件 payload。
4. 全局基线与应用专属基线同时存在且内容冲突时，本次采用「应用优先、全局补充缺失章节」，不做自动合并。

## Verification

- 内核：`node --test "test/*.test.mjs"`，新增 `applications.test.mjs`、`iteration-spec-formats.test.mjs`、`preview-materialize.test.mjs`、`requirements-patch.test.mjs`；现有 179 项必须保持通过。
- 端到端：`scripts/e2e.mjs` 增加「分析阶段排期」「四格式生成并登记输出物」「字段级编辑」三条路径。
- 宿主验证：`scripts/host-verify.mjs` 增加审批拒绝、Agent 作用域隔离两条断言。
- 客户端：本地 `scripts/serve.mjs` + 浏览器实际点击，逐项核对页头、绑定行、输入区、侧栏预览、设置应用管理；无法自动化的视觉项在任务里注明人工核对。