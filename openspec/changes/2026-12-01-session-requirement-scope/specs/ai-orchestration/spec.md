# ai-orchestration 增量

## ADDED Requirements

### Requirement: 会话需求作用域
系统 SHALL 让每个需求会话的代理明确知道本次会话绑定的需求，并让查询、技能与提案工具默认只作用于该需求；指向其它需求的操作必须被可读地拒绝，不得静默写入。

#### Scenario: 组合带绑定需求的代理
- **WHEN** 工作台打开某需求的会话（新建、恢复或附着活动代理）
- **THEN** 代理的系统提示包含该需求的 id、编号、标题与所属项目
- **AND** 提示声明查询、技能与提案默认只对这条需求生效
- **AND** 同一代理只组合一次

#### Scenario: 宿主恢复会话
- **WHEN** 宿主重启或页面刷新后重建已绑定会话的代理
- **THEN** 系统按会话绑定表补全需求作用域
- **AND** 新建会话在绑定行写入前触发代理创建时，按打开中的挂起登记补全
- **AND** 未绑定会话与项目会话不注入需求作用域

#### Scenario: 查询需求列表
- **WHEN** 需求会话调用 `pmdesk_query` 且 `kind=requirements`
- **THEN** 结果同时返回当前绑定需求 id
- **AND** 列表中当前需求所在行标记 `current=true`
- **AND** 其它需求的排列顺序不改变

#### Scenario: 查询缺省需求
- **WHEN** 需求会话调用 `kind=requirement / outputs / proposals / events` 且未传 `requirementId`
- **THEN** 系统使用绑定需求

#### Scenario: 加载技能指向其它需求
- **WHEN** 需求会话调用 `pmdesk_skill` 并显式传入另一条需求的 `requirementId`
- **THEN** 系统拒绝并返回 `REQUIREMENT_SCOPE_MISMATCH`
- **AND** 错误信息给出绑定需求与目标需求，并提示到该需求的会话操作
- **AND** 不记录技能使用事件

#### Scenario: 提交提案缺省需求
- **WHEN** 需求会话调用 `pmdesk_propose_action` 且未传 `requirementId`
- **THEN** 提案归属绑定需求
- **AND** 技能门禁按绑定需求已加载的技能判定

#### Scenario: 提案指向其它需求
- **WHEN** 需求会话调用 `pmdesk_propose_action` 并传入另一条需求的 `requirementId`
- **THEN** 系统拒绝并不创建提案
- **AND** 项目级动作（`create_project`、项目级 `publish_baseline`）不受此限制

#### Scenario: 确认其它需求的提案
- **WHEN** 需求会话调用 `pmdesk_confirm_action`，而提案属于另一条需求
- **THEN** 系统拒绝应用
- **AND** 提案保持 pending
- **AND** 不写入任何业务数据

#### Scenario: 登记新需求
- **WHEN** 需求会话调用 `pmdesk_intake` 且未传 `projectId`
- **THEN** 新需求进入绑定需求所属项目
- **AND** 本会话的绑定需求不变

#### Scenario: 诊断可回溯
- **WHEN** 技能在需求会话中被加载
- **THEN** `skill-loaded` 事件载荷包含会话 id
- **AND** 事件的需求归属为该会话的绑定需求

### Requirement: 需求与会话一对一绑定
系统 SHALL 保证一条需求最多绑定一个会话、一个会话最多绑定一条需求；会话标识由唯一函数解析，绑定、换绑与解绑都以服务端绑定表为准，界面不得先于事实显示绑定状态。

#### Scenario: 进入工作台自动绑定
- **WHEN** 用户打开未绑定需求的工作台
- **THEN** 系统按统一规则解析会话标识（工作区已迁移时为 `pmdesk-<需求id>-ws`，否则为 `pmdesk-<需求id>`）
- **AND** 绑定成功后界面显示该会话标识、模式与「在对话中打开 / 换绑」

#### Scenario: 点击新建会话且已绑定
- **WHEN** 需求已有绑定，用户触发「新建会话」
- **THEN** 系统解析出同一规范标识并幂等返回现有绑定
- **AND** 不创建第二个会话、不改变绑定

#### Scenario: 需求已绑定不同会话
- **WHEN** 请求把需求绑定到与现有绑定不同的会话
- **THEN** 系统返回 `409 SESSION_BINDING_LOCKED`，附现有会话 id
- **AND** 提示用户使用「换绑」，不静默替换

#### Scenario: 换绑到未绑定会话
- **WHEN** 用户把需求换绑到一个未绑定任何需求的会话
- **THEN** 系统替换该需求的绑定，旧会话随即释放
- **AND** 产物记录的会话地址同步到新会话
- **AND** 写入 `session-rebind` 事件与审计

#### Scenario: 会话已被其它需求占用
- **WHEN** 目标会话已绑定另一条需求
- **THEN** 系统返回 `409 SESSION_ALREADY_BOUND`，附占用需求 id
- **AND** 两条需求的绑定都不变

#### Scenario: 绑定状态以服务端为准
- **WHEN** 工作台打开会话（成功或失败）或绑定操作返回错误
- **THEN** 界面重新读取绑定并据此显示「已绑定 / 未绑定」
- **AND** 已绑定时不显示「新建会话」按钮
- **AND** 错误信息与按钮可用性不基于过期的本地状态

#### Scenario: 绑定表唯一性
- **WHEN** 两条需求试图绑定同一会话
- **THEN** 服务端拒绝后到者
- **AND** 数据库层保证同一会话 id 至多一条绑定记录
