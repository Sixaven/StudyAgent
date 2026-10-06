# StudyAgent

## 项目简介

StudyAgent 是面向 AI 工程、Agent 与 AI Coding 学习的单用户 Demo。通过手写和 LangChain
两种 Single Agent 执行方式，学习模型—工具循环、上下文管理，以及可恢复、可追溯的学习交互。

后端使用 Node.js、TypeScript 和 SQLite，已实现白名单资料采集、全文检索、学习评价与结算、
聊天持久化及 HTTP/SSE 接口。资讯摘要与定时推送、后续学习推荐仍待完善；真实模型教学质量与
真机验证仍待验收。

本仓库维护后端。[HarmonyOS 客户端](https://github.com/Sixaven/studyAgent-harmony)
使用 ArkTS / ArkUI，在独立私有仓库维护。

## 架构设计

| 层 | 职责 |
| --- | --- |
| UI 层 | 展示聊天和资料来源，管理输入、请求状态与恢复，通过 HTTP/SSE 连接后端 |
| Agent 层 | 理解用户意图、组织上下文、调用模型和受控工具，编排学习与追问 |
| 业务层 | 保存学习事实，执行掌握度和复习规则，管理资料采集、检索与引用 |

运行时的主要调用流程：

```mermaid
flowchart TD
    UI[HarmonyOS UI] <--> API[聊天 HTTP/SSE 与应用编排]
    API --> Agent[Agent 执行器]
    Agent <--> Model[模型适配]
    Agent --> Tools[受控工具]
    Tools --> Business[学习与知识服务]
    Ingestion[白名单采集工作流] --> Business
    Business --> Storage[SQLite 与全文索引]
```

`src/application/chat/` 协调请求接受、任务状态、停止和重试；`src/infrastructure/`
实现存储、模型和网络能力；`src/bootstrap/` 负责配置、依赖注入和资源关闭。
业务代码依赖领域类型与 ports，具体实现由 bootstrap 注入。

- manual 和 langchain 共用业务能力与聊天契约，在启动时选择执行器。
- 模型提供教学内容和结构化评价，长期掌握度与复习安排由业务规则结算。
- 聊天接受及学习成果通过事务保存；事务中不等待网络或模型。
- 资料版本和引用可追溯，恢复以已保存消息和学习事实为依据。

## 目录结构

```text
src/
  business/            学习、知识、采集的领域模型、规则、服务与 ports
  agent/               执行循环、上下文、双引擎、工具与聊天学习编排
  application/
    chat/              聊天应用契约及请求、任务生命周期
    debug/             调试契约、能力接口与查询/重置协调
  infrastructure/      SQLite、模型、HTTP/SSE、来源与文件存储实现
    debug/             执行事件适配与有界调试记录存储
    http/debug/        独立调试 HTTP 适配
    sqlite/debug/      重置回执等调试协调数据的存储
  bootstrap/           配置读取、依赖组装和资源生命周期
    debug/             调试依赖组装
scripts/
  demo/                业务与 Agent 演示
  operations/          初始化、主题准备、采集与服务启动
  acceptance/          显式验收入口
  support/             脚本共用的样例与辅助代码
tests/                 基础、业务、Agent 和集成检查
config/                模型、执行器、调试容量、来源与主题配置
fixtures/              固定资料与演示场景
docs/                  使用说明、设计、任务和验收记录
```

`var/`、`dist/`、`node_modules/` 分别存放运行数据、编译产物和依赖，不手工维护。
`docs/` 默认被 Git 忽略，其中部分文档已单独跟踪；下方文档入口随本仓库维护。

调试后端已实现环境查询、有界执行记录、当前学习事实、实际模型输入预览及学习数据重置。应用服务依赖窄接口，
Agent 与业务模块不依赖调试模块；学习数据清理规则与实现仍由 learning 模块拥有，
请求和任务清理由对应应用存储负责，调试服务只协调。新增业务数据的清理能力由数据所属模块扩展。

## 快速开始

使用 Node.js 22.17+（22.x），在项目根目录执行：

```sh
npm ci
npm run business:demo
npm run agent:demo
```

两个演示使用固定资料或脚本模型，无需模型密钥。运行脚本模型聊天服务：

```sh
npm run chat:serve -- --mode script --dir var/chat-demo
```

服务默认监听 `http://127.0.0.1:3000`。script 模式用于交互与协议学习，回答和评价为预设。
真实模型运行需准备主题、资料和环境凭据，具体步骤见下方使用文档。

配置入口：

- [agent-model.json](config/agent-model.json)：模型参数与密钥环境变量名；密钥仅从环境读取。
- [agent-runtime.json](config/agent-runtime.json)：选择 manual 或 langchain，默认 manual。
- [sources.json](config/sources.json)：资料来源白名单。

## 编码规范

- 使用 2 空格缩进、单引号和 100 字符目标行宽，遵循 `.prettierrc.json`。
- 条件、循环和异常处理使用完整代码块；避免嵌套三元表达式。
- 名称表达职责，复杂表达式拆为有明确含义的中间变量，按逻辑步骤分段。
- 注释解释业务规则和设计原因，函数保持清晰职责。
- 目录按职责组织，通常保持 3～4 个直接文件，不为数量要求增加多余层级。
- 调整路径时同步导入、命令、测试与文档，修改集中在当前任务范围。

完整开发约定见 [AGENTS.md](AGENTS.md)。提交前执行适用检查：

```sh
npm run typecheck
npm run format:check
npm test
```

`npm run format` 格式化源码、脚本和测试；真实采集与真实模型验收按需单独执行。

## 文档入口

- [Agent 使用说明](docs/agent-layer-usage.md)：演示命令、模型配置与持久化学习。
- [聊天 API 使用说明](docs/chat-api-usage.md)：服务启动、数据准备、HTTP/SSE 与恢复协议。
- [LangChain 学习说明](docs/learning/langchain-agent.md)：框架 API、执行流程与双引擎对照。
- [调试功能设计](docs/debug/debug-design.md)：公共框架、四项功能、重置一致性与实现边界。
- [调试功能接入教程](docs/debug/adding-debug-feature.md)：新增查询、详情与入口的接入步骤。

## 调试后端

随 `npm run chat:serve` 启动，配置位于 `config/debug.json`；设置 `enabled=false` 后全部调试端点返回 `404/debug_disabled`。
调试 HTTP 前缀为 `/api/v1/debug`，协议 1.0；聊天写协议 0.4 的 send/stop/retry 正文必须携带当前 `expectedChatId`。

- `GET /environment` 查询实际模式、引擎、模型和服务实例。
- `GET /tasks/latest`、`GET /tasks/{taskId}` 和 `GET /tasks/{taskId}/events` 读取任务与事件。
- `GET /tasks/{taskId}/model-calls/{callId}`、`GET /learning-context` 分别读取调用时预览与当前事实。
- `POST /reset-learning` 接受 `{ requestId, expectedChatId }`；`GET /reset-learning/requests/{requestId}` 核对持久回执。

重置清理当前用户全部学习与聊天事实，保留知识资料、主题和采集数据。先取消并等待执行收尾，再同步事务清理、建立新 chat 和写回执。旧 chat 请求会被拒绝，同 ID 重放回执不会再次清理。执行缓存会因容量或重启丢失；已保存任务和回执仍可查询。

`npm run chat:acceptance` 使用临时数据库和本地脚本/供应商 stub 覆盖全部端点、重置后再次学习及三个真实进程崩溃恢复点，不调用付费模型。
详细行为见[接口契约](docs/debug/debug-api-contract.md)，测试过程见[TDD 记录](docs/acceptance/debug-backend-tdd.md)。HarmonyOS 调试界面及设备恢复验收由 UI 工程完成。

## 模型输入 Token 预算

在工程根目录执行 `npm run tokenizer:prepare` 校验随仓库交付的固定 DeepSeek 文本分词资源。
服务启动只读本地资源，不隐式下载；部署时包含 `assets/tokenizers/deepseek/` 整个目录。
`agent-model.json` 的 tokenizer.profile 为 `deepseek-v41-text`，directory 相对启动工作目录
（也可填绝对路径）；支持模型与固定 revision 见 manifest 和技术方案。其他模型须先验证对应
资源，不能仅修改模型名称后沿用不匹配的分词器。资源缺失、hash 损坏和模型不匹配直接启动失败。

当前总窗口 16384 − 输出预留 4096 − 协议余量 1024 = 输入上限 11264 token。
路由、学习、追问和最终 HTTP 请求共用计量；先裁剪可选历史/选择完整证据，必要上下文仍超限
返回 context_overflow，发送前实际输出预留更大时进一步扣减输入余额。

模板采用可见内容/工具字段分词，加 8 token/消息及 3 token/生成前缀的近似规则；1024
协议余量保留。调试页区分本地估算和供应商 usage，旧字节记录仍显示字节，未知 usage 保持未知。
`npm run tokenizer:performance` 可离线测量计量和证据筛选成本；
`npm run chat:acceptance -- --real` 是显式付费模型入口，输出估算、实际 usage 和差值。
先交付兼容新旧枚举的 HarmonyOS UI，再启动新版本后端。

[技术方案](docs/design/token-budget-design.md)、[任务清单](docs/tasks/agent/token-budget-tasks.md)
和[验收记录](docs/acceptance/token-budget-acceptance.md) 随仓库提交。
