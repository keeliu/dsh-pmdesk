# 任务清单

## A 种子包与版本升级

- [x] A1 新增 `scripts/repack-skill-pack.mjs`：读入用户 zip，剥离单一 `skills/` 根前缀，按 `skills/<slug>/**` 布局产出 `seed/qoder-prd-skill-pack-v1.5.0.zip`，生成 `manifest.json`（name / version 1.5.0 / skills 列表取自目录名）；对 14 个 slug 的 SKILL.md 做长度与内容抽样核对
- [x] A2 删除 `seed/qoder-prd-skill-pack-v1.4.0.zip`（git 历史保留）
- [x] A3 版本常量同步：`skills.mjs` 种子回退路径与注释、`BUILTIN_SKILL_VERSION`、`scripts/e2e.mjs` 回退路径 → 1.5.0；`pmdesk-wiki` 前置声明包版本 → 1.5.0；三个 bundle `package.json` 0.1.1 → 0.1.2
- [x] A4 `DEFAULT_STAGE_BINDINGS` 增加 `page-annotator: ['prototype', 'review', 'spec']`
- [x] A5 `ensureSeedSkills` 升级后对既有项目补绑定新增技能（仅新增 slug，不动既有绑定），再重新物化全部已绑定项目
- [x] A6 内核单测：1.4.0 → 1.5.0 升级导入新技能、既有项目补绑定与重新物化、重复启动幂等、人工高版本不被回退

## B 内核标注服务与接线

- [x] B1 复制 `assets/annotation-runtime.js`（v1.1）进 `packages/kernel/src/server/assets/`；新增 `page-annotation.mjs`：`annotatedFileName` / `injectAnnotation(html, { pageId, force })` / `validateAnnotatedPage(html)` / `writeAnnotatedCopy(absPath, html, pageId)`
- [x] B2 `outputs.mjs` `writeOutput`：spec / prototype / flowchart / iteration-spec 四类 HTML 产物登记后同步写标注副本；副本不 upsert 进 `output_files`；写失败记 `page-annotation-failed` 事件、不阻断原件
- [x] B3 `preview.mjs` `materializePreview` 支持 `annotated` 标志：写 `previews/<name>.annotated.html` 并返回相对路径；不新增路由
- [x] B4 `spec-quality.mjs` HTML 产物检查追加标注副本存在且 `validateAnnotatedPage` 无 errors；warnings 入报告
- [x] B5 内核单测：注入幂等/force 保留既有标注/CSP 与缺 `</body>` 告警、副本命名、validate 各类 errors/warnings、writeOutput 四类产物生成副本、preview annotated 返回、质检规则覆盖
- [x] B6 排除点回归：缩略图/PDF 中间页/分析只读视图/MD 预览/Wiki 不产生标注副本

## C 运行时技能与工作台

- [x] C1 `bundles/pmdesk-agent/skills.mjs`：`SKILL_PACK.version` → 1.5.0；新增 `page-annotator` 条目（名称/描述/使用时机 + 适配正文）；prd-* 描述与 v1.5.0 对齐
- [x] C2 新增 `bundles/pmdesk-agent/skills/page-annotator/SKILL.md`：教模型标注副本命名、`__ANNOTATIONS__` 数据契约、`pmdesk_read_doc` 读取回传、评审意见进提案；保留 DSH 运行适配
- [x] C3 按 v1.5.0 重写 5 份适配正文（prd-design-spec 重点：规范来源优先级/分端分类型/确认制映射为画像 + 提案确认；prd-prototype / prd-visuals / prd-assemble / prd-quality 补充标注副本产出与校验要求），保持 `skill-contract.test.mjs` 既有断言通过
- [x] C4 `bundles/pmdesk-workbench/client.js`：HTML 产物预览区新增「标注版」按钮（`annotated: true` 走既有预览桥、独立新页面）；质检结果展示标注副本覆盖与 warnings
- [x] C5 agent 单测：SKILL_PACK 版本 1.5.0、page-annotator 注册与正文契约、prd-design-spec 关键词断言

## D 测试与验证

- [x] D1 `scripts/e2e.mjs`：技能包版本 1.5.0；生成说明书/原型/流程图后断言 `.annotated.html` 副本存在且含运行时标记
- [x] D2 `scripts/host-verify.mjs`：技能列表含 page-annotator、项目物化正文版本 1.5.0、产物目录含标注副本
- [x] D3 `npm test` 全绿（kernel 391 / agent 32，不低于基线 379 + 27）与 `scripts/e2e.mjs` 全绿（101 通过，空库 1 条已知失败除外）
- [x] D4 重建 dist zip（`scripts/build-plugin.mjs` 三个 bundle 版本一致校验通过）

## E 收尾

- [x] E1 规格与实现一致性复核，勾选任务
- [ ] E2 与前序未归档变更一并归档合并（需确认）

## 规格覆盖对照

| 能力目录 | 覆盖任务 |
|---|---|
| `ai-orchestration` | A1–A6、C1、C3、C5、D1–D2 |
| `page-annotation` | B1–B6、C2、C4、D1–D3 |
