# SPEC-0010 迭代详情与迭代级产出

- 状态：已确认并实现（2026-11-29；遗留项见 `docs/m9-report.md` §10）
- 关联：SPEC-0007（需求分层）、SPEC-0009（需求详情）、SPEC-0011（输出物）
- 技能依据：`prd-assemble`（说明书骨架、附录 A–O/Q、`<名称>-需求分析说明书.<ext>` 命名）、`prd-analysis`（分析字段可复用）、`prd-visuals`（图表类型）

## 1. 目标与范围

### 1.1 目标

1. 新增**迭代详情页**（独立页面）：基本信息 + 关联需求 + 迭代级产出。
2. 支持把迭代内已规划的需求整合生成一份**需求规格说明书**：在线预览、导出 Word/PDF、可再次更新生成（新版本）。
3. 提供**规划需求**能力：勾选需求并规划进当前迭代。
4. 提供**迭代分析**：调用 DSH 会话/技能分析需求相关性、工期风险、周边应用清单与集成风险，并明确呈现方式与产出物形式。

### 1.2 不做

- 不做甘特图、工时登记、人员排班。
- 不做多渠道发布、迭代回溯重放。
- 不做跨迭代合并生成说明书。
- 不做自动改需求状态（分析结论只产建议，不自动推进）。
- 不改变「已发布迭代只读」规则。

## 2. 字段清单

### 2.1 迭代表 `iterations`（新增字段以 ★ 标注）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `IT-<12hex>` | 不可变 | 系统 |
| project_id | TEXT | — | 是 | 无 | 所属项目 | 系统 |
| name | TEXT | — | 是 | 无 | 迭代名称，项目内唯一 | 用户输入 |
| goal | TEXT | — | 否 | 空 | 迭代目标 | 用户输入 |
| start_date / end_date | TEXT | — | 否 | 空 | `YYYY-MM-DD`；结束不早于开始 | 用户输入 |
| capacity_days | REAL | — | 是 | 0 | 容量（人日）；0 表示未设置 | 用户输入 |
| status | TEXT | `planning` / `released` | 是 | `planning` | `released` 后整迭代只读 | 系统 |
| ★ purpose | TEXT | — | 否 | 空 | 迭代要交付的范围与实现方案说明（产品经理填写，作为「传递需求」的正式载体） | 用户输入 |
| ★ scope_json | TEXT(JSON) | — | 否 | `[]` | 本迭代承诺范围：`[{requirementId, code, title, kind:'story'/'epic'}]` 快照，发布时冻结 | 系统 |
| ★ roles_json.pm | TEXT | — | 是（确认前） | 空 | 迭代产品经理 | 用户选择 |
| ★ roles_json.tech | TEXT | — | 否 | 空 | 技术经理 | 用户选择 |
| ★ roles_json.test | TEXT | — | 否 | 空 | 测试负责人 | 用户选择 |
| ★ roles_json.implement | TEXT | — | 否 | 空 | 实施负责人 | 用户选择 |
| owner_id | TEXT | — | 否 | 当前用户 | 迭代负责人（对交付结果负责） | 用户选择 |
| created_at | TEXT | — | 是 | 当前时间 | — | 系统 |

- 人员约束：四个角色为空时回退到项目级默认（项目画像/项目成员），回退不写库，只读展示「继承自项目」。
- 迭代可纳入 epic（SPEC-0007 E1–E4）：页面需求清单用 `kind` Chip 区分史诗/普通，史诗行可展开其拆分项完成度。

### 2.2 迭代分析 `iteration_analyses`（新表）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `ITA-<12hex>` | — | 系统 |
| project_id / iteration_id | TEXT | — | 是 | 无 | 关联 | 系统 |
| version | INTEGER | — | 是 | 1 | 同迭代内递增 | 系统 |
| mode | TEXT | `deterministic` / `model` | 是 | `deterministic` | 先跑确定性规则，失败或用户要求才调模型 | 系统 |
| status | TEXT | `draft` / `confirmed` / `stale` | 是 | `draft` | 需求成员变化→`stale` | 系统 |
| correlation_json | TEXT(JSON) | — | 是 | `[]` | 需求相关性：`[{a,b,score,kind,reason}]`，`kind` ∈ `dependency`/`overlap`/`conflict`/`none` | 确定性 + 模型补充 |
| schedule_risk_json | TEXT(JSON) | — | 是 | `{}` | `{plannedDays, capacityDays, utilization, overCapacity, items:[{requirementId,code,days,risk,reason}]}` | 确定性 |
| peripheral_apps_json | TEXT(JSON) | — | 是 | `[]` | `[{name, kind:'internal'/'external', requirements[], impact, confirmed}]` | 画像 + 需求涉及应用 |
| integration_risk_json | TEXT(JSON) | — | 是 | `[]` | `[{id:'IRISK-001', title, level:'low'/'medium'/'high', requirementIds[], reason, suggestion}]` | 确定性 + 模型补充 |
| summary | TEXT | — | 否 | 空 | 一段总述（模型生成，确定性模式下为规则拼接） | 模型 |
| source_json | TEXT(JSON) | — | 否 | `{}` | `{requirementIds[], analysisVersions{}, model, promptVersion}` | 系统 |
| created_by / created_at | TEXT | — | 是 | 当前用户/当前时间 | — | 系统 |

