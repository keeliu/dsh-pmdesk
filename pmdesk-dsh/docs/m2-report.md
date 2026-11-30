# M2 报告：把工作台做成 DSH 原生界面（SPEC-0001）

- 日期：2026-11-13
- 规范：[SPEC-0001](specs/0001-dsh-native-workbench.md)（用户已确认"按规范执行" + "确认需二次确认"）

## 1. 这一批改了什么

### 1.1 内核（`packages/kernel`）

| 文件 | 改动 |
| --- | --- |
| `src/server/repo.mjs` | 新增 `requirementOfSession(sessionId)`：由会话反查需求（JOIN requirements，返回 requirementId/code/title/status/projectId） |
| `src/server/api.mjs` | 新增 `GET /sessions/:sessionId/requirement`；新增 `GET /requirements/:id/workbench`（与详情同一聚合，供视图一次取全）；新增 `POST /session/open` 内核兜底（只绑定确定性会话 id，运行时仍由 agent bundle 的同名路由接管，因为 DSH 按最长前缀路由） |
| `src/server/api.mjs` | 修 `pool` 路由：`query` 在开发服务器里是 `URLSearchParams`，属性访问取不到 `limit`，改为在 `scripts/serve.mjs` 统一转普通对象 |
| `test/session.test.mjs` | +3 条：会话反查需求与 404、workbench 聚合与 detail 同构、session/open 兜底幂等 |

### 1.2 客户端（`bundles/pmdesk-workbench/client.js`）

| 改动 | 说明 |
| --- | --- |
| 新增 `conversation.view[pmdesk]` | 需求工作台本体：以 `sessionId` 反查需求，未绑定显示引导态（不报错、不伪造数据） |
| `main[pmdesk]` 收敛为导航器 | 只保留项目切换、需求清单、登记表单、"登记并打开"；点需求即 `POST /session/open` + `sessions.open(sessionId)` |
| 详情面板抽成 `RequirementWorkspace` | 复用原有 header / 澄清缺口 / ClarifyForm / 状态推进 / StageActions / StageProgress / Artifacts / Proposals / 事件时间线；六页签（概览/池/跟进/知识库/迭代）保留在视图内，不再作为独立站点页面 |
| 二次确认 | `Proposals` 与 `ConfirmPoolButton`：点"确认写入/确认入池"先出确认条（"确认后立即写入，不可撤销"），再提交 |
| 聊天卡片可确认 | `ProposalToolView` 增加"确认写入/放弃"，同样二次确认；与视图共用 `/proposals/:id/apply`，确认后一端写入、另一端刷新即消失 |
| 视图内不再有"打开需求会话" | 视图本身就在会话里，改为提示"左侧对话是唯一修改入口；产物只读" |

### 1.3 agent bundle

`PROMPT_SECTION` 增第 8 条：工作台在会话的 Pmdesk 视图里，用户可在视图确认提案，无需重复提交。

## 2. 验证

| 项 | 结果 |
| --- | --- |
| 内核单测 `node --test "test/*.test.mjs"`（在 `packages/kernel` 下） | **93 pass / 0 fail** |
| 端到端 `PMDESK_BASE=http://127.0.0.1:4311/pmdesk/api node scripts/e2e.mjs` | **44 passed / 0 failed** |
| 新增 e2e 断言 | 会话反查需求、workbench 聚合可读 |
| 语法 | `node --check client.js`、`node --check bundles/pmdesk-agent/index.js` 通过 |
| 宿主 bundle | `pmdesk-kernel`、`pmdesk-workbench` 已 remove + install（`application: applied`） |

## 3. 必须人工完成的两步

1. **重启 DSH**：宿主仍加载旧内核模块（ESM 缓存 + profile junction 不被 HMR 监视）。重启前 `GET /pmdesk/api/sessions/:id/requirement` 返回 `{"error":"接口不存在"}`；重启后应返回 200/该需求的 404。
2. **刷新页面后进入侧栏 "Pmdesk"**：确认导航器只有列表与登记；打开一条需求 → 会话顶部出现 "Pmdesk" 视图 → 视图内可见编号、状态、门禁与提案。

重启/刷新后可用以下命令自查：

```
node scripts/e2e.mjs                                   # 默认打宿主端口
curl http://127.0.0.1:<port>/pmdesk/api/sessions/pmdesk-<reqId>/requirement
```

## 4. 仍未完成 / 待确认

| 项 | 状态 |
| --- | --- |
| Q1 视图是否自动出现在视图条、`label` 是否作为 tab 文案 | 待页面刷新后人工确认（注册已 active 由 inspect 可查） |
| Q2 是否支持按会话条件隐藏视图 | 未确认；当前用"未绑定显示引导态"兜底 |
| Q3 客户端是否有会话事件可订阅（替代轮询） | 未确认（client Event inspect 需要已连接页面） |
| Q6 视图内确认是否要二次确认 | 已确认需要，已实现 |
| `@pmdesk/presets`（analyst/prototyper/reviewer/qa） | 仍待确认（缺默认 preset 模块清单，注册残片会造坏 Agent） |
| spike bundle（`@local/pmdesk-spike-env` / `-ui`） | 仍启用，交付前应禁用/移除（条目 `unaddressable`，需重启后处理） |
| 概览/池/跟进/知识库/迭代的最终归属 | 暂留在视图内（P1-2 待产品确认是否拆成独立视图） |
