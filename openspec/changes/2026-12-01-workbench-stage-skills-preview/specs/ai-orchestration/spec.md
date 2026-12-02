## ADDED Requirements

### Requirement: 环节技能准入
系统 SHALL 在内核层面要求分析、流程图、原型与说明书的生成提案必须先在该需求会话中加载对应注册技能，并拒绝页面表单直接生成这些产物。

#### Scenario: 已加载技能后生成
- **WHEN** 会话中已加载 prd-analysis 等对应技能，随后提交 generate_analysis 等生成提案
- **THEN** 内核放行提案创建
- **AND** 提案记录来源为会话

#### Scenario: 未加载技能
- **WHEN** 提交受控动作的生成提案但需求下没有近期的对应技能加载记录
- **THEN** 内核拒绝创建提案，返回 `SKILL_NOT_LOADED`
- **AND** 文案给出应加载的技能名与加载方式
- **AND** 不写入任何业务数据

#### Scenario: 页面旁路
- **WHEN** 工作台页面直接请求生成受控产物（分析、流程图、原型、说明书）
- **THEN** 内核拒绝执行，返回 `SKILL_REQUIRED`
- **AND** 生成只能通过会话提案与确认完成

#### Scenario: 说明书纳入门禁
- **WHEN** 提交 generate_spec 提案
- **THEN** 系统要求近期已加载 prd-assemble 技能
- **AND** 生成成功后说明书版本记录该技能 slug 与版本
- **AND** 详情与知识库展示生成技能 slug@版本

#### Scenario: 历史版本
- **WHEN** 查看门禁上线前生成的说明书版本
- **THEN** 系统展示为模板生成，不补造技能来源
- **AND** 历史版本内容不被改写

#### Scenario: 技能记录过期
- **WHEN** 最近一次技能加载超过有效期或属于其它需求
- **THEN** 视为未加载处理
- **AND** 要求重新加载后再提交

#### Scenario: 非受控动作
- **WHEN** 提交排期、评审、批注、变更、关联等非生成类动作
- **THEN** 系统不施加技能准入
- **AND** 原有权限、状态与 schema 校验保持不变
