# 设计与技术决策

## D1 会话统一使用项目工作区，产物与预览同根

根因：项目创建时保存 `workspace_path`（`services/projects.mjs:78-85`），但需求会话与项目会话的工作目录取 `kernel.skills.projectRoot(projectId)`，其实现是 `<dataRoot>/projects/<id>`（`services/skills.mjs`）；产物与预览又共用 `outputs.projectWorkspace`（`services/outputs.mjs:15`），同样指向数据目录。两套根目录导致：

- 用户绑定的本地目录只有创建时生成的空目录（`requirements/`、`产品基线/` 等），分析、说明书、原型都不在那里；
- 宿主右栏按 **会话根目录** 解析 `dsh-resource://file/session/<sid>/<path>`，内核返回的 `relPath` 属于另一棵树，地址被 `ui-sidebar-documentpreview` 拒绝；
- 技能物化到数据目录 `.dsh/skills`，与会话可见范围脱节。

改动：

- 新增 `services/workspace.mjs`：
  - `projectWorkspaceRoot(projectId)`：读 `projects.workspace_path`，空值回退 `<dataRoot>/projects/<id>`；确保目录与 `WORKSPACE_DIRS` 存在；进程内缓存首次迁移结果。
  - `legacyWorkspaceRoot(projectId)`：固定返回 `<dataRoot>/projects/<id>`，仅用于迁移与兼容判断。
- `outputs.mjs` 的 `projectWorkspace` 改为委托 `projectWorkspaceRoot`，因此 `writeOutput`、`syncRequirementOutputs`、`analysisMarkdown` 产物路径整体切换到工作区。
- `preview.mjs` 的 `writePreview` / `readPreviewFile` 使用的根目录同步切换；`previews/` 落在工作区。
- `skills.mjs` 的 `projectRoot` 改为 `projectWorkspaceRoot`，技能物化写到 `<工作区>/.dsh/skills`；`GET /pmdesk/api/session/skills` 返回的 `cwd` 随之正确。
- `bundles/pmdesk-agent/index.js` 的 `openSession` / `openProjectSession` 使用同一根目录；创建会话前 `fs.mkdirSync(cwd, { recursive: true })`。
- `project-docs.mjs` 已按 `workspace_path` 读写，无需改动，但空值分支改为与 `projectWorkspaceRoot` 同口径，避免两个模块对空工作区判断不一致。

## D2 旧会话重建与旧产物复制（不删除）

会话头部的 `cwd` 在宿主内不可变，因此不能「修改」旧会话，只能重建并重绑：

- `requirement_sessions` 表新增 `cwd TEXT`（沿用 `db.mjs` 的列补齐方式，启动时幂等执行）。记录该需求会话创建时使用的工作区。
- `openSession(requirementId)` 计算目标根 `root` 与 `legacyWorkspaceRoot`：
  - `root === legacyRoot`：保持现有会话 id `pmdesk-<requirementId>`，行为不变；补写 `cwd`。
  - `root !== legacyRoot`：使用新会话 id `pmdesk-<requirementId>-ws`；若绑定行不存在或仍指向旧 id，调用新增的 `repo.rebindSession(requirementId, sessionId, actorId)`（更新 `requirement_sessions.session_id` 并同步 `output_files.session_id`、写入 `cwd`）。旧会话记录与旧绑定不删除，宿主会话列表中仍可见，但不再与需求关联。
- 项目知识会话 id 同理：工作区为自定义目录时使用 `pmdesk-project-<projectId>-ws`，否则沿用 `pmdesk-project-<projectId>`。
- 旧产物复制：`projectWorkspaceRoot` 首次访问某项目时，若 `root !== legacyRoot` 且旧目录存在，用 `fs.cpSync(legacy, root, { recursive: true, force: false, errorOnExist: false })` 逐项补齐；只补缺失文件，不覆盖、不删除旧目录。写事件 `workspace-migrated`，payload 记录复制条目数，便于排查。
- 已被 `rebindSession` 覆盖的旧会话若仍被宿主客户端打开，产物地址指向旧目录，仍可预览旧内容；新需求会话不再引用。

## D3 会话权限切换：复用宿主预设服务，不改业务权限矩阵

宿主已配置三档预设（`dsh-base/cordis.patch.yml:267-276`）：`read-only` / `workspace-write` / `danger-full-access`；服务 `permissionPresets` 暴露 `catalog()`、`current(session)`、`set(session, name)`，`set` 会追加 `permission/preset` 并同步沙箱模式与审批策略。工作台只做入口，不复制策略：

