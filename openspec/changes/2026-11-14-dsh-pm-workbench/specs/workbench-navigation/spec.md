## ADDED Requirements

### Requirement: 全局入口与槽位
系统 SHALL 通过 DSH 槽位提供 Pmdesk 的固定入口与界面：左侧 `sidebar.panellist` 打开主工作台，`main` 渲染主工作台，`conversation.view` 渲染单需求工作台，`settings.section` 提供技能设置，`tool.call.toolview` 渲染提案确认卡片。

#### Scenario: 左侧入口打开工作台
- **WHEN** 用户点击左侧栏的 Pmdesk 图标
- **THEN** 系统打开 `main` 中 key 为 `pmdesk` 的主工作台
- **AND** 不新开浏览器标签页或外部窗口

#### Scenario: 会话中出现需求视图
- **WHEN** 用户打开一条已绑定需求的 DSH 会话
- **THEN** 会话视图条出现 Pmdesk 标签
- **AND** 点击后渲染该需求的工作台（编号、状态、环节、产物、提案、事件）

#### Scenario: 提案卡片
- **WHEN** Agent 调用 `pmdesk_propose_action` 生成提案
- **THEN** 会话中出现提案卡片
- **AND** 卡片与需求视图中的提案共享同一个 proposalId 与确认/放弃行为

### Requirement: 主工作台分区
系统 SHALL 在主工作台提供概览、项目、需求、迭代、交付物、技能六个分区，并在顶部提供项目切换、角色切换与全局搜索。

#### Scenario: 切换分区
- **WHEN** 用户点击左侧分区导航中的「迭代」
- **THEN** 内容区切换到迭代列表
- **AND** 当前项目与筛选条件保持不变

#### Scenario: 项目切换
- **WHEN** 用户从项目 A 切换到项目 B
- **THEN** 概览、需求、迭代、交付物、技能均切换到项目 B 的数据
- **AND** 需求工作台不受影响

#### Scenario: 角色切换
- **WHEN** 用户把角色切换为 `reviewer`
- **THEN** 需要产品经理权限的按钮变为禁用并说明所需角色
- **AND** 服务端仍按请求头校验，不依赖前端禁用

### Requirement: 需求工作台嵌入会话
系统 SHALL 在 `conversation.view[pmdesk]` 中按 `sessionId` 反查需求并展示工作台；未绑定需求时展示引导态，不报错。

#### Scenario: 已绑定会话
- **WHEN** 用户切换到某会话的 Pmdesk 视图
- **THEN** 系统展示该需求的编号、标题、状态、五环节条、产物、提案与事件
- **AND** 数据每 3 秒轮询一次待确认提案

#### Scenario: 未绑定会话
- **WHEN** 会话没有绑定需求
- **THEN** 系统展示「登记需求或从需求列表打开」的引导
- **AND** 提供打开主工作台的按钮

#### Scenario: 返回对话
- **WHEN** 用户点击需求视图中的「对话」
- **THEN** 系统调用 `openView('chat','')` 切回同一会话的聊天视图
- **AND** 不改变需求数据

### Requirement: 界面状态恢复
系统 SHALL 记住当前分区、项目、迭代、筛选与滚动位置，并在重新进入工作台时恢复。

#### Scenario: 重新打开工作台
- **WHEN** 用户关闭 DSH 后重新打开并进入 Pmdesk
- **THEN** 系统恢复到上次的项目与分区
- **AND** 列表筛选与滚动位置与上次一致

#### Scenario: 切换项目后返回
- **WHEN** 用户从项目 A 切换到 B 后再切回 A
- **THEN** 系统恢复 A 上次停留的分区与筛选
- **AND** 不恢复到 B 的状态

### Requirement: 空态、加载与错误
系统 SHALL 为每个分区提供空态、加载态与错误态，错误信息包含可操作提示。

#### Scenario: 无项目
- **WHEN** 当前没有任何项目
- **THEN** 主工作台展示欢迎卡与「新建项目」「导入技能包」入口
- **AND** 不显示空表格

#### Scenario: 请求失败
- **WHEN** 列表请求返回错误
- **THEN** 系统展示错误说明与「重试」按钮
- **AND** 错误通过 `aria-live` 通知读屏用户

#### Scenario: 加载中
- **WHEN** 列表或详情正在加载
- **THEN** 系统展示骨架或 Spinner
- **AND** 不阻塞顶部项目切换
