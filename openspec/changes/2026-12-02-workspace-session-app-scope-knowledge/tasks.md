# 任务

## 1 工作区与会话

- [x] 1.1 `workspace.mjs` 增加工作区后缀与 `sessionIdForProject`，需求会话 id 同步使用后缀
- [x] 1.2 `openProjectSession` 使用项目工作区会话 id；需求/项目会话接口返回 `cwd`
- [x] 1.3 设置 → 项目信息展示工作区（含未配置提示），`projectProfile` 返回 `workspacePath`

## 2 应用字段与流程

- [x] 2.1 `APPLICATION_TYPES` 枚举 + 创建/更新校验，旧 `platform`/`application` 迁移为空
- [x] 2.2 应用管理创建表单增加类型、说明；选中应用可编辑名称/类型/说明
- [x] 2.3 项目创建向导移除应用输入与提交；`syncApplicationsFromScope` 不再写类型
- [x] 2.4 分析确认自动登记 `applicationDesigns` 中的新应用，记录 `autoRegisteredApplications`

## 3 应用级记忆

- [x] 3.1 `project_memory_docs` 增加 `application_id` 与查询作用域
- [x] 3.2 `writeBaseline`/`writeMemoryDoc` 支持应用维度；文件落到应用目录
- [x] 3.3 `listMemory`/`readMemory`/预览/refresh 支持 `applicationId` 与项目级兜底标记
- [x] 3.4 `memorySnapshot` 返回应用级文档；系统提示与技能说明应用优先、项目兜底
- [x] 3.5 项目记忆界面增加作用域切换（项目/应用），显示兜底状态

## 4 知识库

- [x] 4.1 修正 `listDeliverables` 统计口径：先全量统计再按分类过滤
- [x] 4.2 产物列表每页条数选择（10/20/50/100）与页码跳转；`Pager` 向后兼容

## 5 验证

- [x] 5.1 单测：工作区会话 id、应用类型校验、应用级记忆与兜底、统计口径
- [x] 5.2 `npm test`、agent 权限测试与 `node --check` 全绿
- [ ] 5.3 重启 DSH 后核对三类会话 cwd、设置展示、应用编辑、知识库页签与分页
