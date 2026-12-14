# 设计：技能包 v1.5.0 升级与 page-annotator 标注层

## 1. 种子包规范化再打包

用户提供的 `prd-skill-pack-v1.5.0.zip` 根目录为 `skills/` 且无 `manifest.json`，与内核种子包规范（根布局 `skills/<slug>/**` + `manifest.json`）不符。方案：

- 新增一次性脚本 `scripts/repack-skill-pack.mjs`：用 `readZip` 逐条读取原 zip，去掉单一 `skills/` 根前缀，按 `skills/<slug>/**` 布局写回，并生成 `manifest.json`（`name: 'qoder-prd-skill-pack'`、`version: '1.5.0'`、`skills: [{name: <slug>}...]`，slug 取自目录名）。内容逐字节保留，只重排布局与补齐清单；脚本入库保证可复现。
- 产出 `seed/qoder-prd-skill-pack-v1.5.0.zip`，删除 `seed/qoder-prd-skill-pack-v1.4.0.zip`（git 历史保留；`seedCandidates()` 本身取最高版本，删除仅为防歧义）。
- 版本常量同步：`skills.mjs` 种子回退路径与注释、`BUILTIN_SKILL_VERSION`、e2e 回退路径 → `1.5.0`；`pmdesk-wiki` 前置声明 `pack: qoder-prd-skill-pack@1.5.0`；三个 bundle `package.json` 0.1.1 → 0.1.2。

## 2. 升级行为

`ensureSeedSkills` 机制不变（按 `manifest.json` 的 skills 列表逐条比较版本），v1.5.0 启动时自动完成：

- 新技能 `page-annotator` 写入技能库，`DEFAULT_STAGE_BINDINGS` 增加 `page-annotator: ['prototype', 'review', 'spec']`；
- **既有项目补绑定**：升级导入后对每个已绑定项目执行一次“按默认阶段绑定补齐缺失技能”（仅新增 slug，不动既有绑定），再重新物化全部已绑定项目，记录 `skills-materialized` 事件；
- 6 个同名变更技能（prd-assemble / prd-design-spec / prd-pipeline / prd-prototype / prd-quality / prd-visuals）按既有 `mode:'upgrade'` 规则覆盖导入，保留原主键与绑定。

## 3. page-annotator 在插件中的定位

技能包把 page-annotator 定义为“生成 HTML 后必须执行的注入步骤”。插件沿用既有架构原则——**技能是给模型的建议，内核以确定性逻辑承接能力**：

- **注入由内核执行**：不 spawn 包内脚本，把 `assets/annotation-runtime.js`（v1.1，自包含）复制进内核 `src/server/assets/`，新服务 `page-annotation.mjs` 在模块加载时经 `new URL(..., import.meta.url)` 读入，作为字符串常量注入；注入逻辑按 `inject-annotation.mjs` 的追加规则内联移植（`<html>` 加 `data-anno-page-id` / `data-anno-tool`，`</body>` 前追加 `__ANNOTATIONS__` JSON 块与 `__ANNOT_RUNTIME__` 运行时，首尾带 `<!-- page-annotator:start/end -->` 标记，幂等、`--force` 时保留既有标注）。
- **技能教契约与流转**：agent 运行时注册 `page-annotator`，正文教模型——标注副本命名（`<name>.annotated.html`）、`__ANNOTATIONS__` 数据契约（schemaVersion 1.0 / pageId / sourceMode / annotations[] 的 category、target 定位链、priority、status）、用 `pmdesk_read_doc` 读取回传、评审意见进入提案；DSH 运行适配照旧（不跑包内脚本、不写 interaction-log）。
- **产物再生成与标注保留**：标注写在副本文件里，原件再生成时副本同步重生成（旧标注不保留）。取舍见备选方案表。

## 4. 内核标注服务

`packages/kernel/src/server/services/page-annotation.mjs`：

