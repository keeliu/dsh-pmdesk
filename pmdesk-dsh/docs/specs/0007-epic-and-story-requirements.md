# SPEC-0007 需求分层：史诗需求与普通需求

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0006（项目/工作区）、SPEC-0008（会话绑定）、SPEC-0011（输出物）
- 技能依据：`prd-discovery`（需求澄清单：需求描述/流程图/需求说明/特别说明/完成标准）、`prd-analysis` + `references/analysis-field-guide.md`（`04-analysis.json` 字段）、`prd-assemble`（说明书骨架）、`artifact-contracts.md`（ID 规则）

## 1. 目标与范围

### 1.1 目标

1. 需求分两层：**史诗需求**（epic）与**普通需求**（story）。
2. 史诗需求可承载「一个产品 / 一个大型功能模块」，可拆解为多个普通需求。
3. 普通需求的字段与产物完全沿用技能包定义；史诗需求只增加「拆分与汇总」所需的最小字段。
4. 史诗需求具备整体业务流程/架构/需求关系，并可整体进入迭代交付（见 2.9）。
5. 需求记录提交方（企业/部门/提交人/岗位/时间）并与项目干系人归档联动（见 2.5）。
6. 需求状态可自定义，但必须映射到固定环节（见 2.8）。

### 1.2 不做

- 不做第三层（feature/task）。
- 不做史诗需求自动生成普通需求（拆解只产「拆分提案」，由用户确认后逐个创建）。
- 不改变普通需求的 14 阶段状态机、编号规则与提案闸门。
- 不做史诗需求单独的分析版本/原型版本（史诗的产物是「拆分清单 + 汇总视图」，其内容来自子需求）。
- 不做跨项目的史诗拆分（子需求必须同项目）。

## 2. 字段清单

### 2.1 需求主表 `requirements`（新增字段以 ★ 标注）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `R-<20hex>` | 不可变 | 系统 |
| ★ level | TEXT | `epic` / `story` | 是 | `story` | 决定可用动作集：epic 只能登记/拆分/汇总，不能进入分析-原型的产物链 | 用户选择（登记时） |
| ★ parent_requirement_id | TEXT | — | story 可空 | 空 | 指向同项目的 epic；epic 必须为空（禁止嵌套 epic） | 用户选择 |
| project_id | TEXT | — | 是 | 无 | 所属项目 | 系统 |
| code | TEXT | — | 确认后必填 | 空 | `REQ-<项目号>-<4位流水>`，确认时分配、不复用 | 系统 |
| title | TEXT | — | 是 | 无 | 一句话标题；epic 建议「产品/模块名」 | 用户输入 |
| status | TEXT | 14 阶段 + `已关闭`/`挂起`/`已丢弃` | 是 | `需求调研中` | story 走完整状态机；epic 只允许 `需求调研中`/`挂起`/`已关闭`/`已丢弃` | 系统 |
| origin_type | TEXT | `internal` / `external` / `session` / `import` | 是 | `internal` | 登记来源 | 系统 |
| source_json | TEXT(JSON) | — | 否 | `{}` | `{text, files[], channel}` | 用户输入 |
| description | TEXT | — | 否 | 空 | 一句话业务说明（`prd-discovery` 的「需求描述」） | 用户输入 |
| clarification_json | TEXT(JSON) | — | 否 | `{}` | 见 2.2 | 会话/表单 |
| requester_json | TEXT(JSON) | — | 否 | `{}` | 见 2.2 提出方 | 会话/表单 |
| involved_apps_json | TEXT(JSON) | — | 否 | `[]` | `[{name, kind:'internal'/'external', confidence, reason}]` | 会话/表单 |
| owner_id | TEXT | — | 否 | 当前用户 | 需求负责人 | 系统 |
| leads_json | TEXT(JSON) | — | 否 | `{}` | `{tech, test, implement}`，每项为姓名 | 用户输入 |
| priority_json | TEXT(JSON) | — | 否 | `{}` | 见 2.2 优先级 | 评分/用户覆盖 |
| iteration_id | TEXT | — | 否 | 空 | 排期所属迭代 | 规划动作 |
| snapshot_json | TEXT(JSON) | — | 否 | `{}` | 确认时冻结的澄清快照，只读 | 系统 |
| confirmed_at / confirmed_by | TEXT | — | 确认后必填 | 空 | 确认时间与人 | 系统 |
| ★ decomposed_at | TEXT | — | 否 | 空 | epic 首次产出拆分提案的时间 | 系统 |
| ★ summary_json | TEXT(JSON) | — | 否 | `{}` | epic 汇总缓存：`{storyCount, byStatus{}, byPriority{}, byIteration{}}`，读取时按子需求实时重算 | 系统 |
| reject_reason / reject_count | TEXT / INTEGER | — | 否 | `''` / 0 | 评审退回原因与次数 | 系统 |
| merged_into / discard_reason / suspended_from | TEXT | — | 否 | 空 | 与现有语义一致 | 系统 |
| stall_since | TEXT | — | 否 | 空 | 停滞起点 | 系统 |
| created_at / updated_at | TEXT | — | 是 | 当前时间 | — | 系统 |

