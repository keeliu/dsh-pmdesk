# 设计：项目记忆文档

## 数据模型

```sql
CREATE TABLE IF NOT EXISTS project_memory_docs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,              -- profile | baseline | design-spec
  title TEXT NOT NULL,
  rel_path TEXT NOT NULL,          -- 工作区相对路径，正文所在
  status TEXT NOT NULL,            -- active | stale | superseded
  version INTEGER NOT NULL DEFAULT 1,
  summary TEXT,
  content_hash TEXT,
  source_json TEXT,                -- {basis:[], generatedBy, skill, skillVersion, sources:[]}
  confirmed_at TEXT,
  confirmed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_memory_docs_lookup
  ON project_memory_docs (project_id, kind, status);
```

约束：同一项目同一 `kind` 只有一个 `active`；新版本写入时旧版本置 `superseded`；`stale` 仍可被分析读取，但界面与提示要求重新整理。

## 文件位置

| kind | 目录 | 命名 |
|---|---|---|
| profile | `项目画像/` | `项目画像.md` |
| baseline | `产品基线/` | `产品基线-YYYY-MM-DD.md` |
| design-spec | `设计规范/` | `设计规范.md` |

正文写入复用 `saveProjectDoc`（基线/设计规范）与工作区直写（画像），随后登记索引行；文件写入成功但登记失败时回滚新文件并报错。

## 生成与确认

1. 技能产出正文，模型提交 `generate_memory_doc` 提案：`{projectId, kind, name?, content, basis[], skill?}`。
2. 概要在提案阶段展示（正文前 600 字），不落盘。
3. 用户确认后 `writeMemoryDoc`：写文件 → 插入新版索引（version+1）→ 旧版 superseded → 事件与审计。
4. 重复确认同一 `content_hash` 不新增版本，返回 `MEMORY_UNCHANGED`。

## 过期检测与触发

- `memoryStatus(projectId)`：对比每类记忆 `updated_at` 与其依据的最新变更（需求分析版本、说明书、上传文档、项目画像 JSON、应用设计规范）；依据更新更晚则标记 `stale`。
- 每日整理：agent 包在 DSH 运行期间每 24 小时执行一次（`settings` 表记录 `memory.lastDailyRun`），对存在 stale 文档的项目打开项目会话并发送整理指令，指令要求按类型加载对应技能、只提交提案。
- 手动触发：`POST /projects/:id/memory/refresh` 标记 stale 并返回整理指令；前端随后调用项目会话 `say`，与知识库生成基线同一路径。

## 分析读取

`pmdesk_query kind=memory` 返回：索引行（kind/title/version/status/relPath/confirmedAt）与 `content`（默认读取 active 且非 stale 的正文，单篇上限 60k 字）。prd-context 与 prd-analysis 要求先读三类记忆，并在分析 JSON 记录 `memoryRefs:[{kind,version}]`。

## 设置页展示

应用管理页新增「项目记忆」卡片：三类各一行，显示版本、状态（当前/待更新/已归档）、确认时间与依据数；操作「查看」（走 `/previews/doc` 新页面）与「立即整理」。不提供在设置页直接编辑正文。

## 风险

| 风险 | 处理 |
|---|---|
| 自动整理消耗模型额度 | 每日最多一次，且仅在存在 stale 时触发；失败不重试 |
| 设计规范正文被技能覆盖人工内容 | 提案展示差异摘要，确认后才写；旧版本保留在索引历史 |
| 画像文档与 profile_json 不一致 | 画像 MD 由技能基于 profile_json 生成，索引记录来源哈希，不一致即 stale |