### 2.3 迭代说明书 `iteration_specs`（沿用现有表，新增字段以 ★ 标注）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| id | TEXT | — | 是 | `ITSPEC-<12hex>` | — | 系统 |
| project_id / iteration_id | TEXT | — | 是 | 无 | 关联 | 系统 |
| version | INTEGER | — | 是 | 1 | 同迭代内递增；重新生成不覆盖旧版 | 系统 |
| mode | TEXT | `draft` / `final` | 是 | `draft` | `final` 需用户确认 | 用户选择 |
| status | TEXT | `draft` / `published` / `stale` | 是 | `draft` | 成员或需求版本变化→`stale` | 系统 |
| requirement_count | INTEGER | — | 是 | 0 | 纳入的需求数 | 系统 |
| missing_json | TEXT(JSON) | — | 是 | `[]` | 缺分析版本/缺说明书/未确认原型的需求清单 | 系统 |
| ★ source_spec_ids | TEXT(JSON) | — | 是 | `[]` | 每个需求参与组装的说明书版本 id | 系统 |
| html / markdown | TEXT | — | 否 | 空 | 渲染结果（HTML 自包含，CSP `default-src 'none'`） | 系统 |
| ★ docx_path / pdf_path | TEXT | — | 否 | 空 | 相对工作区路径；导出后写入 | 系统 |
| stale | INTEGER | `0`/`1` | 是 | 0 | 1＝需重新生成 | 系统 |
| created_by / created_at | TEXT | — | 是 | 当前用户/当前时间 | — | 系统 |

### 2.4 规划请求字段（接口入参）

| 字段 | 类型 | 枚举 | 必填 | 默认 | 处理逻辑 | 数据来源 |
|---|---|---|---|---|---|---|
| iterationId | TEXT | — | 是 | 无 | 必须存在且 `status=planning` | 前端 |
| requirementIds | ARRAY\<TEXT\> | — | 是（≥1） | `[]` | 必须同项目；已排其他迭代则先解绑 | 用户勾选 |
| mode | TEXT | `set` / `append` | 是 | `append` | `set`＝覆盖为这批；`append`＝追加 | 用户选择 |
| force | BOOLEAN | — | 否 | false | 超容量时是否强制（仅 pm/admin） | 用户选择 |

## 3. 数据模型与存储位置

- `iterations` 加列：`owner_id`、`purpose`、`scope_json`、`roles_json`。
- 新表 `iteration_analyses`（2.2），索引 `(iteration_id, version DESC)`。
- `iteration_specs` 加列：`source_spec_ids`、`docx_path`、`pdf_path`。
- 文件系统（项目工作区，规则见 SPEC-0011）：

```text
<workspace>/迭代/<迭代名>/
├── 迭代说明书/
│   ├── <迭代名>-需求规格说明书-v1.md
│   ├── <迭代名>-需求规格说明书-v1.html
│   ├── <迭代名>-需求规格说明书-v1.docx
│   └── <迭代名>-需求规格说明书-v1.pdf
└── 迭代分析/
    └── <迭代名>-迭代分析-v1.md
```

- `output_files.kind` 扩展：`iteration-spec`、`iteration-spec-docx`、`iteration-spec-pdf`、`iteration-analysis`，`ref_id` = `iteration_specs.id` 或 `iteration_analyses.id`。

## 4. 接口与交互流程

| 方法 | 路径 | 请求要点 | 返回 |
|---|---|---|---|
| GET | `/pmdesk/api/projects/:id/iterations` | — | 迭代列表（含需求数、容量占用、状态） |
| GET | `/pmdesk/api/iterations/:id` | — | `{iteration, requirements[], analysis, specs[], capacity, stale}` |
| POST | `/pmdesk/api/projects/:id/iterations/:iid/plan` | 2.4 | `{iteration, moved[], rejected[{id,reason}]}`；部分失败逐条 reason |
| POST | `/pmdesk/api/iterations/:id/analysis` | `{mode:'deterministic'/'model'}` | 201 `{analysis}` |
| GET | `/pmdesk/api/iterations/:id/analyses` | — | 版本列表 |
| POST | `/pmdesk/api/iterations/:id/spec` | `{mode:'draft'/'final', requirementIds?}` | 201 `{spec}`（含 `missing[]`） |
| GET | `/pmdesk/api/iteration-specs/:id/html` | — | raw HTML（CSP） |
| GET | `/pmdesk/api/iteration-specs/:id/export?format=docx|pdf` | — | 文件流（附件下载） |

流程：