### 2.2 澄清字段 `clarification_json`（沿用技能包与内核现状）

| 字段 | 类型 | 枚举 | 必填（确认前置） | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| answers.roles | TEXT | — | 是 | 空 | 「谁会用到这个能力」，可含多个角色 | 会话/表单 |
| answers.goal | TEXT | — | 是 | 空 | 「达成什么业务结果」 | 会话/表单 |
| answers.scope | TEXT | — | 是 | 空 | 「包含哪些场景」 | 会话/表单 |
| answers.boundary | TEXT | — | 是 | 空 | 「不做什么」 | 会话/表单 |
| answers.acceptance | TEXT | — | 是 | 空 | 「怎么算完成」 | 会话/表单 |
| answers.requester.enterprise | TEXT | — | 是 | 空 | 提出方企业 | 会话/表单 |
| answers.requester.department | TEXT | — | 是 | 空 | 提出方部门 | 会话/表单 |
| answers.requester.name | TEXT | — | 是 | 空 | 提出方姓名/岗位 | 会话/表单 |
| answers.requester.level | TEXT | `high` / `middle` / `basic` / `external` | 是 | 空 | 级别；别名归一见 `identity`/`confirm-core` | 会话/表单 |
| answers.requester.position / contact / external | TEXT / TEXT / BOOLEAN | — | 否 | `''` / `''` / false | 职务、联系方式、是否外部 | 会话/表单 |
| answers.involvedApps | ARRAY\<TEXT\> | — | 是（≥1） | `[]` | 涉及应用名称；必须落在项目画像 `systems` 内 | 会话/表单 |
| history | ARRAY\<object\> | — | 是 | `[]` | `{at, by, source:'ai'/'page', fields[], values}` | 系统 |
| confirmedAt | TEXT | — | 否 | 空 | 确认时间 | 系统 |

### 2.3 史诗需求专属 `epic_json`（新列 `epic_json`）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| vision | TEXT | — | 否 | 空 | 一句话产品/模块愿景 | 用户输入 |
| target_users | ARRAY\<TEXT\> | — | 否 | `[]` | 目标用户群 | 用户输入 |
| modules | ARRAY\<object\> | — | 否 | `[]` | `{id:'MOD-<3位>', name, description}`，模块清单 | 用户输入/会话 |
| decomposition | ARRAY\<object\> | — | 否 | `[]` | 见 2.4 拆分项 | 拆分提案 |
| decomposition_status | TEXT | `none` / `proposed` / `confirmed` | 是 | `none` | 拆分提案状态 | 系统 |
| boundaries | TEXT | — | 否 | 空 | 史诗级「不做什么」 | 用户输入 |

