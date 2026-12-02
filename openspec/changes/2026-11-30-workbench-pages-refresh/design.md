# 设计与技术决策

## D1 需求池列表：服务端补列，前端只做展示与筛选

`requirementRows` 是唯一的需求列表读模型，直接在其上补齐列，不在客户端二次拼装：

- `productManager`：取 `roleNames.pm`；为空显示「—」。
- `involvedApps`：解析 `involved_apps_json`，保留 `{ name, kind }`，`kind === 'external'` 用琥珀色标签，其余用品牌色。
- `openSuggestions`：`suggestions` 表中状态属于「待处理 / 处理中 / 不采纳待确认」的条数，按 `requirement_id` 聚合。
- `updatedAt`：直接取 `requirements.updated_at`。
- 新增 `app` 筛选：对 `involved_apps_json` 做 `LIKE '%"name"%'`，与应用名称精确匹配后再由前端展示。

每页 20 条由服务端 `limit/offset` 完成；表头、行高、分隔线与空态沿用现有 `C`/`T` 令牌，表格容器使用 `card` 样式，行悬停用 `onMouseEnter/Leave` 切换 `layer2` 背景。

## D2 输出物中心：一个读模型，四种来源

`listDeliverables` 保持「投影」定位，新增两类来源与三个查询参数：

- 参数：`category`（all / flowchart / prototype / spec / feature-list / manual / other）、`pm`、`from`、`to`、`page/pageSize`。服务端维护 `CATEGORY_KINDS` 映射，客户端只传 `category`。
- 上传文档：扫描项目全局与各应用的文档目录（产品基线、设计规范、功能清单、操作手册），映射为 `feature-list`（产品基线 + 功能清单）、`manual`、`design`（归入「其它」）三类条目；条目携带 `doc: { applicationId, relPath, section, previewable }`，预览走 `/projects/:id/docs/file`。
- 每类条目的 `productManager` 取自所属需求 `roles_json.pm` 对应的用户名称；上传文档无需求时为「—」。
- 响应固定返回 `counts`（七个页签的数量）与 `options`（迭代、产品经理），客户端切换页签不重新拉选项。
- 排序：更新时间倒序；分页 20 条。

## D3 文档上传：文本直传，大小有界

- 新接口 `POST /projects/:id/docs/upload`，JSON 体 `{ section, applicationId?, name, contentBase64 }`。
- `section` 仅接受 `baseline / design / functions / manual`；`name` 去路径分隔符与 `..`，只取文件名；同名文件覆盖前先写入 `.history/`。
- 单文件上限 50 MB（`contentBase64` 解码后，宿主请求体上限同步放宽到 96 MB），超限返回 `DOC_TOO_LARGE`；扩展名限定为 md / markdown / txt / html / htm / json / csv / docx / xlsx，其余返回 `DOC_TYPE_UNSUPPORTED`。
- 全局上传落在项目工作区根目录对应文件夹；应用上传落在 `应用管理/<应用编号>/<文件夹>`。
- 写操作按 `project.edit` 校验，写入审计 `project.doc.upload`。上传仅登记文件与更新时间，不解析正文。

## D4 项目画像与应用同步

- `projectProfile` 已包含 `systemScope`、`enterpriseScope`、`conventions`，本次只补前端编辑入口与空值归一（缺省返回 `{ platforms: [], applications: [], modules: [], excluded: [], notes: '' }` 等），避免界面出现 `{}`。
- `updateProjectProfile` 保存成功后调用 `syncApplicationsFromScope(projectId, systemScope, actor)`：
  - 平台写入 `applications.type = 'platform'`，应用写入 `type = 'application'`；名称已存在则跳过；编号由既有 `nextCounter` 生成。
  - 同步结果写入事件 `application-sync` 与审计，并在响应中返回 `synced: string[]`，界面提示「已同步 N 个应用到应用管理」。
- 移除系统范围中的应用不删除应用记录：应用可能已被需求引用，删除仍需走应用管理的引用校验。

## D5 版本一致性：以入口文件 mtime 与进程启动时间比较

- 新增 `GET /pmdesk/api/version`：返回三个 bundle 的 `{ name, version, dir, entry, mtime, installedPath, installedStatus }`、`startedAt`、`pendingRestart`、`dataDir`、Node 版本。
- 版本取各 bundle `package.json` 的 `version`；`installedStatus` 通过 `fs.realpathSync` 比较 `~/.dsh/profiles/desktop/node_modules/@local/<name>` 与本仓库 bundle 目录：`linked`（同一目录）、`different`（指向别处）、`missing`（未安装）。
- `pendingRestart = 任一入口文件 mtime > 进程启动时间`。Node 的模块缓存决定了已加载代码不会热更新，这是唯一可靠的确定性判断，不猜测运行内存中的版本。
- 面板只读展示 + 「重新检查」，不提供写入、覆盖安装或自动重启。

## D6 首页数据：扩展 overview，不新增聚合接口

`overview(projectId)` 在保留既有字段的前提下补齐：

- `totals`：`{ total, pendingClarify, pool, knowledge }`；需求池口径为「已编号且状态不是需求调研中 / 已丢弃」。
- `activeIteration`：优先 `status = 'active'`，其次起止日期覆盖今天，最后取最近创建的规划中迭代；含 `usedDays`（本迭代需求优先级里的 estimateDays 之和）、`capacityDays`、`requirementCount`、`over`。
- `risks`：停滞（超过 7 天，高）、里程碑计划逾期（plan 有值且早于今天、实绩为空，中）、迭代逾期（进行中且结束日期已过，高）、容量超限（高）。每条含 `level / type / code / title / detail / requirementId`。
- `recentEvents`：最近 12 条事件，关联需求编号与操作人名称。
- `summary`：确定性文本行（总数、各阶段计数、未闭环建议、停滞数、迭代数），与既有统计口径一致，可直接引用。
- 客户端九宫格卡片的计数全部来自该响应，不在前端推导业务数字。
