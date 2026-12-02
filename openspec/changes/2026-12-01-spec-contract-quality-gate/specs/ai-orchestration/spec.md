# ai-orchestration 增量

## MODIFIED Requirements

### Requirement: 封闭动作清单
系统 SHALL 只允许模型在预定义动作清单内选择动作，不得生成清单外的操作。说明书环节的动作清单 SHALL 包含 `generate_spec`、`run_spec_quality` 与 `publish_spec`，并固定为 生成 → 质检 → 发布 的顺序。

#### Scenario: 选择合法动作
- **WHEN** 模型判断需要写回分析内容
- **THEN** 模型只能调用清单中对应的动作
- **AND** 动作参数按 schema 校验

#### Scenario: 请求清单外操作
- **WHEN** 模型尝试执行未注册的动作
- **THEN** 系统拒绝执行
- **AND** 返回可用动作列表

#### Scenario: 说明书质检动作
- **WHEN** 模型完成说明书生成并提交 `run_spec_quality`
- **THEN** 系统校验 `findings` 结构与检查项编号（`CH-01`…`TRC-01` 或 `M-xx`）
- **AND** 合并内核确定性结果后写入质量报告
- **AND** 未执行质检时模型不得提交 `publish_spec`

#### Scenario: 发布动作被拒
- **WHEN** 模型提交 `publish_spec` 但该版本无通过报告
- **THEN** 提案应用失败并返回 `SPEC_QUALITY_REQUIRED` 或 `SPEC_QUALITY_BLOCKED`
- **AND** 返回阻断项供模型向用户解释