### 2.4 拆分项 `epic_json.decomposition[]`

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `EPI-<3位>` | epic 内唯一、递增 | 系统 |
| title | TEXT | — | 是 | 无 | 拟建普通需求标题 | 模型提案 |
| module | TEXT | — | 否 | 空 | 归属模块（2.3 modules 之一） | 模型提案 |
| rationale | TEXT | — | 否 | 空 | 为什么这样拆 | 模型提案 |
| depends_on | ARRAY\<TEXT\> | — | 否 | `[]` | 其他拆分项 id，用于建议排期顺序 | 模型提案 |
| story_id | TEXT | — | 否 | 空 | 创建后回填的真实需求 id | 系统 |
| status | TEXT | `proposed` / `created` / `dropped` | 是 | `proposed` | 只允许 `proposed→created`、`proposed→dropped` | 用户操作 |

### 2.5 需求提交方字段（新增列）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| submit_enterprise | TEXT | — | 是（确认前） | 空 | 需求提出企业；须能在项目画像 `organizations` 中找到同名项，否则提示「未登记的提出企业」 | 用户输入/会话 |
| submit_department | TEXT | — | 是（确认前） | 空 | 提交方部门 | 用户输入/会话 |
| submitter_name | TEXT | — | 是（确认前） | 空 | 提交人姓名 | 用户输入/会话 |
| submitter_position | TEXT | — | 否 | 空 | 提交岗位 | 用户输入/会话 |
| submitted_at | TEXT | — | 是 | 登记时间 | 提交时间；可在登记表单修改，不得晚于当前时间 | 系统/用户 |
| submitter_stakeholder_id | TEXT | — | 是（确认前） | 空 | 指向 `stakeholders.id`；由 `upsertStakeholder` 按 0006 D1–D3 匹配 | 系统 |
| roles_json.pm | TEXT | — | 是（确认前） | 空 | 产品经理 | 用户选择 |
| roles_json.tech | TEXT | — | 否 | 空 | 技术经理 | 用户选择 |
| roles_json.test | TEXT | — | 否 | 空 | 测试工程师 | 用户选择 |
| roles_json.implement | TEXT | — | 否 | 空 | 实施工程师 | 用户选择 |

- 与干系人的同步：`submit_enterprise / submit_department / submitter_name / submitter_position` 为**需求上的快照**；干系人记录是唯一事实源（以 `submitter_stakeholder_id` 关联），快照用于历史留痕（提交人调岗后旧需求仍显示当时的岗位）。
- 同一人在不同需求中出现 → 复用同一 `stakeholders.id`（0006 D1–D3），`company/position` 以干系人主档为准；需求快照不覆盖主档。

### 2.6 需求分析结构化字段（新增列 `analysis_fields_json`）

用途：把「技能产出的分析内容」按可查询的结构存一份，供列表、详情、迭代分析使用；**权威来源仍是 `04-analysis.json`**，此处为镜像。

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| business_scenario | TEXT | — | 是（分析生成时） | 空 | 业务场景描述（谁在什么场景下要做什么） | `generate_analysis` 提案 |
| process_description | TEXT | — | 是（分析生成时） | 空 | 业务流程说明（步骤序列，文本） | 同上 |
| process_steps | ARRAY\<object\> | — | 否 | `[]` | `{seq,actor,action,input,output,exception}`，与技能 `requirements[].steps[]` 对齐 | 同上 |
| application_changes | ARRAY\<object\> | — | 是（≥1） | `[]` | `{appId,appName,moduleIds[],changeType,description}`；`changeType` ∈ `new` / `modify` / `extend` / `retire` | 同上 |
| functions | ARRAY\<object\> | — | 是（≥1） | `[]` | `{id:'FUN-<3位>',name,appId,moduleId,description,ui,acceptance}`；`id` 项目内唯一、不复用 | 同上 |
| non_functional | ARRAY\<TEXT\> | — | 否 | `[]` | 非功能要求 | 同上 |
| assumptions / risks / open_questions | ARRAY\<TEXT\> | — | 否 | `[]` | 与技能字段一致 | 同上 |
| analysis_version | INTEGER | — | 否 | 空 | 镜像对应 `requirement_versions.version` | 系统 |
| synced_at | TEXT | — | 否 | 空 | 镜像写入时间 | 系统 |

