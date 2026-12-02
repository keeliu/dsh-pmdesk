## ADDED Requirements

### Requirement: 统一预览页

系统 SHALL 让所有产物、产物文件与知识库文档的「预览」都在新的浏览器页面中打开同一份内容，不再使用工作台内遮罩、弹框内嵌或会话侧栏。

#### Scenario: 点击预览即打开
- **WHEN** 用户在工作台、需求详情、知识库、迭代详情或交付物列表中点击任一「预览」
- **THEN** 浏览器在新标签页打开该文档的预览页
- **AND** 打开地址为同步 GET 链接，点击时立即发起，不先等待其它请求
- **AND** 新标签页被浏览器拦截时给出可读提示，而不是静默无反应

#### Scenario: 不存在遮罩与侧栏
- **WHEN** 用户浏览任一预览入口
- **THEN** 界面不出现工作台内全屏遮罩、弹框内嵌页面或「会话侧栏」「在侧栏打开」「本机浏览器」按钮
- **AND** 每个入口只保留「预览」一个查看动作

#### Scenario: 预览不写入数据
- **WHEN** 用户在预览页中查看 HTML、原型或流程图
- **THEN** 按产物原有交互响应
- **AND** 不产生真实数据写入

### Requirement: 预览格式转换

系统 SHALL 在同一预览体系中支持 HTML、Markdown、PDF、Word 与 Excel，按文件类型选择展示方式。

#### Scenario: 预览 HTML
- **WHEN** 预览说明书、迭代说明书、流程图、原型或分析版本
- **THEN** 页面展示该版本完整 HTML
- **AND** 目录、章节、图片与生成时一致

#### Scenario: 预览 Markdown
- **WHEN** 预览 Markdown 产物或文档
- **THEN** 系统将其渲染为 HTML 页面，包含标题、段落、列表、表格与代码块
- **AND** 原始标记字符不被直接展示
- **AND** 正文内容按原文转义，不注入脚本

#### Scenario: 预览 Word
- **WHEN** 预览 .docx 文档
- **THEN** 系统按段落、标题与表格顺序渲染为 HTML 页面
- **AND** 无法解析时展示原因与下载入口，不展示空白页

#### Scenario: 预览 Excel
- **WHEN** 预览 .xlsx 文档
- **THEN** 系统按工作表分别渲染表格
- **AND** 单元格文本保持原值
- **AND** 不要求保留样式、合并单元格或公式

#### Scenario: 预览 PDF
- **WHEN** 预览 .pdf 文档
- **THEN** 系统以内联方式返回 PDF，由浏览器阅读器打开
- **AND** 不触发文件下载

#### Scenario: 不支持的类型
- **WHEN** 预览其它类型文件
- **THEN** 系统返回说明页，标注不支持预览的类型并提供下载入口
- **AND** 不返回损坏文件或空白页

### Requirement: 预览不可用

系统 SHALL 在文件缺失、损坏或与记录不一致时返回明确原因，不返回降级占位。

#### Scenario: 文件缺失
- **WHEN** 预览的记录存在但磁盘文件已删除
- **THEN** 预览页显示「文件缺失」与对应记录信息
- **AND** 返回与原因匹配的 HTTP 状态

#### Scenario: 转换失败
- **WHEN** Word、Excel 或 Markdown 转换失败
- **THEN** 预览页显示失败原因
- **AND** 保留原文件下载入口

### Requirement: 预览安全

系统 SHALL 保证预览页不执行脚本、不加载外部资源，并限制文档访问范围。

#### Scenario: 内容安全策略
- **WHEN** 浏览器打开任一预览页
- **THEN** 响应带 `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'` 的内容安全策略
- **AND** 页面不加载外部脚本、样式、字体或图片

#### Scenario: 越界路径
- **WHEN** 预览请求指向项目工作区之外的路径
- **THEN** 系统拒绝请求
- **AND** 不返回任何文件内容
