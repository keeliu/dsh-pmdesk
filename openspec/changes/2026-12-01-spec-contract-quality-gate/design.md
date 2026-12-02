# 设计：说明书章节契约对齐与 prd-quality 发布闸门

## 1. 章节契约（单一来源）

新增 `packages/kernel/src/server/services/spec-contract.mjs`：

```js
export const SPEC_CHAPTERS = [
  { id: 'overview',    title: '一、概述',       sources: ['description', 'clarification.goal', 'clarification.scope'] },
  { id: 'flow',        title: '二、业务流程',   sources: ['flows', 'flowcharts'] },
  { id: 'requirements',title: '三、需求说明',   sources: ['clarification.roles', 'applicationDesigns'] },
  { id: 'functions',   title: '四、功能说明',   sources: ['applicationDesigns'] },
  { id: 'integration', title: '五、集成与验收', sources: ['integrationSystems', 'acceptance'] },
  { id: 'appendix-a',  title: '附录 A：界面原型', sources: ['prototypes'] },
  { id: 'appendix-b',  title: '附录 B：追踪清单与变更记录', sources: ['versions', 'skill', 'reviews'] },
]
```

- 每章渲染为 `<section class="req-chapter" id="<id>"><h2><title></h2>…</section>`，id 即锚点，顺序与表一致。
- `assertSpecContract(html, { docType })` 校验：章节按序出现且各一次；`appendix-b` 存在；五章正文与附录 A 中不出现需求编号（`REQ-` / 项目编号前缀）。
- 迭代说明书不套用需求说明书七章；`spec-contract.mjs` 另导出 `ITERATION_CHAPTERS`（迭代总览 / 需求范围 / 需求说明 / 容量与里程碑 / 质量与一致性），其「需求说明」分篇内部复用第 4 节的章节体例。
- 已发布规格「需求说明书章节契约」按本表改写；`prd-assemble/SKILL.md` 章节表与之一字不差。

### 与旧版差异

| 旧渲染 | 新契约 | 处理 |
|---|---|---|
| 二、澄清信息 | 并入「一、概述」的目标/范围/边界 | 删除独立章节 |
| 附录 A 仅页面名列表 | 附录 A 分组卡片 + 缩略图/占位 | 增强 |
| 无附录 B | 附录 B 追踪表（编号唯一合法位置） | 新增 |
| 模板侧栏「迭代需求分析说明书」 | 新增占位符 `{{docNav}}`，按文档类型传入 | 修正 |

## 2. 需求说明书渲染

`buildSpecContent` 改为按 `SPEC_CHAPTERS` 顺序拼装：

1. **一、概述**：`description`；澄清目标、范围、边界（`clarification.answers`）；缺项按「待补充」占位。
2. **二、业务流程**：`flows` 列表；已确认流程图产物列出名称、版本与技能，不内嵌 HTML（流程图单独预览）。
3. **三、需求说明**：角色清单（澄清 `roles`）、场景（`flows` 同名条目）、功能清单总表（应用 | 模块 | 功能 | 验收口径），数据来自 `applicationDesigns`。
4. **四、功能说明**：按应用分节，每个应用内按 `module` 分组（复用 `analysis-html.mjs` 的 `groupByModule` 逻辑，抽到共享模块避免两处漂移），每组输出功能说明 / 业务规则说明 / 支撑功能说明；未标注模块归「通用」。
5. **五、集成与验收**：按 `integrationSystems` 分节（方向、说明、功能点），末尾验收口径。
6. **附录 A**：原型页面按应用分组；每页显示标题、模块与缩略图。缩略图只读取 `previews/thumbs/prototype-<protoId>-<page>-*.png` 已缓存文件，转 base64 内联；无缓存时显示占位，不在生成请求内同步渲染浏览器。
7. **附录 B**：追踪表（分析版本、原型版本、技能 slug/版本、生成时间、评审轮次）与变更记录；需求编号只允许出现在本表。

`spec-template.mjs`：

- `SPEC_PLACEHOLDERS` 增加 `docNav`；`DEFAULT_SPEC_TEMPLATE` 侧栏标题改用 `{{docNav}}`。
- `assertSpecSafety` 收紧 data URI：仅允许 `src="data:image/(png|jpeg|webp);base64,"`；`data:text/html`、`data:image/svg+xml` 仍拒绝（SVG 可带脚本）。
- 单图 ≤ 300 KB、内联总量沿用 10 MB HTML 上限；超限降级为占位并记质检建议项。

## 3. 迭代说明书渲染

`iteration-spec.mjs` 的 `analysisSections` 按需求分篇改用第 2 节第 4 步的分组体例（应用 → 模块 → 功能/规则/支撑 + 集成 + 验收），与工作台右屏、需求详情一致。文档末尾新增「质量与一致性」附录：每条纳入需求列出其最新说明书的质检结论（通过 / 需修改 / 未质检）与缺失项；无分析版本的需求照旧标注待补。

## 4. 质量检查

新增 `spec-quality.mjs`，输入为 `{ req, analysis, prototype, specHtml, chapters }`，输出 `{ conclusion, findings }`。

