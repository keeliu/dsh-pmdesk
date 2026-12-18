# workbench-page-access 增量

## ADDED Requirements

### Requirement: 应用范围文档预览的路径识别（P1）
系统 SHALL 在文档预览路由未提供 applicationId 时，识别文档相对路径中的「应用管理/<应用编码>/」前缀，按该项目下编码匹配的应用解析读取范围，使知识库原文、记忆材料原文等入口的应用范围文档能在独立页面正常显示；显式提供 applicationId 时 SHALL 保持既有应用范围严格校验。系统 SHALL 继续拒绝工作区逃逸路径与非允许目录路径，原型/流程图/说明书预览行为 SHALL 保持不变。

#### Scenario: 应用范围原文预览
- **WHEN** 用户在知识库源文档视图或记忆管理材料弹框点击应用范围文档（路径形如 应用管理/APP-0002/操作手册/前台收银操作手册.docx）的原文，预览地址不含 applicationId
- **THEN** 独立页面正常显示文档内容
- **AND** 读取范围限定为该应用的各文档目录，不出现 PREVIEW_PATH_INVALID 错误

#### Scenario: 显式范围仍严格
- **WHEN** 预览地址携带 applicationId 且路径不属于该应用的文档目录（如指向全局产品基线目录）
- **THEN** 系统拒绝读取并返回 DOC_PATH_NOT_ALLOWED 及 PREVIEW_PATH_INVALID 错误

#### Scenario: 编码未匹配
- **WHEN** 路径以「应用管理/<应用编码>/」开头但该编码在当前项目下不存在应用
- **THEN** 系统按全局范围校验并拒绝读取，返回 PREVIEW_PATH_INVALID 错误
- **AND** 不扩大读取范围

#### Scenario: 原型预览不受影响
- **WHEN** 用户点击原型、流程图或需求说明书的预览
- **THEN** 继续按 /previews/artifact 路由展示
- **AND** 本次修改不改变其行为