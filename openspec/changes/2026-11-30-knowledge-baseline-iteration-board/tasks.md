# 任务清单

## A 知识库命名与产品基线卡

- [x] A1 顶部导航「输出物」改为「知识库」，页面标题、空态与生成说明书提示同步
- [x] A2 知识库页顶部新增产品基线卡：材料计数、最新基线、待确认草稿、「生成产品基线」「刷新」
- [x] A3 待确认草稿卡片：预览正文与依据材料、确认写入、放弃

## B 知识库材料与产品基线生成

- [x] B1 `services/knowledge.mjs`：上传文档、已上线需求文档、既有基线、待确认提案与统计
- [x] B2 文本提取：md/txt/html/json/csv 直读；docx / xlsx 用 fflate 提取，失败标注原因
- [x] B3 `GET /projects/:id/knowledge`（`?text=1` 附正文，单文件 70k、总量 200k 截断）
- [x] B4 封闭动作清单新增 `publish_baseline`，apply 时写入 `产品基线/` 并留痕备份
- [x] B5 Agent 新增项目知识会话（open / say），项目提示段与宿主重启恢复
- [x] B6 `pmdesk_query` 支持知识库材料查询；前端「生成产品基线」打开会话并发送指令

## C 上传上限 50 MB

- [x] C1 服务端 `DOC_UPLOAD_LIMIT` 改为 50 MB，错误码与文案同步
- [x] C2 宿主 `readBody` 上限提到 96 MB，前端预检与提示改为 50 MB
- [x] C3 修订前序未归档变更 `2026-11-30-workbench-pages-refresh` 中的 5 MB 口径

## D 迭代详情看板

- [x] D1 `iterationDetail` 补 metrics、coverage、statusDistribution、milestones、blockers 与需求行字段
- [x] D2 新接口 `POST /projects/:id/iterations/:id/milestones` 批量写里程碑，逐条返回结果
- [x] D3 前端 `IterationDetailPage` 重做：页头操作、指标卡、分布与里程碑双栏、阻塞项、可勾选需求表、说明书版本表、基本信息折叠卡
- [x] D4 批量维护进展弹窗：勾选需求 + 里程碑 + 日期，展示成功失败条数

## E 验证与收尾

- [x] E1 内核单测：知识库材料、基线提案、上传 6 MB 与超限拒绝、迭代看板、批量里程碑、文案改名
- [x] E2 `npm test` 全绿（断言数不低于 211）
- [x] E3 `scripts/e2e.mjs` 补知识库与迭代看板断言，全绿（不低于 116）
- [x] E4 `scripts/host-verify.mjs` 补批量里程碑与知识库断言，全绿（不低于 33）
- [ ] E5 手工核对知识库、产品基线生成、上传 50 MB 文件与迭代详情页
- [ ] E6 与前序变更一并归档合并
