# 设计文档：记忆生成链路修复与插件版本治理

## 1. R1 记忆生成链路（内核提示词 + Agent 工具 + 前端续跑）

### 1.1 提示词修正（services/memory.mjs memoryRefreshPrompt）

现状缺陷：提示词说"先用 pmdesk_query kind=memory 读取现有记忆与依据（知识库材料、已上线需求、应用与画像）"，但 kind=memory 不含上传文档正文，Agent 读不到用户材料。

修正后的提示词结构：

1. 列明本次范围与每类记忆的**材料清单**（由内核在生成提示词时直接枚举，不依赖 Agent 自查）：
   - 从 listUploadedDocs 按 UPLOAD_SECTIONS 过滤出本范围相关文档（项目级判断全项目、应用级判断该应用目录），输出"文件名（章节）· 可读/不可读"。
   - 标注：可提取正文的格式（md/txt/html/csv/json/docx/xlsx）列为"可直接读取"；截图与 PDF 列为"仅能引用文件名作出处，正文不可读"。
2. 明确工具调用序列：
   - `pmdesk_query kind=knowledge`（带 text 提取）读上传文档正文；
   - 单份文档正文被全局预算截断时，用 `pmdesk_read_doc` 逐份深读；
   - `pmdesk_query kind=memory` 读现有记忆与 stale 状态。
3. 明确生成纪律："本轮必须为清单中的**每一类**各生成一份 generate_memory_doc 提案（画像/产品基线/设计规范分别提交），全部提交完毕后才结束本轮；不要只做第一类。"
4. 出处纪律：每条事实标注来源（知识库文档名+章节、截图文件名+区域），截图/PDF 无法读取正文的，以其文件名作依据出处，无法核实的写「待核实」。

### 1.2 单文档正文读取接口

新增 `GET /projects/:id/docs/extract?path=<relPath>&limit=<n>`（复用 knowledge.readDocContent 的工作区路径校验，路径不得逃逸工作区），返回 `{ relPath, name, text, truncated, error }`；提取逻辑复用 knowledge.extractDocumentText。该接口在 memory 页与 Agent 工具共用。

### 1.3 Agent 新工具 pmdesk_read_doc

- 参数：`{ projectId?, path, limit? }`；输出：文档正文与截断标记；失败给出原因（如"该类型不支持提取正文"）。
- 作用：配合 kind=knowledge 的全局预算，允许对单份设计文档全文深读，避免"材料太长读不全"。
- 工具描述与系统提示词第 20 条同步补充：整理记忆时先用 kind=knowledge 读上传材料，再逐份 pmdesk_read_doc 深读，然后按技能生成提案。

### 1.4 前端续跑（MemoryPanel / ConfirmMemoryModal）

- 采纳操作完成后（onReload 之后）：重新拉取 memory 列表；若本范围仍存在 `missing` 或 `stale` 类型，弹 Notice：「基线、设计规范仍待整理」，附「继续整理」按钮（重发 refresh 提示词），直到全部为 active 或用户关闭。
- 卡片在 `missing` 且本范围存在相关上传材料时，简介区显示「已上传 N 份材料，点立即整理生成提案」。
- 「立即整理」失败时错误信息透传（会话未就绪、技能未加载等均可见）。

## 2. R2 卡片点击查看与更新时间

- 卡片容器：`doc.status !== 'missing' && doc.relPath` 时 `cursor: pointer`，整卡 onClick 走 openPreview(viewUrl(kind))；缺失状态不响应点击。
- 卡片固定第二行：`更新于 YYYY-MM-DD HH:mm`（取 `doc.updatedAt || doc.confirmedAt`，缺失显示"尚未生成"），替代现有"V 行"里附带日期的做法；版本号与状态徽标保留在第一行。
- 「查看详情」按钮保留（与整卡点击同行为，便于发现）。
- 预览仍走独立新页面 `/previews/memory`（遵守既有预览规则）。

## 3. R3 版本兼容门禁与打包

### 3.1 内核 apiVersion

- 新建 `packages/kernel/src/server/api-version.mjs`：`export const API_VERSION = 12`（后续每次破坏性/新增路由变更 +1，本次从 12 起跳，取当前变更累计数）。
- `/health` 与 `/version` 响应增加 `apiVersion`。
- 语义：apiVersion 只增不减；workbench 依赖的 `MIN_API_VERSION` 与之解耦。

### 3.2 工作台启动门禁

