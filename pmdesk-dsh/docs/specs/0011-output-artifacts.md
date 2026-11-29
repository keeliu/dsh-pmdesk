# SPEC-0011 输出物统一管理

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0006（工作区）、SPEC-0008（会话写文件）、SPEC-0009（产物区）、SPEC-0010（迭代产出）
- 技能依据：`prd-pipeline/references/artifact-contracts.md`（目录结构、命名规则、ID 规则、附录与图表/原型命名）、`prd-assemble`（`<名称>-需求分析说明书.<ext>`）、`prd-prototype`（`<应用>-<模块>-<功能>.html`）、`prd-visuals`（`D<两位序号>-<标题>`）

## 1. 目标与范围

### 1.1 目标

1. 所有 HTML / MD / Word / PDF / 图片产物都能**在线预览**（HTML/MD 优先走 DSH 右侧 Sidebar）。
2. 所有产物按技能包契约落在**项目工作区**的对应目录，命名符合技能规则。
3. 结构化数据（需求、迭代、输出物、项目、设置）存数据库，但与文件有稳定关联：可打开、可预览、可下载；关联失效有明确处理。

### 1.2 不做

- 不做独立对象存储/S3。
- 不做产物在线全文检索。
- 不做 Office 在线编辑（Word/PDF 只预览与下载）。
- 不改动技能包脚本（只读、不执行）。

## 2. 目录与命名规则（以技能契约为准）

### 2.1 目录树（工作区为根）

```text
<workspace>/
├── .pmdesk/project.json
├── 项目画像/{project-profile.json, 00-项目画像.md}
├── 产品基线/<系统>-产品基线说明-v<版本>.md          # 仅主项目
├── 设计规范/{<系统>-design.md, design-tokens.json, reference-index.json, references/}
├── 需求/<需求目录名>/                                # 普通需求（story）
│   ├── project.json
│   ├── interaction-log.json
│   ├── 00-profile/{project-profile.json, 00-项目画像.md, profile-update.json}
│   ├── 01-discovery/{01-需求澄清.md, 01-需求简报.md}
│   ├── 02-context/{02-需求上下文.md, source-index.json, sources/, extracted/}
│   ├── 03-design/{design-decision.json, <system>-design.md, design-tokens.json}
│   ├── 04-analysis/{04-需求分析.md, 04-analysis.json, 04-consistency.json}
│   ├── 05-visuals/{diagrams.json, source/D01-<标题>.mmd, rendered/D01-<标题>.html, screenshots/D01-<标题>.png}
│   ├── 06-prototypes/{06-prototypes.json, index.html, pages/<应用>-<模块>-<功能>.html, screenshots/<应用>-<模块>-<功能>.png}
│   ├── 07-deliverables/{<名称>-需求分析说明书.{source.md,md,html,docx,pdf}, 交付说明.md, assets/, prototypes/}
│   └── 08-quality/{QA报告.md, qa-report.json, issues.csv}
├── 迭代/<迭代名>/
│   ├── 迭代说明书/<迭代名>-需求规格说明书-v<n>.{md,html,docx,pdf}
│   └── 迭代分析/<迭代名>-迭代分析-v<n>.md
└── 子项目/<子项目名>/…                              # 同构
```

### 2.2 命名规则（逐项）

| 对象 | 规则 | 示例 |
|---|---|---|
| 需求目录 | 取需求标题，保留中文与正式名，只替换 `<>:"/\|?*` 与控制字符；重名追加 `-2` | `客户资料导出` |
| 史诗目录 | 同需求目录规则，位于 `需求/` 下 | `门店进销存系统` |
| 分析正文 | `04-需求分析.md`（固定） | — |
| 分析 JSON | `04-analysis.json`（固定） | — |
| 图表源/渲染/截图 | `D<两位序号>-<图标题>` | `D01-兑换端到端业务流程.mmd` |
| 原型页面/截图 | `<应用>-<模块>-<功能>.html`，三段中文正式名、去空格 | `商城前台-积分商城频道-积分商品浏览.html` |
| 需求分析说明书 | `<名称>-需求分析说明书.<ext>`，`<名称>` = 需求标题 | `客户资料导出-需求分析说明书.docx` |
| 迭代说明书 | `<迭代名>-需求规格说明书-v<n>.<ext>` | `2026Q4-迭代-需求规格说明书-v1.pdf` |
| 迭代分析 | `<迭代名>-迭代分析-v<n>.md` | — |
| 图片 | 统一 PNG | — |
| 文件名限制 | 不得含 `<>:"/\|?*`、换行、首尾空格；长度 ≤ 100 字符（超长截断并加 6 位哈希） | — |

