---
name: pmdesk-memory
description: "记忆事实：把会话中确认的事实整理为结构化候选记忆（范围/类型/陈述/来源/引用原话），以 propose_memory_facts 提案写入待确认事实，由用户在记忆确认台逐条决策；绝不直接确认。"
---

# 记忆事实

## 何时使用

- 会话中出现可以沉淀的事实：决策、偏好、约束、术语、已实现结论、迭代结论。
- 需要把对话结论登记为候选记忆，等待用户在记忆确认台确认。
- 采集或整理事实前，先确认范围（项目/产品/用户）与事实类型是否允许。

## 输入

- 当前会话绑定：`pmdesk_query kind=requirement`（需求会话）或 `pmdesk_query kind=project`（项目会话）。
- 现有事实：`pmdesk_query kind=facts`（可按 scope/applicationId/kind/factType/status/keyword 过滤），避免重复与冲突。
- 记忆文档：`pmdesk_query kind=memory`（产品级传 applicationId），正文用 `pmdesk_read_doc` 按 relPath 深读。

## 事实契约（字段照抄，不要自创键）

```json
{"projectId":"<项目 id>","facts":[{
  "scope":"project|product|user",
  "applicationId":"<产品级必填，应用 id>",
  "kind":"profile|system-index|baseline|integration|design-spec|decision|glossary|preference|iteration",
  "factType":"implemented|decided|constraint|term|preference|assumption|pending",
  "subject":"<主题，可选>","predicate":"<谓词，可选>","object":"<对象，可选>",
  "statement":"<一句话陈述，必填>",
  "confidence":0.9,
  "source":{"type":"session|document|output|url|screenshot|memory", "...":"按类型必填字段"}
}]}
```

## 硬规则

1. 只提交 `proposed` 候选事实：通过 `pmdesk_propose_action`（`action=propose_memory_facts`）提交，返回 `inserted/duplicates/conflicts/items`。确认由用户在记忆确认台逐条决策（adopt/reject），**绝不**自行调用确认接口，也不要声称已确认。
2. 会话来源（`source.type='session'`）必须带 `sessionId` 与 `messageId`（或 `turnId`），`quote` 必须是会话消息原文的逐字连续子串（去空白后至少 4 字）；拿不到原文就不写 session 来源，不编造 quote。会话必须归属当前项目。
3. 文档来源带 `relPath` 与 `quote`；`factType='implemented'` 必须带 `evidence`（`requirement|baseline|code|manual` 之一），规划、草稿与未确认内容只能写 `assumption`/`pending`，不得冒充「已实现」。
4. 范围规则：产品级事实必须带 `applicationId` 且属于当前项目；用户级事实不得带 projectId/applicationId/requirementId。
5. 重复项（内容哈希相同）会进 `duplicates` 不插入；同一主题/谓词的不同陈述会形成冲突组等待用户选择，不自动覆盖。
6. 提交前先读现有事实与记忆文档：已确认且非失效的内容不要重复提交；与已确认事实冲突时在提案摘要中说明。
7. 提案在用户确认前不写任何业务数据；报错时原样转述错误码与原因，不重试绕过。

## 工作方式

先用 `pmdesk_query kind=facts` 与 `kind=memory` 读取现状，再从会话中逐条整理候选事实（每条事实对应一条可定位来源），以 `pmdesk_propose_action` 提交 `propose_memory_facts` 提案；用户确认后事实进入待确认清单，后续确认/拒绝只在记忆确认台完成。
