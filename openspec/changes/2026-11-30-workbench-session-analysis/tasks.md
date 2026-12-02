# 任务清单

## A 会话工作区与旧数据迁移

- [x] A1 新增 `services/workspace.mjs`：`projectWorkspaceRoot` / `legacyWorkspaceRoot`，确保目录与一次性复制
- [x] A2 `outputs.mjs`、`preview.mjs`、`skills.mjs`、`project-docs.mjs` 统一使用工作区根目录
- [x] A3 Agent `openSession` / `openProjectSession` / `session/skills` 使用工作区根目录
- [x] A4 `requirement_sessions` 增补 `cwd` 列；`repo.rebindSession` 支持重绑并同步 `output_files`
- [x] A5 旧会话重建与旧产物复制、`workspace-migrated` 事件、会话头部路径展示

## B 会话权限切换

- [x] B1 Agent 新增权限预设查询与切换接口（catalog / current / set，完全权限需 `ackRisk`）
- [x] B2 切换写事件与审计（操作人、需求、前后预设）
- [x] B3 客户端输入框权限下拉：中文标签、当前值、失败提示、完全权限二次确认
- [x] B4 宿主内切换后刷新可见；服务不可用时禁用并说明原因

## C 分析按应用与集成按系统

- [x] C1 `normalizeAnalysis` 新增 `applicationDesigns` / `integrationSystems` 与别名、汇总兼容
- [x] C2 校验：应用功能缺失、范围内外冲突、未登记应用提示；错误码与文案
- [x] C3 Agent 提示词：先查项目应用清单（`pmdesk_query kind=applications`），区分范围内应用与范围外集成，按技能契约输出结构
- [x] C4 右屏 `CardBlock`：应用功能设计、业务规则、支撑功能、集成系统、关联应用与验收独立卡片，白底与设计令牌
- [x] C5 设计阶段卡片：流程图（renderer + 技能版本）、原型（按应用分组）；原型页支持 `app` / `module` 字段与产物命名
- [x] C6 `analysisMarkdown`、`buildSpecContent`、迭代说明书 Markdown/HTML 同步按应用与系统展开

## D 技能入口与门禁

- [x] D1 会话创建传入宿主默认代理预设；预设缺失时记录原因
- [x] D2 注册 `pmdesk_skill` 工具：返回技能内容、记录需求级使用留痕
- [x] D3 `pmdesk_propose_action` 门禁：分析需 prd-analysis、流程需 prd-visuals/archify、原型需 prd-prototype、流程图需 prd-visuals/archify
- [x] D4 `skillTrace` 写入分析 JSON、`prototypes.skill_trace_json` 与 `flowcharts.skill_slug/skill_version`，右屏与产物展示技能版本
- [x] D5 系统提示与快捷指令更新：先加载技能再提交提案；流程图改走 `generate_flowchart`
- [x] D6 技能正文适配：`skills/<slug>/SKILL.md` 五篇（prd-analysis / prd-visuals / prd-prototype / prd-quality / prd-assemble）含 DSH 运行适配段；会话创建时覆盖物化 SKILL.md
- [x] D7 新增 `generate_flowchart` 动作与 `services/flowchart-html.mjs` 确定性渲染器，产物登记与预览可用
- [x] D8 `DEFAULT_STAGE_BINDINGS` 补 `archify`；`pmdesk_query` 增 `applications` 种类

## E 预览走宿主右栏

- [x] E1 客户端每次重新解析 `sidebarRight`，返回失败原因
- [x] E2 预览前自动建立需求会话并重试一次
- [x] E3 右栏不可用时的原因提示与下载兜底

## F 验证与收尾

- [x] F1 内核单测：工作区解析与迁移、重绑、按应用分析、说明书展开、技能留痕
- [x] F2 `npm test` 全绿（断言数不低于 217）
- [x] F3 `scripts/e2e.mjs` 补工作区、按应用分析、预览会话断言（不低于 119）
- [ ] F4 `scripts/host-verify.mjs` 补权限切换、预设、右栏预览断言（不低于 36）
- [ ] F5 真实宿主手工核对：白底卡片、权限下拉与二次确认、预览打开右栏、产物落在工作区
- [ ] F6 与前序未归档变更一并归档合并
