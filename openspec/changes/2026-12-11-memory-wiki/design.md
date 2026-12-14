# 设计：记忆系统与 LLM Wiki 知识库

## 1. 总体判断

现有系统的三段链路各自成立，但没有接起来：

- 记忆：有版本、确认与 stale 检测，但粒度是整篇文档；
- 知识库：有上传与产物，但读取是顺序内联，没有索引与理解层；
- 分析：有应用范围校验，但没有结构化的现有功能底座，也没有证据引用。

本变更不替换其中任何一段，而是补三层：

1. **事实层**：把记忆拆成可确认的事实条目，并保留来源与真实性状态；
2. **编译层**：把原始资料编译成主题、Wiki 页面与图谱；
3. **装配层**：按场景把记忆、Wiki、原文片段组装成受预算约束的上下文包。

设计原则：

- 原文是事实源，记忆与 Wiki 都是派生视图；
- 模型做语义判断，内核做索引、召回、校验与版本；
- 页面优先、引用优先、事实优先；
- 所有写入仍经提案闸门，Agent 不直接写业务表。

## 2. 关键决策

| 编号 | 决策 | 理由 |
|---|---|---|
| D1 | 记忆采用“事实条目为索引源、Markdown 为渲染视图”的双层结构 | 整篇文档无法逐条引用、逐条失效；事实条目可审计、可合并、可冲突检测。P0 保留人工区与外部编辑检测，P1 收敛为事实优先 |
| D2 | 记忆分三级：用户级、项目级、产品级 | 用户偏好跨项目复用；项目画像与系统索引是项目事实；功能清单与设计规范属于具体产品 |
| D3 | 用户级记忆按用户隔离，不设“所有用户共享”的全局库 | “全局级”在 P0 落地为用户级：跨项目可用但仍按用户隔离；全员共享只作为 P2 的组织级显式发布能力，避免项目机密泄漏 |
| D4 | 源文档统一登记，文件不迁移 | 现有上传、产物、记忆文档路径已被会话、技能与预览依赖；迁移会破坏引用 |
| D5 | Wiki 是编译产物，不是事实源 | 页面可重编译、可回滚；原文缺失时页面标 stale，不反向覆盖原文 |
| D6 | 编译草稿自动落盘，发布需人工确认 | 草稿是派生内容，自动生成能降低操作成本；发布进入问答与图谱，必须有人把关 |
| D7 | 检索采用“范围过滤 → 页面/分块 FTS5 → 图谱扩展 → 原文回退” | 中文场景下页面与结构化过滤比纯向量更可控；P0 不引入向量库 |
| D8 | 上下文按场景装配，L0 常驻、L1 首轮、L2/L3 按需 | 现有 14 万字符全量内联会把真正相关的内容挤掉；渐进披露兼顾成本与准确性 |
| D9 | 影响面是分析契约的一部分，随分析版本确认 | 影响面不是聊天结论，必须可追溯、可校验、可被评审引用 |
| D10 | 图谱先确定性、后语义：结构化关系直接生成，概念关系由 Agent 抽取且必须带证据 | 避免图谱成为另一套不可核对的幻觉来源 |
| D11 | 知识编译任务复用项目会话与每日任务机制 | 内核不持有 LLM；Agent 在项目会话中编译，内核负责任务状态与落盘 |
| D12 | 以 `application_features` 作为影响分析的机器底座 | 产品基线正文给人看，功能索引给检索与门禁用 |

## 3. 架构

```
┌──────────────────────── 呈现与回写 ────────────────────────┐
│ 需求右屏影响面 · 知识库六页签 · 评审/说明书引用 · 基线回写      │
└──────────────────────────▲─────────────────────────────────┘
┌──────────────────────── 契约与门禁 ────────────────────────┐
│ 分析 contextRefs / impact 校验 · 记忆真实性 · Wiki 发布审核   │
│ 所有写入经提案闸门                                            │
└──────────────────────────▲─────────────────────────────────┘
┌──────────────────────── 推理层（Agent + Skill）────────────┐
│ pmdesk-memory：抽取/分类/合并                                 │
│ pmdesk-wiki：主题归纳/页面编译/问答引用                       │
└──────────────────────────▲─────────────────────────────────┘
┌──────────────────────── 检索与装配层 ──────────────────────┐
│ 上下文包（L0/L1/L2/L3）· 页面优先检索 · 图谱扩展 · 原文回退   │
└──────────────────────────▲─────────────────────────────────┘
┌──────────────────────── 数据层（SQLite + 工作区文件）──────┐
│ memory_facts · application_features · knowledge_sources      │
│ knowledge_chunks/FTS · wiki_pages/links/jobs · kg_nodes/edges│
│ knowledge_qa · requirement_impact/context_refs               │
└─────────────────────────────────────────────────────────────┘
```

