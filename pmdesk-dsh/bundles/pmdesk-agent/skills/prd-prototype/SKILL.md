---
name: prd-prototype
description: "界面原型：先读取涉及应用的设计规范，再按分析结果把每个功能落到具体页面，标注所属应用与模块，覆盖默认、空、错误、成功等状态，并说明关键交互。提交 generate_prototype 时必须给出设计规范来源与令牌。"
---

# 界面原型

## 何时使用

- 分析版本已确认，需要生成或更新原型。
- 分析中新增了功能或应用，需要补齐对应页面。

## 输入

- `pmdesk_query kind=requirement`：最新分析版本，重点 `applicationDesigns[].functions`。
- `pmdesk_query kind=applications`：应用清单，用于页面上的应用归属。
- `pmdesk_query kind=docs`：读取涉及应用的设计规范（没有应用专属规范时读全局「设计规范」目录），取得来源路径与令牌。
- `pmdesk_query kind=requirement` 中的 `applicationDesigns[].functions[].fields/states/interactions`：页面字段、状态与交互的第一来源。

## 先读设计规范

1. 对每个涉及应用，先找该应用「设计规范」目录下的规范文件；没有则用全局「设计规范」。
2. 从规范中提取令牌：`accent`、`text`、`muted`、`background`、`border`、`radius`、`fontSize`、`fontFamily`。
3. 令牌值必须来自规范原文：颜色写 `#rrggbb` 或 `#rgb`，长度写像素值（如 `10px`），不得自拟。
4. 把应用名、来源路径与令牌写入 `designSpec.applications`；核壳会校验来源必须位于设计规范目录。

## 页面结构

调用 `pmdesk_propose_action` 提交 `generate_prototype`：

```json
{
  "action": "generate_prototype",
  "payload": {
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
        "interactions": ["选择文件后立即校验模板"]
      }
    ]
  }
}
```

## 硬规则

1. 每个页面至少绑定一条功能，功能名与分析版本完全一致；对不上的功能会返回 `PROTOTYPE_FUNCTION_UNKNOWN`，不得提交。提案同时带 `analysisVersion`，过期返回 `ANALYSIS_VERSION_STALE`。
2. 页面的功能说明、字段、状态与交互缺省时从分析同名功能继承；分析了没有的内容才显示「分析未提供」，不要编造字段。
3. 页面对象可写完整功能：`{"name":"导入客户资料","fields":[{"name":"客户名称","type":"文本","required":true}],"states":[{"name":"校验失败","description":"错误行高亮"}],"interactions":["选择文件后立即校验模板"]}`。
2. `app` 填项目应用清单中的名称；清单外的系统不建页面，写入集成说明即可。
3. 每个页面必须有 `module`，与设计规范中的模块划分一致；缺失会被拒绝（`PROTOTYPE_MODULE_REQUIRED`）。
4. 涉及应用已有设计规范时，必须提交对应 `designSpec`，缺失会被拒绝（`PROTOTYPE_DESIGN_SPEC_REQUIRED`）；来源越界或令牌非法同样拒绝。
5. 状态至少覆盖默认与一个异常态；有提交动作的页面必须有成功态。
6. 表格类页面写明分页、筛选、排序、空数据表现；导入类页面写明模板下载与错误清单。
7. 不画设计系统里不存在的控件；颜色、间距、圆角只能取自设计规范令牌。

## DSH 运行适配

- 不执行技能包内截图脚本，不生成独立 HTML 文件清单；页面数据由内核写入原型版本并渲染，令牌注入默认渲染器。
- 提交前确认本会话已加载 `prd-prototype`，门禁会检查并记录技能版本。
- 原型确认后才可生成说明书；追加页面后需要重新确认，再生成新版本说明书。
