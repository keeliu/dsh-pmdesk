# SPEC-0006 项目与工作区绑定

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0007（需求分层）、SPEC-0008（会话绑定）、SPEC-0011（输出物目录）
- 技能依据：`prd-profile`（画像字段与硬性规则）、`prd-pipeline/references/artifact-contracts.md`（目录与命名）、`prd-context`（产品基线继承）

## 1. 目标与范围

### 1.1 目标

1. 创建项目时**必须**绑定一个工作区目录；项目下的需求、会话、输出物都落在该目录里。
2. 项目画像按 `prd-profile` 的画像契约补齐字段（组织、干系人、系统、范围、确认状态、版本历史），不再只有说明/背景/目标三项。
3. 项目支持两级：主项目（`master_platform`）与子项目（`subproject_container`），层级与归属与技能包定义一致。

### 1.2 不做（明确排除）

- 不做第三级及更深层级（技能包允许无限嵌套，本期只做两级，深层嵌套列入待确认）。
- 不做跨工作区的项目迁移工具（提供只读提示，不自动搬文件）。
- 不做工作区权限体系（沿用 DSH 本机文件权限与插件 RBAC）。
- 不做多租户：工作区是单机路径，不做租户隔离。
- 不改变 14 阶段状态机与编号规则。

## 2. 字段清单

### 2.1 项目主表 `projects`（新增字段以 ★ 标注）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `P-<12hex>` | 创建时生成，不可变 | 系统生成 |
| code | TEXT | — | 是 | 无 | 项目号，大写字母数字，全局唯一（UNIQUE） | 用户输入 |
| name | TEXT | — | 是 | 无 | 项目名称，去首尾空格，≤64 字 | 用户输入 |
| ★ kind | TEXT | `master_platform` / `subproject_container` | 是 | `master_platform` | 决定画像落盘位置与合并顺序；子项目必须有 `parent_project_id` | 用户选择 |
| ★ parent_project_id | TEXT | — | 子项目必填 | 空 | 必须是 `kind=master_platform` 的项目；禁止自指与二级以下嵌套 | 用户选择 |
| ★ project_type | TEXT | `greenfield` / `subproject_new_frontend` / `subproject_iteration` / `master_platform` | 是 | 主项目 `master_platform`；子项目 `subproject_iteration` | 与 kind 联动校验：主项目只能 `master_platform`；子项目不能 `master_platform` | 用户选择 |
| ★ workspace_path | TEXT | — | 是 | 无 | 绝对路径、去尾部分隔符；创建项目时若目录不存在则创建；同机内不得与其他项目工作区相同或互为父子 | 用户选择（目录选择器） |
| description | TEXT | — | 否 | 空 | 项目一句话说明 | 用户输入 |
| background | TEXT | — | 否 | 空 | 项目背景 | 用户输入 |
| goals_json | TEXT(JSON) | — | 否 | `[]` | 字符串数组，每项一条目标 | 用户输入 |
| owner_org | TEXT | — | 否 | 空 | 编制/归属单位 | 用户输入 |
| owner_id | TEXT | — | 否 | 当前用户 | 项目负责人 | 系统默认当前用户 |
| system_scope_json | TEXT(JSON) | — | 否 | `{}` | 见 2.2 `scope.system_scope` | 画像 |
| enterprise_scope_json | TEXT(JSON) | — | 否 | `{}` | 见 2.2 `scope.enterprise_scope` | 画像 |
| conventions_json | TEXT(JSON) | — | 否 | `{}` | 命名/时间/语言等约定，键 `naming,timezone,locale`，值均为字符串 | 画像 |
| status | TEXT | `active` / `archived` | 是 | `active` | 归档项目在项目切换器中折叠 | 系统 |
| created_at / updated_at | TEXT | — | 是 | 当前时间 | ISO 8601 带时区 | 系统 |