- `bundles/pmdesk-agent` 新增：
  - `GET /pmdesk/api/session/permission?requirementId=` → 先 `openSession` 确保会话存在，再返回 `{ supported, current, presets: [{ value, name, description }], cwd }`。`presets` 取 `catalog().defaultOptions`（排除临时 Auto 预设）。
  - `POST /pmdesk/api/session/permission` `{ requirementId, preset, ackRisk? }` → 未知预设 400；`danger-full-access` 且 `ackRisk !== true` 返回 409 `PERMISSION_RISK_UNCONFIRMED`；成功调用 `set(handle.agent.session, preset)`，写 `logEvent`（`session-permission`）与审计（`session.permission`，before/after），返回 `{ current }`。
  - 服务缺失（纯内核或无 web-app 宿主）时 GET 返回 `{ supported: false, reason }`，POST 返回 501；不伪造默认值。
- 客户端 `SessionPane` 工具条在角色、模型之后加权限下拉：中文标签映射 `read-only=仅可查看`、`workspace-write=工作区内修改`、`danger-full-access=完全权限`，未知值显示宿主 `name`。切换完全权限先弹出确认（说明「可读写工作区外文件并跳过审批」），确认后才提交；失败在输入区提示原因并回滚显示。
- 每次加载会话、发送消息后刷新一次当前值，保证与宿主内切换（例如 `/permission` 命令或「在对话中打开」里改过）一致。
- 该能力只影响当前会话沙箱与审批，不触碰 `requireAction` 角色矩阵；访客与只读角色仍按既有权限被业务动作拒绝。

## D4 分析模型：应用功能设计与集成系统

在既有 `analysis_json` 上扩展，保持旧数据可读：

```json
{
  "description": "…",
  "flows": ["…"],
  "functions": [{"name": "…", "priority": "P0", "acceptance": "…"}],
  "rules": [{"name": "…", "detail": "…"}],
  "supportFunctions": ["…"],
  "applicationDesigns": [
    {
      "applicationId": "APP-…", "name": "应用名", "code": "…",
      "summary": "该应用内的功能设计说明",
      "functions": [{"name": "…", "description": "…", "acceptance": "…"}],
      "rules": [{"name": "…", "detail": "…"}],
      "supportFunctions": ["…"]
    }
  ],
  "integrationSystems": [
    {
      "system": "外部系统名", "direction": "入 / 出 / 双向", "description": "…",
      "items": [{"name": "集成功能点", "detail": "数据对象、触发时机、频率"}]
    }
  ],
  "acceptance": ["…"],
  "skillTrace": [{"name": "prd-analysis", "version": "1.4.0", "at": "…"}]
}
```

- `normalizeAnalysis`（`services/actions.mjs:68`）新增中英文别名：`应用功能设计 / 按应用功能设计 → applicationDesigns`、`集成系统 / 外部系统集成 → integrationSystems`；条目内 `app / application → name`，`items / points → items`。
- 汇总兼容：若顶层 `functions` 为空但 `applicationDesigns[].functions` 非空，按名称去重汇总进 `functions`，旧渲染器与旧测试不需要改；`rules`、`supportFunctions` 同理汇总（顶层保留原值，不覆盖）。
- 一致性校验新增（`checkFunctionNames` 同层）：
  - 每个 `applicationDesigns` 条目必须有名称，且至少一条功能；否则 `APPLICATION_DESIGN_INCOMPLETE`。
  - `integrationSystems` 条目必须有系统名；`items` 可为空但要在提案摘要提示。
  - 同名应用不得同时出现在 `applicationDesigns` 与 `integrationSystems`，否则 `ANALYSIS_SCOPE_CONFLICT`。
  - 项目 `applications` 表中不存在的应用名记入 `unknownApplications`，只提示不阻断（应用可能尚未登记）。
- 旧字段 `integration`（纯文本）继续接受，渲染时追加在集成章节末尾。
- 存储：分析版本仍写 `requirement_versions.analysis_json`；`skillTrace` 一并保存在同一 JSON，随版本留存。

## D5 技能门禁：挂载预设 + 可留痕的技能入口

根因：`createAgent` 只传 `meta: { cwd }`，没有 `agentPreset`，宿主不会挂载 `tool-skill`、`tool-fs` 等工具，因此模型既不能「执行技能」，也不能写文件；同时内核不知道技能是否被加载。

- 会话创建时补 `meta.agentPreset`：从 `ctx.agentPresets.defaultId` 读取（`dsh-agent-preset-registry` 的 `defaultId`），随 `meta` 写入会话头部；宿主注册表不可用或预设不存在时省略并记录 `presetError`，会话仍可创建。若创建后发现头部未带预设且会话尚未开始首轮，再调用 `agentPresets.select(agent, defaultId)` 兜底。挂载后 `skill`、`tool-fs`、`tool-fs-search` 就绪。
- 新增模型工具 `pmdesk_skill`（在 `composeAgent` 中注册）：
  - 参数 `{ name }`，枚举 `SKILLS` 中的 slug；返回该技能的 `content`（与宿主技能列表同源）。
  - 在会话级 `skillUsage` 映射中记录 `{ name, version: SKILL_PACK.version, at }`，并写 `logEvent`（`skill-loaded`）。
  - 工具描述明确：生成分析、流程图、原型前必须先调用，用于留痕与门禁。
