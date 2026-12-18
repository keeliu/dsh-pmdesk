---
name: pmdesk-wiki
description: 把已登记源文档编成结构化 Wiki 页面（12 类页面类型），草稿经提案发布；问答只引用已发布页面，源文档过期时增量重编。
whenToUse: 需要编译 Wiki 页面、补引用、处理问答缺口或维护编译任务时。
pack: qoder-prd-skill-pack@1.5.0
---

# Wiki 编译

## 输入

1. 先读编译任务（pmdesk_kb op=jobs 查列表，op=job 查单条）：只编译任务 sourceIds / pageIds 范围内的源，任务外的内容不顺手改。
2. 读本体（pmdesk_kb op=ontology）：实体类型与页面类型映射、受控关系词表、能力问题（cqs）。页面类型与模块归属以本体为准，不自行发明类型。
3. 读源文档（pmdesk_kb op=sources 查清单，op=search 查原文分块；上传文档正文读不到时用 pmdesk_read_doc 按 relPath 深读）。
4. 读现状页面（pmdesk_kb op=pages/page），避免重复建页：同一主题先复用已有页面草稿，而不是新建同名页。

## 页面组织

1. 页面类型从封闭清单选：overview（概览）、module（模块）、feature（功能）、process（流程）、rule（规则）、integration（集成）、term（术语）、role（角色）、design-spec（设计规范）、faq（问答）、decision（决策记录）、unverified（待核实）。
2. 按主题建页：一个主题一页，页面内容只覆盖该主题；主题树按页面所属应用与类型自然聚合。
3. 每条页面至少一条来源引用（citations[].source 为源文档 relPath 或 `page:<页面id>`），正文里的结论必须能在引用中找到出处；引用不到的内容写入 unverified 页面并标注「待核实」，不混进正式结论。

## 页面类型章节模板

1. overview（概览）：产品/应用定位 → 解决的痛点 → 边界与相关应用 → 与其它页面的关联。
2. module（模块）：模块职责 → 包含的功能页面 → 关键流程入口 → 相关规则。
3. feature（功能）：功能说明 → 业务规则与约束 → 操作步骤或触发条件 → 关联流程。
4. process（流程）：前置条件 → 步骤与分支（含角色/系统动作）→ 异常与边界 → 关联功能。
5. rule（规则）：规则内容（按条列出）→ 适用条件 → 例外 → 依据来源。
6. integration（集成）：集成对象与接口 → 数据交换内容 → 触发时机 → 失败处理。
7. term（术语）：定义 → 同义词/相关词 → 使用上下文 → 出处。
8. role（角色）：职责范围 → 可执行操作 → 权限边界 → 关联流程。
9. design-spec（设计规范）：设计决策 → 色值/组件/布局约定 → 适用端与范围 → 出处。
10. faq（问答）：问题 → 回答（以已发布页面结论为准）→ 引用页面。
11. decision（决策记录）：背景 → 决策内容 → 备选方案 → 理由与影响。
12. unverified（待核实）：未经源文档证实的信息，逐条标注「待核实」与待核实原因，禁止作为正式结论被引用。

## 提炼标准（按来源类型）

1. 功能清单：逐条功能转 feature 页或对应 module 下的条目，保留每项功能的规则、约束与异常；功能间的依赖写入关联。
2. 操作手册：按操作主线拆 process 页，步骤保留角色、前置条件与异常分支；手册中的字段、按钮、校验规则提炼进 rule 页。
3. 需求说明书：结论性描述（范围、角色、流程、规则）提炼成页；与已发布页面冲突时以已发布页面为准，并向用户说明差异。
4. 产品基线：定位、边界、模块划分提炼为 overview/module 页，作为页面树的骨架。
5. 设计规范：色值、组件、布局等约束逐项进 design-spec 页，标注适用端。
6. 通用红线：原文的目录域、交叉引用域、修订痕迹、导航性文字（如"本文档共 X 章"）一律剔除，不得进入页面正文。

## 草稿写作与质量红线

1. contentMd 用 markdown 写实质结论：正文除标题外必须有不短于一句的实质陈述，禁止只有标题与空列表的骨架页。
2. 引用（citations[].source / quote / heading）的 quote 必须逐字来自源文档分块文本（允许空白差异），禁止改写、拼接或凭空编造；每条结论至少对应一条引用。内核落盘时会校验引用片段在分块中可匹配、正文无域代码残留（TOC、PAGEREF、HYPERLINK、_Toc 等），不达标会被拒绝。
3. 正文与引用中不得出现 `TOC \o`、`PAGEREF`、`HYPERLINK`、`_Toc` 等 Word 域残留；源文档抽取残留时先清洗再写入。

## 提交与发布

1. 草稿用 pmdesk_propose_action（action=save_wiki_drafts）提交：payload 为 `{"projectId":"<项目 id>","jobId":"<编译任务 id>"?,"pages":[{title,pageType,module?,summary?,contentMd,citations:[{source,quote,heading?}],applicationId?}]}`；任务运行中提交的草稿会把任务推进到 review。
2. 发布用 action=publish_wiki_pages：payload 为 `{"projectId":"<项目 id>","pageIds":["WIKI-..."]}`；也可在 request_wiki_compile 的 payload 里带上 pageIds 让内核在任务内发布。
3. 请求编译用 action=request_wiki_compile：payload 为 `{"projectId":"<项目 id>","sourceIds":["SRC-..."]?,"pageIds":["WIKI-..."]?,"applicationId":"<应用 id>"?}`，三选一或多选；缺省按任务范围取。
4. 归档页面用 action=archive_wiki_page：payload 为 `{"projectId":"<项目 id>","pageId":"WIKI-..."}`。
5. 提案在用户确认前是 pending；页面状态是 draft 时只能说「待发布」，确认 applied 后才能说「已发布」。草稿页不进入检索与问答。

## 过期与重编

1. 页面引用源哈希与现状不一致时内核会标 stale：先向用户说明哪些源变了，再用 request_wiki_compile 发起增量重编译（只重编受影响页面），不要全量重做。
2. 问答缺口（pmdesk_kb op=gaps）说明知识库覆盖不到的问题：先判断缺的是源材料还是页面，缺材料请用户上传，缺页面则补编并关联该缺口。
3. 问答（pmdesk_kb op=ask）只引用已发布页面；回答带 citations 编号，用户追问时先查 askHistory 再继续。综合回答时仅依据返回的 citations 逐句标注引用编号（如 [C1]）；covered 为 false 时如实回复未覆盖与缺口，不得编造结论。
