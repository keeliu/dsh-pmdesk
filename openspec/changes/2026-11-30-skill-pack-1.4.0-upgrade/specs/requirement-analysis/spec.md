# requirement-analysis 增量

## ADDED Requirements

### Requirement: 复杂度分档与五层方法
系统 SHALL 在分析版本中记录复杂度档位（轻量 `light` / 标准 `standard` / 完整 `full`）、定级理由、裁剪项与五层方法论结论；分析提案未提供档位时 SHALL 按标准档记录并标注「未定级」；档位为完整时 SHALL 要求五层结论与 MVP 切片齐全。右屏与需求说明书 SHALL 展示档位、理由、裁剪项、五层摘要与 MVP 切片。

#### Scenario: 提交定级分析
- **WHEN** 分析提案包含 `complexity.level`、`complexity.reason` 与 `methodology`
- **THEN** 版本记录保存档位、理由、裁剪项与五层结论
- **AND** 右屏「复杂度与切片」卡片显示档位徽章、理由、五层摘要、MVP 切片与用户故事/影响地图计数

#### Scenario: 未定级兼容
- **WHEN** 旧会话或旧客户端提交的分析提案没有 `complexity`
- **THEN** 系统按 `standard` 存档，理由记为「未定级，按标准档执行」
- **AND** 右屏与说明书显示「未定级」，不拒绝提案

#### Scenario: 非法档位
- **WHEN** 提案的 `complexity.level` 不在 `light / standard / full` 内
- **THEN** 系统拒绝生成分析版本
- **AND** 返回错误码 `COMPLEXITY_INVALID` 与允许的档位

#### Scenario: 完整档缺项
- **WHEN** 档位为 `full` 但五层结论存在空项或 `mvp_slice` 为空
- **THEN** 系统拒绝生成分析版本
- **AND** 返回错误码 `COMPLEXITY_INCOMPLETE` 与缺失项清单

#### Scenario: 说明书体现档位与阅读顺序
- **WHEN** 生成需求说明书或迭代说明书
- **THEN** 第一章输出复杂度档位、定级理由、裁剪项与 MVP 切片
- **AND** 文档开头声明五层阅读顺序（第 1 章战略/范围、第 2 章范围/主链路、第 3 章结构/框架/表现、第 4 章系统承接）

#### Scenario: 历史版本不回写
- **WHEN** 升级前已确认的分析版本缺少档位字段
- **THEN** 系统保持版本原样，不补写、不重算
- **AND** 展示时按「未定级」处理