- 提案门禁（`pmdesk_propose_action.execute`）：
  - `generate_analysis` / `update_analysis`：要求本会话已加载 `prd-analysis`。
  - `generate_analysis` / `update_analysis` 且 payload 中存在非空 `flows`：额外要求 `prd-visuals` 或 `archify`。
  - `generate_prototype`：要求 `prd-prototype`。
  - 缺项时抛错，错误文案列出缺失技能与建议调用顺序，不创建提案。
- 留痕：门禁通过后把 `skillUsage` 快照写入提案 payload 的 `skillTrace`；`generate_analysis` / `update_analysis` 存入分析 JSON；`generate_prototype` 存入新增列 `prototypes.skill_trace_json`，`generate_flowchart` 直接写 `flowcharts.skill_slug` / `skill_version`（幂等补列）。右屏在版本旁显示 `prd-analysis@1.4.0` 等标签。会话级使用记录以需求编号为键，会话重建或插件重启后需要重新加载技能。
- 宿主自带的 `skill` 工具仍然可用，但系统提示与工具描述统一要求走 `pmdesk_skill`，因为只有它可被门禁校验；两者内容同源（都来自 `SKILLS` 与 SKILL.md）。

### D5.1 技能正文单一来源：包内规则 + DSH 运行适配

包内 `SKILL.md` 是文件与脚本驱动的（Python 脚本、`AskUserQuestion` 强制弹框、`interaction-log.json`、CDP 截图），DSH 里没有这些运行时；而内核物化时原样复制包内文本，运行时又注册了精简版本，同一个 slug 出现两套口径，模型看到哪套取决于加载顺序。

- 运行时技能正文改为单一来源：`bundles/pmdesk-agent/skills/<slug>/SKILL.md`（与 `pmdesk-baseline` 同构），内容 = 包内方法论规则原文 + 「DSH 运行适配」段。适配段固定写清：不执行包内脚本、不依赖 `AskUserQuestion`（改在会话里提问）、分析结构走 `applicationDesigns` / `integrationSystems`、写入只走 `pmdesk_propose_action`、产物由内核同步。
- 本期先适配与第 4/5 点直接相关的五篇：`prd-analysis`、`prd-visuals`、`prd-prototype`、`prd-quality`、`prd-assemble`；其余技能保留精简正文，后续按需补齐。
- 创建需求会话或项目会话后，插件用上述正文覆盖 `.dsh/skills/<slug>/SKILL.md`（仅覆盖已物化的技能目录），包内其余参考文件保留；运行时注册内容与磁盘文件同文。
- 内核 `DEFAULT_STAGE_BINDINGS` 补 `archify`（analysis + prototype），与实际技能清单一致。
- `pmdesk_query` 新增 `kind=applications`：返回项目应用清单（id、名称、类型、状态）与项目系统范围，模型据此判断范围内应用与范围外集成系统；`kind=project` 仍返回画像原文。

### D5.2 流程图生成动作

内核此前只有 `flowcharts` 表与读取接口，没有任何写入路径，提示词却声称「流程图交给代码渲染」——第 5 点对流程图实为空转。

- 新增封闭动作 `generate_flowchart`：`payload = { title, steps: [{ name, kind, note }], renderer? }`，`kind` 取 `start / step / decision / end`。内核校验步骤非空、节点名非空，按 `renderer` 解析链（项目绑定 `archify` → `prd-visuals` → `builtin`）生成自包含 HTML（内联 SVG、无脚本、无外链），写 `flowcharts` 行（`analysis_version`、`renderer`、`source_json`、`skill_slug`、`skill_version`、`html`）。
- 确定性渲染器新增 `services/flowchart-html.mjs`：竖向步骤图，判断节点用菱形/分支标注，颜色取设计令牌的等价十六进制，宽度自适应。
- 提案确认后由 `syncRequirementOutputs` 把 HTML 写入 `<工作区>/05-visuals/rendered/` 并登记 `output_files`，预览与右栏可用。
- 门禁：提交 `generate_flowchart` 前必须已加载 `prd-visuals` 或 `archify`；未加载时拒绝并返回缺失技能。
- 提示词同步：流程图不再要求模型手写 HTML；改为「先加载图表技能，给出步骤与判断，再用 `generate_flowchart` 提交」，原型仍是 `generate_prototype` + 内核渲染。

## D6 预览：每次重新解析右栏，先建会话再materialize