## 4. 数据模型

### 4.1 记忆与功能索引

```sql
CREATE TABLE IF NOT EXISTS memory_facts (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,                 -- user | project | product
  user_id TEXT,                        -- scope=user 时必填
  project_id TEXT,
  application_id TEXT,                 -- scope=product 时必填
  kind TEXT NOT NULL,                  -- profile | system-index | baseline | integration | design-spec | decision | glossary | preference
  fact_type TEXT NOT NULL,             -- implemented | decided | constraint | term | preference | assumption | pending
  subject TEXT,
  predicate TEXT,
  object TEXT,
  statement TEXT NOT NULL,
  source_json TEXT NOT NULL,           -- 见 4.2
  confidence REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'proposed', -- proposed | confirmed | rejected | superseded
  freshness TEXT NOT NULL DEFAULT 'fresh', -- fresh | stale | source-missing
  conflict_group TEXT,
  content_hash TEXT,
  valid_from TEXT,
  superseded_by TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_fact_history (
  id TEXT PRIMARY KEY,
  fact_id TEXT NOT NULL,
  field TEXT NOT NULL,
  before TEXT,
  after TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_features (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  module TEXT,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'implemented', -- implemented | planned | pending
  source_ref TEXT NOT NULL,
  fact_id TEXT,
  baseline_version INTEGER,
  content_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_application_id TEXT NOT NULL,
  to_application_id TEXT,
  to_system_name TEXT,
  direction TEXT NOT NULL,             -- in | out | both
  kind TEXT,                           -- api | message | sync | file | manual
  detail TEXT,
  source_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_at TEXT NOT NULL
);
```

`source_json` 结构：

```json
{
  "type": "session | document | output | url | screenshot | memory",
  "sessionId": "",
  "messageId": "",
  "relPath": "",
  "heading": "",
  "quote": "",
  "url": "",
  "region": ""
}
```

### 4.2 源文档、分块与 Wiki

```sql
CREATE TABLE IF NOT EXISTS knowledge_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  origin TEXT NOT NULL,                -- upload | output | memory | link | session
  section TEXT,
  rel_path TEXT NOT NULL,
  title TEXT,
  ext TEXT,
  bytes INTEGER,
  content_hash TEXT NOT NULL,
  extract_status TEXT NOT NULL DEFAULT 'pending', -- pending | indexed | failed | unsupported
  extract_error TEXT,
  indexed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  heading TEXT,
  text TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunks_fts USING fts5(
  text, heading, source_id UNINDEXED, chunk_id UNINDEXED,
  tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS wiki_pages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  parent_id TEXT,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  page_type TEXT NOT NULL,
  module TEXT,
  status TEXT NOT NULL DEFAULT 'draft',  -- draft | published | stale | archived
  version INTEGER NOT NULL DEFAULT 1,
  summary TEXT,
  content_md TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  source_hashes_json TEXT NOT NULL DEFAULT '{}',
  compiled_by TEXT,
  compiled_at TEXT,
  published_by TEXT,
  published_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wiki_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_page_id TEXT NOT NULL,
  to_page_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'related',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wiki_page_history (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content_md TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  source_hashes_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wiki_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  trigger TEXT NOT NULL,                -- manual | source-change | daily | gap
  source_ids_json TEXT NOT NULL DEFAULT '[]',
  page_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued', -- queued | running | draft | review | published | failed
  stats_json TEXT,
  error TEXT,
  session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_qa (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  question TEXT NOT NULL,
  answer TEXT,
  citations_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0,
  gaps_json TEXT NOT NULL DEFAULT '[]',
  feedback TEXT,                        -- helpful | unhelpful
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kg_nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  type TEXT NOT NULL,                   -- product | module | feature | term | rule | role | system | document | page | requirement
  name TEXT NOT NULL,
  ref_id TEXT,
  meta_json TEXT
);

CREATE TABLE IF NOT EXISTS kg_edges (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  relation TEXT NOT NULL,               -- contains | depends_on | integrates_with | implements | mentions | defines | conflicts_with | derived_from | related_to
  evidence TEXT,
  confidence REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
```

### 4.3 分析与影响

```sql
CREATE TABLE IF NOT EXISTS requirement_impact (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  impact_json TEXT NOT NULL,
  context_refs_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requirement_feature_links (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  impact_version INTEGER NOT NULL,
  application_id TEXT NOT NULL,
  feature_id TEXT,
  change_type TEXT NOT NULL,            -- new | modify | reuse | retire
  new_function_name TEXT,
  created_at TEXT NOT NULL
);
```