校验：`functions[].name` 不得等于需求标题、不得短于 2 字；`functions[].id` 在项目内唯一；`application_changes[].appId` 必须存在于项目画像 `systems`（`layer=application`）。

### 2.7 需求 ↔ 功能 ↔ 文档关联

| 关系 | 存储 | 说明 |
|---|---|---|
| 需求 ↔ 功能点 | `analysis_fields_json.functions[]` | 一需求多功能；功能是需求的子条目，不单独成需求 |
| 功能 ↔ 流程图 | `function_docs(function_id, doc_kind='flowchart', doc_id)` | `doc_id` 指向 `flowcharts.id`；引用前校验同需求 |
| 功能 ↔ 原型页 | `function_docs(function_id, doc_kind='prototype', doc_id)` | `doc_id` 格式 `<prototypeId>#<pageIndex>` |
| 功能 ↔ 说明书 | `function_docs(function_id, doc_kind='spec', doc_id)` | `doc_id` 指向 `specs.id`（章节锚点存 `anchor`） |
| 需求 ↔ 上述文档 | 由功能聚合 | 详情页按功能分组展示，不重复存需求级链接 |

关联失效处理（与 SPEC-0011 4.3 一致）：

| 场景 | 处理 |
|---|---|
| 引用的流程图/原型被删除或回退 | 关联行保留，`missing_at` 置位；功能卡片显示「引用已失效」，提供「解除关联」 |
| 说明书新版本 | 关联自动跟随到最新已发布版本；旧版本关联保留为历史（`stale=1`） |
| 功能被删除 | 关联行随之删除（级联），写事件 `function-removed` |
| 功能改编号 | 编号不复用；旧编号标 `retired`，关联保留 |

### 2.8 需求状态字典与环节映射

状态允许用户自定义，但每个状态必须关联到**已固定的环节**。环节固定为 5 个：`clarify`（澄清）、`analysis`（分析）、`design`（流程与原型设计）、`review`（评审）、`delivery`（开发交付）。

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| status_definitions.id | TEXT | — | 是 | `ST-<3位>` | 字典内唯一 | 系统 |
| status_definitions.project_id | TEXT | — | 否 | 空 | 空=全局内置；非空=项目自定义 | 系统 |
| status_definitions.name | TEXT | — | 是 | 无 | 状态名，项目内唯一 | 用户输入 |
| status_definitions.stage | TEXT | `clarify` / `analysis` / `design` / `review` / `delivery` | 是 | 无 | 所属环节；决定可用动作与门禁 | 用户选择 |
| status_definitions.order | INTEGER | — | 是 | 0 | 环节内顺序，用于回退/前进口径 | 用户输入 |
| status_definitions.terminal | BOOLEAN | — | 是 | false | `已关闭`/`已丢弃` 为 true | 系统 |
| status_definitions.rollback_to | ARRAY\<TEXT\> | — | 否 | `[]` | 允许回退到的状态 id 列表 | 用户配置 |
| status_definitions.enabled | BOOLEAN | — | 是 | true | 停用后不可选，历史需求保留原状态名 | 用户操作 |

内置状态（与现有 14 阶段一一映射，`order` 取原阶段序号）：

| 内置状态 | stage | 说明 |
|---|---|---|
| 需求调研中 | clarify | 原 0 阶段 |
| 待需求分析 | analysis | 原 1 |
| 需求分析中 | analysis | 原 2 |
| 待需求评审 | review | 新增：分析完成待排评审（可映射原 2→3 之间） |
| 需求评审中 | review | 原 3 |
| 待开发 | delivery | 原 4 |
| 开发中 | delivery | 原 5 |
| 待提测 | delivery | 新增：开发完成待提交测试 |
| 测试中 | delivery | 原 6/7 合并口径，见 Q10 |
| 待UAT | delivery | 原 8 |
| UAT中 | delivery | 原 9 |
| 待试点 | delivery | 原 10 |
| 试点中 | delivery | 原 11 |
| 已上线 | delivery | 原 12/13 合并口径，见 Q10 |
| 已关闭 / 已丢弃 / 挂起 | （非环节） | 终态/挂起，`terminal` 或 `suspended` |

