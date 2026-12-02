# 设计与技术决策

## D1 知识库材料：一个只读接口供页面与助手共用

新增 `GET /pmdesk/api/projects/:id/knowledge`（`?text=1` 时附正文），由 `services/knowledge.mjs` 组装：

- `uploads`：复用 `listUploadedDocs` 扫描产品基线、设计规范、功能清单、操作手册四个目录（全局 + 各应用），每条含 `{ name, relPath, section, sectionLabel, applicationId, applicationName, ext, bytes, updatedAt }`。
- `shipped`：状态为「全国推广中」「已关闭」或已填 `releasedAt` 的需求，附 `resolveRequirementDocs` 解析出的需求文档；材料口径与「完成」统计一致。
- `baseline`：识别 `产品基线/产品基线-*.md` 中最新的一份，给出名称、更新时间与字节数。
- `pending`：`proposals` 表中 `action = 'publish_baseline'`、`status = 'pending'` 且 `payload_json` 含当前 `projectId` 的草稿，输出 `{ id, summary, name, createdAt, basisCount }`。
- `stats`：上传数、应用数、已上线需求数、待确认数，页面卡片直接使用。
- 正文提取：md / markdown / txt / html / json / csv 直接读 UTF-8；docx 用 `fflate` 解压 `word/document.xml` 去标签、段转行；xlsx 解压 `xl/sharedStrings.xml` 与工作表 XML 拼接单元格文本。单文件截断 70k 字符、单次响应截断 200k 字符并标注 `truncated`；解析失败返回 `extractError`，不阻断列表。
- `fflate` 由 `docx` 传递依赖引入，提升为内核直接依赖（本地已安装，无需联网）。

## D2 项目级知识会话：复用 Agent bundle 的会话机制

需求会话解决「一个需求一次对话」，产品基线与项目知识是项目级任务，故新增项目会话：

- `POST /pmdesk/api/session/project/open` `{ projectId }` → 会话 id 固定为 `pmdesk-project-<projectId>`，工作目录为项目工作区根目录，重复调用复用同一会话。
- `POST /pmdesk/api/session/project/say` `{ projectId, text }` → 向该会话追加一条用户消息，返回 `accepted`。
- `composeAgent` 按会话 id 前缀选择提示段：需求会话维持现状；项目会话使用「知识库维护」提示段（读取材料 → 总结基线 → 只能通过 `publish_baseline` 提案落盘，不写业务数据）。
- 宿主重启后，`agent/created` 对 `pmdesk-project-*` 会话同样补挂工具与提示，避免恢复会话丢能力。
- 知识库页「生成产品基线」先 `open` 再 `say` 固定指令，页面只提示「已交给助手生成」，不轮询模型输出；生成结果通过待确认提案回到页面。

## D3 产品基线提案：确认后才落盘

- 封闭动作清单新增 `publish_baseline`，payload 固定 `{ projectId, name?, content, basis: string[] }`，`requirementId` 可为空；`repo.createProposal` 已支持空需求，`applyProposal` 已按 `payload.projectId` 解析项目。
- 内核注册该动作：校验角色具备 `project.edit`、`content` 非空、`name` 只取文件名；默认名 `产品基线-YYYY-MM-DD.md`；调用 `saveProjectDoc(section = 'baseline')`，同名覆盖前写入 `.history/`；写事件 `baseline-published` 与审计 `baseline.publish`。
- 页面待确认卡片按钮直接调用既有 `POST /proposals/:id/apply` 与 `/discard`；确认前磁盘无新文件，符合「提案确认闸门」。
- 生成后的基线文件同时出现在知识库「功能清单」页签（沿用现有映射），并在产品基线卡展示为最新基线。

## D4 上传上限：50 MB，宿主请求体同步放宽

- `DOC_UPLOAD_LIMIT = 50 * 1024 * 1024`，错误文案与前端提示同步改为 50 MB。
- 上传体是 JSON + base64（膨胀约 4/3），50 MB 文件约 67 MB 请求体，宿主 `readBody` 上限由 64 MB 提到 96 MB；不引入分片上传。
- 服务端解码后按字节数校验，避免 base64 长度误判；前端仍先做一次 50 MB 预检，减少无效请求。

## D5 迭代详情看板：扩展现有详情接口，不新建聚合页

- 扩展 `iterationDetail`（`services/iterations.mjs`）返回值，保持既有字段兼容：
  - `metrics`：`capacityDays / plannedDays / utilization / usedDays / totalDays / progress / doneCount / completionRate`；完成口径为「全国推广中 + 已关闭」；进度按迭代起止日期已过天数计算。
  - `coverage`：`analysis / prototype / spec` 三项 `{ done, total, pct }`；分析看 `requirement_versions` 是否存在，原型看 `prototypes.status = 'confirmed'`，说明书看 `iteration_specs` 是否已发布且未失效。
  - `statusDistribution`：按 0–13 阶段顺序分组，挂起单列，已丢弃不计入。
  - `milestones`：合并每条需求里程碑计划与实际，输出 `{ requirementId, code, title, field, label, planDate, actualDate, state }`（`done / overdue / pending`），按日期升序，最多 50 条。
  - `blockers`：停滞超过 7 天（高）、状态为挂起（高）、计划里程碑逾期（中）、迭代结束日期已过（高），每条含 `type / level / code / title / detail / requirementId / since`。
  - `requirements` 行补 `ownerName / productManager / priority.grade / milestoneSummary / coverage{analysis,prototype} / openSuggestions`。
- 新增 `POST /projects/:id/iterations/:id/milestones` `{ requirementIds, field, date }`：校验字段属于六个里程碑键、日期合法、需求属于该迭代；逐条调用 `setRequirementMilestones`，返回 `{ succeeded, failed, results }`；已发布迭代返回 409。
- 前端 `IterationDetailPage` 按截图层级重排：页头操作组、四张指标卡、状态分布与里程碑双栏、阻塞项、可勾选需求表、说明书版本表、基本信息与角色折叠卡；表格与按钮沿用需求池的表格样式与 `C` / `T` 令牌。

## D6 命名统一：输出物 → 知识库

- 顶部导航、页面标题、空态提示与生成说明书成功提示统一使用「知识库」；路由 key 与接口路径不变，避免链接与既有测试失效。
- 知识库页顶部新增产品基线卡：左侧材料计数与最新基线，右侧「生成产品基线」「刷新」。

## 未决问题

- 项目会话的模型选择暂沿用宿主默认模型；后续如需按项目指定模型，再扩展 `project_sessions` 记录。
- PDF 不在上传白名单，暂不提供文本提取；如后续开放 PDF 上传，再评估解析方案。
