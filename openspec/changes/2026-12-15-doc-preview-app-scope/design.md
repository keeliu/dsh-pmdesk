# 设计：文档原文预览的应用范围路径识别

## 决策 1：服务端单点修复，客户端零改动

`resolveDocPath` 是所有文档读取入口（`/previews/doc`、`/docs/content`、`/docs/file`）共用的范围校验函数，而触发 bug 的客户端入口有多个（知识库原文、知识图谱文档节点、Wiki 引文、记忆管理材料弹框）。在 `resolveDocPath` 内做范围识别，一处覆盖全部入口，也覆盖用户直接复制到浏览器打开的历史地址，无需逐个调用点补传 `applicationId`。

## 决策 2：仅在未提供 applicationId 时按路径推断

`applicationId` 为空（缺省）且规范化相对路径以 `应用管理/<应用编码>/` 开头时，用 `(project_id, code)` 查询 applications 表；命中则按该应用重新解析 `docDirs`，其后节点内校验、存在性校验沿用既有逻辑。显式提供 `applicationId` 时不做任何推断——既有测试「docs routes honour the app scope」要求「显式应用范围 + 全局路径」仍返回 `DOC_PATH_NOT_ALLOWED`，保持严格语义不变。推断只放宽「未声明范围」的场景，不扩大任何已声明范围的读取面。

备选方案：在各客户端调用点补传 `applicationId`——需改 5 处以上调用点，且无法修复用户已打开的既有地址与其它历史链接，弃用。

## 决策 3：编码未命中应用时保持全局校验

推断查询不到该应用（应用已删除、编码笔误）时回落全局范围校验，路径仍不落在允许目录内则按既有语义拒绝（`DOC_PATH_NOT_ALLOWED` → `PREVIEW_PATH_INVALID`），不新增错误码、不扩大读取面。备选方案是返回 `APPLICATION_NOT_FOUND`，但会改变既有接口契约，无收益。

## 决策 4：范围切换不影响已算出的安全判据

两种范围的 `workspace` 相同（应用范围仅是 `base` 与 `dirs` 不同），推断前先完成逃逸校验（`relative.startsWith('..')`）与规范化，推断后只重算 `allowed` 目录集合，路径解析结果保持一致。

## 决策 5：不触碰原型预览路由

`/previews/artifact/:kind/:id`（原型、流程图、说明书，含 annotated 标注层）与本次修改的 `previews/doc` 分支在 API 路由中相互独立；改动仅在 `project-docs.mjs` 的 `resolveDocPath` 内发生，原型预览行为不变（用户红线：修复时不得改到原型预览相关功能）。

## 风险与缓解

- **跨应用误读**：推断按「应用管理/<编码>」把读取范围收紧到该应用的六个子目录；全局目录（产品基线、设计规范等）路径不触发推断，仍按全局校验。
- **同项目编码重复**：`applications` 按 `(project_id, code)` 查询取首行，与 `docDirs` 既有行为一致。
- **历史地址与旧列表数据**：推断对路径本身生效，不依赖列表数据是否携带 applicationId，旧列表的原文按钮同样修复。