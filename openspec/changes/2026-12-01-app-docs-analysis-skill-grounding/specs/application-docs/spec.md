## ADDED Requirements

### Requirement: 应用文档上传类型
系统 SHALL 在应用管理的设计规范、产品基线、功能清单与操作手册文档区接受文本、Office 与图片文件，并在上传前按白名单校验；SVG 不接受。

#### Scenario: 上传图片
- **WHEN** 用户在设计规范区上传 `.png`、`.jpg`、`.jpeg`、`.gif` 或 `.webp` 文件且不超过 50 MB
- **THEN** 系统保存文件并返回相对路径、字节数与所属区
- **AND** 列表项标记该文件可预览

#### Scenario: 其它图片后缀
- **WHEN** 用户上传 `.svg` 或白名单外的后缀
- **THEN** 系统拒绝并返回 `DOC_TYPE_UNSUPPORTED`
- **AND** 错误信息列出当前允许的扩展名
- **AND** 不落盘任何文件

#### Scenario: 同名覆盖
- **WHEN** 新上传文件与已有文件同名
- **THEN** 旧文件复制到同目录 `.history` 下并返回备份相对路径
- **AND** 目标文件替换为新内容

### Requirement: 文档可预览与可读取区分
系统 SHALL 区分「可预览」（文本与图片）与「可读取为分析输入」（仅文本），列表同时返回两种标记。

#### Scenario: 列表标记
- **WHEN** 前端读取文档列表
- **THEN** 每个文件返回 `previewable` 与 `readable`
- **AND** 图片 `previewable` 为真、`readable` 为假
- **AND** 文本类两者为真，Word/Excel 两者为假（仅可预览转换）

#### Scenario: 首选文档选取
- **WHEN** 分析解析产品基线或设计规范
- **THEN** 只从可读取的文本文件中选择，不会选中图片
- **AND** 无文本文件时返回缺少文档，而非以图片代替

### Requirement: 文档图片预览
系统 SHALL 在统一预览页以原始图片形式展示图片文件，并与其它格式共用同一入口。

#### Scenario: 打开图片预览
- **WHEN** 用户对图片文件点击「预览」
- **THEN** 新标签页打开统一预览页，响应为原始字节且 `content-type` 为对应图片类型
- **AND** 不以附件下载
- **AND** 加载失败时显示明确原因

#### Scenario: 路径约束
- **WHEN** 预览请求的路径超出该项目工作区或所在范围目录
- **THEN** 系统返回路径越界错误
- **AND** 不读取工作区外文件
