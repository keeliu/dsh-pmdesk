# specification-publishing 增量

## MODIFIED Requirements

### Requirement: 说明书组装
系统 SHALL 使用 prd-assemble 说明书组装技能契约（与迭代说明书同一解析链）按「需求说明书章节契约」列出的章节顺序组装需求分析说明书，HTML 外壳遵循技能模板占位符契约；说明书 SHALL 在第一章输出复杂度档位、定级理由、裁剪项与 MVP 切片，并声明五层阅读顺序。

#### Scenario: 生成说明书
- **WHEN** 需求分析完成且原型已确认
- **THEN** 系统解析唯一可用文档技能（默认内置 prd-assemble）并生成说明书
- **AND** 标注版本号、生成时间、技能 slug 与技能版本
- **AND** 每个章节标注内容来源与更新时间

#### Scenario: 章节缺内容
- **WHEN** 任一必填章节为空
- **THEN** 系统拒绝生成正式版本
- **AND** 输出缺项清单

#### Scenario: 技能不可用
- **WHEN** 无可用文档技能（未绑定且内置技能停用）
- **THEN** 系统拒绝生成并返回技能不可用原因与候选列表
- **AND** 不使用硬编码模板绕过技能

#### Scenario: 档位与阅读顺序
- **WHEN** 分析版本包含 `complexity` 或 `methodology`
- **THEN** 第一章出现「复杂度与切片」段落，列出档位、理由、裁剪项与 MVP 切片
- **AND** 文档开头出现五层阅读顺序说明
- **AND** 迭代说明书输出同样的段落与说明

#### Scenario: 旧分析未定级
- **WHEN** 分析版本缺少复杂度字段
- **THEN** 说明书按「未定级，按标准档执行」输出该段落
- **AND** 不阻断组装与导出
