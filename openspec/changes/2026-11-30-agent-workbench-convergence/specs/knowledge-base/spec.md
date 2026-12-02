## MODIFIED Requirements

### Requirement: 产物预览
系统 SHALL 通过宿主右侧边栏预览产物，支持 HTML、Markdown、Word 与 PDF，不要求下载文件；预览内容自包含且不引用外部资源；流程图按渲染器形态预览，说明书按生成技能版本预览。

#### Scenario: 预览说明书
- **WHEN** 用户点击说明书产物的预览
- **THEN** 系统先把该版本物化为会话工作区文件，再在宿主右侧边栏打开
- **AND** 目录、章节与图片与生成时一致
- **AND** 技能化版本页脚标注生成技能与版本

#### Scenario: 预览原型
- **WHEN** 用户点击原型产物的预览
- **THEN** 系统把指定页面物化为 HTML 文件并在宿主右侧边栏打开
- **AND** 多页原型提供页面切换入口

#### Scenario: 预览流程图
- **WHEN** 用户点击流程图产物的预览
- **THEN** 系统把自包含 HTML 物化并在宿主右侧边栏打开
- **AND** renderer=archify 时按流程步骤顺序展示可交互工作流图（内联 SVG、节点悬停可见、无脚本执行）
- **AND** renderer=builtin 时按步骤清单展示起点、动作、条件与终点
- **AND** 页面不请求外部脚本、样式、字体或图床

#### Scenario: 预览 Word 与 PDF
- **WHEN** 用户点击 Word 或 PDF 产物的预览
- **THEN** 系统把对应格式的文件物化到会话工作区并在宿主右侧边栏打开
- **AND** 宿主侧栏不声明支持该格式时，给出明确提示并提供下载或新标签页入口
- **AND** 不在应用页面内以内联 HTML 或 iframe 伪装预览

#### Scenario: 产物不可用
- **WHEN** 产物文件缺失、损坏或与生成记录不一致
- **THEN** 系统返回明确的不可用原因
- **AND** 不返回空白页、损坏文件或降级占位

#### Scenario: 访客预览
- **WHEN** 访客预览产物
- **THEN** 系统仅允许已发布说明书与已确认原型
- **AND** 拒绝草稿产物并说明原因

## ADDED Requirements

### Requirement: 宿主侧栏预览桥接
系统 SHALL 为产物预览定义可替换的宿主侧栏桥接：优先使用内置 `sidebarRight.openResource`，其次使用第三方插件注册的预览提供者（例如 `DSH-better-sidebar` 的适配器），两者都不可用时才回退到下载或新标签页。

#### Scenario: 使用内置右侧边栏
- **WHEN** 宿主提供 `sidebarRight` 服务
- **THEN** 系统用 `dsh-resource://file/session/<sessionId>/<relPath>` 地址调用 `openResource`
- **AND** 返回成功时不在应用内渲染该文件

#### Scenario: 使用第三方预览提供者
- **WHEN** 第三方插件通过 `ctx.pmdeskPreview.registerProvider({ id, version: 1, open })` 注册了提供者
- **THEN** 系统在调用内置侧栏失败或不存在时调用该提供者
- **AND** 传入 `{ sessionId, relPath, mime, title }`
- **AND** 提供者返回 `true` 视为打开成功

#### Scenario: 无侧栏能力
- **WHEN** 内置侧栏与第三方提供者都不可用
- **THEN** 系统提示「宿主侧栏不可用」
- **AND** 提供下载或新标签页按钮
- **AND** 不静默回退到内联 HTML 渲染

#### Scenario: 提供者失败
- **WHEN** 第三方提供者抛错或返回 `false`
- **THEN** 系统继续尝试下一个提供者或回退入口
- **AND** 在界面上说明失败原因，不把失败显示为成功

#### Scenario: 插件依赖声明
- **WHEN** 插件包被安装或发布
- **THEN** 内置侧栏与第三方侧栏依赖以可选 peer 依赖声明
- **AND** 客户端不静态导入这些包，缺失时插件仍可加载
- **AND** `engines.dsh` 声明宿主版本范围

#### Scenario: 预览地址安全
- **WHEN** 系统构造会话文件地址
- **THEN** 路径每一段做组件编码并把反斜杠归一化为正斜杠
- **AND** 只允许打开位于当前会话工作区内的相对路径
- **AND** 拒绝绝对路径与越界路径