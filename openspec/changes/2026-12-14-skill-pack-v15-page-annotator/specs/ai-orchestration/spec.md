# ai-orchestration 增量

## MODIFIED Requirements

### Requirement: 种子技能包版本升级
系统 SHALL 在服务启动时比较技能库中种子包技能与随包发布的目标版本，仅对来自种子包且版本低于目标的技能执行幂等升级；升级后 SHALL 重新物化所有已绑定项目。当种子包引入新技能时，系统 SHALL 导入该技能并按默认阶段绑定自动补绑定到既有项目后再重新物化。人工导入的第三方包或更高版本技能不得被降级或覆盖。

#### Scenario: 升级引入新技能并补绑定
- **WHEN** 种子包升级到 1.5.0 且技能库缺少 `page-annotator`
- **THEN** 系统导入该技能并写入一条 `skill_imports` 历史
- **AND** 对每个已绑定技能的项目按默认阶段绑定补齐 `page-annotator`，不修改既有绑定
- **AND** 重新物化全部已绑定项目并记录 `skills-materialized` 事件

#### Scenario: 新技能补绑定幂等
- **WHEN** 技能库与项目绑定已包含新技能后再次启动
- **THEN** 系统不重复导入、不重复写入绑定
- **AND** 不产生新的升级历史，不重新删除或复制项目技能目录

## ADDED Requirements

### Requirement: 标注技能注册
系统 SHALL 在技能库与运行时技能列表中注册 `page-annotator` 技能，版本随种子包 1.5.0；该技能的注入动作 SHALL 由内核以确定性逻辑执行，不执行技能包内的注入脚本。模型在涉及 HTML 产物评审的会话中 SHALL 使用该技能契约描述标注副本、数据契约与读取回传方式。

#### Scenario: 启动后技能库含标注技能
- **WHEN** 服务启动完成种子升级
- **THEN** 技能库包含 `page-annotator` 且版本为 1.5.0
- **AND** `GET /skills` 列表返回该技能及其包版本信息

#### Scenario: 会话运行时注册
- **WHEN** 会话打开且工作台注册运行时技能
- **THEN** 运行时技能列表包含 `page-annotator` 名称、描述与使用时机
- **AND** 技能正文说明内核已自动生成标注副本，模型按契约读取回传而非自行注入

#### Scenario: 不执行包内脚本
- **WHEN** 内核生成或标注任何 HTML 产物
- **THEN** 系统不 spawn 技能包内 `inject-annotation.mjs` / `validate-page.mjs` 等脚本
- **AND** 注入与校验结果由内核自身逻辑产生
