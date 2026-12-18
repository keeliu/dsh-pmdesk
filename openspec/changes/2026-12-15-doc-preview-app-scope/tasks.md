# 实施任务

- [x] 1. 规格增量：workbench-page-access 增加「应用范围文档预览的路径识别」需求与场景（本目录 specs/）
- [x] 2. 实现：project-docs.mjs `resolveDocPath` 在未提供 applicationId 且路径以「应用管理/<编码>/」开头时按 (project_id, code) 查询应用并重解析 docDirs；显式 applicationId 与编码未命中场景保持既有行为
- [x] 3. 测试：新增内核测试覆盖「应用范围路径不带 applicationId 的 /previews/doc 返回 200」「显式 applicationId + 全局路径仍拒绝（既有用例保持通过）」「编码未命中仍拒绝」
- [x] 4. 全量回归：跑通内核测试套件与 agent 测试套件，node --check 校验语法
- [ ] 5. 宿主重启后人工验收：知识库原文与记忆管理材料弹框原文正常显示；原型/流程图/说明书预览行为不变