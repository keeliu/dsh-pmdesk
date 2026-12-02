## MODIFIED Requirements

### Requirement: 提案确认闸门
系统 SHALL 将所有模型产出定义为提案，未确认的提案不写入任何持久化实体；确认入口包括工作台卡片按钮与需求会话内的确认工具，模型发起的确认调用必须经过宿主一次性审批，不得仅依赖提示词自律。

#### Scenario: 生成提案
- **WHEN** 模型产出内容变更
- **THEN** 系统生成带差异的提案
- **AND** 在界面展示待确认状态
- **AND** 在确认前不写入任何业务实体

#### Scenario: 卡片确认
- **WHEN** 用户在工作台点击某条待确认提案的确认按钮
- **THEN** 系统按内核权限与门禁校验后应用该提案
- **AND** 记录操作人、时间与提案状态
- **AND** 不额外弹出宿主审批

#### Scenario: 会话确认经宿主审批
- **WHEN** 模型在需求会话中调用 `pmdesk_confirm_action`
- **THEN** 工具的 `tools/pre-execute` 返回 `ask`，由 `ctx.approval` 发起一次性审批
- **AND** 只有审批结果为 `allowed-once` 时执行应用
- **AND** 提案状态从 `pending` 转为 `applied` 并记录确认来源为会话

#### Scenario: 审批被拒绝
- **WHEN** 用户拒绝、取消审批，或宿主没有可用审批应答者
- **THEN** 系统不执行工具主体，不写入任何业务实体
- **AND** 提案保持 `pending`
- **AND** 向模型返回拒绝原因，模型不得声称已保存

#### Scenario: 审批策略为永不询问
- **WHEN** 会话的审批策略为 `never`
- **THEN** 系统在分发应答者前直接拒绝
- **AND** 任何监听或提供者都不能绕过该策略

#### Scenario: 重复确认
- **WHEN** 对已应用、已丢弃或已失效的提案再次确认
- **THEN** 系统拒绝执行
- **AND** 返回提案当前状态
- **AND** 不产生第二次写入

#### Scenario: 用户放弃
- **WHEN** 用户放弃提案
- **THEN** 系统丢弃该提案
- **AND** 不产生任何数据变更

## ADDED Requirements

### Requirement: 需求会话代理作用域
系统 SHALL 把 pmdesk 的工具、技能与提示词注册到需求 Agent 的作用域，而不是宿主全局；创建与恢复需求会话时都通过 `createAgent` / `resume` 的 `setup(agentCtx)` 完成注册。

#### Scenario: 创建会话时注册
- **WHEN** 工作台为某条需求创建 Agent
- **THEN** `setup(agentCtx)` 在 Agent 发布前注册 `pmdesk_propose_action`、`pmdesk_confirm_action`、`pmdesk_query`、`pmdesk_intake`、`pmdesk:workbench` 提示词段落与技能包
- **AND** 第一次模型步骤即可看到这些工具与提示词
- **AND** 注册项随 Agent 释放自动撤销

#### Scenario: 恢复会话时重新注册
- **WHEN** 已持久化的需求会话被恢复
- **THEN** `resume` 的 `setup` 重新注册同一组工具、提示词与技能
- **AND** 恢复后的模型步骤仍可调用这些工具
- **AND** 不出现重复注册错误

#### Scenario: 全局隔离
- **WHEN** 用户在非 pmdesk 会话中查看可用工具或技能
- **THEN** 看不到四个 pmdesk 工具与 pmdesk 技能
- **AND** 直接调用这些工具返回未知工具错误

#### Scenario: 作用域释放
- **WHEN** 需求 Agent 被销毁或其所属插件被卸载
- **THEN** 该 Agent 作用域内的工具、技能与提示词注册全部撤销
- **AND** 不影响其它需求会话与宿主全局注册

#### Scenario: 注册失败回滚
- **WHEN** `setup` 抛错或提交阶段失败
- **THEN** 系统不发布 Agent，并按宿主约定移除本次创建的 Session
- **AND** 不留下半注册的工具或技能