# 学习、知识与采集验收

2026-09-05。M1–M5 覆盖 SQLite 初始化与迁移、会话和原子结算、版本化发布和检索、增量采集与集成。M5 的 `npm test` 35 项通过，`npm run business:demo` 离线闭环通过。

`npm run business:acceptance` 实际采集 [OpenAI Agents Python v0.22.0](https://github.com/openai/openai-agents-python/releases/tag/v0.22.0)，随后在本地模拟新版本。重开后原引用仍绑定旧版，篡改引用和跨用户读取均被拒绝。评价来自结构化输入。Hugging Face 请求超时，RSS/HTML 仅通过受控响应验证。

M4 的 `npm run ingest:acceptance` 发布 4 条 Release，重跑未重复发布。以下命令按需执行，采集会访问网络并写入配置的数据库。

```sh
npm run ingest -- once
npm run ingest -- once --source openai-agents-python
npm run ingest -- retry --source openai-agents-python
npm run ingest -- retry --source openai-agents-python --item <stable-release-id>
npm run ingest -- status --run <run-id>
npm run ingest -- schedule
```
