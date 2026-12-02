# 任务

> 依赖：`2026-11-30-workbench-session-permission-detail` 的单写者恢复（`openSession` 现状）先落地；本变更只改插件 bundle 与对应单测。

## A. 作用域来源与组合

- [x] A1 `openSession` 构造 `{ requirementId, code, title, projectId }`，在创建/恢复前写入进程内挂起登记；成功绑定或失败退出时清理登记。
- [x] A2 `composeAgent` 接受 `options.requirement`，把「本会话绑定需求」段追加到工作台提示；项目会话与未绑定会话不变。
- [x] A3 `agent/created` 先查挂起登记、再查 `requirementOfSession`，按完整作用域组合；附着活动代理时同样补组合（幂等）。
- [x] A4 新会话创建/恢复的三条路径（createAgent / resume / already-exists 重试）都使用同一作用域。

## B. 工具作用域

- [x] B1 工具闭包持有 `boundRequirementId`；`pmdesk_query` 的 `requirement / outputs / proposals / events` 缺省使用绑定需求。
- [x] B2 `pmdesk_query kind=requirements` 返回 `{ requirementId, requirements }`，当前需求行加 `current=true`。
- [x] B3 `pmdesk_skill` 缺省使用绑定需求；显式传入其它需求返回 `400 REQUIREMENT_SCOPE_MISMATCH`，不记事件；`skill-loaded` 载荷加 `sessionId`。
- [x] B4 `pmdesk_propose_action` 缺省与显式均限制在绑定需求；项目级动作（`create_project`、项目级 `publish_baseline`）除外。
- [x] B5 `pmdesk_confirm_action` 拒绝应用属于其它需求的提案，提案保持 pending。
- [x] B6 `pmdesk_intake` 缺省项目取绑定需求所属项目。

## C. 错误与兼容

- [x] C1 跨需求拒绝文案统一包含绑定需求（编号、标题、id）、目标需求与「到该需求的会话操作」提示。
- [x] C2 旧会话、旧提案不改写；未绑定会话与项目会话行为不变。

## D. 会话标识与一对一绑定

- [x] D1 抽出 `sessionIdForRequirement(projectId, requirementId)`（内核 workspace 服务），插件 `openSession` 与 `POST /requirements/:id/session` 共用。
- [x] D2 `mode:'new'` 已绑定时：解析结果一致则幂等返回；不一致返回 `409 SESSION_BINDING_LOCKED` 并附现有 id 与换绑提示。
- [x] D3 `mode:'existing'`：目标会话被其它需求占用返回 `409 SESSION_ALREADY_BOUND`；未被占用时允许换绑（`rebindSession`），同步产物地址，写 `session-rebind` 事件与审计。
- [x] D4 `repo.bindSession` / `repo.rebindSession` 增加「会话是否已被其它需求占用」校验；`db.mjs` 增加 `session_id` 唯一索引，存量重复时跳过并告警。
- [x] D5 前端 `BindingBar`：`/session/open` 完成（成功或失败）与 `bind()` 失败后重读绑定；已绑定只显示「在对话中打开 / 换绑」；两类 409 文案区分。
- [x] D6 单测（`packages/kernel/test/v2.test.mjs`、`session.test.mjs`）：新建幂等、标识不一致 409、换绑到未绑定会话成功、换绑到已占用会话 409、同一会话不可绑定两条需求、唯一索引存在。
- [ ] D7 前端回归：新需求进入工作台后不出现「未绑定 + 已绑定其它会话」并存；已绑定需求看不到「新建会话」。

## E. 验证

- [x] E1 单测（`packages/kernel/test/agent-scope.test.mjs`）：组合提示含绑定需求；`kind=requirements` 标注当前需求；缺省查询/提案落到绑定需求；技能与提案跨需求被拒；确认跨需求提案被拒；`agent/created` 恢复带作用域。
- [x] E2 `packages/kernel` 既有测试全绿，断言数不低于当前基线（224）。
- [ ] E3 真实宿主手工验证：在价签需求会话里让助手查需求，回复应落到 `R-50734835f48d4e7b9827`，不再引用 R-f096；`events` 中技能事件归属正确。
- [ ] E4 真实宿主手工验证：新建项目与需求后进入工作台，绑定条显示自动绑定的 `-ws` 会话；点「换绑」到未绑定会话成功，到已占用会话被拒且有原因。

## 覆盖表

| 规范场景 | 任务 |
|---|---|
| 组合带绑定需求的代理 / 宿主恢复会话 | A1 A2 A3 A4 C2 |
| 查询需求列表 / 查询缺省需求 | B1 B2 E1 |
| 加载技能指向其它需求 / 诊断可回溯 | B3 E1 E3 |
| 提交提案缺省需求 / 提案指向其它需求 / 确认其它需求的提案 | B4 B5 C1 E1 |
| 登记新需求 | B6 |
| 进入工作台自动绑定 / 点击新建会话且已绑定 / 已绑定不同会话 | D1 D2 D5 D6 |
| 换绑到未绑定会话 / 会话已被其它需求占用 | D3 D4 D5 D6 |
| 绑定状态以服务端为准 / 绑定表唯一性 | D4 D5 D6 D7 |