### 2.2 项目画像 `project_profile`（随项目存储，字段与 `prd-profile` 的 `project-profile.json` 一一对应）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| schema_version | TEXT | — | 是 | `1.0` | 固定 | 系统 |
| revision | INTEGER | — | 是 | 1 | 每次 `PUT profile` 且内容变化时 +1 | 系统 |
| project_id | TEXT | — | 是 | 项目 id | 与 projects.id 一致 | 系统 |
| kind | TEXT | `master_platform` / `subproject_container` | 是 | 同 projects.kind | 必须相等 | 系统 |
| updated_at | TEXT | — | 是 | 当前时间 | 更新时间 | 系统 |
| basic.name | TEXT | — | 是 | 同 projects.name | 改名时双向同步 | 用户输入 |
| basic.code | TEXT | — | 否 | 同 projects.code | 只读同步 | 系统 |
| basic.description | TEXT | — | 否 | 空 | 同 projects.description | 用户输入 |
| basic.owner | TEXT | — | 否 | 空 | 同 projects.owner_org | 用户输入 |
| basic.project_type | TEXT | 同 2.1 project_type | 是 | 同 projects.project_type | 必须相等 | 系统 |
| basic.project_type_label | TEXT | `主项目 / 平台` / `子项目 / 新增端` / `子项目 / 迭代` / `从 0 到 1` | 是 | 按 project_type 映射 | 只读派生 | 系统 |
| basic.background | TEXT | — | 否 | 空 | 同 projects.background | 用户输入 |
| basic.goals | ARRAY\<TEXT\> | — | 否 | `[]` | 同 projects.goals_json | 用户输入 |
| organizations | ARRAY\<object\> | — | 是（≥1） | `[]` | 每项见下表；主项目必填，子项目写增量 | 用户输入 |
| organizations[].id | TEXT | — | 是 | `ORG-<3位>` | 项目内唯一、递增、不复用 | 系统 |
| organizations[].name | TEXT | — | 是 | 无 | 单位/部门正式名称，同一单位只用一种写法 | 用户输入 |
| organizations[].type | TEXT | `business` / `it` / `vendor` / `partner` | 是 | `business` | — | 用户选择 |
| organizations[].role | TEXT | — | 否 | 空 | 在项目中的角色描述 | 用户输入 |
| organizations[].contact | TEXT | — | 否 | 空 | 联系方式 | 用户输入 |
| organizations[].notes | TEXT | — | 否 | 空 | 备注 | 用户输入 |
| stakeholders | ARRAY\<object\> | — | 是（≥1） | `[]` | 每项见 2.2.1；一个项目可有多名干系人，随需求提交与澄清过程自动累积 | 用户输入 + 自动登记 |
| stakeholders[].id | TEXT | — | 是 | `STK-<3位>` | 项目内唯一、递增、不复用 | 系统 |
| stakeholders[].name | TEXT | — | 是 | 无 | 干系人姓名；**匹配键**，见 2.2.2 | 用户输入/自动登记 |
| stakeholders[].position | TEXT | — | 否 | 空 | 岗位/角色，如「门店店长」「IT 经理」「实施顾问」 | 用户输入/自动登记 |
| stakeholders[].affiliation | TEXT | `project_staff` / `business` / `vendor` / `partner` | 是 | `business` | 所属方：项目内人员/业务方/供应商/其它合作伙伴 | 用户选择/自动推断 |
| stakeholders[].org_id | TEXT | — | 否 | 空 | 必须是本项目已有 `ORG-`；与 `company` 二选一必填（有 org 时公司名取自 org） | 用户选择 |
| stakeholders[].company | TEXT | — | 否 | 空 | 所属企业名称；与画像 `organizations[].name` 不一致时提示 | 用户输入/自动登记 |
| stakeholders[].contact.email | TEXT | — | 否 | 空 | 邮箱，格式校验 `^[^@\s]+@[^@\s]+\.[^@\s]+$` | 用户输入/自动登记 |
| stakeholders[].contact.phone | TEXT | — | 否 | 空 | 手机号，允许 `+86`、空格、连字符，校验 11 位数字（含 +86 时 13 位） | 用户输入/自动登记 |
| stakeholders[].contact.tel | TEXT | — | 否 | 空 | 固定电话（含区号），校验数字与 `-` | 用户输入/自动登记 |
| stakeholders[].contact.im | ARRAY\<object\> | — | 否 | `[]` | `{type,value}`；`type` ∈ `qq` / `wechat` / `dingtalk` / `feishu` / `other_im` | 用户输入/自动登记 |
| stakeholders[].responsibility | TEXT | — | 否 | 空 | 职责说明 | 用户输入 |
| stakeholders[].source | TEXT | `manual` / `requirement_submitter` / `session` / `import` | 是 | `manual` | 来源；多条来源时保留数组见 `sources[]` | 系统 |
| stakeholders[].sources | ARRAY\<TEXT\> | 同上枚举 | 是 | `[source]` | 去重后的来源列表 | 系统 |
| stakeholders[].aliases | ARRAY\<TEXT\> | — | 否 | `[]` | 同一人的其他写法（如「王雨虹」/「雨虹」），用于匹配 | 系统/用户 |
| stakeholders[].first_seen_at / last_seen_at | TEXT | — | 是 | 当前时间 | 首次/最近一次出现时间 | 系统 |
| stakeholders[].confirmed | BOOLEAN | — | 是 | false | 用户是否已确认该干系人（未确认的不参与画像确认门禁） | 用户操作 |
| systems | ARRAY\<object\> | — | 是（≥1，且必须含 `layer=platform`） | `[]` | 每项见下表 | 用户输入 |
| systems[].id | TEXT | — | 是 | `SYS-<3位>` | 项目内唯一、递增 | 系统 |
| systems[].layer | TEXT | `platform` / `application` / `module` | 是 | 无 | 至多一个 `platform` 根 | 用户选择 |
| systems[].name | TEXT | — | 是 | 无 | 与产品基线、分析中的应用名一致 | 用户输入 |
| systems[].parent | TEXT | — | application/module 必填 | 空 | 必须是本项目已有 `SYS-`，且层级为 platform（application）或 application（module） | 用户选择 |
| systems[].description | TEXT | — | 否 | 空 | 说明 | 用户输入 |
| systems[].status | TEXT | `existing` / `new` / `deprecated` | 是 | `existing` | `new` 表示本期新增；`deprecated` 只读保留 | 用户选择 |
| scope.system_scope.platforms | ARRAY\<TEXT\> | — | 是 | 主项目必填 | 平台名称，须与 systems 名称一致 | 用户输入 |
| scope.system_scope.applications | ARRAY\<TEXT\> | — | 否 | `[]` | 应用名称 | 用户输入 |
| scope.system_scope.modules | ARRAY\<TEXT\> | — | 否 | `[]` | 形如 `应用 / 模块` | 用户输入 |
| scope.system_scope.excluded | ARRAY\<TEXT\> | — | 否 | `[]` | 明确排除项 | 用户输入 |
| scope.system_scope.notes | TEXT | — | 否 | 空 | 范围说明 | 用户输入 |
| scope.enterprise_scope.mode | TEXT | `unified` / `personalized` / `mixed` | 是 | `unified` | 统建/个性化/混合 | 用户选择 |
| scope.enterprise_scope.canonical | BOOLEAN | — | 是 | `true` | 是否为项目全量口径 | 用户选择 |
| scope.enterprise_scope.special_companies | ARRAY\<TEXT\> | — | mode 为 `unified`/`mixed` 时必填 | `[]` | 逐项列出单位名称 | 用户输入 |
| scope.enterprise_scope.province_companies | ARRAY\<TEXT\> | — | 否 | `[]` | 逐项列出 | 用户输入 |
| scope.enterprise_scope.total | INTEGER | — | 是 | 去重后数量 | 必须等于两项去重后的总数 | 系统校验 |
| scope.enterprise_scope.personalized | ARRAY\<object\> | — | 否 | `[]` | 每项 `{company, note}`，`company` 必须出现在企业清单 | 用户输入 |
| scope.enterprise_scope.notes | TEXT | — | 否 | 空 | 说明 | 用户输入 |
| confirmation.status | TEXT | `pending_confirmation` / `confirmed` | 是 | `pending_confirmation` | 只有 `confirmed` 才允许进入需求分析 | 用户点击确认 |
| confirmation.confirmed_by | TEXT | — | confirmed 时必填 | 空 | 用户 id | 系统 |
| confirmation.confirmed_at | TEXT | — | confirmed 时必填 | 空 | 时间 | 系统 |
| confirmation.source | TEXT | `user_input` / `migration` | 是 | `user_input` | 迁移数据标 `migration` | 系统 |
| revision_history | ARRAY\<object\> | — | 是 | `[]` | 每项 `{revision, at, by, changes[], source}`，只追加 | 系统 |

