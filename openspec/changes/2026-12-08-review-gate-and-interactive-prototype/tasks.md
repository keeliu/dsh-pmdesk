# 任务清单：评审门禁修正、详情页追踪布局与交互式原型

## 1. 评审进入门禁修正

- [x] 1.1 `services/status.mjs` gateIssues：需求评审中门禁改为「已确认原型 + 已排入迭代 + 该迭代存在迭代说明书（任意状态）」；未排入迭代与无迭代说明书分别提示
- [x] 1.2 单测：更新 status.test.mjs 既有断言；新增草稿迭代说明书放行、未排入迭代阻断、原型未确认阻断
- [x] 1.3 node --check

## 2. 需求详情页追踪布局

- [x] 2.1 `client.js` DossierPage：需求追踪里程碑卡片移至左栏「需求内容」之后；右栏保留「状态事件」独立卡片
- [x] 2.2 node --check

## 3. 原型交互化

- [x] 3.1 技能重写 `bundles/pmdesk-agent/skills/prd-prototype/SKILL.md`：每页产出自包含交互 HTML（设计令牌 CSS 变量、真实控件、状态切换、?page=N 导航、内联脚本纪律、无外部资源）；修正 kind=docs 漂移
- [x] 3.2 `services/prototype-html.mjs`：默认渲染器升级为交互式界面（字段控件、交互按钮、状态切换、页导航、内联脚本），令牌注入保留
- [x] 3.3 `services/actions.mjs`：generate_prototype 接受 page.html；新增 sanitizePrototypeHtml（允许内联脚本，剥离 script src/iframe/object/embed/base/on*/javascript:/外部 URL）；自包含与长度校验，违规整单拒绝 PROTOTYPE_HTML_INVALID；说明书附录 A 每页附「打开交互原型」链接（target=_blank 新标签页）
- [x] 3.4 `api.mjs`：原型预览路由改用原型专用 CSP（default-src 'none' + style/script unsafe-inline + img data: + frame-ancestors 'none'）；其余预览 CSP 不变
- [x] 3.5 单测：prototype-html.test.mjs 交互断言更新；新增净化/校验失败/预览 CSP 用例；agent 技能源契约测试
- [x] 3.6 node --check

## 4. 验证

- [x] 4.1 内核全量测试全绿（335/335）
- [x] 4.2 agent 测试全绿（17/17）
- [ ] 4.3 e2e 跑既有脚本（含 1 条已知失败）无新增失败
- [ ] 4.4 宿主重启后实机核对：评审门禁三路径、详情页新布局、交互原型生成-预览-确认闭环、说明书内原型仍静态