- client.js 新增常量 `MIN_API_VERSION = 12`。
- App 启动时 GET `/health`：
  - 成功且 `apiVersion >= MIN_API_VERSION` → 正常渲染；
  - `apiVersion` 缺失、小于下限、或 404 → 渲染全屏升级提示页（不再进入主界面）：说明"插件内核版本过旧，部分页面会出现接口不存在"，给出三步升级指引（拉取最新代码 → 打包/复制三件套 → 重启 DSH），附版本页链接（若可用）。
- useApi 的 404 错误文案统一追加线索："若为新版界面，请检查插件内核是否已升级"。

### 3.3 打包脚本与升级文档

- 新增 `scripts/build-plugin.mjs`：把 pmdesk-kernel、pmdesk-agent、pmdesk-workbench 三个 bundle（含 package.json 版本统一校验）打成 `dist/pmdesk-plugin-<ver>.zip`，供另一台 DSH 安装；版本不一致时报错退出。
- 新增 `docs/upgrade.md`：本地开发（源码直连）与异机安装两条升级路径的步骤清单；说明三件套必须同源同版本，禁止新旧混装。

## 4. R4 版本检查对比 git 仓库

### 4.1 配置

- settings 表新增两个键（沿用 `<scope>::<key>` 惯例，全局作用域）：
  - `update.remoteUrl`：默认 `https://ghfast.top/https://github.com/keeliu/dsh-pmdesk.git`（与仓库 origin 一致，实测可达）。
  - `update.remoteBranch`：默认 `main`。
- 版本页内嵌「远端配置」小表单（地址/分支 + 保存），复用 settings API。

### 4.2 远端比对实现（services/version.mjs）

- `versionInfo({ checkRemote })` 增加 `remote` 字段：
  - 首次或 `checkRemote=1` 时执行：临时目录 `git clone --depth 1 --branch <branch> <remoteUrl>`（超时 20 秒，失败记录 error 不抛）；
  - 从克隆中读取 `pmdesk-dsh/bundles/{kernel,agent,workbench}/package.json` 的 version 与 `pmdesk-dsh/packages/kernel/src/server/api-version.mjs` 的 API_VERSION；
  - 与本地运行版本/磁盘版本对比，输出 `{ ref, checkedAt, upToDate, bundles: [{ name, localVersion, remoteVersion, upToDate }], apiVersion: { local, remote } }`。
- 缓存：成功或失败均缓存 5 分钟；`GET /version?checkRemote=1` 强制刷新；「重新检查」按钮带此参数。
- 失败呈现：`remote.error` 展示具体原因（网络超时/仓库不存在/分支缺失），页面其余部分照常显示本地信息。

### 4.3 版本页 UI（VersionPanel）

- 新增「远端仓库」卡片：对比表（插件包 | 本地 | 远端 | 状态：最新/可更新/检查失败）+ 检查时间 + 重新检查按钮 + 远端配置表单。
- 新增内核兼容行：`apiVersion 本地 X / 远端 Y`，低于工作台 MIN_API_VERSION 时红字提示"需升级内核"。

## 5. 接口与数据结构清单

| 变更 | 位置 |
| --- | --- |
| `GET /projects/:id/docs/extract?path=&limit=` | api.mjs 新路由（project.read 即可读） |
| `/health`、`/version` 增 apiVersion；`/version` 增 remote（checkRemote 参数） | api.mjs / version.mjs |
| settings 增 update.remoteUrl / update.remoteBranch | settings.mjs SETTING_DEFAULTS |
| pmdesk_read_doc 工具 | bundles/pmdesk-agent/index.js |
| 提示词与知识快照可读性标注 | memory.mjs / knowledge.mjs |
| build-plugin.mjs、docs/upgrade.md | scripts/、docs/ |
| MIN_API_VERSION 门禁、卡片交互、版本页 | bundles/pmdesk-workbench/client.js |

## 6. 验证策略

- 内核单测：docs/extract 接口（可读/不可读/越权路径）、versionInfo 的 apiVersion 与 remote 组装（git 用假仓库或注入）、提示词包含材料清单与"逐类生成"要求。
- agent 测试：pmdesk_read_doc 工具参数校验与错误透传。
- 前端：node --check；宿主重启后实机核对（门禁横幅、卡片点击、继续整理、版本对比页）。
- e2e：跑既有脚本确认无回归（已知 1 条既有失败）。
