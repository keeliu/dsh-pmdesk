# 说明书章节契约对齐与 prd-quality 发布闸门

## Why

1. **章节结构三处不一致，按技能生成却得到另一种文档**。
   - `bundles/pmdesk-agent/skills/prd-assemble/SKILL.md` 承诺：一、概述 / 二、业务流程 / 三、需求说明 / 四、功能说明 / 五、集成与验收 + 附录 A 原型 / 附录 B 追踪。
   - 内核渲染器（`packages/kernel/src/server/services/actions.mjs` `buildSpecContent`）输出：一、需求概述 / 二、澄清信息 / 三、业务流程 / 四、功能说明 / 五、集成与验收 / 附录 A。
   - 已发布规格（`openspec/specs/specification-publishing/spec.md`）又写成五章 + 附录 A–Q。
   用户在设置里看到的是 prd-assemble 技能，生成的说明书却不符合该技能承诺的结构。
2. **迭代说明书是第四套结构**。`iteration-spec.mjs` 固定渲染 1 迭代目标 / 2 需求范围 / 3 需求说明 / 4 容量与里程碑 / 5 缺失项与风险；选中的技能只记录 slug/version，不参与结构或校验，需求分篇也与工作台的「应用 → 模块 → 功能/规则/支撑」分组不一致。
3. **没有 prd-quality 环节**。`generate_spec` 渲染后直接入库，`publish_spec` 只校验输入状态，不检查文档本身；仓库里没有任何质量报告可供查看。用户明确要求「输出完成的 PRD 文档要使用 prd-quality 进行整体的质量检查」。
4. **说明书模板标题硬编码**。`DEFAULT_SPEC_TEMPLATE` 的侧栏标题固定为「迭代需求分析说明书」，需求说明书的预览页也显示迭代标题。

## What Changes

- **单一章节契约**：新增 `spec-contract.mjs` 定义章节 id、标题、内容来源与顺序；需求说明书按 prd-assemble 输出五章 + 附录 A/B，锚点固定（`overview` / `flow` / `requirements` / `functions` / `integration` / `appendix-a` / `appendix-b`），渲染器、技能正文与已发布规格共用这一份契约。
- **附录实体化**：附录 A 界面原型按应用分组，内联已缓存的缩略图（仅允许 `data:image/(png|jpeg|webp)`），缺失时占位；附录 B 追踪清单与变更记录（分析版本、原型版本、技能 slug/版本、生成时间、评审轮次），需求编号只允许出现在追踪表。
- **迭代说明书对齐**：需求分篇改用同一「应用 → 模块 → 功能说明 / 业务规则说明 / 支撑功能说明」分组；末尾增加「质量与一致性」附录，列出纳入需求的质检结论与缺失项。
- **确定性质检**：新增 `spec-quality.mjs` 与动作 `run_spec_quality`，检查章节齐全与顺序、应用覆盖、集成覆盖、原型绑定、技术术语泄漏、需求编号越界、追踪完整七类问题；模型按 prd-quality 补充语义问题后合并为一份报告入库。
- **发布闸门**：`generate_spec` 自动执行确定性质检并在响应中返回质量摘要（草稿仍然生成，便于查看问题）；`publish_spec` 要求同一版本存在「通过」报告，否则返回 `SPEC_QUALITY_REQUIRED` / `SPEC_QUALITY_BLOCKED`。迭代说明书正式版要求纳入需求的说明书已发布且质检通过。
- **技能与提示词同步**：prd-assemble 写明章节表与「生成后必须质检」；prd-quality 写明确定性检查项与 `run_spec_quality` 提交契约；系统提示把说明书环节固定为 生成 → 质检 → 发布。
- **前端呈现**：需求详情的说明书列表显示质量徽章与阻断项数；工作台说明书环节在生成后展示质检卡片，并提供「重新质检」；未通过时发布入口给出阻断原因。

## Impact

| 能力目录 | 变更类型 | 摘要 |
|---|---|---|
| `specification-publishing` | MODIFIED | 需求说明书章节契约改为契约模块驱动；迭代说明书需求分篇与质量附录对齐 |
| `specification-publishing` | ADDED | 说明书质量检查与发布闸门（确定性检查 + 模型语义问题合并 + 报告入库 + 发布阻断） |
| `ai-orchestration` | MODIFIED | 封闭动作清单新增 `run_spec_quality`；说明书环节流程固定为生成 → 质检 → 发布 |

## Non-goals

- 不引入新的文档渲染引擎，仍由内核确定性渲染、技能约束章节与校验。
- 不执行技能包内的 Python 检查脚本（`prdctl.py` / `verify.py`），语义项由模型在会话中判断后提交。
- 不改变复杂度三档与五层方法（由 `2026-11-30-skill-pack-1.4.0-upgrade` 承接），但第一章为其预留段落位置。
- 不改 Word/PDF 导出引擎；导出只增加章节数与附录一致性断言。
- 不回溯历史说明书版本，不给旧版本补质检；旧版本在界面标注「未质检」。
- 不改变需求状态机；质检不通过只阻断发布，不改需求状态。
