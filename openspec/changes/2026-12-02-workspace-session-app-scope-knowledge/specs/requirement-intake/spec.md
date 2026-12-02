# requirement-intake 增量

## ADDED Requirements

### Requirement: 应用类型与应用说明
系统 SHALL 为应用提供类型与说明两个字段，类型限定为 iOS、安卓、小程序、PC web端、PC 客户端、SDK、H5、其它。

#### Scenario: 创建应用
- **WHEN** 用户新建应用
- **THEN** 可以填写名称、类型与应用说明，名称为必填
- **AND** 类型为空时允许创建，后续可补

#### Scenario: 编辑应用
- **WHEN** 用户在应用管理修改名称、类型或说明
- **THEN** 系统保存并返回更新后的应用

#### Scenario: 非法类型
- **WHEN** 提交的类型不在枚举内
- **THEN** 系统拒绝并返回 `APPLICATION_TYPE_INVALID`

### Requirement: 项目创建不收集应用信息
系统 SHALL 在新建项目向导中只收集项目基本信息与工作区，应用信息统一在设置中补充。

#### Scenario: 新建项目
- **WHEN** 用户使用向导创建项目
- **THEN** 向导不出现「涉及应用」输入
- **AND** 创建请求不携带应用列表

#### Scenario: 设置中补充应用
- **WHEN** 用户在设置 → 项目画像填写平台或应用
- **THEN** 保存后缺失的名称自动登记到应用管理
- **AND** 自动登记的应用类型与说明为空，可继续编辑
