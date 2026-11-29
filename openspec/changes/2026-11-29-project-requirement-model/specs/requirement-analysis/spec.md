## ADDED Requirements

### Requirement: 分析结构化字段

系统 SHALL 在分析版本中保存结构化字段：业务场景、业务流程说明、流程步骤、应用改动、功能点、非功能需求、假设、风险、开放问题；字段与 `04-analysis.json` 契约一致，中文键与平铺结构均可被归一化接收。

#### Scenario: 写入分析字段
- **WHEN** 会话提交一份包含业务场景、流程说明与功能点的分析
- **THEN** 系统把字段写入 `analysis_fields_json` 并生成新的分析版本
- **AND** 中文键（如「业务场景」「功能清单」）按别名归一为契约字段名

#### Scenario: 应用改动类型
- **WHEN** 分析中记录某应用的改动
- **THEN** 系统校验 `changeType` 属于 `new`、`modify`、`extend`、`retire`
- **AND** 非法值返回 `ANALYSIS_CHANGE_TYPE_INVALID` 并指出条目

### Requirement: 功能点清单

系统 SHALL 为每条普通需求维护功能点列表，每个功能点分配 `FUN-<项目号>-<四位流水号>`，名称为动宾短语且不得与需求标题相同或为其截断。

#### Scenario: 功能点编号连续
- **WHEN** 用户连续新增功能点
- **THEN** 系统按项目流水号递增分配 `FUN-` 编号
- **AND** 删除的功能点不回收编号

#### Scenario: 功能名不合规
- **WHEN** 功能点名称与需求标题完全相同，或长度少于 2 个字符
- **THEN** 系统拒绝并返回 `FUNCTION_NAME_INVALID`
- **AND** 不写入任何功能点

### Requirement: 功能点与文档关联

系统 SHALL 记录功能点与流程图、界面原型、说明书的关联，关联保存在 `function_docs`；当被关联的文档被删除或版本失效时，关联标记为 `stale` 或 `missing_at`，但记录不删除。

#### Scenario: 建立关联
- **WHEN** 分析确认后生成流程图或原型
- **THEN** 系统为每个功能点写入 `function_docs` 记录，含 `doc_kind`、`doc_id` 与章节锚点
- **AND** 功能点详情可反查其文档

#### Scenario: 文档失效
- **WHEN** 被关联的流程图或原型被删除
- **THEN** 对应关联写入 `missing_at`
- **AND** 需求详情在功能点区块提示「关联文档缺失」，不阻断其他操作

#### Scenario: 功能点编号迁移
- **WHEN** 功能点编号发生变更
- **THEN** 系统在 `function_id_history` 保留旧号到新号的映射
- **AND** 历史 `function_docs` 记录不改写
