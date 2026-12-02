# specification-publishing 增量

## ADDED Requirements

### Requirement: 说明书生成前的分析完整性闸门
系统 SHALL 在生成需求规格说明书前检查最新分析版本是否具备可装配内容，缺口存在时拒绝生成并列出条目。

#### Scenario: 功能缺说明
- **WHEN** 分析中任一功能既无说明也无验收
- **THEN** 系统拒绝生成并返回 `SPEC_ANALYSIS_INCOMPLETE`
- **AND** 条目精确到 `functions:<功能名>`

#### Scenario: 缺应用设计或图计划
- **WHEN** 分析没有应用设计，或既无图计划也无已生成流程图
- **THEN** 系统拒绝生成并返回 `SPEC_ANALYSIS_INCOMPLETE`
- **AND** 分别列出 `applicationDesigns` 或 `diagramPlan`

#### Scenario: 补齐后重新生成
- **WHEN** 缺口补齐后再次提交生成
- **THEN** 系统按最新分析版本装配说明书
- **AND** 记录该分析版本号

### Requirement: 覆盖类质量检查
系统 SHALL 在说明书质量报告中包含分析说明、原型覆盖与图计划落地三类检查，阻断项未清零时不得发布。

#### Scenario: 分析功能缺说明
- **WHEN** 分析功能缺 `description`
- **THEN** 质检报告包含阻断项 `ANL-01` 并列出功能名

#### Scenario: 原型未覆盖分析功能
- **WHEN** 分析功能没有被任何原型页面的功能名覆盖
- **THEN** 质检报告包含阻断项 `PRT-01` 并列出功能名

#### Scenario: 图计划未落地
- **WHEN** 图计划包含某类型但不存在对应流程图
- **THEN** 质检报告包含警告项 `DIA-01`
- **AND** 警告不阻断发布

#### Scenario: 发布阻断
- **WHEN** 报告存在 `ANL-01` 或 `PRT-01`
- **THEN** 发布动作返回 `SPEC_QUALITY_BLOCKED`
- **AND** 不改变说明书状态

## MODIFIED Requirements

### Requirement: 需求说明书章节契约
系统 SHALL 按固定五章 + 附录 A/B 装配说明书，正文内容来自当前分析版本与已确认原型，不使用与上游不一致的手工内容。

#### Scenario: 功能章节装配
- **WHEN** 分析功能带有说明、字段、状态或验收
- **THEN** 第四章输出说明段落、字段表、状态清单与验收要点
- **AND** 缺失字段段标注「分析未提供字段」

#### Scenario: 业务流程章节装配
- **WHEN** 分析包含图计划或已生成流程图
- **THEN** 第二章输出图计划表（含已生成/待生成状态）与流程图清单

#### Scenario: 集成章节装配
- **WHEN** 分析包含集成系统
- **THEN** 第五章按系统输出方向与集成功能点明细

#### Scenario: 追踪附录
- **WHEN** 生成说明书
- **THEN** 附录 B 记录分析版本、原型版本、生成技能、生成时间与图计划完成度