`requirement_versions` 增加 `impact_json`、`context_refs_json` 两个可空列，保持旧版本兼容。

## 5. 接口

### 5.1 记忆

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/projects/:id/memory/facts` | 按 scope/kind/application/status 列出事实 |
| POST | `/projects/:id/memory/facts/propose` | 提交候选事实（批量） |
| POST | `/projects/:id/memory/facts/decide` | 采纳/编辑/拒绝，支持批量 |
| GET | `/projects/:id/memory/facts/conflicts` | 冲突清单 |
| GET | `/memory/user` | 当前用户级记忆索引 |
| DELETE | `/memory/user/:factId` | 删除用户级事实 |
| GET | `/projects/:id/memory/context` | L0/L1 记忆上下文清单 |

### 5.2 知识库

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/projects/:id/knowledge/sources` | 源文档列表与索引状态 |
| POST | `/projects/:id/knowledge/sources/rescan` | 重新扫描并增量索引 |
| GET | `/projects/:id/knowledge/search` | 分块检索（`q`、`applicationId`、`pageType`） |
| GET | `/projects/:id/wiki/pages` | 页面列表（状态、产品、类型） |
| GET | `/projects/:id/wiki/pages/:pageId` | 页面正文、引用、反向链接、历史 |
| POST | `/projects/:id/wiki/pages/:pageId/publish` | 发布页面 |
| POST | `/projects/:id/wiki/pages/:pageId/rollback` | 回滚到历史版本 |
| POST | `/projects/:id/wiki/jobs` | 创建编译任务 |
| GET | `/projects/:id/wiki/jobs/:jobId` | 任务状态、统计与差异 |
| POST | `/projects/:id/knowledge/ask` | 知识问答（返回引用、置信度、缺口） |
| GET | `/projects/:id/knowledge/graph` | 子图查询（seed、depth、types） |
| GET | `/projects/:id/knowledge/coverage` | 覆盖率与缺口报告 |

### 5.3 Agent 工具与动作

- `pmdesk_query` 新增 `context`、`facts` 两个 kind；保留 `knowledge`、`memory`。
- 新增 `pmdesk_kb`：`op = search | page | ask | graph | sources | jobs`。
- 新增提案动作：`propose_memory_facts`、`publish_wiki_pages`、`request_wiki_compile`、`archive_wiki_page`。
- 新增技能：`pmdesk-memory`、`pmdesk-wiki`；分别门禁事实提案与 Wiki 发布。
- `pmdesk_read_doc` 保持原样，作为 L3 原文读取入口。

## 6. 关键流程

### 6.1 记忆抽取与确认

1. 会话在澄清确认、分析提交、评审关闭或用户显式要求时，由 `pmdesk-memory` 技能读取当前会话与相关材料。
2. 技能输出候选事实数组，每条带 scope、kind、fact_type、statement、source、confidence。
3. 内核校验：scope 与权限、source 可解析、项目事实不得进入用户级、重复事实去重、冲突分组。
4. 候选事实以提案形式进入“待确认记忆”托盘；用户逐条采纳/编辑/拒绝。
5. 采纳后写 `memory_facts`；内核按 scope 与 kind 重渲染对应 Markdown 的机器区，人工区保持不变。
6. 写事件 `memory-fact-confirmed` 与审计；更新产品功能索引（scope=product 且 kind=baseline 且 fact_type=implemented）。
7. 来源文档哈希变化时，关联事实转 `stale`，界面与门禁提示重新确认。

### 6.2 记忆渲染

Markdown 固定分区：

```
# <标题>
> 摘要（由确认事实生成，3–5 行）
## 已确认事实
## 集成关系
## 决策与约束
## 术语
## 假设与待核实
## 变更记录
<!-- manual:start -->
（人工补充区，不参与索引与引用）
<!-- manual:end -->
```

- 机器区每次确认后重渲染；人工区原样保留。
- 文件内容哈希与索引记录不一致时，标记“外部修改”，提供“导入为候选事实”入口，不静默覆盖。
- P0 允许双写；P1 收敛为事实优先，人工区仍保留。

### 6.3 Wiki 编译

1. 源文档新增或哈希变化，或用户手动触发，创建 `wiki_jobs`。
2. 内核计算受影响页面（引用该源且哈希不同的页面），状态置 `stale`。
3. 项目会话收到编译提示（复用每日任务机制），`pmdesk-wiki` 技能读取源文档、现有页面、功能索引与相关事实。
4. 技能输出页面草稿：标题、类型、摘要、正文、引用、来源哈希、相关页面。
5. 内核写 `wiki_pages`（`draft`）与 `wiki_page_history`，不进入检索与图谱。
6. 用户在“编译任务”页查看差异，发布后状态转 `published`，更新 `wiki_links`、FTS 与图谱。
7. 发布失败或校验不通过时保留草稿并记录原因；不覆盖已发布版本。

