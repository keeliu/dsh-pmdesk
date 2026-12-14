# change-control 增量

## ADDED Requirements

### Requirement: 审计明细分页
系统 SHALL 为项目审计明细提供分页查询与分页展示，交互与知识库列表分页一致。

#### Scenario: 分页查询
- **WHEN** 客户端请求项目审计明细并携带 limit 与 offset
- **THEN** 服务端按创建时间倒序返回当前页记录
- **AND** 响应包含同筛选条件下的总数 total、当前 limit 与 offset

#### Scenario: 筛选与分页组合
- **WHEN** 用户按动作类型筛选审计
- **THEN** 分页在该筛选条件下进行，筛选变化后重置到第 1 页
- **AND** total 统计与筛选条件一致

#### Scenario: 越界参数
- **WHEN** limit 或 offset 超出允许范围
- **THEN** 服务端将其收敛到默认值或上限，不报错

#### Scenario: 分页交互
- **WHEN** 用户打开审计面板
- **THEN** 显示当前页记录、总数与页码控件
- **AND** 每页条数可选 10/20/50/100，选择被记住并在下次打开时沿用
