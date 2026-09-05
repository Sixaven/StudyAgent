# Milestone 4 验收记录

日期：2026-09-05。完成 BIZ-IN-01、BIZ-DB-04、BIZ-IN-02、BIZ-IN-03、BIZ-IN-04、BIZ-IN-05。

阶段目标：白名单来源发现 → 正文获取与原始归档 → 解析、质量检查、规范化、切块 → 原子发布 → 运行追踪与重跑。

## 实现结果

- `config/sources.json` 维护两项官方 GitHub Release 与 Hugging Face 官方 RSS 的来源范围、频率、类型和主题条件。
- RSS/Atom 支持稳定标识、日期和剩余候选快照；Release 使用官方分页接口和单条公开正式发布接口。单来源每轮处理最多 50 条，候选与分页状态同事务入库。
- 原始响应通过既有 RawArchive 保存；HTML 使用 Cheerio 提取 article/main 和 Turndown 保留 Markdown 结构；Release 保留原始 JSON，解析其正文。真实标题 ID 可绑定引用锚点。
- 复用 normalizeDocument、chunkDocument 和 KnowledgePublishPort；不直接从来源适配器写入 SQLite/FTS。
- 新迁移保存运行、来源、条目、阶段、失败原因、版本及归档关联、重试与耗时；最新条目状态和本轮历史同时提交。
- 临时错误最多重试两次；长 Retry-After 持久化并延期，手工重跑也不能提前请求。条目失败隔离，取消和限流中的未完成条目保留为 pending。
- 单进程调度支持频率检查、避免重叠、停止并等待当前运行结束；使用前台进程，不创建系统后台任务。
- HTTP 固定经检查的公开 DNS 地址并保留 TLS 主机名；每次重定向重新检查来源范围；限制 HTTPS、请求时长和响应大小。

## 实际验证

| 操作 | 结果 |
|---|---|
| `npm test` | 构建及全部 32 项检查通过，包括新增 10 项采集检查 |
| `npm run ingest:acceptance` | 真实官方 Release 发布 4 条，逐条重跑 4 条，重复发布 0 条；重开数据库后得到 4 条 Evidence，原文区间逐字一致 |
| `npm run knowledge:demo` | 既有知识样例、幂等与版本回跳演示通过 |
| `npm run learning:demo` | 既有学习恢复、结算及重复请求演示通过 |

真实闭环验收 runId：`3f1ba2a6-307c-4695-b931-ca175fc4ac87`，保留目录：`C:\Users\K\AppData\Local\Temp\studyagent-ingestion-live-WKs8Ts`。业务运行数据不进入 Git。

全部来源试运行 `fa771bca-fef9-4c4c-9d6d-4b5d2023c2e1`：OpenAI Agents Python 发布 4 条，MCP 当前所扫描分页在 30 天窗口内没有候选，Hugging Face 超时并在两次重试后失败。前两个来源不受失败影响。此记录保存在 `var/m4-acceptance.sqlite`；原始资料位于 `var/m4-acceptance-raw/`。

自动化场景还覆盖 RSS/Atom、主题排除、网页锚点、解析失败保留归档、过短跳过、来源/条目重跑、资料更新保留旧版、数据库重开、候选与游标回滚、长限流延期、调度重叠和安全地址边界。

## 操作方式

从项目根目录执行：

```sh
npm run ingest -- once
npm run ingest -- once --source openai-agents-python
npm run ingest -- retry --source openai-agents-python
npm run ingest -- retry --source openai-agents-python --item <stable-release-id>
npm run ingest -- status --run <run-id>
npm run ingest -- schedule
```

`status` 返回来源结果和条目 key、状态、失败阶段、重试次数，条目 key 可直接用于定向重跑。`retry --source` 重试失败/未完成条目并重新发现来源，`retry --item` 只处理已保存的指定条目。定时运行按 Ctrl+C 停止。

配置路径可用 `--config` 指定。存储复用 `STUDY_DATABASE_PATH`、`STUDY_RAW_FILES_PATH`。采集参数：`STUDY_INGEST_TIMEOUT_MS` 默认 15000、`STUDY_INGEST_MAX_BYTES` 默认 5242880、`STUDY_INGEST_TICK_MS` 默认 60000。来源频率、主题关键词、启用状态在 JSON 配置中调整。

独立调用使用 `createIngestion(config, sources)`，执行 `service.run()` 后调用 `close()`；调度先 stop，再关闭数据库。可注入 HTTP、Clock 和 Sleeper 用于确定性运行检查。

## 明确限制

- Hugging Face 在本机真实请求超时，未宣称该来源真实正文采集已通过；RSS/HTML 全链路通过受控响应与真实 SQLite 验证。网络恢复后可按来源重跑，无需更改代码或数据库。HTTP 当前直连，不自动使用环境代理。
- GitHub API 按分页继续扫描；一次无候选不代表全来源没有近期更新。完整扫描后回到新一轮最近 30 天窗口，窗口外修订通过条目重跑获取。
- GitHub 页码分页受上游插入影响，重复记录由版本幂等消除，后续从第一页重新扫描弥补变化；不承诺外部源的快照隔离。
- 原始发现列表不单独作为资料版本保存；每条正式正文响应归档。中途进程退出的 run 可没有最终摘要，但已持久化候选继续可处理。
- 独立 HTML 更新列表抓取仍为不适用项；没有引入队列、多进程调度、摘要生成或通知。
- Node SQLite 仍有实验性提示，与前序 Milestone 一致。

解析实现参考：[Fast XML Parser](https://github.com/NaturalIntelligence/fast-xml-parser)、[Cheerio 文档](https://cheerio.js.org/docs/basics/loading/)、[Turndown](https://github.com/mixmark-io/turndown)。外部资料内容始终作为数据处理。
