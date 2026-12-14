# page-annotation 增量

## ADDED Requirements

### Requirement: 标注副本生成
系统 SHALL 在内核生成的说明书、原型页、流程图与迭代说明书 HTML 产物写出时，同步在相同目录生成 `<原文件名>.annotated.html` 标注副本；原件内容与路径不被修改；标注副本 SHALL 不登记为独立产物行。缩略图、PDF 中间页、分析只读视图、Markdown 预览渲染页与 Wiki 页面 SHALL 不生成标注副本。

#### Scenario: 四类产物生成副本
- **WHEN** 内核写出说明书、原型页、流程图或迭代说明书的 HTML 文件
- **THEN** 同目录生成对应的 `.annotated.html` 副本
- **AND** 副本内含标注运行时与标注数据块，原件内容保持不变

#### Scenario: 副本不进入产物清单
- **WHEN** 标注副本随产物写出
- **THEN** `output_files` 不新增该副本行
- **AND** 既有产物下载、上传与预览路径不受影响

#### Scenario: 排除物不生成
- **WHEN** 内核生成缩略图、PDF 中间页或渲染 Markdown 预览
- **THEN** 系统不为其生成标注副本
- **AND** Wiki 页面与已归档历史产物不生成标注副本

#### Scenario: 副本写失败不阻断原件
- **WHEN** 标注副本写入失败
- **THEN** 原件产物照常写出并登记
- **AND** 系统记录 `page-annotation-failed` 事件供排查

### Requirement: 标注注入契约
系统 SHALL 按下列契约向 HTML 注入标注层：`<html>` 元素增加 `data-anno-page-id` 与标注工具属性；`</body>` 前插入 `__ANNOTATIONS__` JSON 数据块与 `__ANNOT_RUNTIME__` 运行时脚本，首尾带 `<!-- page-annotator:start/end -->` 标记。数据块 SHALL 含 `schemaVersion: 1.0`、`pageId`、`sourceMode: 'existing'` 与 `annotations` 数组。注入 SHALL 幂等；对已注入页面强制重注入时 SHALL 保留既有标注数据。

#### Scenario: 首次注入结构完整
- **WHEN** 对未注入的原件执行注入
- **THEN** 输出包含页面标识属性、标注数据块与运行时脚本
- **AND** 数据块 schemaVersion 为 1.0、sourceMode 为 existing、pageId 与页面标识一致
- **AND** 注入区由成对的 start/end 标记包裹

#### Scenario: 重复注入幂等
- **WHEN** 对已含标注层的页面再次注入且未要求强制
- **THEN** 系统原样返回、不追加第二份运行时或数据块

#### Scenario: 强制重注入保留标注
- **WHEN** 对已含标注的页面以强制模式重注入
- **THEN** 既有 `__ANNOTATIONS__` 中的标注条目被保留
- **AND** 运行时与数据块位置按契约重新整理

#### Scenario: 结构异常告警
- **WHEN** 待注入页面缺少 `</body>` 闭合标签或带有限制内联脚本的 CSP 声明
- **THEN** 系统返回告警信息且不阻断生成
- **AND** 告警随质检报告呈现

### Requirement: 标注版预览
系统 SHALL 支持经既有预览入口携带 `annotated` 标志，将指定 HTML 产物的标注版写入预览目录并返回其相对路径；标注版预览 SHALL 以独立页面打开。该能力 SHALL 不新增 API 路由。

#### Scenario: 请求标注版预览
- **WHEN** 客户端对 HTML 产物发起带 `annotated` 标志的预览请求
- **THEN** 系统在预览目录写出 `<原名称>.annotated.html` 并返回其相对路径
- **AND** 页面含标注运行时，可在宿主中以独立页面打开

#### Scenario: 原有预览不回归
- **WHEN** 客户端发起不带 `annotated` 标志的预览请求
- **THEN** 系统行为与既有预览完全一致
- **AND** 导出与下载路径不改变

### Requirement: 标注完整性校验
系统 SHALL 在质检规则中对 HTML 产物校验标注副本：副本存在、含运行时脚本与初始化标记、数据块可解析、pageId 与页面标识一致、标注条目含 `id` 与 target 定位信息。校验失败 SHALL 计入质量问题，警告 SHALL 附入质检报告；校验不阻断产物生成。

#### Scenario: 校验通过
- **WHEN** 标注副本结构完整且数据块可解析
- **THEN** 该检查项通过，无新增质量问题

#### Scenario: 校验失败计入质检
- **WHEN** 副本缺失、数据块不可解析或标注条目缺少 `id` / target 定位
- **THEN** 该产物对应质检检查项判为不通过并计入质量问题
- **AND** 警告项（如缺少 category 或外部资源引用）附入质检报告

#### Scenario: 校验不阻断生成
- **WHEN** 质检发现标注副本问题
- **THEN** 原件产物与生成流程照常完成
- **AND** 问题在质检报告与后续评审中可见