| 函数 | 职责 |
|---|---|
| `annotatedFileName(name)` | `x.html` → `x.annotated.html`；扩展名不改 |
| `injectAnnotation(html, { pageId, force })` | 幂等追加注入；已注入且无 `force` 时原样返回；返回 `{ html, injected, preserved }`；无 `</body>` 或含 CSP 限制脚本的 meta 时返回告警（不阻断） |
| `validateAnnotatedPage(html)` | 移植 `validate-page.mjs` 检查：运行时脚本及初始化标记、JSON 块可解析、pageId 一致、annotations 数组项含 id 与 target 定位；返回 `{ errors, warnings, info }`，warnings 不判失败 |
| `writeAnnotatedCopy(absPath, html, pageId)` | 写出 `<name>.annotated.html` 兄弟文件，返回相对路径；失败抛错由调用方记录事件 |

接线（只读增补，不改既有写入主链路）：

- `outputs.mjs` `writeOutput`：kind 为 `spec` / `prototype` / `flowchart` / `iteration-spec` 且 format 为 html 时，在登记产物行后同步写标注副本；副本不 upsert 进 `output_files`（派生文件），写入失败记 `page-annotation-failed` 事件，不阻断原件产出。
- `preview.mjs` `materializePreview`：新增可选 `annotated` 标志（沿用既有路由与参数，不新增路由），为真时以标注后内容写 `<workspace>/previews/<name>.annotated.html` 并返回该相对路径；宿主经既有 `dsh-resource://` 独立页面打开。
- `spec-quality.mjs` 质检：HTML 产物检查项追加“标注副本存在且 `validateAnnotatedPage` 无 errors”；errors 计为质量问题（不阻断产出），warnings 附进报告。

## 5. 生成站点范围

| 站点 | 动作 |
|---|---|
| 说明书（spec-template → outputs 07-deliverables） | 生成标注副本 |
| 原型页（prototype-html → outputs 06-prototypes/pages） | 每页生成标注副本 |
| 流程图（flowchart-html → outputs 05-visuals/rendered） | 生成标注副本 |
| 迭代说明书（iteration-spec → spec-export / outputs） | 生成标注副本 |
| 预览（preview.mjs 上述四类） | `annotated` 标志生成标注版预览 |
| 缩略图 / PDF 中间页 / 分析只读视图 / MD 预览渲染 / Wiki 页 | 明确排除 |

## 6. 工作台入口

- `bundles/pmdesk-workbench/client.js`：HTML 产物预览按钮旁新增「标注版」按钮，携带 `annotated: true` 走既有预览桥，新窗口独立页面打开（遵循“预览一律独立新页面”约定），不引入遮罩/iframe，导出下载行为不变。
- 质检结果页展示标注副本覆盖列表与校验 warnings。

## 7. 备选方案与取舍

| 方案 | 结论 |
|---|---|
| 直接 spawn 包内 `inject-annotation.mjs` / `validate-page.mjs` | 否决：引入子进程依赖与运行环境假设，违背内核确定性原则 |
| 由模型在生成 HTML 时自己注入 | 否决：不可靠、不可校验，且注入是纯机械操作 |
| 标注存数据库独立表 | 否决：与技能包“标注在页面内部”的契约冲突，副本无法独立分发 |
| 再生成时从旧副本合并已有标注 | 否决：本轮范围外；再生成后副本重新注入，旧标注随旧文件留在历史版本 |
| 标注副本登记进 `output_files` | 否决：派生文件会污染产物清单与下载/上传路径 |
| 新增 `/previews/annotated` 路由 | 否决：既有路由加标志即可，apiVersion 不变 |

## 8. 风险

- **运行时体积**：每个 HTML 副本约增 24KB 运行时脚本；文件数翻倍，总量可控（包内自带同样行为）。
- **标注随再生成丢失**：设计如此（见取舍表），在技能正文与质检报告中明确提示“以已确认版本为准”。
- **存量安装升级**：新技能导入 + 补绑定 + 全量重新物化在启动时一次性完成；项目多时启动稍慢，失败项目只记 `missing` 不阻断。
- **重打包保真**：按字节复读复写，仅重排路径与补清单；重打包后对 14 个 slug 的 SKILL.md 做长度与内容抽样核对。
- **e2e 基线**：空库 1 条已知失败不变；断言数只增不减（内核 ≥379、agent ≥27）。
