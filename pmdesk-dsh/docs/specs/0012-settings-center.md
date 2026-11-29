# SPEC-0012 设置中心

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0006（项目/画像/干系人）、SPEC-0007（状态字典、需求人员）、SPEC-0008（会话与模型）、SPEC-0010（迭代角色）、SPEC-0011（输出物策略）
- 技能依据：`prd-profile`（画像与确认）、`prd-pipeline`（技能包注册）、`artifact-contracts.md`（目录与命名不可配置的部分）

## 1. 为什么单列 0012（而不是并入 0011）

1. 0011 的边界是「产物文件与结构化数据的关联」，设置横跨画像、人员、状态字典、技能、模型、审计、输出策略七个域，放进 0011 会让「产物」与「配置」混在一个文档里，评审时无法逐域确认。
2. 设置有自己的**权限模型**（谁能改模型 Key、谁能改状态字典、谁能看审计）与**危险操作**（归档、重置），这些不属于产物契约。
3. 设置页是独立产品界面（六到八个分区），有独立的信息结构与验收标准。
4. 与既有 `settings.section` 槽位（当前注册了「Pmdesk 技能库」）对齐：一个规范对应一个设置分区体系，便于实现时按分区拆包。

## 2. 目标与范围

### 2.1 目标

1. 提供「设置」页：项目信息、干系人、技能、用户与角色、状态字典、模型与花费、输出物策略、审计。
2. 大部分配置落到数据库（按项目隔离），少部分落到插件 `Config`（全局）。

> **权限口径（2026-11-29 实现确认）**：项目级设置由 `pm` 与 `admin` 写入；全局设置仅 `admin` 可写。理由：产品经理是项目级配置（技能、模型、输出策略）的责任人，而全局键影响所有项目。
3. 所有写操作留审计；敏感项（模型 Key）加密存储、只写不读。

### 2.2 不做

- 不做用户管理后台（DSH 单机单用户，用户列表只读）。
- 不做多租户计费、配额。
- 不做技能市场/自动升级（沿用「只读技能包、不执行脚本」）。
- 不做状态机的可视化编排器（只做字典维护与环节映射）。
- 不做审计日志的远程上报。

## 3. 分区与信息结构

| # | 分区 | 内容 | 权限 |
|---|---|---|---|
| S1 | 项目信息 | 名称/编号/类型/父项目/工作区/背景/目标/范围/企业范围/约定（SPEC-0006 2.1、2.2 非干系人部分） | pm/admin 可写 |
| S2 | 干系人 | 干系人列表、待确认列表、合并操作（SPEC-0006 2.2.1、2.2.2） | pm/admin 可写 |
| S3 | 技能 | 技能库（内置 13 个 + 导入包）、项目绑定、环节多选、覆盖自检与补齐 | pm/admin 可写，其他角色只读 |
| S4 | 用户与角色 | `users` 列表（id/姓名/角色/职务）、角色权限矩阵（只读展示 `ROLE_ACTIONS`） | 只读（admin 可改角色） |
| S5 | 状态字典 | 状态列表、所属环节、顺序、回退目标、启用/停用（SPEC-0007 2.8） | pm/admin 可写 |
| S6 | 模型与花费 | 项目模型配置（provider/model/baseUrl/Key）、按环节覆盖、花费统计与预算阈值 | admin 可写；Key 只写不读 |
| S7 | 输出物策略 | 自动同步开关、docx/pdf 生成时机、保留历史版本数、缺失文件巡检 | pm/admin 可写 |
| S8 | 审计 | 审计列表（时间/操作人/动作/对象/前后值）、筛选、导出 CSV | pm 可读本项目；admin 可读全部 |

## 4. 字段清单

### 4.1 设置项 `settings`（现有表，按 key 扩展）

