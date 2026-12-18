# knowledge-base 增量

## ADDED Requirements

### Requirement: 上传与抽取类型扩展
系统 SHALL 支持登记 .ppt 与 .pptx 源文档：pptx SHALL 按幻灯片顺序抽取正文（a:t 文本），ppt 二进制 SHALL 仅登记文件名并标注不可提取正文。新类型 SHALL 走既有源文档登记、索引与分块链路。

#### Scenario: pptx 登记并抽取
- **WHEN** 用户上传 .pptx 文件
- **THEN** 源文档登记成功并按幻灯片顺序抽取正文进入索引
- **AND** 抽取正文包含各页幻灯片文本

#### Scenario: ppt 仅登记
- **WHEN** 用户上传 .ppt 二进制文件
- **THEN** 源文档登记成功但标注不可提取正文
- **AND** 不参与正文分块与引用匹配

#### Scenario: 类型校验保持
- **WHEN** 用户上传扩展名不在支持清单的文件
- **THEN** 系统拒绝并返回支持类型清单