| 编号 | 检查 | 阻断条件 |
|---|---|---|
| CH-01 | 章节齐全与顺序 | 契约章节缺失、重复或顺序错 |
| APP-01 | 应用覆盖 | 澄清涉及应用在 `applicationDesigns` 中缺失；某应用功能为空 |
| INT-01 | 集成覆盖 | `integrationSystems` 存在但某系统 `items` 为空 |
| PRO-01 | 原型绑定 | 无确认原型；页面缺 `module`；附录 A 未覆盖全部页面 |
| TXT-01 | 技术术语泄漏 | 五章正文或附录 A 出现 `/api/`、SQL 关键字、表名/字段名模式（`_json`、`_id` 等） |
| NUM-01 | 编号越界 | 需求编号出现在五章或附录 A 的标题/正文 |
| TRC-01 | 追踪完整 | 附录 B 缺分析版本、原型版本或技能信息 |

- `findings[]` 结构：`{ id, level: 'blocker'|'suggestion', location, issue, action }`；`action` 取值 `update_analysis` / `generate_flowchart` / `generate_prototype` / `regenerate_spec`。
- 结论：无 blocker 即「通过」。阻断项最多 5 条，其余归入建议项（与 prd-quality 硬规则一致）。
- 模型按 prd-quality 的 M-01–M-24 做语义检查后，通过 `run_spec_quality` 提交 `findings`；内核按 `id + location` 去重后与确定性结果合并。

### 报告存储

新表 `spec_quality_checks`：

```sql
CREATE TABLE IF NOT EXISTS spec_quality_checks (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  spec_id TEXT NOT NULL,
  spec_version INTEGER NOT NULL,
  conclusion TEXT NOT NULL,          -- pass | blocked
  findings_json TEXT NOT NULL,
  checks_json TEXT NOT NULL,         -- 确定性检查原始结果
  sources_json TEXT NOT NULL,        -- ["kernel"] / ["kernel","prd-quality@1.4.0"]
  skill_slug TEXT, skill_version TEXT,
  created_by TEXT, created_at TEXT NOT NULL
);
```

最新报告按 `spec_id` + `created_at` 取一条。

## 5. 动作与闸门

- `ACTION_NAMES` 增加 `run_spec_quality`，元数据 `roles: ['pm','admin']`（复用 `spec.publish` 权限）。
- `generate_spec`：渲染 → `assertSpecSafety` / `assertSpecContract` → 确定性质检 → 写 `specs`（draft）→ 写报告（`sources=['kernel']`）→ 返回 `{ version, specId, quality: { conclusion, findings } }`。结构断言失败（CH-01）直接拒绝生成（保持「章节缺内容拒绝生成正式版本」语义）。
- `run_spec_quality`：payload `{ specId?, findings? }`；默认取最新说明书；合并模型 findings 后覆盖写入一条新报告；返回报告摘要。
- `publish_spec`：取该说明书最新报告。无报告 → `SPEC_QUALITY_REQUIRED`（409）；`conclusion='blocked'` → `SPEC_QUALITY_BLOCKED`（409，带 findings）；通过才允许发布。
- `publishIterationSpec`：除现有 `missing_json` 与格式检查外，遍历纳入需求的最新已发布说明书，要求其最新报告为通过；否则并入 `missing`（`scope:'quality'`）并拒绝发布。
- 历史说明书无报告：`publish_spec` 对旧版本同样要求先重新质检（生成新版本或对旧版本跑确定性检查）；界面标注「未质检」。

## 6. 技能与提示词

- `prd-assemble/SKILL.md`：章节表替换为契约中的七项；「提交」段增加「生成后必须调用 prd-quality 并提交 `run_spec_quality`，通过后才能发布」；硬规则保留「不新增/合并章节」。
- `prd-quality/SKILL.md`：新增确定性检查表（CH-01…TRC-01）与 `run_spec_quality` payload 示例；说明语义项与内核项合并规则、阻断项上限。
- `bundles/pmdesk-agent/index.js`：说明书环节流程写死为 `generate_spec → run_spec_quality（prd-quality）→ publish_spec`；未通过时禁止提交 `publish_spec`。
- `skills.mjs` 中 prd-assemble / prd-quality 的描述与技能正文同步（版本随种子包）。

## 7. 前端

- 需求详情 API 的 `specs[]` 增加 `quality: { conclusion, blockers, suggestions, checkedAt } | null`；列表徽章：通过（绿）/ 需修改（橙）/ 未质检（灰）。
- 工作台说明书环节：生成后展示质检卡片（结论、前 5 条阻断项、建议项折叠）；「重新质检」提交 `run_spec_quality` 提案（空 findings，仅确定性检查）；发布按钮在未通过时禁用并显示原因。
- 迭代详情：说明书列表显示「质量与一致性」摘要；发布按钮在纳入需求质检未通过时禁用。

## 8. 风险与取舍

- **data URI 与安全检查冲突**：现有 `assertSpecSafety` 拒绝所有 `data:`；本次只放行位图 MIME，SVG 继续拒绝，避免脚本注入。
- **缩略图体积**：只读缓存、不触发生成；超限降级占位，不影响生成成功。
- **历史文档结构差异**：旧 HTML 原样存储与原样预览，不回写；只对新生成套用契约。
- **迭代说明书 Word 固化**：结构变化只影响新版本；旧版本固化文件保留。
- **发布被卡住**：阻断项给出回退动作；用户可查看草稿与问题清单，修复分析或原型后重新生成。
- **两处分组逻辑漂移**：`groupByModule` 抽到共享模块，右屏、需求详情、说明书、迭代说明书四处共用。
