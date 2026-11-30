## ADDED Requirements

### Requirement: 迭代说明书生成

系统 SHALL 按确定性模板把迭代内需求的分析版本与原型版本组装为迭代说明书，生成记录版本、技能绑定与来源指纹；生成过程不调用模型，技能调用记录 `tokens = 0`。

#### Scenario: 生成说明书
- **WHEN** 用户在迭代详情点击生成说明书
- **THEN** 系统组装全部已具备分析版本的普通需求，写入 `iteration_specs`（版本自增）
- **AND** 写技能执行记录（阶段「说明书」、触发「文档生成」、tokens 0）

#### Scenario: 史诗不参与组装
- **WHEN** 迭代内含 `level = epic` 的需求
- **THEN** 该史诗不参与说明书组装
- **AND** 只在清单中列出其标题作为上下文

### Requirement: 说明书导出

系统 SHALL 支持把迭代说明书导出为 HTML、Word 与 PDF；导出失败时降级为可下载的 HTML，不阻断发布流程。

#### Scenario: 导出 Word
- **WHEN** 用户选择导出 Word
- **THEN** 系统按标准章节结构生成 `.docx`，文件名含迭代名称与版本
- **AND** 生成的文档包含概述、需求清单、逐需求章节与附录

#### Scenario: 导出 PDF 失败降级
- **WHEN** 本机缺少 Chrome/Edge 导致 PDF 渲染失败
- **THEN** 系统返回 `PDF_UNAVAILABLE` 并给出 HTML 下载地址
- **AND** 不修改说明书状态

### Requirement: 再生成与失效标记

系统 SHALL 在迭代内容变化后把已有说明书标记为 `stale = 1`，再生成时创建新版本并保留历史版本；历史版本不改写。

#### Scenario: 内容变化标记失效
- **WHEN** 迭代内新增需求、需求分析版本变化或需求被移出迭代
- **THEN** 该迭代的已发布说明书 `stale` 置 1
- **AND** 迭代详情显示「说明书需重新生成」

#### Scenario: 再生成保留历史
- **WHEN** 用户重新生成说明书
- **THEN** 系统创建新版本并置 `stale = 0`
- **AND** 旧版本仍可预览与下载

### Requirement: 发布前说明书门禁

系统 SHALL 在发布迭代前校验存在 `status = published` 且 `stale = 0` 的说明书；不满足时拒绝发布并保持迭代状态。

#### Scenario: 缺少说明书
- **WHEN** 用户发布迭代但没有任何已发布且未失效的说明书
- **THEN** 系统返回 `ITERATION_SPEC_MISSING` 并列出缺失原因
- **AND** 迭代状态保持原值，容量与阻断校验结果一并返回

#### Scenario: 说明书已发布
- **WHEN** 存在满足条件的说明书且容量、阻断校验通过
- **THEN** 迭代置为 `released` 并写 `iteration-release` 事件与审计
