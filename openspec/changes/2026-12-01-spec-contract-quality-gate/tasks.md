# 任务清单

## A 章节契约与渲染

- [x] A1 新增 `spec-contract.mjs`：`SPEC_CHAPTERS`、`ITERATION_CHAPTERS`、`assertSpecContract`、`groupByModule`（从 `analysis-html.mjs` 抽出）
- [x] A2 `buildSpecContent` 按 `SPEC_CHAPTERS` 重写：概述并入目标/范围/边界，删除「二、澄清信息」
- [x] A3 附录 A 原型按应用分组；读取 `previews/thumbs` 缓存缩略图并转 base64 内联，缺失占位，单图 ≤300KB
- [x] A4 附录 B 追踪表（分析/原型版本、技能、时间、评审轮次）；需求编号只允许出现在本表
- [x] A5 `spec-template.mjs` 增加 `{{docNav}}` 占位符；`assertSpecSafety` 仅放行 `data:image/(png|jpeg|webp)`；`assertSpecStructure` 改用契约断言
- [x] A6 `iteration-spec.mjs` 需求分篇改用共享分组体例；新增「质量与一致性」附录
- [x] A7 `analysis-html.mjs` 改用共享 `groupByModule`，删除本文件重复实现

## B 质检与发布闸门

- [x] B1 新增 `spec-quality.mjs`：CH-01 / APP-01 / INT-01 / PRO-01 / TXT-01 / NUM-01 / TRC-01 七项确定性检查，findings 结构统一
- [x] B2 `db.mjs` 增加 `spec_quality_checks` 表与索引；`repo.mjs` 增加写入与「按 spec_id 取最新报告」
- [x] B3 `ACTION_NAMES` 增加 `run_spec_quality`；注册处理器（权限 `spec.publish`），合并模型 findings 后写报告
- [x] B4 `generate_spec` 自动执行确定性检查并写报告；响应返回 `{ version, specId, quality }`
- [x] B5 `publish_spec` 增加闸门：无报告 `SPEC_QUALITY_REQUIRED`，有阻断 `SPEC_QUALITY_BLOCKED`
- [x] B6 `publishIterationSpec` 要求纳入需求的最新已发布说明书质检通过，否则并入 `missing` 拒绝
- [x] B7 `api.mjs` 需求详情 `specs[]` 与迭代详情返回质量摘要

## C 技能与提示词

- [x] C1 `prd-assemble/SKILL.md`：章节表替换为契约七项；提交段写明「生成后必须质检，通过才能发布」
- [x] C2 `prd-quality/SKILL.md`：新增确定性检查表与 `run_spec_quality` payload 示例、去重与阻断上限规则
- [x] C3 `bundles/pmdesk-agent/index.js`：说明书环节流程固定为 生成 → 质检 → 发布；未通过禁止提交发布
- [x] C4 `bundles/pmdesk-agent/skills.mjs` 中两份技能描述同步

## D 前端

- [x] D1 需求详情说明书列表显示质量徽章（通过/需修改/未质检）与阻断项数
- [x] D2 工作台说明书环节生成后展示质检卡片；「重新质检」提交 `run_spec_quality` 提案
- [x] D3 未通过时发布按钮禁用并显示阻断原因；迭代详情同样处理

## E 测试与验证

- [x] E1 单测：契约章节 id/顺序/编号越界断言；`data:image/svg+xml` 仍被拒绝
- [x] E2 单测：七项确定性检查各命中一次（应用缺失、集成空、原型缺模块、术语泄漏、追踪缺失）
- [x] E3 单测：`generate_spec` 返回质量摘要且写报告；结构缺章拒绝生成
- [x] E4 单测：`publish_spec` 无报告/有阻断拒绝、通过后放行；历史说明书要求先质检
- [x] E5 单测：迭代说明书发布因纳入需求质检未通过被拒绝
- [x] E6 `scripts/e2e.mjs`：生成 → 质检 → 发布全链路；说明书 HTML 含 `appendix-b` 与内联缩略图
- [ ] E7 `npm test` 全绿、`scripts/serve.mjs` + `host-verify.mjs` 无新增失败
- [ ] E8 真实宿主手工核对：说明书章节、附录 A 缩略图、质检卡片与发布阻断（需 DSH 重启）

## 规格覆盖对照

| 能力目录 | 覆盖任务 |
|---|---|
| `specification-publishing` | A1–A7、B1–B7、C1–C4、D1–D3、E1–E5、E7、E8 |
| `ai-orchestration` | B3、C3、E4 |