| key | 类型 | 枚举/范围 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| `project.<projectId>.outputs.autoSync` | BOOLEAN | `true` / `false` | 是 | `true` | 提案 applied 后是否自动 `syncRequirementOutputs` | S7 |
| `project.<projectId>.outputs.docxOnDemand` | BOOLEAN | `true` / `false` | 是 | `true` | `true`＝点导出才生成 docx/pdf | S7 |
| `project.<projectId>.outputs.keepVersions` | INTEGER | 1–50 | 是 | 10 | 保留历史产物版本数，超出后仅删文件不删行 | S7 |
| `project.<projectId>.outputs.missingScan` | BOOLEAN | `true` / `false` | 是 | `true` | 页面加载时是否探测文件缺失 | S7 |
| `project.<projectId>.statusDict.version` | INTEGER | ≥1 | 是 | 1 | 字典版本，每次增删改 +1 | S5 |
| `project.<projectId>.session.defaultProvider` | TEXT | — | 否 | 空 | 新建会话默认 provider；空回退 `agentDefaultModel` | S6 |
| `project.<projectId>.session.defaultModel` | TEXT | — | 否 | 空 | 同上 | S6 |
| `project.<projectId>.session.byStage` | JSON | 见 4.2 | 否 | `{}` | 按环节覆盖模型 | S6 |
| `project.<projectId>.budget.usd` | REAL | ≥0 | 否 | 0 | 0＝不限；超阈值在页面与通知中预警（不阻断） | S6 |
| `project.<projectId>.iteration.requireSpecOnRelease` | BOOLEAN | `true` / `false` | 是 | `true` | 对应 SPEC-0010 Q4 裁定；默认强制 | S7 |
| `global.ui.locale` | TEXT | `zh-CN` / `en-US` | 是 | `zh-CN` | 界面语言 | 全局 |
| `global.ui.dateFormat` | TEXT | `YYYY-MM-DD` / `YYYY/MM/DD` | 是 | `YYYY-MM-DD` | 日期显示 | 全局 |
| `global.timezone` | TEXT | IANA 时区名 | 是 | `Asia/Shanghai` | 时间显示与生效时间校验基准 | 全局 |
| `global.audit.retainDays` | INTEGER | 30–3650 | 是 | 365 | 审计保留天数；清理任务只删超期行 | 全局 |

### 4.2 按环节模型覆盖 `session.byStage`

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| clarify / analysis / design / review | object | `{provider, model, reasoningEffort?}` | 否 | 空 | 对应环节的会话新建时生效；空则用项目默认 | S6 |
| reasoningEffort | TEXT | `low` / `medium` / `high` | 否 | 空 | 推理强度 | S6 |

> 说明：插件自建 Agent 的 preset 选择仍待确认（SPEC-0008 Q2）；本表只定义「模型」，preset 字段在设置中只读展示，不下发。

### 4.3 用户与角色（只读视图 + 角色可改）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| users[].id | TEXT | — | 是 | `U-LOCAL` | 本机单用户 | 系统 |
| users[].name | TEXT | — | 是 | `本机用户` | 可改显示名 | S4 |
| users[].role | TEXT | `admin` / `pm` / `reviewer` / `developer` / `guest` | 是 | `pm` | 改角色立即生效；`admin` 唯一性不强制（Q3） | S4 |
| users[].title | TEXT | — | 否 | 空 | 职务展示 | S4 |
| roles[] | ARRAY\<object\> | — | 是 | 5 项 | `{id,label,actions[]}`，只读展示 | 系统 |

### 4.4 状态字典维护入参（写接口字段）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| name | TEXT | — | 是 | 无 | 项目内唯一；不可与内置同名（除非改内置） | S5 |
| stage | TEXT | `clarify` / `analysis` / `design` / `review` / `delivery` | 是 | 无 | 决定门禁与可用动作 | S5 |
| order | INTEGER | 0–99 | 是 | 末尾 | 环节内顺序 | S5 |
| terminal | BOOLEAN | `true` / `false` | 是 | false | 终态不可再迁移（除重开，Q4） | S5 |
| rollback_to | ARRAY\<TEXT\> | — | 否 | `[]` | 允许回退目标；必须同环节或更早环节 | S5 |
| enabled | BOOLEAN | `true` / `false` | 是 | true | 停用后新需求不可选 | S5 |

### 4.5 技能绑定入参

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| skillId | TEXT | — | 是 | 无 | 必须存在于技能库 | S3 |
| stages | ARRAY\<TEXT\> | `clarify` / `analysis` / `design` / `review` / `document` | 是（≥1） | 技能默认环节 | 多选；`document` 仅对 `prd-assemble` 生效 | S3 |
| enabled | BOOLEAN | `true` / `false` | 是 | true | 停用后不进候选、不参与解析链 | S3 |

## 5. 数据模型与存储位置