### 2.2.1 干系人列表与自动登记

干系人（`stakeholders`）是**列表**，一个项目可有多名；不再是一条自由文本。字段见 2.2 表 `stakeholders[]`。

自动登记的触发来源（逐项）：

| 触发源 | 触发时机 | 写入内容 | 是否需确认 |
|---|---|---|---|
| 需求登记（提交方） | `POST /requirements` 或 `pmdesk_intake` 成功 | `name`=提交人、`position`=提交岗位、`company`=提出企业、`org_id`=按企业名匹配项目组织、`affiliation`=`business`、`sources=['requirement_submitter']` | 否（标记 `confirmed=false`） |
| 会话澄清 | `update_clarification` 写入 `requester` 时 | 同上，`sources` 追加 `session`；若该需求已有提交方，则以会话值为准更新并留历史 | 否 |
| 需求三负责人 | 需求 `roles_json`（产品经理/技术经理/测试工程师/实施工程师）被填写 | `affiliation='project_staff'`，`position`=角色中文名 | 否 |
| 迭代角色 | 迭代 `roles_json` 被填写 | 同上 | 否 |
| 画像手工编辑 | 用户在设置页新增/编辑 | `sources=['manual']` | 是（`confirmed=true`） |
| 导入 | 迁移脚本 | `sources=['import']` | 否 |

