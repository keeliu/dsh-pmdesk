# 变更提案：文档原文预览识别应用范围路径

## 动机

用户验收发现：在知识库源文档视图点击「原文」、在记忆管理「查看材料的弹框」点击「原文」，浏览器打开 `/previews/doc` 独立页面后返回 `{"error":"只允许读取当前范围的产品基线或设计规范目录下的文件","code":"PREVIEW_PATH_INVALID"}`。

复现路径（以「易服便利店」项目为例）：

- 点击的应用范围文档路径为 `应用管理/APP-0002/操作手册/前台收银操作手册.docx`；
- 客户端 `openSourceFile` 构造预览地址时只带 `projectId` 与 `path`，不带 `applicationId`（知识库原文、知识图谱文档节点、Wiki 引文、记忆管理材料弹框均走该入口）；
- 服务端 `resolveDocPath` 在未提供 `applicationId` 时按项目全局范围校验：`应用管理/<应用编码>/…` 不在全局允许目录内，抛 `DOC_PATH_NOT_ALLOWED`，API 层映射为 `PREVIEW_PATH_INVALID`。

交付物列表的原文入口正常，是因为 `docFilePath` 构造地址时带了 `applicationId`，服务端按应用范围校验通过。原型/流程图/需求说明书预览走 `/previews/artifact` 独立路由，不受影响，本次也不改动。

## 影响范围

| 能力 | 变更 |
| --- | --- |
| workbench-page-access | 文档预览路由（/previews/doc）在未提供 applicationId 时，按相对路径中的「应用管理/<应用编码>/」前缀识别应用范围并校验读取；显式提供 applicationId 时的既有严格校验保持不变 |

## 非目标

- 不修改 `/previews/artifact` 原型、流程图、需求说明书预览路由及其行为。
- 不修改客户端各预览入口的传参方式：由服务端单点识别，覆盖全部入口与浏览器直开地址。
- 不改变工作区逃逸路径（`../` 等）与全局范围路径的既有拒绝行为。
- 不改变显式 applicationId + 全局路径的既有拒绝行为（应用范围严格校验）。
- 不重启 DSH 宿主进程；不引入新的运行时依赖。