- 配置：`settings` 表（key/value），项目级 key 以 `project.<id>.` 前缀；全局 key 以 `global.` 前缀。
- 用户与角色：`users` 表（既有）。
- 状态字典：`status_definitions`（SPEC-0007 2.8）。
- 技能：`skills` + `project_skills`（既有）。
- 模型 Key：加密后存 `projects.model_json`（既有 AES-256-GCM，用 `APP_SECRET` 派生密钥）；**接口永不回显明文**，只返回 `configured: true/false` 与掩码。
- 审计：`audits` 表（既有），S8 只读查询。

## 6. 接口与交互流程

| 方法 | 路径 | 用途 | 权限 |
|---|---|---|---|
| GET | `/pmdesk/api/projects/:id/profile` | S1 读取（含画像） | 成员 |
| PUT | `/pmdesk/api/projects/:id/profile` | S1 保存 | pm/admin |
| GET/POST | `/pmdesk/api/projects/:id/stakeholders` | S2 列表/新增 | 成员读、pm/admin 写 |
| POST | `/pmdesk/api/projects/:id/stakeholders/merge` | S2 合并 | pm/admin |
| GET/POST/PUT | `/pmdesk/api/projects/:id/status-definitions` | S5 | 成员读、pm/admin 写 |
| GET | `/pmdesk/api/users` | S4 | 成员 |
| PUT | `/pmdesk/api/users/:id/role` | S4 改角色 | admin |
| GET/PUT | `/pmdesk/api/projects/:id/settings` | S6/S7 设置读写 | 读成员、写 pm/admin（模型 Key 仅 admin） |
| GET | `/pmdesk/api/projects/:id/audits?limit=&action=` | S8 | pm/admin |
| GET | `/pmdesk/api/projects/:id/skills/coverage` | S3 覆盖自检 | 成员 |

交互：

1. 设置页左侧分区导航（S1–S8），右侧内容区；每个分区独立加载与保存，保存按钮在分区头。
2. 分区切换不丢未保存改动时给「未保存」提示（同一时间只允许一个脏分区）。
3. 危险操作（归档项目、关闭输出自动同步、清空状态字典）需二次确认，并写审计。

## 7. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 0006 | S1/S2 直接维护项目与画像、干系人 |
| 0007 | S5 维护状态字典，决定需求可用状态与环节映射；S3 决定环节可用技能 |
| 0008 | S6 决定新建会话的默认模型；Key 只写不读 |
| 0010 | S7 的 `requireSpecOnRelease` 决定发布门禁 |
| 0011 | S7 的产物策略决定同步/保留/巡检行为 |

## 8. 验收标准

- A1 非 pm/admin 打开设置页只读，写接口返回 403。
- A2 修改模型 Key 后接口返回 `configured:true`，任何接口都不回显明文。
- A3 修改状态字典 `stage` 后，新需求的可用动作与门禁随之变化；历史需求状态名不变。
- A4 停用某状态后，新需求不能再选它，历史需求仍显示。
- A5 审计列表能按动作筛选，导出 CSV 列与表格一致。
- A6 关闭自动同步后，提案 applied 不再自动生成产物文件；手动「同步产物」仍可用。
- A7 预算阈值被超过时，设置页与需求页显示预警，但不阻断操作。
- A8 合并两个干系人后，被合并者从列表消失、别名合并、历史可查。

## 9. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | 设置是否需要「组织级默认值」（影响所有项目）？ | A 全局默认 + 项目覆盖（建议）／B 只做项目级 |
| Q2 | 模型 Key 是全局一份还是每项目一份？ | A 每项目一份（建议，现状）／B 全局一份 + 项目覆盖 |
| Q3 | 是否允许存在多个 admin？ | A 允许（建议）／B 仅一个 |
| Q4 | 终态需求是否允许「重开」？ | A 允许重开并记审计（建议）／B 不允许 |
| Q5 | 状态字典的修改是否要版本化并可回滚？ | A 记录版本号与历史，可回滚（建议）／B 只记审计 |
| Q6 | 审计保留期默认 365 天是否合适？ | A 365（建议）／B 180／C 永久 |
| Q7 | 是否允许导出配置（技能/状态字典）为 JSON 以便复制项目？ | A 本期不做（建议）／B 一并做 |
| Q8 | 设置页是否需要对 `guest` 隐藏整个入口？ | A 隐藏（建议）／B 只读可见 |
