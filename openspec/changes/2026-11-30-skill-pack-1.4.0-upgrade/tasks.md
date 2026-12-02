# 任务清单

## A 种子包与版本升级

- [x] A1 种子目录换入 `qoder-prd-skill-pack-v1.4.0.zip`；目标版本从 zip 内 `manifest.json` 读取（复用 `readZip`），`seedZipPath` 在同名多版本时选最高版本
- [x] A2 新增逐段版本比较工具（`1.4.0 > 1.3.1`），不依赖字符串排序
- [x] A3 `importSkillPack` 支持 `mode: 'upgrade'`：仅覆盖同名、来自种子包且版本低于目标的技能；跳过人工导入与更高版本；历史记录标注升级与跳过
- [x] A4 升级成功后重新物化全部已绑定项目，记录 `skills-materialized` 事件；清理低于目标的旧包目录
- [x] A5 `ensureSeedSkills` 改为按版本幂等；种子缺失/损坏时保持库原状并返回原因，不阻断启动
- [x] A6 `POST /skills/import` 导入成功后重新物化全部已绑定项目，返回 `updated` / `skipped` / `materializedProjects`；新增 `POST /skills/sync` 复用同一逻辑
- [x] A7 `GET /skills` 返回 `pack: { name, version, seedVersion, stale }`；设置页技能管理显示包版本，落后时给出「同步技能包」按钮与提示
- [x] A8 内核单测：手工导入后项目物化目录版本刷新、sync 幂等、包摘要字段、种子目录多版本取最高

## B 工作台技能正文与运行时描述

- [ ] B1 重写 `bundles/pmdesk-agent/skills/prd-analysis|prd-visuals|prd-prototype|prd-quality|prd-assemble/SKILL.md`：内联五层骨架、三档裁剪、`complexity` / `methodology` 输出要求、M-23/M-24，保留 DSH 运行适配
- [ ] B2 `bundles/pmdesk-agent/skills.mjs` 同步 v1.4.0 描述（复杂度定级、现状五层盘点、M-01–M-24）；`SKILL_PACK.version` 与种子一致
- [ ] B3 验证会话打开后物化正文包含五层与档位章节，且不被旧版覆盖

## C 分析契约与呈现

- [ ] C1 `normalizeAnalysis` 规范化 `complexity` / `methodology` 与中文别名；校验 level 合法、完整档必填，错误码 `COMPLEXITY_INVALID` / `COMPLEXITY_INCOMPLETE`
- [ ] C2 提示词规则补充复杂度定级与五层输出，分析提案示例增加 `complexity` 与 `methodology`
- [ ] C3 右屏 `analysisStage` 新增「复杂度与切片」白底卡片：档位徽章、理由、裁剪 chips、五层摘要、MVP 切片、用户故事/影响地图计数；缺失时显示未定级
- [ ] C4 `analysisMarkdown` 与 `buildSpecContent` 第一章输出档位、理由、裁剪与 MVP，文档开头声明五层阅读顺序；迭代说明书继承
- [ ] C5 历史版本与未定级数据的空态展示，不回写旧版本

## D 测试与验证

- [ ] D1 内核单测：空库首装、1.3.1 升 1.4.0、重复启动幂等、人工高版本不被回退、升级失败保持原状、旧包目录清理
- [ ] D2 内核单测：物化目录含 `references/five-layer-method.md`；五层正文进入 `.dsh/skills/prd-analysis/SKILL.md`
- [ ] D3 内核单测：复杂度合法/非法/完整档缺项；说明书与迭代说明书含档位段落与阅读顺序
- [ ] D4 `scripts/e2e.mjs`：技能包版本 1.4.0、分析携带档位、说明书文本含档位与五层顺序
- [ ] D5 `scripts/host-verify.mjs`：技能列表版本、项目物化正文、分析详情档位字段
- [ ] D6 `npm test` 全绿（断言数不低于 223）与 `scripts/e2e.mjs` 全绿（不低于 123）
- [ ] D7 真实宿主手工核对：技能管理版本显示 1.4.0、右屏档位卡片、说明书导出含五层段落

## E 收尾

- [ ] E1 规格与实现一致性复核，勾选任务
- [ ] E2 与前序未归档变更一并归档合并（需确认）

## 规格覆盖对照

| 能力目录 | 覆盖任务 |
|---|---|
| `ai-orchestration` | A1–A8、B2、B3、D1、D2、D5 |
| `requirement-analysis` | B1、C1–C3、C5、D3、D4、D7 |
| `specification-publishing` | B1、C4、D3、D4、D7 |
