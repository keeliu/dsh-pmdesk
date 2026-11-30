## MODIFIED Requirements

### Requirement: 统一会话入口
系统 SHALL 以单一会话线程承载需求的全部环节操作，会话与需求、项目、环节、上下文绑定；会话工作目录为项目根，绑定技能在会话创建前完成物化。

#### Scenario: 创建会话
- **WHEN** 用户从需求列表或导航器打开某条需求
- **THEN** 系统复用或创建该需求的会话线程，会话 ID 为 `pmdesk-<需求ID>`
- **AND** 会话工作目录设为该需求所属项目的根目录
- **AND** 会话头部显示绑定需求、项目与当前环节

#### Scenario: 多需求隔离
- **WHEN** 用户在不同需求之间切换
- **THEN** 各需求使用独立会话线程与独立工作目录
- **AND** 上下文不跨需求串用

#### Scenario: 未绑定需求的会话
- **WHEN** 会话没有绑定需求
- **THEN** 系统不加载需求上下文与项目技能
- **AND** 仍然允许普通对话，不报错

#### Scenario: 重复打开
- **WHEN** 用户再次打开已绑定需求
- **THEN** 系统恢复原会话而不是新建
- **AND** 会话消息、提案与工作台视图保持一致

### Requirement: 封闭动作清单
系统 SHALL 只允许模型在预定义动作清单内选择动作，参数按 schema 校验，且全部写操作必须生成提案并经用户确认后由代码执行。

#### Scenario: 选择合法动作
- **WHEN** 模型判断需要写回分析内容
- **THEN** 模型只能调用清单中对应的动作
- **AND** 动作参数按 schema 校验，缺失必填字段时拒绝

#### Scenario: 请求清单外操作
- **WHEN** 模型尝试执行未注册的动作
- **THEN** 系统拒绝执行
- **AND** 返回可用动作列表

#### Scenario: 动作范围
- **WHEN** 模型调用 `pmdesk_propose_action`
- **THEN** `action` 只能是 20 个已登记动作之一：`update_clarification`、`confirm_requirement`、`generate_analysis`、`update_analysis`、`generate_prototype`、`revise_prototype`、`confirm_prototype`、`generate_spec`、`publish_spec`、`start_review`、`add_annotation`、`close_suggestion`、`request_change`、`advance_status`、`schedule`、`link_related`、`create_project`、`create_iteration`、`assign_iteration`、`export_deliverable`
- **AND** 项目归档、迭代编辑/关闭、技能导入/绑定等管理动作只通过管理接口执行，不进入模型动作清单

#### Scenario: 只读查询
- **WHEN** 模型需要读取项目、需求、迭代、交付物或技能
- **THEN** 模型调用 `pmdesk_query` 而不是写操作
- **AND** 查询不改变任何数据

## ADDED Requirements

### Requirement: 工作台查询工具
系统 SHALL 提供只读查询工具 `pmdesk_query`，支持项目、需求、迭代、交付物、技能、提案与事件，并按当前会话与角色限制返回范围。

#### Scenario: 查询需求
- **WHEN** 模型调用 `pmdesk_query` 且 kind 为 `requirement`
- **THEN** 系统返回需求标题、编号、状态、环节、负责人、迭代与画像
- **AND** 未提供 requirementId 时按当前会话绑定需求解析

#### Scenario: 查询列表
- **WHEN** 模型查询 `projects`、`requirements`、`iterations` 或 `deliverables`
- **THEN** 系统返回分页结果与总数，默认 20 条、上限 100 条
- **AND** 超过上限时截断而不是报错

#### Scenario: 查询技能
- **WHEN** 模型查询 `skills`
- **THEN** 系统返回项目已绑定技能的名称、版本、环节与物化状态
- **AND** 不返回未授权项目的技能

#### Scenario: 无权限
- **WHEN** 模型查询不属于当前角色的项目或需求
- **THEN** 系统返回空结果或权限错误
- **AND** 不泄露对象是否存在

### Requirement: 技能物化与会话就绪
系统 SHALL 在创建需求会话前把项目绑定的技能物化到 `<项目根>/.dsh/skills/`，由 DSH 文件系统技能提供方发现；物化失败时阻止会话并返回可操作错误。

#### Scenario: 会话创建前物化
- **WHEN** 用户打开需求且项目存在绑定的启用技能
- **THEN** 系统把每个技能目录完整复制到 `<项目根>/.dsh/skills/<slug>/`
- **AND** 校验 SKILL.md 存在且 frontmatter 可解析
- **AND** 会话创建返回 `{sessionId, projectId, cwd, skillCount}`

#### Scenario: 技能更新
- **WHEN** 项目绑定的技能版本或环节映射发生变化
- **THEN** 系统重新物化受影响的技能目录
- **AND** 已打开的会话在下一次打开时使用新目录

#### Scenario: 物化失败
- **WHEN** 复制失败、磁盘空间不足或 SKILL.md 缺失
- **THEN** 系统不创建会话，返回失败技能与原因
- **AND** 提供「重试物化」入口

#### Scenario: 存量项目惰性物化
- **WHEN** 升级前创建的项目首次打开需求会话
- **THEN** 系统按默认绑定补写技能并物化
- **AND** 记录一次性迁移事件
