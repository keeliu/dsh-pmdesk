## ADDED Requirements

### Requirement: 需求分层

系统 SHALL 把需求分为 `epic`（史诗）与 `story`（普通需求）两层；史诗用于承载业务流程、架构说明与需求关系，普通需求通过 `parent_requirement_id` 归属史诗；两部分共用 14 阶段状态机。

#### Scenario: 创建史诗
- **WHEN** 用户登记一条 `level = epic` 的需求
- **THEN** 系统写入 `epic_json`（业务流程、架构说明、图表引用、需求关系）
- **AND** 史诗不分配需求编号，只有确认后才分配 `EPI-` 编号

#### Scenario: 史诗拆解
- **WHEN** 用户把史诗拆解为若干普通需求
- **THEN** 每条普通需求继承史诗的提交方、四类人员与所属项目
- **AND** 写入 `parent_requirement_id` 与 `decomposed_at`
- **AND** 史诗自身状态不变，事件记 `epic-decompose`

#### Scenario: 史诗不产生产物
- **WHEN** 对 `level = epic` 的需求请求生成分析、原型或说明书
- **THEN** 系统拒绝并返回 `EPIC_HAS_NO_ARTIFACTS`
- **AND** 提示改为对其下的普通需求操作

### Requirement: 编号前缀与唯一性

系统 SHALL 为普通需求分配 `REQ-<项目号>-<四位流水号>`、为史诗分配 `EPI-<项目号>-<四位流水号>`，同一个项目共用一套流水号，编号一经分配不可修改、不可复用、不可回收。

#### Scenario: 编号在确认时分配
- **WHEN** 需求通过确认清单并确认入池
- **THEN** 系统在同一事务内取下一个流水号并写入编号
- **AND** 确认失败时流水号不被消耗

#### Scenario: 前缀区分
- **WHEN** 被确认的需求 `level = epic`
- **THEN** 编号前缀为 `EPI-`
- **AND** 同一项目后续的普通需求继续使用该项目流水号的下一号，不复用已用号码

### Requirement: 提交方与四类人员

系统 SHALL 为每条普通需求记录提交企业、提交部门、提交人姓名、提交人岗位、提交时间与四类负责人（产品、技术、测试、实施），并在写库时把提交人与负责人归档为项目干系人。

#### Scenario: 记录提交方
- **WHEN** 用户登记或澄清一条需求并填写提交企业、部门、姓名、岗位
- **THEN** 系统写入 `submit_*` 与 `submitted_at`
- **AND** 按姓名匹配干系人，命中则复用 `submitter_stakeholder_id`，未命中则新建

#### Scenario: 四类人员必须是成员
- **WHEN** 用户保存四类负责人
- **THEN** 系统校验每人是项目成员
- **AND** 非成员返回 `ROLE_NOT_MEMBER` 并指出具体字段

#### Scenario: 史诗拆解继承提交方
- **WHEN** 史诗被拆解为普通需求且拆解请求未提供提交方
- **THEN** 普通需求继承史诗的提交方与四类人员

### Requirement: 自定义状态字典

系统 SHALL 允许项目维护自定义状态名称，但每个状态必须映射到 `clarify`、`analysis`、`design`、`review`、`delivery` 五个固定环节之一；内置 17 个状态提供默认映射；状态只能停用不能删除。

#### Scenario: 创建自定义状态
- **WHEN** 管理员创建一个状态并指定环节
- **THEN** 系统校验环节属于五个固定值
- **AND** 环节非法时返回 `STATUS_STAGE_INVALID` 并列出合法值

#### Scenario: 内置状态受保护
- **WHEN** 管理员尝试删除内置状态
- **THEN** 系统拒绝并返回 `STATUS_BUILTIN_LOCKED`
- **AND** 允许改为停用，停用后不再出现在可选列表，但历史需求仍能展示其名称

#### Scenario: 自定义状态不改变阶段机
- **WHEN** 需求被设置为某个自定义状态
- **THEN** 其底层阶段仍按该状态映射的环节对应阶段推进
- **AND** 门禁仍按 14 阶段的迁移表校验，不因自定义状态放宽
