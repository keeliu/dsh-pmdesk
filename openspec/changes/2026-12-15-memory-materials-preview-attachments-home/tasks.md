# 实施任务

## project-memory

- [x] `api.mjs`：新增 `GET /projects/:pid/memory/:kind/materials`（复用 `materialsFor`，未知 kind 400，parts[4]==='materials'）
- [x] `client.js`：记忆卡片操作行显示「查看材料（N）」；新增 `MemoryMaterialsModal`（列表/原文预览/下载/无材料提示）
- [x] kernel 测试：材料清单路由（有材料/无材料/未知 kind），断言数不低于基线

## page-annotation

- [x] `client.js`：全部 HTML 产物主预览入口加 `annotated: true`（交付物视图、需求详情产物区、最新说明书、迭代说明书、产物卡片）
- [x] `client.js`：原「标注版」次级按钮改为「原版」（不带 annotated 标志）
- [x] 回归：标注副本缺失回退原版（内核既有行为），导出下载不变

## requirement-intake

- [x] `project-docs.mjs`：`UPLOAD_EXT` 增加 `.ppt`/`.pptx`；`UPLOAD_SECTIONS` 增加 `materials: '需求原始材料'`
- [x] `db.mjs`：新增 `requirement_docs` 表迁移
- [x] `repo.mjs` / `api.mjs`：`POST /projects/:pid/requirements` 接受 `attachments`（逐份保存+关联+抽取并入 sourceText+logEvent+类型门禁）
- [x] 需求详情聚合透出附件清单（名称/来源区/可否提取/时间）
- [x] `client.js`：澄清页与登记弹窗附件区（多选/移除/50MB 校验/base64 随创建请求上传）；需求详情文档汇总区附件列表（原文/下载）
- [x] kernel 测试：附件创建需求（详情含附件、正文并入、类型/大小校验、requirement_docs 行、中途失败无残留）

## requirement-clarification

- [x] `pmdesk-agent/index.js`：提示词规则补充「澄清前读附件正文（pmdesk_read_doc），不可提取以文件名作出处」；`pmdesk_query` 当前需求透出 attachments
- [x] `prd-discovery` SKILL.md 补充附件读取步骤
- [x] agent 测试：规则 17 与 prd-discovery 内容的附件读取断言

## knowledge-base

- [x] `knowledge.mjs`：`EXTRACTABLE_EXT` 增加 `.pptx`；新增 `pptxText`（slideN.xml 按序收集 a:t）；`.ppt` 不可提取
- [x] kernel 测试：pptx 抽取、ppt 仅登记、类型拒绝清单含新扩展

## workbench-home

- [x] `client.js` `OverviewPanel` 视觉重构：KPI 卡（大数值/状态色/色条/hover）、当前迭代进度（分段色+百分比）、风险卡片化、动态时间线、摘要分节+近7天徽章
- [x] 不改变 `/overview` 接口与分区结构

## 全量验证

- [x] kernel 全量测试 402/402 绿（基线 396）与 agent 全量测试 34/34 绿（基线 32）
- [ ] e2e 空库 1 条已知失败不变；不重启 DSH 进程（宿主重载后由用户手工验证：材料查看、标注版主预览、附件上传提取、首页样式）