### 2.3 与现有 `outputs/` 目录的关系

现有实现把产物写到 `<workspace>/outputs/<kind>/v<n>/…`。本期**改为上述技能目录**，`outputs/` 仅作为历史兼容：

- 新生成一律写技能目录。
- 旧 `output_files` 行保留，页面标注「历史路径」。
- 迁移策略见 Q1。

## 3. 字段清单

### 3.1 `output_files`（扩展字段以 ★ 标注）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `OUT-<12hex>` | 不可变 | 系统 |
| project_id | TEXT | — | 是 | 无 | 所属项目 | 系统 |
| requirement_id | TEXT | — | 否 | 空 | 需求产物填；迭代产物空 | 系统 |
| iteration_id ★ | TEXT | — | 否 | 空 | 迭代产物填 | 系统 |
| function_id ★ | TEXT | — | 否 | 空 | 归属功能点（`FUN-<3位>`，见 SPEC-0007 2.6）；用于「按功能点查看图表/原型/说明书章节」 | 系统 |
| kind | TEXT | `analysis` / `analysis-json` / `spec` / `spec-md` / `prototype` / `flowchart` / `iteration-spec` / `iteration-spec-docx` / `iteration-spec-pdf` / `iteration-analysis` / `export` | 是 | 无 | 决定目录与预览方式 | 系统 |
| ref_id | TEXT | — | 是 | 无 | 来源实体 id（版本 id / 原型 id / 说明书 id / 迭代说明书 id） | 系统 |
| version | INTEGER | — | 否 | 空 | 实体版本号 | 系统 |
| label | TEXT | — | 是 | 无 | 展示名（如「需求分析说明书 v2」） | 系统 |
| rel_path | TEXT | — | 是 | 无 | 相对工作区路径，`/` 分隔 | 系统 |
| abs_path | TEXT | — | 是 | 无 | 绝对路径（冗余，便于打开） | 系统 |
| session_id | TEXT | — | 否 | 空 | 生成时会话（若来自会话） | 系统 |
| ★ format | TEXT | `md` / `html` / `docx` / `pdf` / `png` / `json` | 是 | 按扩展名推断 | 预览与下载依据 | 系统 |
| ★ bytes | INTEGER | — | 否 | 空 | 写入时记录 | 系统 |
| ★ editable | INTEGER | `0`/`1` | 是 | 按 format（仅 `md`=1） | 是否允许在线编辑 | 系统 |
| ★ missing_at | TEXT | — | 否 | 空 | 文件被删除/移动时探测到的时间；非空即「关联失效」 | 系统巡检 |
| edited_at / edited_by | TEXT | — | 否 | 空 | 人工编辑标记（SPEC-0008） | 系统 |
| created_at / updated_at | TEXT | — | 是 | 当前时间 | — | 系统 |

### 3.2 唯一约束与索引

- 唯一：`(kind, ref_id, rel_path)`。
- 索引：`(project_id, kind)`、`(requirement_id)`、`(iteration_id)`。

## 4. 预览、下载与失效处理

### 4.1 预览矩阵

| 格式 | 首选 | 回退 |
|---|---|---|
| HTML | DSH 侧栏（`sidebarRight.openResource` + Session 地址） | 内联弹层（`dangerouslySetInnerHTML`，CSP 校验后） |
| MD | DSH 侧栏文档预览 | 内联渲染（`markdownToHtml`） |
| PNG | DSH 侧栏 | `<img>` |
| DOCX/PDF | 浏览器下载 + 系统默认程序 | 无内联 |

- Session 地址：`dsh-resource://file/session/<sessionId>/<relPath>`；无会话绑定时用「临时会话 id」不可行 → 必须先有绑定会话（提示「先打开一次会话」）。
- HTML 预览强制 CSP：`default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'`。

