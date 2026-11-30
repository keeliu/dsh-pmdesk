# SPEC-0008 需求与会话绑定

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0006（项目工作区）、SPEC-0007（需求分层）、SPEC-0011（输出物）
- 技能依据：`prd-pipeline`（一需求一工作单元）、`prd-discovery`/`prd-analysis`（会话内引导与弹框确认协议）

## 1. 目标与范围

### 1.1 目标

1. 一个需求**必须且只能**绑定一个 DSH 会话（1:1），可绑定已有会话或新建会话。
2. 绑定时可选择该会话的 DSH 预设模式（agent preset）与模型。
3. 绑定后，会话可按需求规范自动更新字段与输出物；明确触发方式、更新范围与冲突处理。

### 1.2 不做

- 不做一会话多需求（一个会话只服务一个需求，避免上下文串用）。
- 不做会话内多人协作/权限提升（权限仍由内核 RBAC 按当前操作人校验）。
- 不做模型价格的自动估算（沿用现有 tokens 统计；计价仍待确认）。
- 不改变提案闸门：会话不能直接写业务事实，只能产提案 + 由确认动作落库。

## 2. 字段清单

### 2.1 绑定表 `requirement_sessions`（新增字段以 ★ 标注）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| requirement_id | TEXT | — | 是 | 无 | 主键；一个需求一行 | 系统 |
| session_id | TEXT | — | 是 | `pmdesk-<requirementId>` | 唯一（UNIQUE）；绑定后不可更换（换绑见 Q1） | 系统/用户选择 |
| created_at | TEXT | — | 是 | 当前时间 | 首次绑定时间 | 系统 |
| created_by | TEXT | — | 是 | 当前用户 | 绑定的操作人 | 系统 |
| ★ bind_mode | TEXT | `created` / `existing` | 是 | `created` | `created`＝插件新建；`existing`＝绑定已有会话 | 用户选择 |
| ★ preset_id | TEXT | — | 否 | 空 | DSH agent preset id；空表示宿主默认合成 | 用户选择 |
| ★ provider | TEXT | — | 否 | 空 | 模型提供方（如 `deepseek-account`） | 用户选择 |
| ★ model | TEXT | — | 否 | 空 | 模型 id（如 `deepseek-flash`） | 用户选择 |
| ★ reasoning_effort | TEXT | `low` / `medium` / `high` | 否 | 空 | 推理强度；空表示模型默认 | 用户选择 |
| ★ bound_at | TEXT | — | 是 | 当前时间 | 最近一次绑定/改配置时间 | 系统 |
| ★ bound_by | TEXT | — | 是 | 当前用户 | 最近一次操作人 | 系统 |
| ★ last_say_at | TEXT | — | 否 | 空 | 最近一次从右栏发消息的时间 | 系统 |
| ★ stage_hint | TEXT | `clarify` / `analysis` / `design` / `review` | 否 | `clarify` | 当前环节，仅用于消息前缀与提示段选择，不写需求状态 | 系统 |

### 2.2 绑定请求字段（接口入参，不落库）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| requirementId | TEXT | — | 是 | 无 | 必须存在且未关闭 | 前端 |
| mode | TEXT | `created` / `existing` | 是 | `created` | 已有绑定时忽略并返回现有会话 | 用户选择 |
| existingSessionId | TEXT | — | mode=existing 时必填 | 空 | 必须存在于宿主 `ctx.sessions.list()`；不能已被其他需求绑定 | 用户选择 |
| presetId | TEXT | — | 否 | 空 | 必须在 `agentPresets.list()` 中；仅新建时生效 | 用户选择 |
| provider / model / reasoningEffort | TEXT | 同 2.1 | 否 | 空（回退 `agentDefaultModel.currentSelection()`） | 仅新建时生效 | 用户选择 |

### 2.3 会话内可用动作清单（更新范围）