自动登记的约束：

1. 自动登记只**新增或补空**，不覆盖用户手工填写的非空值（例外：`confirmed=false` 的行允许被新来源覆盖，覆盖时写 `stakeholder_history`）。
2. `contact` 任一子字段为空时可被后续来源补齐；补入时写历史记录。
3. 自动登记不阻断主流程：写干系人失败只记事件 `stakeholder-sync-failed`，不使需求登记/提案失败。
4. 干系人数量上限 200（超出后只更新不新增，并提示）。

### 2.2.2 去重、匹配键与冲突处理

| 规则 | 说明 |
|---|---|
| D1 主匹配键 | `name`（去首尾空格、全角转半角、去除「先生/女士/老师」等敬称后缀）在同一项目内唯一。 |
| D2 辅助匹配 | `contact.email` 完全相同 → 视为同一人（即使姓名写法不同），合并时以较早记录为主，另一姓名进 `aliases`。 |
| D3 辅助匹配 | `contact.phone` 数字归一（去 `+86`、空格、连字符）后相同 → 视为同一人。 |
| D4 不同项目 | 同名人默认**不跨项目合并**；跨项目合并见 Q10。 |
| D5 冲突（同一人不同值） | 字段级保留「已确认」值优先；两个都未确认时按来源优先级 `manual > requirement_submitter > session > import` 取值，另一位进历史；`company` 与画像组织不一致时只提示不覆盖。 |
| D6 合并操作 | 支持「合并到…」：被合并行删除、`aliases` 合并、历史保留；合并写事件 `stakeholder-merged`。 |
| D7 名称歧义 | 同名但联系方式完全不同且都已确认 → 不自动合并，标记 `ambiguous=true`，在设置页提示人工处理。 |

需求上的「提交方」与干系人通过 `requirements.submitter_stakeholder_id` 关联（见 SPEC-0007 2.6），保证「同一个名字 = 同一个干系人」。

### 2.3 字段联动与校验

| 规则 | 说明 |
|---|---|
| R1 | `kind=subproject_container` ⇒ `parent_project_id` 必填且父项目 `kind=master_platform`；禁止三级。 |
| R2 | `workspace_path` 必须是绝对路径；父项目与子项目工作区不得互相包含。 |
| R3 | `systems` 必须恰好有一个 `layer=platform`；每个 application 的 `parent` 指向它；module 的 `parent` 指向 application。 |
| R4 | `scope.enterprise_scope.mode` 为 `unified`/`mixed` 时企业清单不得为空，`total` 必须等于去重数量。 |
| R5 | 画像修改：`revision` +1，`revision_history` 追加一条；旧版本不覆盖（保留在 `project_profile_history`）。 |
| R6 | 画像 `confirmation.status=confirmed` 之前，需求分析（`generate_analysis`）拒绝执行，错误码 `PROFILE_UNCONFIRMED`。 |
| R7 | 子项目画像只写增量/覆盖；读取时按「子项目 → 主项目」合并，合并结果参与校验。 |

## 3. 数据模型与存储位置

### 3.1 结构化数据（SQLite）

- `projects` 增加列：`kind`、`parent_project_id`、`project_type`、`workspace_path`（迁移脚本按现有列探测后 ALTER）。
- 新表 `project_profiles`：

