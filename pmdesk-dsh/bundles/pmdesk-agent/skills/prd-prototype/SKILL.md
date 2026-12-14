---
name: prd-prototype
description: "界面原型：先读取涉及应用的设计规范，再按分析结果把每个功能落到具体页面，生成可预览、可交互的系统界面原型（自包含 HTML），标注所属应用与模块，覆盖默认、空、错误、成功等状态，并说明关键交互。提交 generate_prototype 时必须给出设计规范来源与令牌。"
---

# 界面原型

## 何时使用

- 分析版本已确认，需要生成或更新原型。
- 分析中新增了功能或应用，需要补齐对应页面。

## 输入

- `pmdesk_query kind=requirement`：最新分析版本，重点 `applicationDesigns[].functions`。
- `pmdesk_query kind=applications`：应用清单，用于页面上的应用归属。
- `pmdesk_query kind=knowledge`：定位涉及应用的设计规范文档；再用 `pmdesk_read_doc` 按 relPath 深读设计规范全文，取得来源路径与令牌。
- 分析 `applicationDesigns[].functions[].fields/states/interactions`：页面字段、状态与交互的第一来源。

## 先读设计规范

1. 对每个涉及应用，先找该应用「设计规范」目录下的规范文件；没有则用全局「设计规范」。
2. 从规范中提取令牌：`accent`、`text`、`muted`、`background`、`border`、`radius`、`fontSize`、`fontFamily`。
3. 令牌值必须来自规范原文：颜色写 `#rrggbb` 或 `#rgb`，长度写像素值（如 `10px`），不得自拟。
4. 把应用名、来源路径与令牌写入 `designSpec.applications`；核壳会校验来源必须位于设计规范目录。

## 页面结构

调用 `pmdesk_propose_action` 提交 `generate_prototype`，每个页面在数据字段之外必须提供 `html`——自包含交互页面：

```json
{
  "action": "generate_prototype",
  "payload": {
    "analysisVersion": 2,
    "designSpec": {
      "applications": [
        {
          "name": "项目范围内的应用名",
          "sources": ["应用管理/APP-0001/设计规范/设计规范.md"],
          "tokens": {
            "accent": "#2b6cff", "text": "#1f2329", "muted": "#646a73",
            "background": "#f7f8fa", "border": "#dee0e3",
            "radius": "10px", "fontSize": "13px"
          }
        }
      ]
    },
    "pages": [
      {
        "name": "客户资料导入",
        "app": "项目范围内的应用名",
        "module": "客户管理",
        "functions": ["导入客户资料"],
        "states": [
          {"name": "默认", "description": "字段与按钮布局"},
          {"name": "校验失败", "description": "错误行高亮与错误清单入口"},
          {"name": "导入成功", "description": "结果摘要与后续动作"}
        ],
        "interactions": ["选择文件后立即校验模板"],
        "html": "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>客户资料导入</title><style>…</style></head><body><div class=\"page\">…</div><script>…</script></body></html>"
      }
    ]
  }
}
```

## html 契约（硬性）

1. **界面结构**：系统框架（顶栏、应用名与模块名）、页面标题、功能区块以真实控件呈现（表单字段、列表、按钮，控件取自分析 `fields/interactions`）、状态切换控件（默认/空/加载/错误/无权限，取自 `states`）、页间导航（`?page=N` 相对链接）。
2. **设计令牌**：颜色、圆角、字号、字体一律使用内核注入的 CSS 变量——`var(--page-accent)`、`var(--page-text)`、`var(--page-muted)`、`var(--page-bg)`、`var(--page-border)`、`var(--page-radius)`、`var(--page-font)`、`var(--page-font-size)`，每个变量带默认值兜底；组件形态参考设计规范的「组件（状态）」「交互与反馈」章节；不得硬编码其它品牌色。
3. **自包含**：无任何外部资源——禁止 `http(s)`/`//` 的 `src`、`href`、`@import`、外部字体；图形用 `data:` 或纯 CSS。
4. **交互纪律**：交互只能写内联 `<script>`（无 `src`），用 `addEventListener` 绑定；禁止 `on*` 属性与 `javascript:` URL。
5. **缺项纪律**：分析未提供的字段/交互以占位控件呈现并标注「分析未提供」，不得编造字段。
6. 单页 HTML 不超过 200KB，必须包含 `<html>` 或 `<body>` 与页面容器元素；违规整单被拒（`PROTOTYPE_HTML_INVALID`）。

## 硬规则

1. 每个页面至少绑定一条功能，功能名与分析版本完全一致；对不上的功能会返回 `PROTOTYPE_FUNCTION_UNKNOWN`，不得提交。提案同时带 `analysisVersion`，过期返回 `ANALYSIS_VERSION_STALE`。
2. 页面的功能说明、字段、状态与交互缺省时从分析同名功能继承；分析了没有的内容才显示「分析未提供」，不要编造字段。
3. 页面对象可写完整功能：`{"name":"导入客户资料","fields":[{"name":"客户名称","type":"文本","required":true}],"states":[{"name":"校验失败","description":"错误行高亮"}],"interactions":["选择文件后立即校验模板"]}`。
4. `app` 填项目应用清单中的名称；清单外的系统不建页面，写入集成说明即可。
5. 每个页面必须有 `module`，与设计规范中的模块划分一致；缺失会被拒绝（`PROTOTYPE_MODULE_REQUIRED`）。
6. 涉及应用已有设计规范时，必须提交对应 `designSpec`，缺失会被拒绝（`PROTOTYPE_DESIGN_SPEC_REQUIRED`）；来源越界或令牌非法同样拒绝。
7. 状态至少覆盖默认与一个异常态；有提交动作的页面必须有成功态。
8. 表格类页面写明分页、筛选、排序、空数据表现；导入类页面写明模板下载与错误清单。
9. 不画设计系统里不存在的控件；颜色、间距、圆角只能取自设计规范令牌。

## 标注副本（评审入口）

- 内核把原型页面写入 `06-prototypes/pages/` 时，自动为每页生成同目录 `<页面名>.annotated.html` 可标注副本（内嵌标注运行时与标注数据块，原件不变）。
- 评审者打开标注副本即可点选元素写修改意见；副本随页面再生成重建，评审应在该版本确认前完成标注。
- 模型读取标注：`pmdesk_read_doc` 按 relPath 读副本内的 `__ANNOTATIONS__` 块，按 page-annotator 契约把条目归类到页面修改提案（`generate_prototype`）。
- 模型不自行注入、不改写 HTML 文件。

## DSH 运行适配

- 页面 HTML 随提案进入 `pages[].html`，内核净化校验后写入原型版本；预览时内核注入设计令牌 CSS 变量，并以原型专用 CSP（允许内联脚本、禁止一切外部资源）提供页面，交互在内联脚本范围内生效。
- 不执行技能包内截图脚本；说明书附录与缩略图由内核生成。
- 提交前确认本会话已加载 `prd-prototype`，门禁会检查并记录技能版本。
- 原型确认后才可生成说明书；追加页面后需要重新确认，再生成新版本说明书。
