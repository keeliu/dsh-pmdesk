# prototype-workbench 增量

## MODIFIED Requirements

### Requirement: 原型生成
系统 SHALL 以已确认的分析版本为唯一内容来源，为每个页面生成可独立打开的自包含 HTML 原型，覆盖默认、空、加载、错误与无权限状态，并展示功能说明、字段、状态与交互。

#### Scenario: 生成页面
- **WHEN** 用户确认页面清单
- **THEN** 系统生成各页面 HTML 与索引页
- **AND** 页面之间通过导航建立可点击跳转

#### Scenario: 页面功能来自分析
- **WHEN** 页面功能名与分析版本中的功能名一致且页面未提供说明、字段或状态
- **THEN** 系统从分析同名功能继承 `description`、`fields`、`states` 与 `interactions`
- **AND** 渲染器输出功能说明、字段表、状态矩阵与交互清单

#### Scenario: 页面功能与分析不一致
- **WHEN** 页面引用的功能名不在当前分析版本的任一应用功能中
- **THEN** 系统拒绝生成并返回 `PROTOTYPE_FUNCTION_UNKNOWN`
- **AND** 指出页面名与无法解析的功能名

#### Scenario: 分析版本过期
- **WHEN** 提案中的 `analysisVersion` 与当前最新分析版本不一致
- **THEN** 系统拒绝生成并返回 `ANALYSIS_VERSION_STALE`
- **AND** 不写入原型版本

#### Scenario: 分析缺少交付字段
- **WHEN** 页面功能在分析中既无说明也无字段与状态
- **THEN** 系统拒绝生成并返回 `PROTOTYPE_ANALYSIS_INCOMPLETE`
- **AND** 提示先补齐分析再生成原型

#### Scenario: 状态覆盖不全
- **WHEN** 某页面缺少空态或错误态
- **THEN** 系统在检查结果中标记
- **AND** 要求补齐后重新生成