```sql
CREATE TABLE IF NOT EXISTS project_profiles (
  project_id   TEXT PRIMARY KEY,
  revision     INTEGER NOT NULL DEFAULT 1,
  profile_json TEXT NOT NULL,          -- 完整画像（2.2）
  confirmed_at TEXT,
  confirmed_by TEXT,
  updated_at   TEXT NOT NULL
);
```

- 新表 `project_profile_history`：`(id, project_id, revision, profile_json, changed_by, changed_at)`，只追加。
- 新表 `stakeholders`（结构化存放干系人，画像里的 `stakeholders[]` 与之双向同步，以本表为准）：

```sql
CREATE TABLE IF NOT EXISTS stakeholders (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL,
  name            TEXT NOT NULL,
  position        TEXT,
  affiliation     TEXT NOT NULL DEFAULT 'business',
  org_id          TEXT,
  company         TEXT,
  email           TEXT,
  phone           TEXT,
  tel             TEXT,
  im_json         TEXT,
  responsibility  TEXT,
  sources_json    TEXT NOT NULL DEFAULT '[]',
  aliases_json    TEXT NOT NULL DEFAULT '[]',
  confirmed       INTEGER NOT NULL DEFAULT 0,
  ambiguous       INTEGER NOT NULL DEFAULT 0,
  first_seen_at   TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS stakeholders_name ON stakeholders (project_id, name);
```

- 新表 `stakeholder_history`：`(id, stakeholder_id, field, before, after, source, changed_by, changed_at)`，只追加。
- 干系人匹配与合并的实现在 `packages/kernel/src/server/services/stakeholders.mjs`：`upsertStakeholder({projectId, name, ...})`、`mergeStakeholders(targetId, sourceId, actor)`、`matchStakeholder(projectId, {name,email,phone})`。

### 3.2 文件系统（工作区）

```text
<workspace_path>/                       # 项目工作区（= 会话 cwd）
├── .pmdesk/project.json                # 项目镜像（kind/name/code/workspace 只读导出）
├── 项目画像/
│   ├── project-profile.json            # 与 project_profiles.profile_json 同步写出
│   └── 00-项目画像.md                   # 由 JSON 渲染，不手改
├── 产品基线/                            # 仅主项目
├── 设计规范/                            # 仅主项目
├── 需求/                                # 需求工作目录（SPEC-0007/0011）
└── 子项目/<子项目名>/                    # 仅主项目，内容同上
```

- 目录在「创建项目」与「保存画像」时幂等创建；创建失败（权限/占用）返回 400 `WORKSPACE_UNWRITABLE`，不落库。

## 4. 接口与交互流程

| 方法 | 路径 | 请求要点 | 返回 |
|---|---|---|---|
| GET | `/pmdesk/api/workspaces/pick` | — | 前端调用宿主目录选择器（`uiWorkspace.pickDirectory`），不经过内核 |
| POST | `/pmdesk/api/projects` | `{code,name,kind,parentProjectId,projectType,workspacePath,description}` | 201 `{project, profile}`；校验失败 400 带 `code` |
| GET | `/pmdesk/api/projects` | — | 含 `kind/parentProjectId/projectType/workspacePath/profileStatus` 的列表 |
| GET | `/pmdesk/api/projects/:id/profile` | — | `{profile, merged, inheritedFrom}` |
| PUT | `/pmdesk/api/projects/:id/profile` | 完整画像（2.2） | `{profile, revision}`；校验失败 400 |
| POST | `/pmdesk/api/projects/:id/profile/confirm` | `{note?}` | `{profile}`；缺口未补齐时 409 `PROFILE_INCOMPLETE` + `details.missing` |
| GET | `/pmdesk/api/projects/:id/subprojects` | — | `{projects}` |
| POST | `/pmdesk/api/projects/:id/subprojects` | `{code,name,projectType,workspacePath}` | 201 `{project}`（父必须是主项目） |

交互流程：

1. 前端「新建项目」弹框：项目号 → 名称 → 类型（主项目/子项目）→ 父项目（子项目时）→ 工作区（按钮调宿主目录选择器）→ 创建。
2. 创建成功后进入「设置 → 项目信息」，按 2.2 填写画像；必填未齐时「确认画像」禁用并列出缺口。
3. 确认画像后项目进入可用状态；未确认时项目下可登记需求，但分析动作被 R6 拦截。
4. 会话 cwd 规则：`/session/open` 使用 `project.workspace_path`（子项目用自己的工作区），不再使用 `dataDir/projects/<id>`。

