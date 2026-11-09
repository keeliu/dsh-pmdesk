# ADR-0001 宿主运行时与持久化选型

- 状态：已采纳（2026-11-08）
- 决策者：pmdesk 重构 W0
- 相关：ADR-0002、ADR-0003、ADR-0004

## 背景

pmdesk 的工作台内核依赖 SQLite（`node:sqlite` 的 `DatabaseSync`）、服务端 Web 路由和一套自带的密钥加密。
DSH 插件运行在宿主进程里，运行时版本、可用的持久化设施、依赖解析路径都不由我们决定，
必须先在真实宿主里测量，再决定内核是"原样搬"还是"换实现"。

## 决策

1. 内核继续使用 `node:sqlite`（`DatabaseSync`），数据库文件放在插件数据目录，由 `PMDESK_DATA_DIR` 指定。
2. 以 `ctx.storage` 的 KV 能力作为**备份/导出**通道，不作为主存储。
3. 每个 bundle 自带 `node_modules`（不依赖宿主 profile 的依赖解析），需要第三方库时在 bundle 内 `pnpm install`。
4. 宿主服务一律先在 `export const inject` 声明再访问，禁止裸 `ctx.get(...)` 当成"应该存在"。

## 证据

Spike `@local/pmdesk-spike-env`（`pmdesk-dsh/spikes/w0-env`），`GET /pmdesk-spike/env` 实测：

| 探测项 | 结果 |
| --- | --- |
| 宿主 Node | `v24.21.0`，win32/x64，`execPath = D:\Program Files\dsh-zm\DeepSeek Harness.exe` |
| 宿主 cwd | `C:\Users\5\.dsh\profiles\desktop` |
| `import('node:sqlite')` | 成功，`DatabaseSync` 建表/插入/查询往返正常（1ms），`PRAGMA journal_mode = WAL` 可设 |
| `ctx.storage.backend.names()` | 仅 `['json']`，`hasKv = true`，KV 单元 `setGlobal/loadAll/close` 往返成功 |
| 第三方依赖 | `import { z } from 'zod'` 在 bundle 内直接失败（`Cannot find package 'zod'`），bundle 内 `pnpm install` 后成功 |

约束：storage 的单元名/表名必须匹配 `^[a-z][a-z0-9_]*$`（`invalid unit name '...'` 是硬错误）。

## 后果

- 内核可近乎原样迁移，`db.mjs` 只需要把数据目录改成可注入（已完成：`PMDESK_DATA_DIR`）。
- 备份/导出可以走 KV，但**不能**把 KV 当查询存储：它没有索引、没有事务、没有 SQL。
- 打包体积增加（`node_modules` 进 bundle），需要在发布说明里写清楚。

## 替代方案与否决理由

- 纯 KV 存储：失去事务与联表查询，14 阶段门禁要做的多表校验会退化成全表扫描，否决。
- SQLite WASM：多一层二进制加载与文件锁语义，和 `node:sqlite` 相比只增加不确定性，否决。
