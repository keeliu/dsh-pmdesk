# requirement-intake 增量

## ADDED Requirements

### Requirement: 附件上传登记
系统 SHALL 支持在需求澄清页与需求池「登记需求」弹窗上传附件：类型限 word（.doc/.docx）、pdf、ppt（.ppt/.pptx）、markdown（.md/.markdown）与 html（.html/.htm），单文件 SHALL 不超过 50MB 上限。附件 SHALL 存入知识库「需求原始材料」区并登记为源文档，与需求建立关联；登记失败 SHALL 使需求创建整体失败，不留孤儿文件。

#### Scenario: 澄清页上传附件
- **WHEN** 用户在需求澄清表单选择一份或多份支持类型的附件并提交
- **THEN** 需求创建成功且附件存入知识库需求原始材料区
- **AND** 附件与需求关联

#### Scenario: 登记弹窗上传附件
- **WHEN** 用户在需求池登记弹窗选择附件并提交
- **THEN** 同上：附件存档、登记源文档并与需求关联

#### Scenario: 类型与大小校验
- **WHEN** 用户选择不支持的类型或超过 50MB 的文件
- **THEN** 系统拒绝并提示支持类型与大小上限
- **AND** 不产生任何文件或需求记录

#### Scenario: 附件正文并入原始材料
- **WHEN** 附件为可提取正文的类型（word/pdf/pptx/md/html）
- **THEN** 系统抽取附件正文并按「附件《名称》正文」小节并入需求的原始材料
- **AND** 超长附件并入首段并注明截断

#### Scenario: 详情可见附件
- **WHEN** 用户打开带附件的需求详情
- **THEN** 文档汇总区列出附件名称、来源区、可否提取与上传时间
- **AND** 支持预览原文与下载
