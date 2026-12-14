# 规格：插件版本治理（version-governance）

## ADDED Requirements

### Requirement: 内核 API 版本号

内核声明单调递增的整数 apiVersion，并通过 /health 与 /version 对外暴露；每次新增或破坏性变更路由时递增。

#### Scenario: 健康检查携带 API 版本

- **WHEN** 请求 GET /health
- **THEN** 响应包含整数 apiVersion

#### Scenario: 版本报告携带 API 版本

- **WHEN** 请求 GET /version
- **THEN** 响应包含 apiVersion 与三个 bundle 的本地版本信息

### Requirement: 工作台启动版本门禁

工作台启动时检查内核 apiVersion；低于工作台要求的最小版本、缺失该字段或健康检查不可达时，显示全屏升级提示页而不是进入功能页面；提示页包含升级步骤指引。

#### Scenario: 旧内核被拦截

- **WHEN** 工作台加载时内核返回 apiVersion 低于 MIN_API_VERSION
- **THEN** 渲染升级提示页，说明"插件内核版本过旧，部分页面会出现接口不存在"
- **AND** 页面给出拉取代码、打包安装、重启 DSH 的步骤

#### Scenario: 新内核正常进入

- **WHEN** 内核 apiVersion 大于等于 MIN_API_VERSION
- **THEN** 正常渲染工作台主界面

#### Scenario: 接口不存在错误附带升级线索

- **WHEN** 任何接口返回"接口不存在"类 404
- **THEN** 错误提示追加"若为新版界面，请检查插件内核是否已升级"

### Requirement: 插件打包脚本与升级文档

仓库提供打包脚本，将三个 bundle 以一致版本打包为可安装插件包；版本不一致时打包失败。仓库提供升级文档，覆盖源码直连与异机安装两条路径，明确三件套必须同源同版本。

#### Scenario: 版本一致时打包成功

- **WHEN** 三个 bundle 的 package.json 版本一致且运行打包脚本
- **THEN** 产出 dist/pmdesk-plugin-<版本>.zip

#### Scenario: 版本不一致时打包失败

- **WHEN** 任一 bundle 版本与其他不一致
- **THEN** 脚本报错退出并指明不一致的包

### Requirement: 版本检查对比 git 仓库

版本与更新页除本地磁盘比对外，还对比 git 远端仓库中三个 bundle 的版本号与内核 apiVersion；远端地址与分支可配置并持久化；检查结果带缓存，支持手动强制刷新；远端不可达时展示原因且不影响本地信息展示。

#### Scenario: 远端有新版本

- **WHEN** 远端仓库 main 分支的 workbench 版本高于本地运行版本
- **THEN** 版本页远端卡片显示该包"可更新"，并给出远端版本号与检查时间

#### Scenario: 强制刷新绕过缓存

- **WHEN** 用户点击「重新检查」且距上次检查不足 5 分钟
- **THEN** 重新访问远端获取最新版本号

#### Scenario: 远端不可达

- **WHEN** 远端克隆超时或地址错误
- **THEN** 远端卡片显示具体失败原因，本地信息照常展示

#### Scenario: 配置远端地址并持久化

- **WHEN** 用户在版本页修改远端地址与分支并保存
- **THEN** 配置写入设置项，下次检查使用新地址
