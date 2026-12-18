# 实施任务

## workbench-page-access

- [x] `bundles/pmdesk-kernel/index.js`：`/pmdesk/api` 前缀注册显式声明 `auth: 'anonymous'`（写操作仍由内核按 `x-pmdesk-role` 角色校验）
- [x] 全量预览入口回归：原型/流程图/说明书预览、知识库原文/查看文件、记忆详情、导出与下载，新窗口打开均正常（不再 unauthorized）
- [x] 预览资源缺失/失败时独立页面显示可读错误（非纯文本状态码）
- [x] kernel 测试：补充匿名路由注册契约断言（不降低既有断言数）

## project-memory

- [x] `memory.mjs`：读取接口 `doc` 视图补充 `contentHash`
- [x] `api.mjs`：新增 `POST /projects/:pid/memory/:kind` 人工修订端点——`project.edit` 权限、空正文 400、`baseHash` 不一致 409（附最新版本号）、复用 `writeMemoryDoc` 的历史备份/版本/审计、知识库源重索引
- [x] `client.js`：记忆管理卡片增加「查看详情」弹窗（正文/版本/更新时间/回退标注）与「编辑」模式（载入正文、保存、冲突提示、空正文提示）
- [x] kernel 测试：修订保存/并发冲突/空正文/无权限/重索引标记

## knowledge-base

- [x] `knowledge.mjs`：`docxText` 剔除 `w:instrText`（TOC/PAGEREF/HYPERLINK 域指令）与 `w:delText`（修订删除），`w:pStyle` 标题样式映射为 Markdown 标题，段落间输出 `\n\n`；单元测试覆盖域残留与标题层级
- [x] 已索引源重抽取：`extractor_version` 标记 + 启动迁移把旧版本已索引源置回 `pending` 重索引；测试
- [x] `knowledge-base.mjs`：分块按标题层级（含 docx 新标题）切块记录 heading；无标题文本按段落切块，超长块在段落/句子边界断开；测试
- [x] `knowledge-base.mjs` `listKnowledgeSources` 增加 `offset` 并返回 `total`；`api.mjs` 透传参数；测试
- [x] `client.js`：源文档视图合并列表按每页条数真实分页（合并总数、翻页不重不漏、筛选后重算）
- [x] `knowledge-base.mjs` `startWikiJob`：有会话时不再预跑结构化编译（任务留「生成草稿 running」由 Wiki 技能起草）；无会话保留结构化兜底；兜底引用截断放宽、按 heading 层级生成条目；测试
- [x] `knowledge-base.mjs` `validateDraftPage`：域残留检测、引用分块存在性与 quote 匹配、空壳正文判定、本体实体类型声明（非 unverified 页型）；失败返回原因码；测试
- [x] `bundles/pmdesk-agent/skills/pmdesk-wiki/SKILL.md`：12 类页面类型章节模板、按来源类型提炼标准、本体优先步骤、域代码/目录/修订残留禁令；`wiki-tool.test.mjs` 既有断言保持通过
- [x] 全量测试回归：kernel ≥ 391、agent ≥ 32 断言不减；e2e 空库 1 条已知失败不变；不重启 DSH 进程（手工验证由用户执行）
