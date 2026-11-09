# W0 技术验证报告（2026-11-08）

> 目的：在写业务代码前，把"重构方案里依赖 DSH 假设"的部分全部变成实测结论。
> 结论一旦与方案冲突，以本报告为准，并回写 ADR。

## 1. 结论速览

| Spike | 问题 | 结论 | 影响 |
| --- | --- | --- | --- |
| S1 | 宿主能否跑 `node:sqlite` / storage 能否当备份 | ✅ 可用（Node v24.21.0，KV 仅 json 后端） | 内核原样迁移，风险 R1 解除 |
| S2 | 原生 `actionCards` 能否承载提案闸门 | ❌ 不可达；兜底"工具 + toolview + 页面确认" ✅ 可行 | 提案闸门自研，契约保持同构 |
| S3 | 工作台页面/侧栏/工具卡能否挂到宿主 UI | ✅ `main` key、`sidebar.panellist`、`tool.call.toolview` 均 active | UI 重写范围明确 |
| S4 | 插件能否指定 session id 建会话 | ✅ `createAgent(ctx,{sessionId})`，`agent.id === sessionId` | 一需求一会话成立 |

## 2. 关键证据（可复现）

- S1：`GET /pmdesk-spike/env` → 宿主版本、`node:sqlite` 往返、storage 后端列表、KV 读写。
- S2：`GET /pmdesk-spike/tool` → `totalVisibleTools: 57`，`pmdesk_probe_action` 可执行，返回结构化提案。
- S3：`cordis_inspect_query(client/Slots, listSubTree)` → `main` 与 `tool.call.toolview` 的 occupants 均含本插件且 `active:true`。
- S4：`GET /pmdesk-spike/session` → `sameId:true`，dispose 后会话消失。

## 3. 两条被证伪的假设

1. **"宿主 Service 目录里有 = 插件能用"**：`actionCards` / `workflowEngine` 在目录里，但 `ctx.inject` 回调不触发、`ctx.get` 返回 `undefined`。
   → 能力清单必须逐项 spike 验证，inspect 目录只能当"候选清单"。
2. **"插件能复用 profile 的 node_modules"**：`import 'zod'` 直接 `Cannot find package`。
   → 每个 bundle 自带依赖；不要在插件里依赖宿主未声明的包。

## 4. 工程约定（踩坑沉淀）

- 源码文件一律用 write/edit 工具写，**不要**用 PowerShell `Set-Content`/`-replace`：含中文的 UTF-8 会被按 ANSI 重编码成 `锛?` 之类，且会把模板串打断成 `SyntaxError`。
- 用 pwsh 读文件必须 `Get-Content -Encoding utf8`，否则中文显示为乱码（文件本身没问题，别误判成"仓库坏了"）。
- 服务访问前必须 `export const inject = [...]`，否则报 `cannot get property "x" without inject`。
- 改完同一路径代码要 `remove_bundle` 再 `install_bundle`（`already-installed` 不会重新加载）。
- pnpm 只能用 `pnpm.cmd`（`.ps1` 被 ExecutionPolicy 拒绝）。

## 5. 内核迁移进展

`packages/kernel`：复制 `db/core/status/milestones/priority/confirm-core/batch/requester/spec-template`，
新增 `PMDESK_DATA_DIR` 注入点与 `src/index.mjs` 命名空间导出。

测试：`node --test "test/*.test.mjs"` → **33 项全绿**，覆盖状态机合法/非法流转、四类门禁、挂起恢复、
生效时间校验、编号事务分配与不复用、六个里程碑回填与回退、优先级七维与阈值、模板占位符与安全门。

## 6. 迁移中发现的内核缺陷（待修）

| 位置 | 问题 | 处理 |
| --- | --- | --- |
| `priority.mjs` | 反刷分条件在分值上限内最高只能到 43 分，永远触发不到 P0/P1 降级，规则实际不可达 | M1 修正条件或删除规则，并补用例 |
| `milestones.mjs` | `milestoneGate()` 恒返回 `[]`（空实现），阶段门禁里里程碑门形同虚设 | M1 实现真实校验并接进 `status.mjs` 门禁 |
| `ai.mjs` | `link_related` 只写事件不写 `dependencies` 表，依赖成环校验拿不到数据 | M1 统一到 `dependencies` 表 |
| `spec-template.mjs` | `assertSpecSafety` 未拦 `<base>` 之外的协议外链变体（如 `data:text/html`） | M1 补 `data:` 规则与用例 |

## 7. 对总体方案的回写

- 提案闸门：由"ActionCard 原生卡片"改为"工具 + toolview + 页面确认"（ADR-0002），内核契约不变。
- 会话：确认"一需求一会话、session id 由 pmdesk 生成"（ADR-0003）。
- UI：确认落点与重写边界（ADR-0004），`styles.css`/hash 路由不迁移。
- 持久化：确认 `node:sqlite` 主存储 + KV 备份（ADR-0001）。

## 8. 下一步（M1）

1. `repo.mjs`：项目/需求/提案/会话绑定的查询层，DTO 与现有 `requirementView` 对齐。
2. `proposals.mjs`：`createProposal → applyProposal → discardProposal` 生命周期，含幂等与权限。
3. `/pmdesk/api/*` 路由 + `pmdesk` host 服务，供 agent bundle 与工作台共用同一写入口。
4. 修第 6 节四处缺陷，并把 `applyAction` 的其余动作逐条迁入并配测试。

## 9. M1 完成情况（2026-11-08 追加）

上述 4 项已完成，进展与验证见 `docs/m1-report.md`：

- 16 个封闭动作全部有确定性 handler（`services/actions.mjs` + `services/actions-list.mjs`），仓储层强制封闭清单。
- 提案生命周期、会话绑定、成本记账、迭代 CRUD 全部落地。
- 第 6 节四处缺陷已修并配回归测试。
- `node --test "test/*.test.mjs"` = 71 pass / 0 fail；`node scripts/e2e.mjs` = 32 passed / 0 failed（开发服务器 4311）。
- 提案卡决策见 `docs/decisions/ADR-0005-tool-proposal-gate.md`。
- 未完成：agent preset、`conversation.view`、批量规划/跟踪动作；宿主需重启一次才能加载新内核代码（profile junction 不被 HMR 监视）。

