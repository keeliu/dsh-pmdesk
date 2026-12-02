# 技能包升级到 qoder-prd-skill-pack v1.4.0

## Why

1. **三处版本号已经互相矛盾**。内核种子包仍指向 `qoder-prd-skill-pack-v1.3.1.zip`（`packages/kernel/src/server/services/skills.mjs:43`），但内置技能 `pmdesk-baseline` 与运行时技能包都已标成 1.4.0（`skills.mjs:285`、`bundles/pmdesk-agent/skills.mjs:17`）。设置 → 技能管理显示的版本与实际可用的方法论不一致。
2. **已有安装不会自动升级**。`ensureSeedSkills()` 只在 `skills` 表为空时导入种子包，已有数据目录即使替换 zip 也一直停在 1.3.1，项目 `.dsh/skills/` 下的物化副本同样不会刷新。
3. **v1.4.0 的方法论增量没有承接**。升级包新增五层骨架（`prd-pipeline/references/five-layer-method.md`）、轻量/标准/完整三档裁剪、`04-analysis.json` schema 1.1 的 `complexity` 与 `methodology` 字段、质检 M-01～M-24；当前分析契约、提示词、右屏与说明书都没有这些概念。
4. **5 个高频技能被工作台短版覆盖**。prd-analysis / prd-visuals / prd-prototype / prd-quality / prd-assemble 在项目物化后由会话打开时写入工作台自写正文；不同步重写，技能库升级到 1.4.0 也只是“显示升级、行为照旧”。
5. **手工导入只更新库、不更新项目副本**。设置页已有「导入技能包」，但导入后不会重新物化 `project_skills`，项目会话读到的仍是旧正文；且目标版本写死会让下一次换包仍需改代码。

## What Changes

- **种子包与版本升级**：种子目录换入 `qoder-prd-skill-pack-v1.4.0.zip`；目标版本从种子包 `manifest.json` 读取，不写死常量（后续换 1.4.1 只需替换 zip）。启动时做幂等升级——只有“来自种子包且版本低于目标”的技能会被重导，人工导入的更高版本保留；重导后重新物化所有有技能绑定的项目，并清理旧版本包目录。
- **手工导入与显式同步**：设置页导入技能包后，除更新技能库外同时重新物化所有已绑定项目，并在返回结果中列出刷新过的项目；新增 `POST /skills/sync` 作为显式同步入口（重新检查种子版本并刷新物化），供替换 zip 后无需重启即可同步。`GET /skills` 返回当前技能包名称、版本与种子版本，设置页显示包版本与「版本落后」提示。
- **工作台技能正文重写**：5 份短版 SKILL.md 按 v1.4.0 重写，内联五层骨架与三档裁剪摘要（不依赖 prd-pipeline 是否绑定），补充 `complexity` / `methodology` 输出要求、M-01～M-24，保留 DSH 运行适配（不跑 Python、不写 interaction-log）。
- **运行时技能描述同步**：`bundles/pmdesk-agent/skills.mjs` 中 prd-* 描述与 v1.4.0 manifest 对齐（复杂度定级、五层、现状盘点、M-01～M-24）。
- **分析契约承接**：`normalizeAnalysis` 规范化并校验 `complexity`（light / standard / full）与 `methodology`；完整档必须给出五层结论与 MVP 切片；旧分析未定级时按标准档记录并标注“未定级”，不回写历史版本。
- **呈现与成文**：右屏新增「复杂度与切片」白底卡片（档位、理由、裁剪项、五层摘要、MVP 切片、用户故事与影响地图计数）；需求说明书与迭代说明书在第一章输出档位、理由、MVP 切片，并声明五层阅读顺序。
- **测试与验证**：覆盖空库首装、1.3.1 升 1.4.0、人工高版本不被回退、升级幂等、五层文件物化、复杂度校验、右屏字段与说明书渲染。

## Impact

| 能力目录 | 变更类型 | 摘要 |
|---|---|---|
| `ai-orchestration` | MODIFIED | 技能包注册补充种子升级、版本比较、保留人工导入、升级后重新物化与留痕 |
| `requirement-analysis` | ADDED | 复杂度三档与五层方法进入分析契约、校验、右屏与说明书 |
| `specification-publishing` | MODIFIED | 说明书输出复杂度档位、MVP 切片与五层阅读顺序 |

## Non-goals

- 不执行技能包内的 Python 脚本（`prdctl.py` / `verify.py` / 截图脚本），仍由内核确定性逻辑与提案承担对应能力。
- 不引入新的模型供应商、也不改技能“提示词 + 契约”的执行模型。
- 不修改历史分析版本、已发布说明书与已归档产物；升级只影响新生成内容。
- 不覆盖管理员人工导入的更高版本技能包，也不删除用户自己放到 `.dsh/skills` 的目录。
- 不改设计令牌与整体视觉体系；新卡片沿用 `layer1 / layer2 / border / radius / shadow` 令牌。
- 不改变复杂度档位对需求状态机、门禁或编号规则的影响；档位只影响方法论深度与文档呈现。