### 4.2 下载

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/pmdesk/api/outputs/:id/download` | 读取文件流；`Content-Disposition: attachment; filename*=UTF-8''<文件名>`；文件缺失返回 410 `OUTPUT_FILE_MISSING` |
| GET | `/pmdesk/api/outputs/:id` | 元数据 + 文本内容（仅 md，≤512KB） |
| PUT | `/pmdesk/api/outputs/:id` | 仅 md，pm/admin，写 `edited_at` |
| POST | `/pmdesk/api/requirements/:id/outputs/sync` | 重新生成并 upsert |
| POST | `/pmdesk/api/outputs/:id/relocate` | 文件被移动后按新路径重建行（Q4） |

### 4.3 关联失效处理

| 场景 | 处理 |
|---|---|
| 文件被删除 | 巡检（页面加载时探测本次涉及的行）写 `missing_at`；卡片显示「文件缺失」，提供「重新生成」按钮；不自动重建 |
| 文件被移动/改名 | `missing_at` 同上；「重新生成」重建；或「指定新路径」走 `relocate` |
| 结构化实体被删除（如原型版本回退） | 产物行保留（历史可追溯），标记 `orphaned=1`（计算字段），置灰不可预览 |
| 工作区被改（SPEC-0006 Q3） | 全部产物行 `missing_at` 置为新探测时间，页面提示需重新生成 |
| 同一 `(kind,ref_id,rel_path)` 重复生成 | upsert：覆盖文件与 `updated_at`，保留 `created_at`；`edited_at` 不清空 |
| 功能点被删除（`FUN-`） | 其 `output_files.function_id` 指向失效 → 产物行保留，`function_id` 置空并写 `orphaned_by_function=1`（计算字段），页面按需求维度仍可见 |
| 功能点改编号 | 编号不复用；旧 `FUN-` 标 `retired`，产物行 `function_id` 迁移到新编号（保留历史映射表 `function_id_history`） |
| 说明书重新生成 | 章节锚点变化 → 0007 的 `function_docs(anchor)` 标 `stale=1`，产物文件本身按新版本覆盖 |

## 5. 数据模型与存储位置

- 结构化：`output_files`（3.1）存于插件数据目录 `C:\Users\5\.dsh\pmdesk\workbench.db`。
- 文件：全部位于项目 `workspace_path` 下（2.1），**插件不把产物写进数据目录**（技能物化目录除外）。
- `syncRequirementOutputs` 改造：按 2.1 目录与 2.2 命名写文件；HTML/MD/JSON 同步；docx/pdf 按需导出。

## 6. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 项目（0006） | 工作区是唯一根；路径越界视为非法 |
| 需求（0007） | 产物归属 story；epic 只有拆分清单 |
| 会话（0008） | 会话写文件 → 同步登记/更新 `output_files`；冲突见 SPEC-0008 4.3 |
| 迭代（0010） | 迭代说明书与分析产物同一套规则 |
| 技能包 | 目录与命名完全沿用 `artifact-contracts.md`；不执行包内脚本 |

## 7. 验收标准

- A1 生成分析后存在 `<workspace>/需求/<需求>/04-analysis/04-需求分析.md` 与 `04-analysis.json`。
- A2 说明书导出后 `07-deliverables/` 下同时存在 `.md` 与 `.html`，文件名含需求名与「需求分析说明书」。
- A3 原型生成后 `06-prototypes/pages/<应用>-<模块>-<功能>.html`，命名与 `06-prototypes.json` 一致。
- A4 任一 HTML/MD 点击「预览」打开 DSH 侧栏；无会话时给出「先打开会话」提示而非报错栈。
- A5 删除一个产物文件后打开页面 → 该行显示「文件缺失」，其他行不受影响。
- A6 下载 docx → 文件名与 `label` 一致，内容长度与 `bytes` 一致。
- A7 人工编辑 MD 后 `edited_at` 有值，重新生成不覆盖（SPEC-0008）。
- A8 目录越界（`relPath` 含 `..`）→ 400 `OUTPUT_UNSAFE`。
- A9 旧 `outputs/` 路径的历史行仍可预览（兼容）。

## 8. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | 现有 `outputs/` 历史文件如何处理？ | A 保留只读、新文件走新目录（建议）／B 一次性迁移到新目录（需改写 rel_path）／C 删除重建 |
| Q2 | 需求目录名取「需求标题」还是「编号+标题」？技能规则是标题 | A 标题（建议，遵循技能）／B `REQ-0001-标题` |
| Q3 | DOCX/PDF 是生成即导出，还是用户点导出才生成？ | A 点导出才生成（建议）／B 组装时同步生成 |
| Q4 | 文件被移动是否需要「指定新路径」入口？ | A 需要（建议）／B 只提供重新生成 |
| Q5 | 图片是否要统一转 PNG（含原型截图）？ | A 是（建议，遵循技能）／B 保留原始格式 |
| Q6 | 预览是否允许在新窗口打开（脱离侧栏）？ | A 允许（建议）／B 仅侧栏 |
| Q7 | `output_files` 是否保留 `abs_path`（冗余）？ | A 保留（建议）／B 只存 rel_path |
| Q8 | 功能点维度是否需要独立目录（`07-deliverables/functions/<FUN>-<名称>/`）？ | A 不建，沿用同一目录并用 `function_id` 过滤（建议）／B 建独立子目录 |
| Q9 | 功能点编号迁移是否必须保留历史映射？ | A 保留 `function_id_history`（建议）／B 直接改写 |