- `resolveSidebarRight` 不再缓存失败结果：每次调用若 `sidebarRight` 为空就重新 `ctx.sidebarRight || ctx.get('sidebarRight')`，只有解析成功才缓存。宿主服务可能在插件 `apply` 之后才就绪，旧实现把一次失败永久固化。
- `openInSidebar` 返回 `{ ok, reason }`：分别区分「右栏服务不可用」「缺少会话或路径」「没有页签类型接受该地址（openResource 抛错）」。
- `previewArtifact` / 知识库预览：
  1. 调内核 `POST /requirements/:id/preview` 得到 `{ sessionId, relPath }`；
  2. 若 `sessionId` 为空，调用 `POST /pmdesk/api/session/open`（建立会话并重绑）后再请求一次预览；
  3. 交给 `pmdeskPreview`，`surface === ''` 时用 `reason` 提示，再走下载兜底。
- 配合 D1/D2，`relPath` 在会话根目录之内，`ui-sidebar-documentpreview` 可正常认领；`dsh-better-sidebar` 等第三方 provider 仍在右栏之后作为第二顺位。
- 已知限制：宿主未挂载右栏（纯内核调试环境、e2e）时仍只能下载；此时 `reason` 明确说明「宿主右栏未挂载」，不静默失败。

## D7 右屏白底卡片

- 右屏内容壳的背景改为 `C.layer1`（设计令牌，浅色即白底），外层滚动区 `padding: 16`，标题区保持 `layer1` + 下边框。
- 新增 `CardBlock` 组件：`background: C.layer1`、`border: 1px solid C.border`、`borderRadius: T.radius.card`、`padding: 12~14`、块间 `gap: 12`；`Section` 保留给旧页面，分析/设计阶段改用 `CardBlock`。
- 分析阶段卡片：
  1. **应用功能设计（范围内 n 个应用）**：每个应用一张子卡，显示应用名与编号、功能设计说明、功能清单（名称 / 说明 / 验收）、业务规则、支撑功能；无应用设计时回退到顶层功能清单并提示「尚未按应用拆分」。
  2. **业务规则说明（n）**：汇总规则（应用内的规则同时保留在应用子卡）。
  3. **支撑功能（n）**。
  4. **集成（范围外 m 个系统）**：每个集成系统一张子卡，显示方向、说明与集成功能点表；旧 `integration` 文本以段落附后。
  5. **关联应用与验收**：需求关联应用、验收口径。
- 设计阶段沿用卡片：流程图卡（renderer + 技能版本）、原型卡（按应用分组显示页面）。
- 空态、计数、技能标签均放在卡片标题行，避免正文再写「暂无」。

## D8 说明书与迭代说明书沿用同一模型

- `actions.mjs` 的 `buildSpecContent`：
  - 「四、功能清单」改为「四、功能说明」：有 `applicationDesigns` 时按应用分节（应用名 → 功能设计说明 → 功能表 → 规则 → 支撑功能），否则保持现有列表。
  - 「五、集成与验收」按 `integrationSystems` 分节，列出方向与集成功能点表，再列验收口径；旧 `integration` 文本追加在系统小节之后。
- `outputs.mjs` 的 `analysisMarkdown` 与 `iteration-spec.mjs` 的 `analysisMarkdownSections` / `analysisSections` 同步展开，保证知识库 Markdown、迭代说明书 HTML 与右屏一致。
- 原型页面若带 `app` / `module` 字段，说明书附录 A 与迭代说明书按应用分组显示，产物文件名沿用 `页面名`；缺失时归入「未标注应用」。`generate_prototype` 的页面结构新增可选 `app` / `module`，页面清单与原型卡按应用分组。

## 验证方式

- 内核单测新增：工作区解析与迁移（临时目录）、旧会话重绑、按应用分析的归一与校验、说明书/迭代说明书展开、原型技能留痕列。
- `scripts/e2e.mjs`：创建带自定义工作区的项目 → 打开需求会话断言 `cwd` 为工作区 → 生成分析并检查 `04-analysis/` 落在工作区 → 预览返回 `sessionId` 非空 → 分析含 `applicationDesigns` / `integrationSystems` → 说明书含按应用章节。
- `scripts/host-verify.mjs`：真实宿主下断言 `GET /session/skills` 的 `cwd`、权限目录与切换、`POST /session/open` 返回预设、预览地址可被右栏认领（无右栏时断言降级原因）。
- 客户端手工核对：白底卡片、权限下拉与二次确认、完全权限提示、预览打开右栏。

## 未决问题

- 技能物化写入用户工作区 `.dsh/skills` 会新增一个目录；若用户不希望目录被改动，后续可提供「技能物化目录」设置项。本期按宿主文件系统技能约定处理。
- 旧会话重绑后不迁移聊天记录，只迁移产物文件；如需保留历史对话，需要在宿主会话存储层实现导出，本期不做。
- 完全权限的二次确认沿用工作台弹窗样式；若宿主后续提供统一的「风险确认」组件，再替换为宿主组件。
