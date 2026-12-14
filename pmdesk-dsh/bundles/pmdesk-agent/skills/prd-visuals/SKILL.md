---
name: prd-visuals
description: "需求图表生成：从分析版本推导图表清单，生成业务流程图、系统架构图、功能流程图、数据流程图与时序图，并把节点、异常分支与正文一一对应。提交 generate_flowchart 时必须给出生成依据（basis）；archify 产出的自包含 HTML 随提案提交，由内核清洗入库。"
---

# 需求图表生成

## 何时使用

- 分析版本已确认或更新后，需要补流程图。
- 正文补充了异常/回退分支，需要同步图节点。

## 输入

- `pmdesk_query kind=requirement`：最新分析版本（flows、functions、applicationDesigns、integrationSystems、rules）。
- `pmdesk_query kind=skill-file` 或在会话中已加载的本技能正文。

## 图表清单

先给清单，再逐张产出。清单至少覆盖：

| 图 | 判定 | 对应正文 |
| --- | --- | --- |
| 业务流程图 | flows 非空 | 业务流程 |
| 功能流程图 | 存在多角色或多应用交接 | 对应应用的功能设计 |
| 系统架构图 | 存在两个及以上应用或集成系统 | 应用设计、集成说明 |
| 数据流程图 | 涉及数据对象的生产、流转或回写 | 功能说明、业务规则 |
| 时序图 | 多参与方按先后顺序交互 | 集成说明、业务规则 |

## 生成前必读

不同图类型先核对对应的分析内容，并把核对结果写进 `basis.refs`：

| 图类型 | 必读段落 |
| --- | --- |
| 业务流程图 business | `flows` 的节点、角色与分支 |
| 功能流程图 function | `applicationDesigns[].functions` 的交接点 |
| 系统架构图 architecture | `applicationDesigns` 的层次与 `integrationSystems` 的依赖 |
| 数据流程图 dataflow | 数据对象、来源、去向与触发时机 |
| 时序图 sequence | 参与方与消息顺序，含异常与回退 |

`basis.scenario` 用一句话说明业务场景（不少于 10 字）；`basis.refs` 至少一条，格式 `字段:取值`，且取值必须能在当前分析版本中解析（`flows:` / `functions:` / `rules:` / `integrations:`），否则返回 `FLOWCHART_BASIS_UNKNOWN`。提案同时带 `analysisVersion`，与最新分析版本不一致时返回 `ANALYSIS_VERSION_STALE`。

## 提交契约

```json
{
  "action": "generate_flowchart",
  "payload": {
    "title": "客户资料批量导入流程",
    "diagramType": "business",
    "basis": {
      "scenario": "运营在后台批量导入客户资料，错误行导出后修正再导入",
      "refs": ["flows:选择文件→校验→写入客户主数据", "functions:导入客户资料", "rules:导入失败保留原始文件"]
    },
    "analysisVersion": 1,
    "steps": [
      {"name": "选择导入文件", "kind": "start", "lane": "运营"},
      {"name": "校验模板与必填项", "kind": "step", "lane": "运营"},
      {
        "name": "模板校验通过？", "kind": "decision", "lane": "导入服务",
        "branches": [
          {"label": "通过", "steps": [{"name": "写入客户主数据", "kind": "data"}]},
          {"label": "不通过", "steps": [{"name": "导出错误清单", "kind": "step"}]}
        ]
      },
      {"name": "完成并提示结果", "kind": "end", "lane": "运营"}
    ],
    "renderer": "prd-visuals"
  }
}
```

- `kind` 取值：`start` / `step` / `decision` / `end` / `data` / `actor` / `system`，缺省 `step`。
- 节点名用动宾短句，不超过 20 字；判断节点末尾带问号。
- 判断后的分支写在 `branches: [{label, steps: [{name, kind}]}]`；内置渲染器按分支并列展示。`lane` 写所属角色或系统，连续同 `lane` 的节点渲染为一条泳道。
- 数据节点用 `data`（数据对象的产生/流转），参与角色用 `actor`，系统处理用 `system`，不要一律用 `step`。
- 时序图可用 `messages: [{from,to,text}]` 代替 `steps`。
- `renderer` 写本技能或 `archify`；未写时内核按项目已启用技能回退。
- 图题不得与需求标题相同；同一需求连续出图时标题需可区分版本。

## 技能 HTML

- archify 产出可交互的自包含 HTML 时，把它放进 `payload.html` 一并提交；内核会移除脚本、外链与事件属性后入库，并在产物中记录真实技能与版本。
- 只声明 `renderer` 而不提交 `html` 时，内核按 `steps` 用内置渲染器出图。
- 未绑定 archify/prd-visuals 时提交 `html` 会被拒绝（`FLOWCHART_HTML_NOT_ALLOWED`）。

## 硬规则

1. 图里的每个分支都能在正文找到对应描述；正文没有的分支不要画进图。
2. 异常/回退必须有节点，不允许只画成功主链路。
3. 节点数超过 12 个时拆成主流程 + 子流程两张，不堆在一张图里。
4. 提交前确认本会话已加载 `prd-visuals` 或 `archify`；未加载会被门禁拒绝并提示先加载。
5. 没有 `basis` 或依据为空会被拒绝，不得省略。

## 标注副本（评审入口）

- 内核把流程图查看页写入 `05-visuals/rendered/` 时，自动生成同目录 `<文件名>.annotated.html` 可标注副本（内嵌标注运行时与标注数据块，原件不变）。
- 评审者打开标注副本即可点选图元写修改意见；模型用 `pmdesk_read_doc` 读取副本内 `__ANNOTATIONS__` 块，按 page-annotator 契约把条目归类到改图提案（`generate_flowchart`）或改分析提案（`update_analysis`）。
- 模型不自行注入、不改写已渲染的 HTML。

## DSH 运行适配

- 不执行技能包内的渲染脚本、不读写 `interaction-log.json`；提交的 HTML 由内核清洗，缺省渲染由内核 `flowchart-html.mjs` 完成。
- 生成结果写入 `<工作区>/05-visuals/rendered/`，右屏「图表」块展示渲染器与技能版本。
- 需要改图时再提交一次 `generate_flowchart`，产生新版本；不要修改已渲染的 HTML。
