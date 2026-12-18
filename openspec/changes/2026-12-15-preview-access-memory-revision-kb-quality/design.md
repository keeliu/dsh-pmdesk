# 设计决策

## 1. 预览匿名访问：整前缀声明 `auth: 'anonymous'`

**决策**：在 `pmdesk-kernel` 注册 `/pmdesk/api` 前缀路由时显式声明 `auth: 'anonymous'`，不动内核鉴权逻辑。

**依据**：宿主 webserver 的 `WebRoute.auth` 缺省 `required`（宿主源码 `packages/host/webserver/src/index.ts`：`auth?: WebAuthenticationRule` 注释 "Defaults to required"；`authPolicy` 实现 `auth ?? 'required'`）。未声明时，无会话凭据的浏览器请求被 `webserver/authorize` 监听器以 401 拒绝，响应体为纯文本 `unauthorized`——与截图现象完全一致。宿主 v0.2.2+ 升级指南明确「免凭据资源与登录端点声明 `auth: 'anonymous'`」，且「Connection 监听器活动时，来源检查也适用于匿名路由」，回环监听下安全性由宿主来源检查兜底。

**为什么不选细粒度 selector**：selector（`(request) => WebAuthPolicy`）可以只对 GET 放行，但写入路径实际只有 Electron 应用内经 IPC bridge 的已认证通道会调用；浏览器窗口对写路径本就无凭据，`required` 与 `anonymous` 对其没有差别，selector 只增加复杂度与宿主版本兼容风险。

**为什么不选一次性 token**：内核给预览 URL 签发短时 token 需要在宿主握手前完成校验，改动面大（客户端所有 openPreview 调用点 + 内核校验 + 宿主声明），收益有限。

**风险与边界**：匿名策略对回环地址上所有本机进程开放 API。现状内核已按缺省角色 `pm`（`x-pmdesk-role` 头缺失时）执行权限判定，本次不扩大该面；写操作仍由内核 `requireAction(role, ...)` 校验。若宿主版本过旧不支持 `auth` 选项，工作台启动日志提示升级宿主（设计上不做旧版兼容分支）。

**验证**：全部独立页面入口清单——`/previews/*`、`/projects/:id/deliverables/:kind/:id/html`、`/projects/:id/specs/:id/html`、`/projects/:id/iteration-specs/:id/html`、`/projects/:id/flowcharts/:id/html`、`/projects/:id/prototypes/:id/html`、`/projects/:id/docs/file`、导出与缩略图——在新窗口逐一回归。

## 2. 记忆文档人工修订：复用 `writeMemoryDoc`，新增直写端点

**决策**：新增 `POST /projects/:pid/memory/:kind`（body: `{ applicationId?, content, baseHash }`），内核在 `writeMemoryDoc` 既有机制上增加并发冲突校验：`baseHash` 与当前索引 `content_hash` 不一致时返回 409（附最新版本号与更新时间）；空正文 400；`requireAction(role, 'project.edit')` 权限校验；写成功后沿用 `.history` 备份、版本递增、审计与事件；文档已登记为知识库源时按哈希变化走既有重索引流程。

**为什么不走提案动作**：人工修订是用户直接编辑，不是模型生成内容；记忆提案闸门针对的是抽取/生成的候选事实与文档，人工修订走直写 + 审计即可闭环，避免把简单编辑拖入提案确认队列。

**冲突模型**：查看接口（`GET /projects/:pid/memory/:kind`）在 `doc` 中补充 `contentHash`；前端进入编辑时记录该值，保存时回传；服务端比对不一致即 409。UI 提示「内容已被修改」，提供重新加载。

**版本与历史**：`writeMemoryDoc` 已具备：同内容 no-op、旧行归档、`.history` 目录备份、版本递增。人工修订复用同一函数，仅在入参增加冲突校验分支，不新开写入路径。

## 3. 源文档列表分页：客户端合并切片 + 接口补齐 limit/offset

**决策**：前端一次性拉取交付物与源文档（百级规模），合并后按每页条数客户端切片；`Pager` 总数 = 合并总数；筛选后重拉重算。后端 `listKnowledgeSources` 增加 `offset` 参数并返回 `{ items, total }`（`limit` 已有，默认 200，前端显式传较大值）。

**为什么不选跨段服务端分页**：交付物先于源文档的合并列表中，页码跨越两类数据需要「交付物页数 + 源文档段偏移」的换算，边界多（交付物最后一页不满时源文档补位）、易错且难以测试；数据规模（每项目数百行以内）不构成服务端分页的必要性。接口保留 `limit/offset/total` 能力，为将来大数据量切换服务端分页留口。

**一致性**：每页条数设置对合并列表生效（不再只影响交付物）；页码基于合并总数；筛选条件（分类/来源/状态/关键词）变化时重新拉取并回到第一页。

## 4. 文档抽取质量：docx 域代码剔除 + 标题映射 + 重抽取

**决策**：重写 `docxText`（`kernel/src/server/services/knowledge.mjs`）：

