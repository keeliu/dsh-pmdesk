## ADDED Requirements

### Requirement: 产物目录与命名契约

系统 SHALL 按技能包 `artifact-contracts.md` 的目录与命名规则把产物写入需求工作区：澄清 `01-discovery`、上下文 `02-context`、设计决策 `03-design`、分析 `04-analysis`、图表 `05-visuals`、原型 `06-prototypes`、交付物 `07-deliverables`、质检 `08-quality`。

#### Scenario: 按契约落盘
- **WHEN** 一次分析版本被确认
- **THEN** 系统写入 `requirements/<需求slug>/04-analysis/04-analysis.json` 与 `04-需求分析.md`
- **AND** 图表写为 `05-visuals/rendered/D01-<标题>.html`，原型写为 `06-prototypes/pages/<应用>-<模块>-<功能>.html`

#### Scenario: 非法字符处理
- **WHEN** 文件名包含 `<>:"/\|?*` 或控制字符
- **THEN** 系统替换为 `-` 并压缩连续空白
- **AND** 同名文件按版本后缀区分，不覆盖历史文件

### Requirement: 增量同步与去重

系统 SHALL 以来源指纹判断产物是否需要重写：指纹一致时跳过写入，指纹变化时重写并更新 `content_hash`；手工编辑过的文件在被来源覆盖前先备份到 `.history/`。

#### Scenario: 重复同步
- **WHEN** 需求再次确认但分析、原型与说明书版本均未变化
- **THEN** 系统不重写任何文件，`output_files.updated_at` 保持不变
- **AND** 接口仍返回完整产物清单

#### Scenario: 覆盖手工编辑
- **WHEN** 来源版本变化且目标文件 `edited_at` 非空
- **THEN** 系统先把旧文件复制到 `.history/<时间戳>-<文件名>`
- **AND** 再写入新内容并更新 `edited_at` 为空、`generated_from` 为新指纹

### Requirement: 产物与功能点关联

系统 SHALL 在 `output_files` 记录 `function_id`，使每个功能点能反查其流程图、原型与说明书片段；功能点变更时保留 `function_id_history`。

#### Scenario: 反查产物
- **WHEN** 用户从功能点查看关联产物
- **THEN** 系统按 `function_id` 返回文件清单（种类、版本、路径）
- **AND** 未关联时返回空数组而非错误

### Requirement: 预览与下载

系统 SHALL 提供产物预览与下载：HTML 以只读方式渲染并带严格 CSP，Markdown 以转义后的 HTML 渲染，下载响应带 `Content-Disposition` 并写审计。

#### Scenario: 预览 HTML
- **WHEN** 用户请求某个 HTML 产物预览
- **THEN** 系统返回 `text/html; charset=utf-8`，附 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'`
- **AND** 响应头含 `cache-control: no-store`

#### Scenario: 下载审计
- **WHEN** 用户下载任一产物
- **THEN** 系统返回文件流并写 `output-download` 事件与审计记录
- **AND** 文件不存在时返回 404 `OUTPUT_MISSING`，不返回空文件