| 动作 | 触发方式 | 影响范围 | 是否需确认 |
|---|---|---|---|
| `update_clarification` | 用户在会话里描述需求信息；模型调 `pmdesk_propose_action` | `clarification_json`、`requester_json`、`involved_apps_json` | 是（提案 → 用户回复确认 → `pmdesk_confirm_action`） |
| `confirm_requirement` | 用户说「确认入池」 | 状态 0→1、分配编号、冻结快照 | 是（且要求无 pending 澄清） |
| `generate_analysis` / `update_analysis` | 用户说「做分析」 | `requirement_versions` 新版本、状态 1→2 | 是 |
| `generate_prototype` / `revise_prototype` / `confirm_prototype` | 用户说「出原型/改原型/确认原型」 | `prototypes` 新版本 | 是 |
| `generate_spec` / `publish_spec` | 用户说「出说明书」 | `specs` 新版本 | 是 |
| `start_review` / `add_annotation` / `close_suggestion` | 评审阶段 | `reviews`/`annotations`/`suggestions` | 是 |
| 输出物改写（`outputs/**.md`） | 模型直接写文件（不产提案） | 仅工作区内文件；写 `output_files.updated_at` | 否，但与人工编辑冲突时见 4.3 |
| 查询类（`pmdesk_query`） | 任意 | 只读 | 否 |

### 2.4 冲突处理字段

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| output_files.edited_at | TEXT | — | 否 | 空 | 人工在右栏保存过的时间；非空即「已手动编辑」 | 系统 |
| output_files.edited_by | TEXT | — | 否 | 空 | 人工编辑人 | 系统 |
| conflict_state | TEXT（计算字段，不落库） | `none` / `stale` / `manual` | 是 | `none` | `stale`＝会话已生成新版本但未覆盖；`manual`＝人工改过且会话又生成 | 系统计算 |

## 3. 数据模型与存储位置

- `requirement_sessions` 增加列（ALTER）：`bind_mode`、`preset_id`、`provider`、`model`、`reasoning_effort`、`bound_at`、`bound_by`、`last_say_at`、`stage_hint`。
- 唯一约束：`session_id` UNIQUE（一个会话只能服务一个需求）。
- 会话本身由宿主持久化（`~/.dsh/sessions/...`），插件不复制消息；消息读取走 `ctx.sessions.get(id).deriveMessages()`。
- 会话 cwd = 需求所属项目的 `workspace_path`（SPEC-0006）。

## 4. 接口与交互流程

| 方法 | 路径 | 请求要点 | 返回 |
|---|---|---|---|
| POST | `/pmdesk/api/session/open` | 2.2 字段 | `{sessionId, reused, requirementId, binding:{mode,presetId,provider,model,reasoningEffort,cwd}}` |
| GET | `/pmdesk/api/sessions` | 可选 `?projectId=` | 绑定列表（含需求编号/标题/状态/会话 id/模型） |
| GET | `/pmdesk/api/session/candidates` | 可选 `?projectId=` | 宿主可绑定会话列表 `{id,title,createdAt,agentPreset,model}` |
| POST | `/pmdesk/api/session/say` | `{requirementId, text, stage}` | `{sessionId, accepted, status}` |
| GET | `/pmdesk/api/session/messages` | `?sessionId=` | `{messages[], usage, exists}` |
| GET | `/pmdesk/api/session/cost` | `?requirementId=` | `{tokens, cost, priced, sessions[]}` |
| POST | `/pmdesk/api/session/rebind` | `{requirementId, sessionId}`（Q1 决定是否开放） | `{binding}` |

### 4.1 绑定流程

1. 打开需求管理页 → 若无绑定，右栏会话区显示两个入口：「新建会话」与「绑定已有会话」。
2. 新建：弹出配置（预设模式下拉、模型下拉、推理强度），确认 → `POST /session/open {mode:'created'}` → 返回 `sessionId=pmdesk-<reqId>`。
3. 绑定已有：列出宿主会话（标题/时间/模型），选中 → `POST /session/open {mode:'existing', existingSessionId}`；若该会话已被别的需求绑定 → 409 `SESSION_ALREADY_BOUND`。
4. 成功后右栏顶部显示「已绑定 · <模型> · <preset>」；后续消息都带 `【环节：X】` 前缀。

### 4.2 自动更新机制（触发方式）