校验规则：

1. 自定义状态必须绑定 `stage`；`stage` 只能是上述 5 个固定值（不可新增环节）。
2. 迁移只能在「同环节内前后移动」或「按 `stage` 顺序前进」；跨环节跳级仍走既有门禁（原型未确认/说明书未发布/建议未闭环等）。
3. 状态名存储为文本，字典变更不重写历史事件；事件里同时记录 `stage` 快照。
4. 需求表增加 `status_id`（指向字典）与 `status`（冗余名称，保持现有查询兼容）；两者必须同步。

### 2.9 史诗需求与迭代

| 规则 | 说明 |
|---|---|
| E1 | epic 可且**只能**进入一个迭代（`requirements.iteration_id`）；其下 story 默认随 epic 同迭代，可单独调整（Q11）。 |
| E2 | epic 进入迭代校验：迭代 `status=planning`；epic 未关闭/未丢弃；epic 的 `decomposition_status` 不为 `proposed`（拆分提案需先处理完或明确「暂不拆」）；迭代容量按 epic 的 `summary_json.storyCount` × 平均估算人天占位（Q12）。 |
| E3 | epic 在迭代内的价值判定：若该迭代只包含 epic 的部分 story，页面提示「史诗需整体交付，本迭代仅覆盖 N/M 个拆分项」。 |
| E4 | 迭代发布时，若 epic 的拆分项未全部完成，允许发布但记事件 `epic-partial-release` 并在迭代详情标记。 |
| E5 | 史诗的「整体业务流程 / 架构图 / 需求关系」存于 `epic_json`（见 2.3），并由 `prd-visuals` 产出图表文件（目录规则见 SPEC-0011）。 |

`epic_json` 增补字段：

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| business_flow | TEXT | — | 否 | 空 | 整体业务流程说明 | 用户/会话 |
| architecture_notes | TEXT | — | 否 | 空 | 架构说明（分层、系统边界） | 用户/会话 |
| diagram_ids | ARRAY\<TEXT\> | — | 否 | `[]` | 引用的 `flowcharts.id`（架构图/集成图） | 技能产出 |
| relations | ARRAY\<object\> | — | 否 | `[]` | `{from,to,kind}`；`kind` ∈ `depends` / `contains` / `conflicts`；`from/to` 为拆分项 id 或 story id | 用户/会话 |
| delivery_note | TEXT | — | 否 | 空 | 为什么必须整体交付 | 用户 |

### 2.10 字段联动与校验（补充）

| 规则 | 说明 |
|---|---|
| L1 | `level=epic` ⇒ `parent_requirement_id` 为空；`level=story` 可空（允许独立普通需求）。 |
| L2 | `parent_requirement_id` 必须同项目且 `level=epic`；已关闭/已丢弃 epic 不可再加子需求。 |
| L3 | epic 的可用动作：`update_clarification`（只写 vision/boundaries 等 epic 字段）、`decompose_epic`、`close_requirement`、`discard`、`suspend`；`generate_analysis`/`generate_prototype`/`generate_spec`/`start_review` 对 epic 返回 400 `EPIC_ACTION_UNSUPPORTED`。 |
| L4 | epic 不分配 `REQ-` 编号，改用 `EPI-<项目号>-<4位>`（确认时分配，同流水计数器但独立前缀）。 |
| L5 | 子需求创建时默认沿用 epic 的 `involved_apps`、`requester`、项目迭代为空；其余字段独立。 |
| L6 | 状态联动（单向、不做自动推进）：epic 状态仅由用户显式操作改变；epic 详情的「进度」由子需求状态实时计算（`storyCount/byStatus`），不写回 `status`。 |
| L7 | epic 关闭前置：其下无 `需求调研中`/`需求分析中`/`需求评审中` 的子需求（可挂起或已关闭）；否则 409 `EPIC_HAS_OPEN_STORIES`。 |
| L8 | 子需求关闭/丢弃不影响 epic；epic 丢弃时子需求保留，仅解除 `parent_requirement_id`（置空）并写事件。 |