- 解析 `word/document.xml` 时跳过 `w:instrText`（域指令：`TOC \o "1-3"`、`PAGEREF _Toc...`、`HYPERLINK ...`）、`w:delText`（修订删除）与批注/脚注引用节点；
- 按 `w:pStyle` 把标题样式（Heading 1–6 及中文「标题 1–6」样式）映射为 Markdown `#`–`######`；
- 段落间输出 `\n\n`（当前单 `\n` 导致 chunkPlain 的 `\n{2,}` 段落切分失效），表格行以行文本输出。

**重抽取**：抽取逻辑变更后，已索引源文档必须按新逻辑重建。实现：`knowledge_sources` 记录抽取器版本（新增 `extractor_version` 列，缺省 1），启动迁移把 `extractor_version < 2` 且 `extract_status='indexed'` 的行置回 `pending` 并触发重索引；重索引成功后写入新版本号。避免手工清库。

**影响面**：该抽取函数同时服务知识快照、`readDocContent` 深读与分块索引，修改后三处一致受益；对非 docx 类型无影响。

## 5. 编译机制：LLM 起草为主、本体为纲，结构化编译兜底

**决策**：`startWikiJob(projectId, jobId, sessionId)` 改造：

- **有会话**（`sessionId` 非空）：不再预跑 `structuredCompile`；任务保持「生成草稿 running」，由 Wiki 技能会话按更新后的 SKILL.md 起草，经 `pmdesk_propose_action(action=publish_wiki_pages)` / `saveWikiDraft` 落盘（既有任务流转：草稿提交后任务转 `review`）。内核为会话提供本体上下文：既有 `GET /projects/:pid/knowledge/ontology` 返回实体类型、页面类型映射与能力问题，技能步骤要求先查本体再建页。
- **无会话**（工作台直接点启动）：保留 `structuredCompile` 兜底，受益于新分块与抽取质量；草稿标注「骨架待人工确认」。

**结构化编译兜底质量提升**：引用片段截断从 160 字符放宽到完整分块文本上限内的合理长度；按 heading 层级生成条目；仍保证每条结论引用来源分块。

**本体接入**：页面类型必须取自本体映射的封闭清单（16 类实体类型 → 12 类页面类型）；编译任务概览（`jobView`/任务步骤）记录本体版本；草稿校验要求页面声明本体实体类型（可选字段，`unverified` 类型除外）。

**为何不让内核调用模型**：内核 bundle 的职责边界是确定性执行（无模型调用）；LLM 起草由 pmdesk-agent 会话完成，符合既有「内核 + Agent 技能」分工，不引入新依赖。

## 6. Wiki 技能内容标准

**决策**：重写 `bundles/pmdesk-agent/skills/pmdesk-wiki/SKILL.md`，在保留现有工作流（读任务/读源/复用页/提案发布/过期重编）的基础上增加：

- **12 类页面类型章节模板**：overview/module/feature/process/rule/integration/term/role/design-spec/faq/decision/unverified 各给出正文骨架（如 feature：功能名/触发条件/处理逻辑/输入输出/关联规则/来源引用；process：参与者/前置条件/步骤/分支与异常/来源引用）；
- **按来源类型提炼标准**：功能清单 → 功能条目与规则；操作手册 → 流程步骤与异常处理；需求规格说明书 → 功能/规则/验收标准；产品基线 → 已实现功能与集成关系；设计规范 → 组件/布局/色彩/交互规范条目；
- **本体优先**：先 `pmdesk_kb op=ontology` 查实体类型与页面类型映射，据此选页型与组织主题树；
- **残留禁令**：禁止把域代码（`TOC \o`、`PAGEREF`、`HYPERLINK`、`_Toc` 书签）、目录文本、修订残留写入正文；引用片段必须能在源分块文本中找到。

技能内容由 `skills.mjs` 直接装载 SKILL.md，改文件即生效；`wiki-tool.test.mjs` 的既有断言（动作封闭清单、技能门控、项目作用域）保持通过。

## 7. 草稿质量校验：确定性检查

**决策**：`validateDraftPage` 在既有检查（标题非空、页面类型封闭清单、正文非空、200KB 上限、引用哈希）上增加：

- **域残留检测**：正文与引用片段匹配 `TOC \s*\\o`、`PAGEREF`、`HYPERLINK \l`、`_Toc\d+` 模式即拒绝，返回 `KB_DRAFT_FIELD_CODE`；
- **引用有效性**：每条 citation 的 `source` 必须对应存在的源文档或页面，`quote` 必须能在对应分块文本中匹配（去除空白后子串匹配）；失败返回 `KB_DRAFT_CITATION_MISMATCH` 并点名失效引用；
- **空壳正文判定**：正文去掉标题、列表符号与引用标注后的实质文字量低于阈值（如少于 3 条实质条目或 200 字符），判为纯标题罗列，返回 `KB_DRAFT_SHALLOW`；
- **本体声明**（P1 起）：页面类型非 `unverified` 时要求携带本体实体类型声明，缺失返回 `KB_DRAFT_ONTOLOGY_MISSING`。

校验失败一律拒绝保存并返回原因码，不落盘。
