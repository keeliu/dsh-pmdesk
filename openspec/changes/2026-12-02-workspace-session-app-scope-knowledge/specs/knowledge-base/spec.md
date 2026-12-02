# knowledge-base 增量

## ADDED Requirements

### Requirement: 应用级记忆文档
系统 SHALL 允许产品基线与设计规范按应用维护独立记忆文档，项目级文档作为兜底。

#### Scenario: 整理应用文档
- **WHEN** 用户在项目记忆选择某个应用并点击「立即整理」
- **THEN** 系统按应用维度返回基线与设计规范的整理指令
- **AND** 生成的提案写入该应用目录下的对应文件

#### Scenario: 应用无专属文档
- **WHEN** 应用没有自己的基线或设计规范
- **THEN** 读取回落到项目级文档
- **AND** 返回结果标记 `resolvedFrom: 'project'` 与 `fallback: true`

#### Scenario: 应用画像
- **WHEN** 请求应用维度的记忆列表
- **THEN** 只返回产品基线与设计规范
- **AND** 项目画像仅存在于项目级

#### Scenario: 分析读取应用文档
- **WHEN** 需求分析涉及具体应用
- **THEN** `pmdesk_query kind=memory` 同时返回项目级文档与应用级文档
- **AND** 每个应用文档标明是否来自项目级兜底

### Requirement: 知识库产物分页设置
系统 SHALL 允许用户选择知识库产物列表的每页条数并跳转到指定页。

#### Scenario: 选择每页条数
- **WHEN** 用户把每页条数从 20 改为 50
- **THEN** 列表按 50 条重新加载并回到第 1 页

#### Scenario: 跳转页码
- **WHEN** 用户输入页码并确认
- **THEN** 列表加载该页数据
- **AND** 超出范围时收敛到有效页

## MODIFIED Requirements

### Requirement: 知识库页签统计
系统 SHALL 在完整结果集上统计各分类数量，页签计数不随当前分类变化。

#### Scenario: 切换页签
- **WHEN** 用户从「全部」切换到「原型」再切回
- **THEN** 各页签显示的数量始终一致
- **AND** 其它页签不会因为切换而变成 0

#### Scenario: 关键词筛选
- **WHEN** 用户输入关键词或选择产品经理、时间范围
- **THEN** 页签数量按筛选后的完整结果集统计
- **AND** 当前分类只影响列表内容，不影响统计口径
