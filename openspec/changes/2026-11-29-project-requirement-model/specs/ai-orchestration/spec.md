## ADDED Requirements

### Requirement: 需求与会话一对一绑定

系统 SHALL 为每条需求维护且仅维护一个 DSH 会话；绑定可显式选择「新建会话」或「复用已有会话」，一个会话不能被两条需求同时占用。

#### Scenario: 新建会话
- **WHEN** 用户在需求页选择新建会话并提交
- **THEN** 系统创建会话 `pmdesk-<requirementId>` 并写入绑定关系（`mode = new`）
- **AND** 已有绑定存在时复用，不重复创建

#### Scenario: 复用已有会话
- **WHEN** 用户选择一条已有会话作为该需求的会话
- **THEN** 系统校验该会话未被其他需求占用
- **AND** 已占用时返回 409 `SESSION_ALREADY_BOUND` 并指出占用需求
- **AND** 未占用时写入绑定（`mode = existing`）并创建对应 Agent

#### Scenario: 绑定不可静默替换
- **WHEN** 需求已绑定会话，用户再次提交不同会话
- **THEN** 系统拒绝并返回 `SESSION_BINDING_LOCKED`
- **AND** 仅在用户显式解绑后才允许替换

### Requirement: 按环节选择模型

系统 SHALL 允许为需求会话指定模型（`provider`、`model`、`reasoningEffort`）；未指定时使用 DSH 的默认模型选择；指定值保存在内核并在创建 Agent 时生效。

#### Scenario: 指定模型
- **WHEN** 用户为某需求设置模型并保存
- **THEN** 系统写入 `model_override`，后续该需求会话用此模型创建或恢复 Agent
- **AND** 创建结果中的 `agent.options` 与该设置一致

#### Scenario: 回落到默认
- **WHEN** 需求未设置模型
- **THEN** 系统使用宿主 `agentDefaultModel` 的当前选择
- **AND** 宿主也没有选择时返回 `MODEL_NOT_CONFIGURED`，不静默伪造模型

### Requirement: 并发写冲突

系统 SHALL 在页面保存产物时校验版本：请求必须携带 `baseUpdatedAt`，与当前记录不一致且内容不同则拒绝保存。

#### Scenario: 冲突拒绝
- **WHEN** 会话已改写产物，页面仍用旧版本保存
- **THEN** 系统返回 409 `OUTPUT_CONFLICT` 与两侧版本时间
- **AND** 不覆盖文件，前端提示「会话已更新，请刷新后重试」

#### Scenario: 内容相同视为一致
- **WHEN** `baseUpdatedAt` 落后但提交内容与当前文件一致
- **THEN** 系统视为无变化，返回成功并刷新版本时间
- **AND** 不写 `output-edit` 事件

### Requirement: 会话内确认与页面确认等价

系统 SHALL 让会话内确认与页面确认走同一提案闸门：二者都调用内核 `applyProposal`，权限、门禁与审计完全一致。

#### Scenario: 会话内确认
- **WHEN** 用户在会话中明确确认一个待确认提案
- **THEN** Agent 调用 `pmdesk_confirm_action`，内核校验提案归属、状态与门禁
- **AND** 成功后提案置 `applied`，写入事件与审计

#### Scenario: 越权确认
- **WHEN** 确认者既不是提案发起人也不是管理员
- **THEN** 系统拒绝并返回 403
- **AND** 提案保持 `pending`
