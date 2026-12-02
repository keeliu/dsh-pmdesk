# ai-orchestration 增量

## MODIFIED Requirements

### Requirement: 封闭动作清单
系统 SHALL 只接受注册在案的提案动作，新增动作必须同时注册技能门禁与载荷契约。

#### Scenario: 记忆文档动作
- **WHEN** 模型提交 `generate_memory_doc` 提案
- **THEN** 系统校验 `kind` 为 profile/baseline/design-spec、正文非空、依据为数组
- **AND** 项目画像要求已加载 prd-analysis，产品基线要求 pmdesk-baseline，设计规范要求 prd-design-spec，否则返回 `SKILL_NOT_LOADED`

#### Scenario: 未注册动作
- **WHEN** 模型提交清单外的动作
- **THEN** 系统返回 `ACTION_NOT_ALLOWED`
- **AND** 不创建提案

### Requirement: 说明书环节与文档技能注册
系统 SHALL 保持说明书环节 生成 → 质检 → 发布 的固定顺序，并在生成与发布前执行分析完整性与覆盖类检查。

#### Scenario: 生成失败
- **WHEN** 分析版本缺少说明书所需内容
- **THEN** 系统返回 `SPEC_ANALYSIS_INCOMPLETE` 与缺口条目
- **AND** 不创建说明书版本

#### Scenario: 发布阻断
- **WHEN** 质量报告包含阻断项
- **THEN** 系统返回 `SPEC_QUALITY_BLOCKED`
- **AND** 提示先补齐分析与原型
