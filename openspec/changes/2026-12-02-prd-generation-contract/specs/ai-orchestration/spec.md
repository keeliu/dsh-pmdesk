# ai-orchestration 增量

## MODIFIED Requirements

### Requirement: 说明书环节与文档技能注册
系统 SHALL 保持说明书环节 生成 → 质检 → 发布 的固定顺序，生成前检查分析完整性，发布前执行覆盖类质检。

#### Scenario: 生成缺失内容
- **WHEN** 分析缺少功能说明、应用设计或图计划
- **THEN** 系统返回 `SPEC_ANALYSIS_INCOMPLETE` 并列出条目
- **AND** 不写说明书版本

#### Scenario: 发布被覆盖类问题阻断
- **WHEN** 质检存在 `ANL-01` 或 `PRT-01`
- **THEN** 系统返回 `SPEC_QUALITY_BLOCKED`
- **AND** 报告保留在说明书的质检列表

#### Scenario: 警告不阻断
- **WHEN** 质检仅有 `DIA-01` 警告
- **THEN** 发布照常进行
- **AND** 界面提示图计划未落地

## ADDED Requirements

### Requirement: 生成前声明分析版本
系统 SHALL 要求原型与流程图提案声明其依据的分析版本，版本过期或引用不可解析时拒绝生成。

#### Scenario: 版本一致
- **WHEN** 提案 `analysisVersion` 等于最新分析版本且引用均可解析
- **THEN** 系统受理提案并写入产物版本

#### Scenario: 版本过期
- **WHEN** 提案版本落后于最新分析版本
- **THEN** 系统返回 `ANALYSIS_VERSION_STALE`
- **AND** 提示重新读取分析
