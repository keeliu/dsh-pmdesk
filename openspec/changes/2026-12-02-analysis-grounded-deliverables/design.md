# 设计：分析驱动的原型与流程图

## 决策

### D1 分析版本作为单一上游

原型与流程图不再接受「自由创作」，两者都以当前需求的最新分析版本为输入：

- `generate_prototype`、`generate_flowchart` 载荷新增 `analysisVersion`；与 `latest('requirement_versions')` 不一致时返回 `ANALYSIS_VERSION_STALE`，提示重新读取分析。
- 引用校验在服务端完成，不依赖模型自觉：页面功能按名称匹配 `applicationDesigns[].functions[].name`；图表 `basis.refs` 支持 `functions:<名>`、`flows:<名>`、`rules:<名>`、`integrations:<名>` 前缀，解析失败返回 `PROTOTYPE_FUNCTION_UNKNOWN` / `FLOWCHART_BASIS_UNKNOWN`。

### D2 分析结构只加可选字段，旧数据兼容

`functions[]` 新增字段全部可选；分析入库时做归一化（`normalizeAnalysis`）：

- `fields[]`：`{name, type, required, note}`，名称必填，类型限 `文本|数字|日期|枚举|金额|附件|布尔`。
- `states[]`：`{name, description}`，名称必填。
- `interactions[]`：非空字符串。
- `diagramPlan[]`：`{type, title, scenario, refs[]}`，`type` 取 `business|function|dataflow|architecture|sequence`。

旧分析仍可生成产物，但原型页面功能缺少说明/字段时返回 `PROTOTYPE_ANALYSIS_INCOMPLETE`，提示先在分析中补齐。

### D3 原型页面继承分析功能

页面 `functions` 每项允许字符串或对象：

- 字符串：按名称在分析中查找，补全 `description/fields/states/interactions`。
- 对象：以页面给出的值为先，缺省项从分析同名功能补全。

渲染器按功能输出说明、字段表、状态矩阵（默认/空/加载/错误/无权限，取自页面或分析声明）与交互清单；仅当分析同样缺失时显示「分析未提供字段」。

### D4 流程图节点扩展与分支渲染

节点字段：

| 字段 | 取值 | 说明 |
|---|---|---|
| `kind` | start/step/decision/end/data/actor/system | 决定配色与形状 |
| `branch` | 字符串 | 判断节点的分支标签，如「有可用券 / 无可用券」 |
| `lane` | 字符串 | 所属角色或系统，用于泳道标记 |
| `note` | 字符串 | 补充说明 |

内置渲染器把连续同 `lane` 节点归为一段泳道；判断节点后若存在 `branch`，分支步骤按 `branch` 分组渲染为并列子列（CSS grid，无脚本）。业务/架构/数据流/时序仍优先使用技能 HTML，缺 HTML 时拒绝（保持现有 `FLOWCHART_RENDERER_REQUIRED`），但 basis 必须先通过分析引用校验。

### D5 失败信息可行动

所有新增拒绝码都带定位信息（哪个页面、哪条功能、哪个 ref），系统提示要求模型原样转述并给出补齐建议，避免「生成失败」黑盒。

## 风险

| 风险 | 处理 |
|---|---|
| 模型一次性给出大量字段导致提案过大 | 载荷上限沿用现有 2MB；字段表只做名称/类型/必填/说明四项 |
| 分支渲染在窄屏拥挤 | 分支子列使用 `grid-template-columns: repeat(auto-fit, minmax(180px, 1fr))` |
| 旧测试依赖字符串 functions | 归一化保持字符串输入合法，测试只新增断言 |