1. 迭代详情页：头部（名称/周期/负责人/产品经理/技术经理/测试负责人/实施负责人/容量/状态）+ 迭代目标与范围说明（`purpose`，可编辑）+ 需求清单（编号/标题/层级 Chip/状态/优先级/估算人日/是否缺分析）+ 产出区（分析版本、说明书版本）。页头明确「本页用于向团队传递本版本的需求范围与实现方案」。
2. 规划：点「规划需求」→ 弹框勾选同项目未排期或已在本迭代的需求 → 提交；超容量时红字提示并需勾选「仍然排入」。
3. 生成说明书：点「生成说明书」→ 先做完整性检查（每需求需已发布说明书；缺则列 `missing[]` 并拒绝）→ 组装（章节：迭代概述、目标与范围、需求清单、逐需求摘要+流程图+原型缩略图、集成与依赖、风险、附录）→ 产出 v1。
4. 预览与导出：HTML 内联/侧栏预览；导出按需异步生成 docx/pdf 并落盘、登记 `output_files`。
5. 重新生成：需求集或需求版本变化 → `stale=1`，页面提示「有新变更，可重新生成」→ 生成 v2（保留 v1）。
6. 迭代分析：确定性模式先算相关性（共享应用/共享实体/依赖边）、容量风险、周边应用；用户点「用 DSH 深挖」→ 会话内模型补充相关性理由、集成风险与建议 → 产出 `iteration_analysis` + MD 文件。

## 5. 与其他模块的关系

| 模块 | 关系 |
|---|---|
| 需求（0007） | 只纳入 story；epic 不参与 |
| 需求详情（0009） | 迭代信息在详情页区块 14 展示；两页互相跳转 |
| 输出物（0011） | 说明书与分析的落盘、预览、下载复用其规则 |
| 会话（0008） | 「用 DSH 深挖」在迭代级会话中执行（迭代也有一个可选会话），或在任一需求的会话中执行后回填 |
| 现有迭代发布 | 保留 `release` 门禁（容量/阻断），并新增：发布时必须存在 `status=published` 且 `stale=0` 的迭代说明书，否则 409 `ITERATION_SPEC_REQUIRED`；创建迭代不做此校验 |

## 6. 验收标准

- A1 迭代详情页展示需求数与容量占用，与列表页一致。
- A2 规划 3 条需求，其中 1 条超容量 → 返回 2 条成功、1 条 `reason=OVER_CAPACITY`，除非 `force=true`。
- A3 规划已 released 的迭代 → 409 `ITERATION_RELEASED`。
- A4 有需求缺说明书时生成迭代说明书 → 400 `ITERATION_SPEC_MISSING`，`details.missing` 列出需求编号。
- A5 生成成功后 `iteration_specs.version=1`，`source_spec_ids` 与参与需求一一对应。
- A6 重新生成 → v2，v1 仍可读；`stale` 归 0。
- A7 导出 docx/pdf 后文件存在，`output_files` 有对应行，`format` 与扩展名一致。
- A8 迭代分析确定性模式在无模型时也能产出相关性/容量/周边应用三项。
- A9 需求成员变化后 `iteration_analyses.status=stale`、`iteration_specs.stale=1`。
- A10 HTML 预览无外链、无脚本执行（CSP 校验）。
- A11 未生成说明书或说明书 `stale=1` 时发布迭代 → 409 `ITERATION_SPEC_REQUIRED`，`details.missing` 指明原因。
- A12 创建迭代不需要说明书，创建成功即返回。
- A13 迭代四个角色留空时页面显示「继承自项目 · <姓名>」，且不写库。

## 7. 待确认问题

| 编号 | 问题 | 备选 |
|---|---|---|
| Q1 | 迭代说明书合并粒度：每需求摘要+链接，还是全量正文合并？ | **已裁定按建议**：摘要 + 附录链接，不全文合并 |
| Q2 | Word/PDF 生成时机：同步（阻塞）还是异步任务+轮询？ | **已裁定按建议**：异步任务 + 轮询 |
| Q3 | 迭代分析是否需要模型才能出结论？ | **已裁定按建议**：确定性为主、模型补充 |
| Q4 | 迭代发布前是否要求说明书已生成？ | **已裁定**：**发布迭代时必须已生成需求说明书（`status=published` 且 `stale=0`）；创建迭代时不要求** |
| Q5 | 迭代是否需要自己的会话（而不是借用需求会话）？ | **已裁定按建议**：允许迭代会话 |
| Q6 | 「周边应用清单」是否只来自画像 `systems` + 需求涉及应用？ | **已裁定按建议**：是 |
| Q7 | 文档命名是否用 `<迭代名>-需求规格说明书-v<n>.<ext>`？ | **已裁定按建议**：是 |
| Q8 | 迭代四个角色（产品/技术/测试/实施）是否必须为项目成员？ | A 必须从项目成员选（建议）／B 允许自由填写 |
| Q9 | 发布时若迭代内含 epic 且拆分项未全部完成，是否阻止？ | A 不阻止，记事件并提示（建议，沿用 SPEC-0007 E4）／B 阻止发布 |
| Q10 | `scope_json` 在发布后是否允许追加需求？ | A 不允许，需新开迭代（建议）／B 允许追加并留痕 |
