# ai-orchestration 增量

## MODIFIED Requirements

### Requirement: 项目会话记忆提案
系统 SHALL 允许 agent 在项目会话（无需求上下文）中提交记忆生成提案，并让提案按项目可见。

#### Scenario: 项目会话提交
- **WHEN** 项目会话中 agent 整理项目或产品记忆
- **THEN** `generate_memory_doc` 提案携带 projectId（及可选 applicationId）即可提交，不要求 requirementId
- **AND** 提案记录所属项目与来源会话

#### Scenario: 项目按提案可见
- **WHEN** 项目记忆页查询待确认记忆
- **THEN** 能列出该项目全部会话生成的未决记忆提案
- **AND** 历史提案经回填后同样可见

#### Scenario: 技能闸门不变
- **WHEN** 项目未加载对应记忆技能时提交提案
- **THEN** 内核仍返回 `SKILL_NOT_LOADED`，提案不产生