## 5. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 需求（0007） | 需求继承所属项目画像；需求工作目录位于项目工作区下 |
| 会话（0008） | 需求会话的 cwd = 项目 `workspace_path`；切换项目即切换工作区 |
| 输出物（0011） | 目录规则以项目工作区为根 |
| 技能（`prd-profile`） | 画像字段与硬性规则完全沿用技能；本规范只定义存储与校验位置 |
| 技能物化 | 项目技能仍物化到 `<dataDir>/projects/<projectId>/.dsh/skills`，不属于工作区内容（避免污染用户目录），保持不变 |

## 6. 验收标准

- A1 创建项目时未选择工作区 → 提交按钮禁用；绕过前端提交返回 400 `WORKSPACE_REQUIRED`。
- A2 工作区不存在 → 自动创建，项目创建成功且目录存在。
- A3 工作区不可写 → 400 `WORKSPACE_UNWRITABLE`，`projects` 无新行。
- A4 两个项目工作区相同或互为父子 → 400 `WORKSPACE_CONFLICT`。
- A5 创建子项目未指定父项目 → 400 `PARENT_REQUIRED`；父项目为子项目 → 400 `PARENT_INVALID`。
- A6 画像缺 `systems` 或企业清单 → 确认接口 409 并列出缺口字段路径。
- A7 画像确认后 `revision=1`；修改并保存 → `revision=2`，`project_profile_history` 多一条，旧版本仍可读。
- A8 未确认画像时对需求执行 `generate_analysis` → 提案 `failed`，错误 `PROFILE_UNCONFIRMED`。
- A9 子项目画像只填增量，读取合并后包含父项目组织与系统。
- A10 需求会话 cwd 等于项目 `workspace_path`。

## 7. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | 工作区是否允许选择非空目录（已有文件）？ | A 允许（只写 `.pmdesk/` 等子目录）／B 拒绝非空目录／C 允许但需二次确认 |
| Q2 | 已有项目（数据目录内的旧工作区）如何迁移？ | A 自动把 `dataDir/projects/<id>` 写为 workspace，用户可改／B 强制重新选择／C 迁移向导 |
| Q3 | 是否允许修改已用过的 `workspace_path`？ | A 允许并对新会话生效／B 禁止修改／C 允许但需二次确认并记录审计 |
| Q4 | `systems[].status` 枚举是否就是 `existing/new/deprecated`？技能包只出现 `existing` | A 用这三项／B 仅 `existing/new`／C 由你给出 |
| Q5 | 主项目是否也必须恰好一个 platform，还是允许多个平台？ | A 恰好一个／B 允许多个 |
| Q6 | 子项目是否可以有独立工作区（默认建议独立）？ | A 独立目录 `<父工作区>/子项目/<名>`／B 与父共用 |
| Q7 | 画像确认是否强制要求干系人 ≥1 与组织 ≥1（技能如此要求）？ | A 强制／B 仅主项目强制 |
| Q8 | 是否需要「从 0 到 1」`greenfield` 作为主项目类型？技能里它与 `master_platform` 并列 | A 允许主项目选 greenfield／B 仅子项目可选 |
| Q9 | 干系人是否必须 `confirmed` 才计入画像确认？ | A 至少 1 名业务方确认即可，其余可未确认（建议）／B 全部确认／C 不校验 |
| Q10 | 同名干系人是否跨项目合并？ | A 不合并，仅本校内复用（建议）／B 全局（跨项目）合并 |
| Q11 | 联系方式是否必填？技能只要求姓名与所属方 | A 至少一种联系方式或邮箱（建议）／B 全部可选／C 手机号必填 |
| Q12 | 干系人与画像 `organizations` 是否强制关联？ | A 尽量关联、无匹配时仅存 `company` 文本并提示（建议）／B 必须先建组织 |
| Q13 | 自动登记的干系人是否在设置页高亮为「待确认」？ | A 是，单独一段列出（建议）／B 混在列表中 |
| Q14 | 是否需要「干系人」导出（Excel）？ | A 本期不做（建议）／B 一并做 |
