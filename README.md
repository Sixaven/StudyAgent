# StudyAgent

## 项目简介

面向 AI 工程、Agent 与 AI Coding 的单用户学习 Demo。用同一套学习任务对照手写循环和 LangChain，
观察模型如何选择工具、使用证据和恢复学习进度。[HarmonyOS 客户端](https://github.com/Sixaven/StudyAgentHarmony) 独立维护。

## 核心功能

- 定时采集白名单资料，按版本检索并追溯原文。
- 在持续聊天中讲解、提问、评价和安排复习，支持流式预览、停止与重试。
- 通过调试接口查看模型输入、工具调用和 Token 预算。重置会清除当前用户的聊天和学习记录，保留知识资料。

## 技术架构

Node.js + TypeScript，SQLite 负责持久化与全文检索。

```mermaid
flowchart LR
    UI[HarmonyOS] <-->|HTTP/SSE| Chat[聊天应用]
    Chat --> Agent[单 Agent]
    Agent <--> Model[模型]
    Agent --> Tools[受控工具] --> Business[学习与知识服务]
    Ingest[定时采集] --> Business
    Business --> DB[(SQLite)]
```

## 快速开始

使用 Node.js 22.17+（22.x），在仓库根目录执行以下命令。

```sh
npm ci
npm run chat:serve -- --mode script --dir var/chat-demo
```

服务默认监听 `http://127.0.0.1:3000`。客户端连上后发送“学习 Agent”即可体验预设回复，无需密钥。
默认模式仅开放聊天查询。调试接口由[独立配置](config/debug.json)控制，启用时仍可重置学习数据。使用真实模型前，按[聊天服务说明](docs/design/chat.md)准备主题、资料和环境凭据。

- 离线观察模型与工具循环可运行 `npm run agent:demo`，对照两种引擎可运行 `npm run langchain:compare`。
- [执行器](config/agent-runtime.json)与[模型](config/agent-model.json)分别配置。换机时保留完整的
  [分词资源](assets/tokenizers/deepseek/)，运行 `npm run tokenizer:prepare` 可校验本地文件。

## 目录导航

在 `src/` 下，从 `bootstrap/` 找组装入口，`application/` 看聊天与调试流程，
`agent/` 看模型决策，`business/` 看领域规则，`infrastructure/` 看具体适配。

## 开发文档

[文档导航](docs/README.md) · [开发约定](AGENTS.md) · [当前交接](HANDOFF.md)

[Agent 演示](docs/design/agent.md) · [双引擎对照](docs/design/langchain.md) · [调试协议](docs/design/debug-api.md)
