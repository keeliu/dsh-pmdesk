## ADDED Requirements

### Requirement: 项目工作区绑定

系统 SHALL 在创建项目时同时创建工作区目录，并把项目、需求、会话、产物统一锚定到该目录；项目记录保存工作区路径，任何产物路径都必须位于所属项目工作区内。

#### Scenario: 创建项目即生成工作区
- **WHEN** 管理员或产品经理创建一个主平台项目
- **THEN** 系统分配 `PRJ-` 编号并生成 `projects/<projectId>/` 目录
- **AND** 目录内含 `requirements/`、`项目画像/`、`产品基线/`、`设计规范/`
- **AND** 项目记录写入 `workspace_path`，事件记 `project-create`

#### Scenario: 子项目继承主平台
- **WHEN** 创建 `kind = subproject` 的项目并指定 `parentProjectId`
- **THEN** 系统校验父项目存在且为 `master_platform`
- **AND** 子项目工作区位于父项目工作区下的 `subprojects/<projectId>/`
- **AND** 父项目缺失或类型不符时拒绝并返回 `PROJECT_PARENT_INVALID`

#### Scenario: 产物越界拒绝
- **WHEN** 任一写文件请求的目标路径解析后不在项目工作区内
- **THEN** 系统拒绝写入并返回 `OUTPUT_UNSAFE`
- **AND** 不创建目录、不写记录

### Requirement: 项目画像

系统 SHALL 以结构化 JSON 保存项目画像，包含 `project_type`、`organizations`、`stakeholders`、`systems`、`scope`、`confirmation`、`revision` 与 `revision_history`，并在每次变更时递增 `revision`。

#### Scenario: 画像写入递增版本
- **WHEN** 用户修改画像任一字段并保存
- **THEN** `revision` 加一，`revision_history` 追加一条含操作人、时间与变更字段的记录
- **AND** 未变更字段保持原值

#### Scenario: 组织与系统必填校验
- **WHEN** 保存画像时 `organizations` 为空或 `systems` 中没有 `layer = platform` 的条目
- **THEN** 系统拒绝保存并返回 `PROFILE_INCOMPLETE` 与缺失项清单

#### Scenario: 统一范围要求企业清单
- **WHEN** `scope.enterprise_scope.mode` 为 `unified` 或 `mixed` 且企业清单为空
- **THEN** 系统拒绝保存并提示补充企业清单
- **AND** 企业清单的 `total` 必须等于去重后的数量

### Requirement: 干系人清单

系统 SHALL 以列表维护项目干系人，每人记录姓名、岗位、所属方、企业、联系方式（邮箱、手机、座机、即时通讯）、来源与确认状态；姓名在项目内唯一。

#### Scenario: 登记自动去重
- **WHEN** 从需求登记、会话澄清、四类人员或迭代角色产生一个人名
- **THEN** 系统按姓名归一后在项目内查找
- **AND** 命中则只补齐空字段、不覆盖已确认值，并更新 `last_seen_at`
- **AND** 未命中则新建记录，`confirmed = 0`，`sources` 追加来源

#### Scenario: 同名但联系方式冲突
- **WHEN** 同名记录的邮箱或手机与本次登记不同
- **THEN** 系统不合并，新增一条记录并标记 `ambiguous = 1`
- **AND** 在设置中心的「人员与角色」中提示人工确认

#### Scenario: 确认干系人
- **WHEN** 管理员确认某位干系人
- **THEN** `confirmed` 置 1 并写 `stakeholder_history`
- **AND** 后续自动登记不再覆盖其任何字段

### Requirement: 迭代四角色与迭代分析

系统 SHALL 为每个迭代记录产品、技术、测试、实施四类负责人，并支持生成迭代分析（确定性统计）与迭代说明书。

#### Scenario: 保存迭代角色
- **WHEN** 用户保存迭代的四类负责人
- **THEN** 系统校验每人必须是项目成员
- **AND** 非成员时返回 `ITERATION_ROLE_NOT_MEMBER` 并指出字段

#### Scenario: 迭代分析输出
- **WHEN** 用户请求迭代分析
- **THEN** 系统返回需求清单、状态分布、覆盖率、容量占用与风险项
- **AND** 统计部分由代码计算，模型只用于生成文字研判

#### Scenario: 史诗整体进迭代
- **WHEN** 把 `level = epic` 的需求排入迭代
- **THEN** 系统校验该史诗只能属于一个未发布迭代
- **AND** 史诗未拆完时不阻止排期，但记 `epic-partial` 事件
- **AND** 史诗不产生分析版本、原型与说明书
