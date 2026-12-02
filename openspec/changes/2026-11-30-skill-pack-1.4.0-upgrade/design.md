# 设计：技能包 1.4.0 升级

## 1. 版本与升级检测

- 种子目录换入 `qoder-prd-skill-pack-v1.4.0.zip`；**目标版本不写死**，启动时读取 zip 内 `manifest.json` 的 `name` 与 `version`（复用 `readZip`，不重复解析技能正文）。后续发 1.4.1 只需替换 zip，无需改代码。
- `seedZipPath()` 在 `seed/` 下匹配 `qoder-prd-skill-pack-v*.zip`，按版本逐段比较取最高者；`PMDESK_SEED_ZIP` 环境变量仍可覆盖单文件路径。
- 启动时 `ensureSeedSkills()` 不再以 `skills` 表是否为空作为唯一判据：
  1. 读取种子包 manifest 的 `name` 与 `version`；
  2. 取 `skills` 表中 `pack = 种子包名` 的行，逐条比较 `version`；
  3. 仅当存在缺失或低于目标的技能时执行升级导入。
- 版本比较用逐段数值比较（`1.4.0 > 1.3.1`），不依赖字符串排序。

## 2. 升级范围与保护

`importSkillPack` 增加 `mode: 'upgrade'`（默认 `'install'` 保持现有行为）：

| 现有行 | 升级动作 |
|---|---|
| 不存在 | 导入 |
| `pack = 种子包` 且版本低于目标 | 覆盖导入，保留原 `skills.id`（`project_skills` 外键不变） |
| `pack = 种子包` 且版本等于或高于目标 | 跳过 |
| `pack != 种子包`（人工导入或第三方包） | 跳过，不回退、不覆盖 |

- 升级仍写 `skill_imports` 历史，`detail_json` 中标记 `{mode:'upgrade', upgraded:[slug], skipped:[slug]}`。
- 升级成功后遍历 `SELECT DISTINCT project_id FROM project_skills`，逐个调用 `materializeProject`；失败的项目只记录 `missing`，不阻断启动。
- **手工导入同样触发物化**：`POST /skills/import` 在 upsert 完成后执行同一轮 `materializeBoundProjects()`，返回 `materializedProjects`；否则技能库升级但项目 `.dsh/skills` 仍是旧正文。
- **显式同步入口** `POST /skills/sync`：重新执行版本检测与升级，再物化全部已绑定项目；幂等，无新版时只返回 `stale: false` 与物化结果。
- `GET /skills` 附带 `pack: { name, version, seedVersion, stale }`（取种子包名对应行中最高版本与种子版本比较），设置页据此显示「技能包 1.3.1 → 1.4.0」与同步按钮。
- 旧包目录清理：仅删除 `dataRoot/skill-packs/` 下同名且版本低于目标的目录，保留当前版本与任意其他包；删除失败按尽力而为处理。

## 3. 技能正文与单一来源

- 5 份工作台正文（`bundles/pmdesk-agent/skills/<slug>/SKILL.md`）以 v1.4.0 同名 SKILL.md 为底稿重写，保留现有「DSH 运行适配」段与提案字段说明。
- **内联而非引用**：五层骨架摘要、三档裁剪表、M-23/M-24 要点直接写入正文，不依赖 `../prd-pipeline/references/five-layer-method.md` 一定存在（用户可能解绑 prd-pipeline）；完整版仍指向该文件供按需展开。
- 运行时 `SKILLS` 描述同步 v1.4.0 manifest 文案；`SKILL_PACK.version` 保持 1.4.0，升级后与种子包一致。
- 物化顺序不变：`materializeProject` 复制整包目录 → 会话打开 `syncAdaptedSkills` 覆盖 5 份 SKILL.md。升级后的首次会话自然拿到新正文。

## 4. 分析契约

`normalizeAnalysis` 新增：

```js
complexity: { level: 'light'|'standard'|'full', reason: string, trim: string[] }
methodology: {
  five_layer: { strategy, scope, structure, skeleton, surface }, // 字符串
  user_stories: [], mvp_slice: [], impact_map: []
}
```

- 别名：`复杂度` / `档位` → `complexity`；`方法论` → `methodology`；`complexity` 允许只给字符串 level。
- 缺失时补 `{level:'standard', reason:'未定级，按标准档执行', trim:[]}`，右屏与说明书标注“未定级”，不拒绝旧提案。
- 非法 level → `COMPLEXITY_INVALID`（400）。
- `level = full` 时：五层五项均非空、`mvp_slice` 非空，否则 `COMPLEXITY_INCOMPLETE`（400）。
- 字段随分析版本原样存档（现有透传行为），不改 `requirement_versions` 表结构。

## 5. 呈现

- **右屏**：`analysisStage()` 在「需求描述」前插入 `CardBlock`「复杂度与切片」：
  - 档位徽章（轻量 / 标准 / 完整 / 未定级）与理由；
  - 裁剪项 chips；五层摘要按“战略→范围→结构→框架→表现”紧凑列出（空值跳过）；
  - MVP 切片列表、用户故事数与影响地图数；
  - 全部为空时显示“尚未定级，按标准档执行”。
- **说明书**：`analysisMarkdown` 与 `buildSpecContent` 第一章增加「复杂度与切片」段落（档位、理由、裁剪、MVP），并在文档开头声明五层阅读顺序（第 1 章战略/范围、第 2 章范围/主链路、第 3 章结构/框架/表现、第 4 章系统承接）。迭代说明书复用同一 Markdown 组装，自动继承。

## 6. 备选方案与取舍

| 方案 | 结论 |
|---|---|
| 只换 zip、不写升级逻辑 | 否决：已有数据目录永远停在 1.3.1 |
| 清库重导 | 否决：会丢失人工导入包、绑定关系与审计历史 |
| 升级时覆盖所有同名技能 | 否决：会把管理员人工导入的更高版本降级 |
| 适配正文只引用 five-layer 文件 | 否决：解绑 prd-pipeline 后引用断链；改为内联摘要 + 可选完整引用 |
| 复杂度缺失时拒绝分析 | 否决：破坏旧会话与既有 e2e；改为默认标准档并标注未定级 |

## 7. 风险

- **升级期间并发会话**：技能目录被 `materializeProject` 整体替换；以项目为单位串行执行，单次拷贝毫秒级，风险可接受。
- **包体积**：v1.4.0 解压 20.6MB，与 1.3.1 持平，未触及 50MB 上限；zip 内反斜杠分隔由 `readZip` 统一转换。
- **中文文件名**：两版 zip 的 6 个中文路径均为合法 UTF-8，实测 `readZip` 解析正常。
- **模型不产出新字段**：提示词、技能正文与校验三处同时要求；缺失时降级为“未定级”，不阻断分析。
- **旧分析版本展示**：不补写历史版本，右屏对缺失字段显示“未定级”，避免篡改已确认版本。
