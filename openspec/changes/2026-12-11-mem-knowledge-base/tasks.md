# 任务：knowledge-base（子变更 2026-12-11-mem-knowledge-base）

> 父变更：`2026-12-11-memory-wiki`。规格见本目录 `specs/knowledge-base/spec.md`，设计见父变更 `design.md` 第 4.2、5.2、6.3、6.5 节。

## 0. 文档与评审

- [x] 编写子变更 `proposal.md`
- [x] 规格增量迁移至本目录
- [x] 评审确认后开始实施

## 1. P0

- [x] 迁移：`knowledge_sources`、`knowledge_chunks`、`knowledge_chunks_fts`（trigram）、`wiki_pages`、`wiki_links`、`wiki_page_history`、`wiki_jobs`、`knowledge_qa`、`kg_nodes`、`kg_edges`、`knowledge_gaps`、`wiki_page_shares`、`wiki_pages_fts`
- [x] 源文档登记钩子：上传（origin=upload）、过程产物（output）、记忆文档（memory）、登记链接（link）、应用来源截图（screenshot）
- [x] 登记幂等与内容哈希去重；哈希变化重置索引状态并标记引用页面待更新
- [x] 文本抽取：MD/HTML/TXT/DOCX/可提取 PDF；按标题层级分块；不支持格式标记 unsupported 不伪造内容
- [x] FTS5 trigram 全文检索 + 两字词 LIKE 兜底 + 产品/来源类型过滤 + 范围隔离
- [x] Wiki 页面：12 类页面类型、四状态、版本、引用、来源哈希；主题树（产品/模块/类型）
- [x] Wiki 编译任务状态机 + Agent 草稿落盘校验（结构/引用/哈希）不自动发布 + 发布确认
- [x] 知识问答：页面优先 → 图谱扩展 → 原文回退 → 未覆盖归集缺口；回答带引用与置信度
- [x] 知识库六页签界面（源文档/Wiki 页面/主题/图谱/问答/编译任务）+ 空态 + 筛选保留 + 打开原文

## 2. P1

- [x] 源哈希变化只重编译受影响页面；引用页面传播 stale；每日检查当日不重复
- [x] 图谱节点与关系：结构化边自动生成、语义边带证据、子图一跳查询、图谱导航
- [x] 缺口闭环：问答缺口清单、缺口转编译任务、任务/发布回填缺口状态
- [x] 页面版本递增、差异查看、回滚到历史版本生成新版本

## 3. P2

- [x] 无文本层 PDF/图片 OCR 路径：能力不可用时标记未索引并保留文件；截图区域引用
- [x] 可选向量召回开关：无向量引擎时回退页面优先+全文，行为与未启用一致
- [x] 跨项目页面发布：来源管理员发起、目标管理员授权、双方批准后可见、撤回失效

## 4. Agent

- [x] `pmdesk_query` 的 `context`、`facts` kind 归属 ai-orchestration 子变更，本子变更不实施
- [x] 新增 `pmdesk_kb` 工具：search/page/ask/graph/sources/jobs
- [x] 提案动作：publish_wiki_pages、request_wiki_compile、archive_wiki_page
- [x] 新增 `pmdesk-wiki` 技能

## 5. 验证

- [x] 登记/去重/抽取/检索/Wiki 发布/问答/缺口/图谱/版本回滚/跨项目授权单测
- [x] 门禁失败、权限拒绝、边界值单测
- [x] 断言数不低于现有基线（内核 376、agent 25，全部通过）
- [x] 不引入新的运行时依赖
- [x] 现有上传、产物、预览路径不回归
- [ ] e2e 覆盖：Wiki 编译发布与知识问答（待 DSH 重启后执行）
- [x] 插件重建并核对产物
