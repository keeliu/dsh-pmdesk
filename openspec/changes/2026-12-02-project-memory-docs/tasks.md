# 任务

## 1 索引与文件

- [x] 1.1 `project_memory_docs` 建表与查询（active/stale/superseded）
- [x] 1.2 `memory.mjs`：写入、版本、哈希去重、过期检测、按索引读取正文

## 2 生成与确认

- [x] 2.1 动作 `generate_memory_doc` 进入封闭清单与技能门禁
- [x] 2.2 提案确认后写文件并登记索引，旧版置 superseded
- [x] 2.3 产品基线复用 `writeBaseline`，设计规范复用 `saveProjectDoc`

## 3 触发与读取

- [x] 3.1 `GET /projects/:id/memory`、`GET /projects/:id/memory/:kind`、`POST /projects/:id/memory/refresh`
- [x] 3.2 agent 每日检查（settings 记录上次运行）与整理指令
- [x] 3.3 `pmdesk_query kind=memory` 返回索引与正文
- [x] 3.4 分析记录 `memoryRefs`

## 4 前端

- [x] 4.1 设置 → 应用管理「项目记忆」查看与立即整理
- [x] 4.2 需求详情/工作台展示本次分析引用的记忆版本

## 5 技能与提示词

- [x] 5.1 `pmdesk-baseline`、`prd-design-spec` SKILL.md 补全；prd-context/prd-analysis 写明先读记忆
- [x] 5.2 系统提示补 `generate_memory_doc` 载荷与每日整理规则

## 6 验证

- [x] 6.1 单测：写入版本、去重、stale 判定、索引读取
- [x] 6.2 `npm test` 全绿，e2e 通过
