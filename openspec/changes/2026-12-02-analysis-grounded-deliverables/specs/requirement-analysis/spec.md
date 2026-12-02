# requirement-analysis 增量

## ADDED Requirements

### Requirement: 分析交付结构与图表计划
系统 SHALL 在分析版本中保留原型与流程图可直接消费的结构：功能说明含字段、状态与交互，分析整体含图表计划，且下游生成动作按引用解析这些结构。

#### Scenario: 功能交付字段入库
- **WHEN** 模型提交的分析功能条目包含 `fields`、`states` 或 `interactions`
- **THEN** 系统按名称、类型、必填与说明归一化后写入分析版本
- **AND** 非法类型降级为「文本」而不是丢弃整条功能

#### Scenario: 图表计划入库
- **WHEN** 分析提交 `diagramPlan` 条目
- **THEN** 系统保留 `type`（business/function/dataflow/architecture/sequence）、`title`、`scenario` 与 `refs`
- **AND** 在分析右屏与工作台中可查看该计划

#### Scenario: 下游生成引用分析
- **WHEN** 原型功能或图表依据引用的名称无法在当前分析版本中解析
- **THEN** 系统拒绝生成并返回带定位的引用错误
- **AND** 不写入原型或流程图版本

## MODIFIED Requirements

### Requirement: 流程图技能化生成
系统 SHALL 按图表技能解析链生成流程图：项目绑定的 prd-visuals 与 archify 技能优先，缺失时降级为确定性渲染器并在产物与事件中明示；流程图为自包含 HTML，可在需求详情、知识库与工作台中预览。

#### Scenario: 技能可用
- **WHEN** 项目已启用 prd-visuals 与 archify 绑定
- **THEN** 系统按图表技能契约把功能流程映射为工作流图节点与边
- **AND** 生成可交互的自包含 HTML（内联 SVG、无脚本、无外部资源）
- **AND** 产物记录 renderer=archify 与技能版本

#### Scenario: 技能缺失降级
- **WHEN** 项目未绑定或停用了相关图表技能
- **THEN** 系统使用内置确定性渲染器生成步骤清单 HTML
- **AND** 产物记录 renderer=builtin 并标注降级原因

#### Scenario: 重新生成
- **WHEN** 用户对已存在流程图的分析版本触发重新生成
- **THEN** 系统按当前解析链重新渲染并更新产物
- **AND** 写审计与事件日志

#### Scenario: 空流程
- **WHEN** 分析版本没有功能流程步骤
- **THEN** 系统不生成流程图产物
- **AND** 详情与知识库显示流程空态

#### Scenario: 契约校验失败
- **WHEN** 流程数据无法映射为合法节点与边（如全部节点为空名）
- **THEN** 系统不产出损坏产物
- **AND** 登记失败原因并保留分析版本

#### Scenario: 分析版本过期
- **WHEN** 提案中的 `analysisVersion` 与当前最新分析版本不一致
- **THEN** 系统拒绝生成并返回 `ANALYSIS_VERSION_STALE`
- **AND** 提示重新读取分析后重试

#### Scenario: 依据引用无法解析
- **WHEN** `basis.refs` 中的 `functions:`、`flows:`、`rules:` 或 `integrations:` 引用在分析中不存在
- **THEN** 系统拒绝生成并返回 `FLOWCHART_BASIS_UNKNOWN`
- **AND** 错误信息列出无法解析的引用原文

#### Scenario: 分支与泳道
- **WHEN** 节点声明 `branch` 或 `lane`
- **THEN** 内置渲染器按泳道分组并按分支标签并列展示后续步骤
- **AND** 节点类型包含 data、actor、system 时使用对应视觉区分