## 3. 数据模型与存储位置

- `requirements` 新增列：`level TEXT DEFAULT 'story'`、`parent_requirement_id TEXT`、`epic_json TEXT`、`decomposed_at TEXT`、`summary_json TEXT`、`submit_enterprise TEXT`、`submit_department TEXT`、`submitter_name TEXT`、`submitter_position TEXT`、`submitted_at TEXT`、`submitter_stakeholder_id TEXT`、`roles_json TEXT`、`analysis_fields_json TEXT`、`status_id TEXT`。
- 新表 `status_definitions`（2.8）与 `function_docs`：

```sql
CREATE TABLE IF NOT EXISTS status_definitions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT,
  name          TEXT NOT NULL,
  stage         TEXT NOT NULL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  terminal      INTEGER NOT NULL DEFAULT 0,
  rollback_json TEXT NOT NULL DEFAULT '[]',
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS status_definitions_name ON status_definitions (IFNULL(project_id,''), name);

CREATE TABLE IF NOT EXISTS function_docs (
  id          TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  function_id TEXT NOT NULL,
  doc_kind    TEXT NOT NULL,      -- flowchart | prototype | spec
  doc_id      TEXT NOT NULL,
  anchor      TEXT,
  stale       INTEGER NOT NULL DEFAULT 0,
  missing_at  TEXT,
  created_at  TEXT NOT NULL
);
```
- 索引：`CREATE INDEX IF NOT EXISTS requirements_parent ON requirements (parent_requirement_id)`。
- 编号：epic 用计数器 scope `epic:<projectId>`，story 保持 `req:<projectId>`；两者互不影响。
- 文件系统（项目工作区内，详见 SPEC-0011）：

```text
<workspace>/需求/<需求目录名>/            # story
├── project.json
├── 00-profile/ 01-discovery/ 04-analysis/ 05-visuals/ 06-prototypes/ 07-deliverables/ 08-quality/
<workspace>/需求/<史诗目录名>/            # epic
├── project.json
└── 拆分/<EPI-001>-<标题>.md              # 拆分提案（只读导出）
```

## 4. 接口与交互流程

| 方法 | 路径 | 请求要点 | 返回 |
|---|---|---|---|
| POST | `/pmdesk/api/projects/:id/requirements` | `{title, level, parentRequirementId?, sourceText?, description?}` | 201 `{requirement}` |
| GET | `/pmdesk/api/projects/:id/requirements?level=epic` | — | epic 列表（带 `storyCount/byStatus`） |
| GET | `/pmdesk/api/requirements/:id` | — | 详情；epic 额外返回 `epic`、`stories[]`、`summary` |
| POST | `/pmdesk/api/requirements/:id/actions` | `{action:'decompose_epic', payload:{modules?, stories?}}` | 提案；模型提案走会话，人工编辑走页面 |
| POST | `/pmdesk/api/requirements/:id/actions` | `{action:'create_story', payload:{decompositionId,title}}` | 提案 applied 后返回新需求 id |

流程：

1. 登记时选择层级；epic 与 story 都先进「需求调研中」。
2. epic 澄清只需 vision/target_users/boundaries/模块清单（4 问以内）。
3. epic 执行「拆解」→ 会话产出 `decomposition[]` 提案 → 用户在右栏逐条确认 → 每条「创建为普通需求」生成 story（继承 L5 默认值）。
4. 全部拆分项处理完 → `decomposition_status=confirmed`，写事件 `epic-decomposed`。

