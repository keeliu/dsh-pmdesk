# requirement-analysis 增量

## ADDED Requirements

### Requirement: 分析自动登记新应用
系统 SHALL 在确认需求分析时，把 `applicationDesigns` 中出现但尚未登记的应用名自动登记到应用管理。

#### Scenario: 分析提出新应用
- **WHEN** 分析提交的应用功能设计中包含未登记的应用名称
- **THEN** 系统按名称创建应用（类型与说明为空）
- **AND** 在分析结果中记录 `autoRegisteredApplications`

#### Scenario: 名称无法登记
- **WHEN** 某个应用名无法创建（如超长或并发冲突）
- **THEN** 分析仍然成功保存
- **AND** 该名称保留在 `unknownApplications`

#### Scenario: 已登记应用
- **WHEN** 分析中的应用名已存在于应用管理
- **THEN** 不重复创建，`autoRegisteredApplications` 不包含该名称