| 触发 | 机制 |
|---|---|
| 用户说话 | 右栏 → `POST /session/say` → `agent.followup(UserMessage)`；模型按提示段（第 16/17 条 payload 规范 + 环节技能映射）选择动作 |
| 字段更新 | 模型只能调 `pmdesk_propose_action` 生成提案；前端轮询 `/requirements/:id` 拿 `pendingClarify` 预填右栏；用户回复「确认」→ 模型调 `pmdesk_confirm_action` → 内核 `applyProposal` 写库 |
| 产物更新 | 模型用文件工具直接写 `<workspace>/需求/<需求>/07-deliverables/**`；内核在提案 applied 时调用 `syncRequirementOutputs` 兜底重新生成 |
| 右栏刷新 | 需求管理页每 8s 轮询详情（拖动分隔条时暂停）；确认后立即刷新一次 |

### 4.3 冲突处理

| 场景 | 处理 |
|---|---|
| 会话生成新版本 HTML 产物 | 直接覆盖（HTML 不可人工编辑），`edited_at` 不变 |
| 会话生成新版本 MD 产物，且 `edited_at` 为空 | 直接覆盖 |
| 会话生成新版本 MD，且 `edited_at` 非空 | **不覆盖**；`conflict_state=manual`，右栏 Chip「会话有新版本，未覆盖人工修改」，提供「查看差异/采用会话版本/保留我的版本」三选一 |
| 人工保存时文件已被会话改过 | 保存请求带 `If-Unmodified-Since`（用 `updated_at`）；不匹配返回 409 `OUTPUT_STALE`，提示刷新后重试 |
| 会话试图改业务字段 | 只允许走提案；直接调文件工具改数据库不可能（无 SQL 工具） |

## 5. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 项目（0006） | 会话 cwd = 项目 `workspace_path`；换项目必须换会话 |
| 需求（0007） | 1:1；epic 会话工具集受限（SPEC-0007 L3） |
| 输出物（0011） | 会话写文件 → `output_files` 关联；冲突处理见 4.3 |
| 技能 | 会话按 `stage_hint` 加载对应 `prd-*` 技能（技能已物化到 `<dataDir>/projects/<id>/.dsh/skills`） |

## 6. 验收标准

- A1 未绑定需求打开管理页 → 显示「新建会话 / 绑定已有会话」，不能直接发消息。
- A2 新建会话后 `requirement_sessions` 一行，`session_id=pmdesk-<reqId>`，`bind_mode=created`。
- A3 绑定已被占用的会话 → 409 `SESSION_ALREADY_BOUND`，无新行。
- A4 绑定不存在的会话 id → 404 `SESSION_NOT_FOUND`。
- A5 指定 preset/模型后，`agent.options` 与所选一致；未指定时回退 `agentDefaultModel.currentSelection()`。
- A6 会话里描述澄清信息 → 右栏出现待确认值；回复「确认」→ 字段写入且 `clarification.history` 追加一条 `source='ai'`。
- A7 未确认澄清就想入池 → 提案 failed，错误提示「会话里还有待确认的澄清内容」。
- A8 人工改过 MD 后会话再生成 → 文件不被覆盖，`conflict_state=manual`。
- A9 右栏保存基于过期版本 → 409 `OUTPUT_STALE`。
- A10 关闭需求后再打开 → 复用原会话，历史消息可见。

## 7. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | 绑定后是否允许换绑（rebind）？ | A 允许，旧会话解绑但保留（建议）／B 禁止 |
| Q2 | 绑定时选择「预设模式」在插件自建 Agent 上是否生效？目前 `agentPresets.select/presetForSession` 属宿主会话，插件 `createAgent` 只验证了 provider/model | A 生效（需 spike 验证）／B 仅记录配置、实际用宿主默认 preset／C 不做预设选择 |
| Q3 | 绑定已有会话时，其 cwd 与项目工作区不同怎么办？ | A 拒绝绑定（建议）／B 允许但提示产物不进项目目录／C 自动切换 cwd（宿主持久化后不可改） |
| Q4 | 会话内「确认」是否需要显式关键词（确认/同意/是）而非任意回复？ | A 需显式关键词（建议）／B 模型自判／C 点按钮 |
| Q5 | 冲突时「查看差异」是否本期实现？ | A 本期只做三选一与提示（建议）／B 实现行级 diff |
| Q6 | 模型选择是否按环节不同（澄清用强模型、评审用便宜模型）？ | A 单模型（建议）／B 按环节配置 |
| Q7 | 是否允许用户直接在右栏编辑澄清字段并写库（不经会话）？ | A 允许（现有行为，建议保留）／B 只允许会话写 |
