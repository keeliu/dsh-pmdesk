# 任务清单：记忆生成链路修复与插件版本治理

## 1. 内核：记忆提示词与单文档读取

- [x] 1.1 `services/memory.mjs` memoryRefreshPrompt 重写：枚举本范围上传材料清单（文件名/章节/可读性）、指定工具序列（kind=knowledge → pmdesk_read_doc 深读 → kind=memory）、要求"逐类各生成一份提案后才结束"
- [x] 1.2 `services/knowledge.mjs` knowledgeSnapshot uploads 增加 `readable`/`extractError` 标注（截图与 PDF 标注不可读）
- [x] 1.3 `api.mjs` 新增 `GET /projects/:id/docs/extract?path=&limit=`（路径约束复用 readDocContent 工作区校验，提取复用 extractDocumentText）
- [x] 1.4 单测：提示词包含材料清单与逐类生成要求、docs/extract 三种场景（可读/不可读/越界）

## 2. Agent

- [x] 2.1 `bundles/pmdesk-agent/index.js` 新增 pmdesk_read_doc 工具（projectId/path/limit，错误透传）
- [x] 2.2 系统提示词第 20 条补充：整理记忆先 kind=knowledge 读材料、逐份 pmdesk_read_doc 深读、逐类提交提案
- [x] 2.3 agent 测试：工具参数校验与错误透传

## 3. 工作台前端（记忆卡交互）

- [x] 3.1 MemoryPanel 卡片：active/stale 整卡可点开预览；固定"更新于 YYYY-MM-DD HH:mm"行（updatedAt||confirmedAt）；缺失不响应点击
- [x] 3.2 missing 且存在相关上传材料时显示「已上传 N 份材料，点立即整理生成提案」（内核 listMemory 增 materials 计数）
- [x] 3.3 采纳后仍有 missing/stale 类型 → 续跑提示条 +「继续整理」按钮（重发 refresh）
- [x] 3.4 node --check

## 4. 内核：apiVersion 与版本门禁

- [x] 4.1 新增 `packages/kernel/src/server/api-version.mjs`（API_VERSION = 12）；/health 与 /version 携带
- [x] 4.2 单测：/health、/version 含 apiVersion

## 5. 工作台：启动门禁与升级提示

- [x] 5.1 client.js MIN_API_VERSION 常量；App 启动拉 /health，低于下限/缺失/不可达 → 全屏升级提示页（含三步升级指引）
- [x] 5.2 useApi 404 文案追加升级线索
- [x] 5.3 node --check

## 6. 版本检查对比 git 仓库

- [x] 6.1 `services/settings.mjs` 增加 update.remoteUrl（默认 ghfast 代理地址）与 update.remoteBranch（默认 main）
- [x] 6.2 `services/version.mjs` 增加远端比对：临时目录 shallow clone（20 秒超时）→ 读三 bundle package.json 与 api-version.mjs → 与本地对比；缓存 5 分钟；GET /version?checkRemote=1 强制刷新
- [x] 6.3 版本页 VersionPanel：远端对比卡片（本地/远端/状态/检查时间/失败原因）、重新检查、远端配置表单（复用 settings API）
- [x] 6.4 单测：remote 组装与对比逻辑（注入假数据，不打真网络）、失败路径
- [x] 6.5 node --check

## 7. 打包与文档

- [x] 7.1 新增 `scripts/build-plugin.mjs`：三 bundle 版本一致性校验 + 打包 dist/pmdesk-plugin-<版本>.zip
- [x] 7.2 新增 `docs/upgrade.md`：源码直连与异机安装两条升级路径，明确三件套同源同版本
- [x] 7.3 打包脚本冒烟：当前三件套版本一致时应能产出 zip

## 8. 验证

- [x] 8.1 内核全量测试 `node --test test/*.test.mjs` 全绿
- [x] 8.2 agent 测试全绿
- [ ] 8.3 e2e 跑既有脚本（含 1 条已知失败）无新增失败
- [ ] 8.4 宿主重启后实机核对：门禁、卡片点击/更新时间、整理-提案-确认闭环、版本页远端对比
