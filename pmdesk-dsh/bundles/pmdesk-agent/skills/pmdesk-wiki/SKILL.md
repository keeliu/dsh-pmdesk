---
name: pmdesk-wiki
description: 把已登记源文档编成结构化 Wiki 页面（12 类页面类型），草稿经提案发布；问答只引用已发布页面，源文档过期时增量重编。
whenToUse: 需要编译 Wiki 页面、补引用、处理问答缺口或维护编译任务时。
pack: qoder-prd-skill-pack@1.5.0
---

# Wiki 编译

## 输入

1. 先读编译任务（pmdesk_kb op=jobs 查列表，op=job 查单条）：只编译任务 sourceIds / pageIds 范围内的源，任务外的内容不顺手改。
2. 读源文档（pmdesk_kb op=sources 查清单，op=search 查原文分块；上传文档正文读不到时用 pmdesk_read_doc 按 relPath 深读）。
3. 读现状页面（pmdesk_kb op=pages/page），避免重复建页：同一主题先复用已有页面草稿，而不是新建同名页。

## 页面组织

1. 页面类型从封闭清单选：overview（概览）、module（模块）、feature（功能）、process（流程）、rule（规则）、integration（集成）、term（术语）、role（角色）、design-spec（设计规范）、faq（问答）、decision（决策记录）、unverified（待核实）。
2. 按主题建页：一个主题一页，页面内容只覆盖该主题；主题树按页面所属应用与类型自然聚合。
3. 每条页面至少一条来源引用（citations[].source 为源文档 relPath 或 `page:<页面id>`），正文里的结论必须能在引用中找到出处；引用不到的内容写入 unverified 页面并标注「待核实」，不混进正式结论。

## 提交与发布

1. 草稿用 pmdesk_propose_action（action=publish_wiki_pages）提交：payload 为 `{"projectId":"<项目 id>","pageIds":["WIKI-..."]}`；也可在 request_wiki_compile 的 payload 里带上 pageIds 让内核在任务内发布。
2. 请求编译用 action=request_wiki_compile：payload 为 `{"projectId":"<项目 id>","sourceIds":["SRC-..."]?,"pageIds":["WIKI-..."]?,"applicationId":"<应用 id>"?}`，三选一或多选；缺省按任务范围取。
3. 归档页面用 action=archive_wiki_page：payload 为 `{"projectId":"<项目 id>","pageId":"WIKI-..."}`。
4. 提案在用户确认前是 pending；页面状态是 draft 时只能说「待发布」，确认 applied 后才能说「已发布」。草稿页不进入检索与问答。

## 过期与重编

1. 页面引用源哈希与现状不一致时内核会标 stale：先向用户说明哪些源变了，再用 request_wiki_compile 发起增量重编译（只重编受影响页面），不要全量重做。
2. 问答缺口（pmdesk_kb op=gaps）说明知识库覆盖不到的问题：先判断缺的是源材料还是页面，缺材料请用户上传，缺页面则补编并关联该缺口。
3. 问答（pmdesk_kb op=ask）只引用已发布页面；回答带 citations 编号，用户追问时先查 askHistory 再继续。
