# 任务

## 1 分析结构扩展

- [x] 1.1 `repo.mjs`/`actions.mjs` 分析归一化新增 `fields/states/interactions/diagramPlan`
- [x] 1.2 `generate_analysis` 入库保留图计划；`update_analysis` 合并规则一致
- [x] 1.3 分析右屏预览展示字段、状态与图计划（只读）

## 2 原型分析驱动

- [x] 2.1 `generate_prototype` 校验 `analysisVersion` 与功能归属（`ANALYSIS_VERSION_STALE` / `PROTOTYPE_FUNCTION_UNKNOWN` / `PROTOTYPE_ANALYSIS_INCOMPLETE`）
- [x] 2.2 页面功能缺省字段从分析继承
- [x] 2.3 `prototype-html.mjs` 渲染功能说明、字段表、状态矩阵与交互清单

## 3 流程图分析驱动

- [x] 3.1 `generate_flowchart` 校验 `analysisVersion` 与 `basis.refs`（`FLOWCHART_BASIS_UNKNOWN`）
- [x] 3.2 节点支持 `data/actor/system`、`branch`、`lane`
- [x] 3.3 `flowchart-html.mjs` 渲染泳道与分支

## 4 技能与提示词

- [x] 4.1 prd-analysis / prd-prototype / prd-visuals 正文补齐输入、字段与拒绝码
- [x] 4.2 系统提示补充生成前置校验与转述要求

## 5 验证

- [x] 5.1 新增内核单测（分析字段继承、引用拒绝、分支渲染）
- [x] 5.2 `npm test` 全绿，临时库 e2e 通过
