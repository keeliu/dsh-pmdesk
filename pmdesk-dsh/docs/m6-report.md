# M6：产物文件与 DSH 侧栏预览

目标（用户 2026-11-15）：插件生成的所有 HTML / Markdown 文档都能用 DSH 自带的右侧栏预览，不再依赖我们自己的 HTTP 路由，也不用把 HTML 内联塞进页面。

## 1. 为什么之前预览不可用

| 旧做法 | 问题 |
|---|---|
| `fetch('/pmdesk/api/specs/:id/html')` + `dangerouslySetInnerHTML` | 只在我们自己的页面里有效；产物没有真实文件，路径、链接都不可见；页面刷新后状态丢失 |
| 原型 `iframe` / Modal | 说明书 HTML 的 CSP 含 `frame-ancestors 'none'`，iframe 必然空白 |
| 数据目录 `~/.dsh/pmdesk` | 不在会话工作区里，宿主的文件后端按会话 workspace 解析地址，外部路径读不到 |

DSH 的文档预览（`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`）只认**会话作用域**的文件地址：

```
dsh-resource://file/session/<sessionId>/<workspace 相对或绝对路径>
```

地址即内容身份，正文通过 `remote.workspaceFiles.read(sessionId, path)` 读取，由宿主按会话 workspace 解析权限。所以「能预览」的前置条件是：**产物必须真的落在会话工作区里**。

## 2. 文件落在哪里

会话工作区 = `/session/open` 返回的 `cwd` = `<dataDir>/projects/<projectId>`。产物统一写在它下面：

```
<dataDir>/projects/<projectId>/outputs/
  analysis/v<n>/<code>-需求分析-v<n>.md
  spec/v<n>/<code>-说明书-v<n>.html
  spec/v<n>/<code>-说明书-v<n>.md
  prototype/v<n>/p<i>-<页面名>.html
  flowchart/<id>.html
```

`output_files` 表记录每一份产物（`kind / ref_id / rel_path / abs_path / version / label`），`(kind, ref_id, rel_path)` 唯一，重新生成同一版本是原地覆盖，不会堆积重复行。

## 3. 内核新增

- `packages/kernel/src/server/services/outputs.mjs`
  - `writeOutput(...)`：落盘 + upsert 记录
  - `syncRequirementOutputs(requirementId)`：把分析版本、说明书（HTML+MD）、原型每页、流程图全部物化
  - `analysisMarkdown(...)`：分析版本的 Markdown 渲染（业务描述 / 业务流程 / 功能清单 / 业务规则 / 支撑功能 / 集成与接口 / 验收口径）
  - `listOutputs` / `listProjectOutputs`：需求级 / 项目级清单（后者 JOIN 出需求编号、标题与会话 id）
- `proposals.applyProposal`：确认成功后再同步产物；同步失败只写 `output-failed` 事件，不阻断确认
- 路由：`GET /requirements/:id/outputs`、`POST /requirements/:id/outputs/sync`、`GET /projects/:id/outputs`；`requirementDetail` / `requirementDossier` 新增 `outputs`

## 4. 客户端新增

- `sessionFileAddress(sessionId, relPath)`：按 `dsh-util-workspace-path` 的规则编码（逐段 `encodeURIComponent`，`%3A` 还原成 `:`，反斜杠转 `/`）
- `openInSidebar(sessionId, relPath)`：取 `ctx.sidebarRight`（客户端服务 `ISidebarRight`）→ `openResource(address)`；服务缺失或地址无人认领时返回 `false`，由调用方给出提示而不是崩掉
- `OutputsCard`：需求管理页「产物文件（DSH 侧栏预览）」、需求详情页、输出物页三处复用；带「同步产物文件」按钮，会话未绑定时明确提示
- 输出物页（`KnowledgePanel`）增加项目级产物文件清单，计数行补 `产物文件 N`

## 5. 验证

| 项 | 结果 |
|---|---|
| `node --check`（agent / workbench / kernel） | 通过 |
| `node --test "test/*.test.mjs"`（`packages/kernel`） | **143 pass / 0 fail**（新增 `test/outputs.test.mjs` 6 条） |
| `node scripts/e2e.mjs`（4312，干净数据目录） | **91 passed / 0 failed**（新增 4 条产物断言） |
| 宿主 `/pmdesk/api` | bundle 已重装（`application: applied`）；内核路由需重启 DSH 后生效 |

新增单测覆盖：Markdown/HTML/原型分页/流程图都真实落盘、路径不越出工作区、同步幂等（同版本不新增行）、项目级清单带上需求编号与会话 id、详情与详情包透传 `outputs`、未知需求返回 404。

## 6. 需要人工确认

1. **重启 DSH**（内核新增路由，宿主仍加载旧模块），然后在需求管理页点「同步产物文件」，再点任一条的「侧栏预览」。
2. 验证右侧栏出现预览 tab，Markdown 正常渲染、HTML 正常显示。
3. 若提示「侧栏预览不可用：没有拿到 DSH 的 sidebarRight 服务」，说明该客户端服务在本 profile 未暴露 —— 这是当前唯一未实测的环节（本会话无法驱动浏览器）。

## 7. 遗留

- 会话栏内的「打开产物」尚未做快捷入口（现在是列表按钮）。
- 原型页的 `page` 参数仍走我们自己的 `/prototypes/:id/html` 路由预览；侧栏版本是 `outputs/prototype/...` 的静态 HTML，两者内容一致但渲染器不同（前者可切页，后者单页）。
- 导出（docx/pdf/xlsx）仍是 kernel 里的导出链路，不经过侧栏预览。