### 6.4 上下文装配

会话创建时：

1. 需求会话读取需求、阶段、涉及产品、记忆索引与 Wiki 主题索引；
2. 按阶段选择场景包，生成 L0 索引与 L1 摘要；
3. 注入 `pmdesk:context` 系统提示段，标明“这是索引，不是全文；需要细节用工具读取”；
4. 项目会话注入项目记忆索引与知识库索引，不注入单个需求上下文。

阶段推进时：

- Agent 调用 `pmdesk_query kind=context&stage=...` 获取新包；
- 内核返回差异（新增/失效/冲突），不重复已注入内容；
- 记忆或页面 stale 时，包内显式提示，分析门禁可阻断。

### 6.5 知识问答

1. 解析问题范围：项目、产品、模块、页面类型；
2. 页面优先检索：标题/摘要/正文 FTS，按产品与类型过滤；
3. 图谱扩展一跳，补充相关页面与功能；
4. 证据不足时回退到 `knowledge_chunks`，按段落引用；
5. 组装回答：结论、引用、置信度、缺口；
6. 无引用或置信度低于阈值时，返回“知识库未覆盖”与建议资料；
7. 写入 `knowledge_qa`；未回答问题进入缺口清单。

### 6.6 影响分析

1. 分析前调用影响预检：涉及产品 + 功能索引 + 图谱 + 相关 Wiki 页面 + 相邻需求；
2. Agent 逐产品逐模块判断 `changeType`：`new | modify | reuse | retire`；
3. `reuse` 必须引用 `application_features` 的功能 id；`new` 若与现有功能高相似，必须写理由；
4. 每个产品必须有覆盖；每个功能必须有证据或“待核实”；
5. 内核校验后写入 `requirement_impact` 与 `requirement_versions.impact_json`；
6. 评审、原型、说明书引用影响面；上线后生成基线增量提案。

## 7. 迁移

1. 一次性迁移 `schema_migrations` 写入 `2026-12-11-memory-wiki`。
2. 首次打开知识库或执行 rescan 时，扫描现有上传、产物、记忆文档，写 `knowledge_sources`；不移动文件。
3. 现有记忆 Markdown 生成“候选事实”提案，用户确认后进入 `memory_facts`；未确认的旧文档仍可读取，但不参与影响门禁。
4. 现有 `application_baselines.features_json` 作为功能索引候选来源；确认后写 `application_features`，旧表保留只读。
5. 现有 `doc_products` 关联继续生效；源文档索引优先读取该关联，缺失时按目录归属推断。
6. 分析旧版本没有 `impact_json` 时按空处理；新版本必须按新契约提交。

## 8. 风险与取舍

| 风险 | 应对 |
|---|---|
| 用户级记忆泄漏项目信息 | 分类器强制隔离；写前校验来源与范围；提供删除与导出；P0 不开放组织级自动汇总 |
| 事实与 Markdown 漂移 | P0 双写 + 外部修改检测；P1 事实优先；机器区不由人工直接编辑 |
| Wiki 幻觉 | 草稿/发布两态；逐条引用；来源哈希；人工发布；无引用不发布 |
| 编译成本过高 | 只编译变更源影响的页面；批量任务可见；失败可重试；不整库重编译 |
| 中文检索召回不足 | 页面优先 + 别名 + FTS5 trigram；两字词 LIKE 兜底；P2 再评估向量 |
| 图谱成为第二套幻觉 | 结构化边优先；语义边必须带证据；图谱只做导航与召回扩展 |
| 两套基线机制并存 | P0 以记忆事实为准；P1 收敛 `application_baselines` 为只读历史 |
| 上下文包超预算 | L0/L1 固定预算；L2/L3 按需；超预算时按场景优先级裁剪并提示 |

## 9. 未决问题（2026-12-11 评审已决，全部按推荐意见）

1. 用户级记忆导出：P0 提供 JSON + Markdown 两种。
2. Wiki 草稿自动落盘：默认开启，管理员可关闭自动编译，只保留手动。
3. 组织级记忆审批：P2 实施，项目管理员 + 组织管理员双确认。
4. 影响评分：P2 只保留字段与展示，不承诺自动评分口径。
5. 页面人工编辑：P0 以 Agent 编译为主，人工只改摘要与顺序；P2 再评估自由编辑与再编译冲突。