## 5. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 会话（0008） | epic 与 story 各自绑定一个会话；epic 会话只做拆分与汇总，工具集受限（见 L3） |
| 输出物（0011） | story 产物完整；epic 只产「拆分清单」与「汇总视图」 |
| 迭代（0010） | 迭代只收 story；epic 不参与排期 |
| 技能（`prd-discovery`/`prd-analysis`） | story 完全沿用技能字段；epic 的 `epic_json` 是插件新增，必须标注为扩展，不写进 `04-analysis.json` |

## 6. 验收标准

- A1 登记 epic 时前端默认不要求澄清五要素；提交后 `level=epic`。
- A2 epic 执行 `generate_analysis` → 400 `EPIC_ACTION_UNSUPPORTED`，无提案产生。
- A3 epic 拆解产出 3 条 `decomposition`，逐条创建为 story 后 `story_id` 回填、`status=created`。
- A4 重复创建同一 `decompositionId` → 409 `DECOMPOSITION_ALREADY_CREATED`。
- A5 story 的 `parent_requirement_id` 指向不存在/非本项目的 epic → 400 `PARENT_REQUIREMENT_INVALID`。
- A6 epic 下存在「需求分析中」子需求时关闭 epic → 409 `EPIC_HAS_OPEN_STORIES`。
- A7 epic 丢弃后子需求 `parent_requirement_id` 置空，事件 `epic-discarded` 可查。
- A8 epic 详情汇总数字与子需求实时一致（新增/关闭子需求后立即变化）。
- A9 epic 编号形如 `EPI-<项目号>-0001` 且与 story 流水互不影响。

## 7. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | epic 是否也要 `REQ-` 编号（便于统一引用）？ | A 独立 `EPI-` 前缀（本规范建议）／B 共用 `REQ-` 前缀、用 level 区分 |
| Q2 | epic 是否允许进入迭代（作为一个大条目占位）？ | A 禁止（建议）／B 允许但不生成说明书 |
| Q3 | epic 是否需要自己的分析/原型/说明书产物？ | A 不需要，只有拆分清单与汇总（建议）／B 需要一份「史诗级概要」 |
| Q4 | 拆分提案由谁确认？ | A 产品经理（建议）／B 产品经理 + 产品负责人 |
| Q5 | 子需求是否必须归属 epic（禁止独立 story）？ | A 允许独立（建议，兼容现状）／B 必须归属 |
| Q6 | `modules` 清单是否要与项目画像 `systems(layer=module)` 强一致？ | A 强一致（建议）／B epic 内自由命名 |
| Q7 | epic 是否需要 `owner_id`/`leads` 三负责人？ | A 只保留 owner（建议）／B 同样三个 |
| Q8 | 拆分项数量上限？ | A 30（建议）／B 不限制／C 由你给出 |
| Q9 | 内置状态是否允许停用/删除？ | A 允许停用、不可删除（建议）／B 允许删除／C 全部只读 |
| Q10 | 用户给出的状态清单与现有 14 阶段的合并口径：`待提测/测试中` 是否合并原「待测试验证/测试验证中」；`已上线` 是否合并「待上线发版/全国推广中」？ | A 合并（建议，阶段数仍为 14 的别名映射）／B 保留原 14 阶段并新增 3 个状态（阶段数变 17） |
| Q11 | story 是否必须与 epic 同迭代（可单独排期）？ | A 可单独排期，默认跟随（建议）／B 强制同迭代 |
| Q12 | epic 进入迭代时容量如何占位？ | A 按拆分项平均估算人天×未完成数（建议）／B 手工填 epic 人天 |
| Q13 | 同一功能点是否可被多个需求复用（共享 `FUN-` id）？ | A 不可，功能点归属唯一需求（建议）／B 可共享 |
| Q14 | 产品经理/技术经理/测试工程师/实施工程师是否必须是项目成员？ | A 必须从项目成员选（建议）／B 允许自由填写姓名 |
| Q15 | 提交方信息必填时点：登记时还是确认入池时？ | A 登记时必填（建议）／B 确认入池前补齐 |
| Q16 | 功能 ↔ 说明书关联到「整份」还是「章节锚点」？ | A 章节锚点（建议）／B 整份 |
