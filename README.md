# StudyAgent

面向 AI 工程、Agent 与 AI Coding 学习的单用户 Demo 后端。通过手写与 LangChain 两种 Single Agent 执行方式，结合可信资料检索、学习评价和复习安排，学习模型—工具循环、上下文管理与可恢复的学习交互。

后端使用 Node.js、TypeScript 和 SQLite，包含资料采集、全文检索、学习与聊天记录持久化、Agent 执行，以及支持发送、停止、重试和恢复的 HTTP/SSE 聊天 API。HarmonyOS 原生 UI 位于独立工程，通过 API 连接后端。

## 项目范围

- 已实现：白名单资料采集与证据检索、学习与评价结算、聊天持久化，以及 manual / langchain 引擎切换和离线对照。
- 已验证：两种引擎的离线业务/API 行为；HarmonyOS API 20 模拟器与脚本模型、真实 HTTP/SSE、SQLite 的聊天联调。
- 待完善：面向用户的资讯摘要与定时推送、后续学习推荐闭环；真实模型端到端教学质量、真机和来源外链成功打开仍待验证。

本仓库只包含后端。[HarmonyOS 客户端](https://github.com/Sixaven/studyAgent-harmony)在独立 Git 仓库中维护（当前为私有仓库，需要访问权限），克隆本仓库不会取得 UI 源码；本地联调工程当前位于 `D:\Harmony\Project\StudyAgent`。

## 开始使用

使用 Node.js 22.17+（22.x），在项目根目录执行：

```sh
npm ci
npm test
npm run business:demo
```

业务演示使用固定资料，不需要网络。运行数据保存在 `var/`，编译产物位于 `dist/`。

## 演示与采集

| 命令 | 用途 |
| --- | --- |
| `npm run learning:demo` | 演示学习状态、评价与结算 |
| `npm run knowledge:demo` | 演示资料发布、检索与引用 |
| `npm run business:demo` | 运行离线业务闭环 |
| `npm run chat:demo` | 演示聊天消息持久化与恢复 |
| `npm run agent:demo` | 观察模型—工具循环、执行限制和取消 |
| `npm run agent:learning` | 使用脚本模型进行内存学习交互 |
| `npm run agent:persistent` | 使用脚本模型和真实 SQLite 演示持久化学习 |
| `npm run langchain:basics` | 离线观察 LangChain 工具调用与节点更新 |
| `npm run langchain:compare` | 在独立临时数据库中对照 manual / langchain 聊天行为 |
| `npm run chat:serve` | 启动聊天 API，默认只读模式 |
| `npm run chat:acceptance` | 使用脚本模型验证 HTTP/SSE、持久化与异常恢复 |
| `npm run db:init` | 初始化业务数据库 |
| `npm run topics -- list` | 分页查看规范学习主题 |
| `npm run topics -- prepare` | 按配置幂等准备规范主题 |
| `npm run ingest` | 从白名单来源执行真实网络采集 |

来源配置位于 [config/sources.json](config/sources.json)。采集通过固定工作流发现、获取和发布资料，Agent 通过受控工具查询证据。

脚本模型使用预设输出，用于观察执行和状态变化；其评价不代表真实模型的教学质量。内存学习入口使用固定示例资料，退出进程后不保留状态。持久化入口使用真实全文检索和引用校验，支持关闭后恢复已保存的学习事实。

构建后可分次运行持久化学习：

```sh
node dist/scripts/demo/agent/agent-learning-demo.js init
node dist/scripts/demo/agent/agent-learning-demo.js start Agent
node dist/scripts/demo/agent/agent-learning-demo.js show SESSION_ID
node dist/scripts/demo/agent/agent-learning-demo.js answer SESSION_ID STEP_ID "原始答案"
node dist/scripts/demo/agent/agent-learning-demo.js resume SESSION_ID
```

将 `SESSION_ID` 和 `STEP_ID` 替换为命令输出的实际标识。手动开始前先运行 `init` 发布固定资料；可使用 `--dir` 指定独立数据目录。恢复以已保存的完整步骤、答案和评价为准，不恢复半次模型输出。

## 模型配置

[config/agent-model.json](config/agent-model.json) 配置模型名称、Chat Completions 服务地址、密钥环境变量名、上下文与输出预算以及超时。API 密钥通过 `apiKeyEnv` 指定的进程环境变量提供，不写入 JSON；脚本不会自动加载 `.env`。

真实模型模式示例：

```sh
npm run build
node dist/scripts/demo/agent/learning-demo.js --real
```

持久化入口也支持 `--real`，可使用 `--config` 指定模型配置文件。切换兼容 Chat Completions、SSE 和 Tool Calling 的服务时调整配置；不同协议需要相应适配器。

## 聊天 API

```sh
npm run chat:serve
npm run chat:serve -- --host 127.0.0.1 --port 3001 --user alice --dir var/chat-api-alice
npm run chat:serve -- --mode script --dir var/chat-api-script
npm run chat:serve -- --mode real --config config/agent-model.json --dir var/chat-api-real
```

默认监听 `http://127.0.0.1:3000`，使用用户 `local-user`，无环境覆盖时数据库为 `var/studyagent.sqlite`。读取已有数据时需指定原数据目录和用户。旧默认目录 `var/chat-api` 不会自动搬迁：已有用户应传 `--dir var/chat-api`，以免把新默认库的空记录误认为数据丢失。按 Ctrl+C 停止服务并关闭数据库。

### 数据配置与规范主题准备

`db:init`、`topics`、`ingest` 和 `chat:serve` 共用配置优先级：显式 `--dir` → `STUDY_DATABASE_PATH` / `STUDY_RAW_FILES_PATH` → 默认 `var/studyagent.sqlite` / `var/raw`。`--dir` 同时指定该目录下的 `studyagent.sqlite` 和 `raw`；路径相对启动命令的工作目录解析。启动诊断会显示最终绝对路径，不会自动合并或迁移不同数据库。

在同一个目录准备主题、采集已有来源并启动聊天：

```sh
npm run db:init -- --dir var/study-local
npm run topics -- prepare --dir var/study-local
npm run topics -- list --dir var/study-local --limit 20
npm run ingest -- once --dir var/study-local
npm run chat:serve -- --mode real --dir var/study-local
```

主题配置见 [config/learning/topics.json](config/learning/topics.json)，首批为 Agent 与 MCP。Agent 复用原演示 ID `agent-m4-topic`，不自动合并其他同名主题。主题存在不表示教材已充分覆盖；当前采集仍以 Release/博客更新为主，基础教材与覆盖检查是后续工作，上述命令不保证每个学习问题均有证据。

`topics prepare --config PATH` 校验完整配置后逐主题提交：缺失则创建、完全相同则跳过、不同则报错；只有显式 `--update` 才替换已有主题名称和别名，不改 ID、父主题或历史学习事实。名称/别名碰撞拒绝更新；删除配置条目不会删除库中主题。批处理中后续冲突不会撤销此前成功项，可修正配置后幂等重跑。可先 `topics list` 核对目标库；使用返回的 `nextAfterId` 作为 `--after ID` 读取下一页。Agent 不获得这些维护写能力。

聊天路由读取最多 20 个规范主题，并按输入预算进一步限制候选大小；候选不完整时会明确提示。模型将规范名称与学习目标分开，例如 topic=MCP、goal=理解 MCP 的原理；可信代码再次调用业务 resolve 校验，未知、歧义或不在本次候选中的主题不创建会话。大目录的自动候选检索不在当前 Demo 范围内。重试沿用原动作和主题 ID，不重新路由原文。本阶段自动化验证使用脚本模型，不代表真实模型的语义识别质量已验收。

### 聊天模式与接口

默认 `--mode read` 只读，不需要模型凭据。`script` 使用预设路由和教学模型，并发布明确标记的本地 Agent 示例资料；HTTP、SQLite 和业务逻辑均真实。`real` 使用现有模型配置与凭据，不自动创建主题或采集资料，需要事先向选定数据库准备已有主题和已发布资料。

以下读取接口在所有模式开放：

| 路径 | 用途 |
| --- | --- |
| `/api/v1/chat` | 聊天快照、最新消息及任务状态 |
| `/api/v1/chat/messages?before={cursor}&limit=50` | 分页读取历史；limit 为 1–100 |
| `/api/v1/chat/requests/{requestId}` | 查询请求关联任务 |
| `/api/v1/tasks/{taskId}` | 查询任务快照 |

成功响应使用 `{ "data": ... }`，错误响应使用 `{ "error": { "code": "...", "message": "..." } }`。空库返回空聊天记录，未知请求或任务返回 404。

该单用户服务没有身份认证，默认仅接受本机连接。设备联调时显式设置监听地址，并在可信测试网络中使用。

`script` / `real` 另开放 `POST /api/v1/chat/messages` 和 `GET /api/v1/tasks/{taskId}/events`。发送正文为 `{ "requestId": "客户端生成的 UUID", "text": "学习 Agent" }`，仅允许这两个字段。原文不 trim，上限 2000 Unicode 码点；空白、超长或无效 JSON 在接受前拒绝。首次接受返回 202，重复同一请求返回 200，data 都是 `{ userMessage, task }`；相同 ID 不同正文返回 409。忙时拒绝新消息，同 ID 重放和查询仍可用。接受后的执行失败记录在任务中，正式消息保留。

SSE 首帧是 `task_snapshot`，随后可收到 `task_progress`、`message_saved`、`task_finished`；正文只在保存后整条发送。通用 data 为 `{ chatId, taskId, requestId, ...payload }`，进展仅 processing/searching/saving。每 15 秒心跳，连接内 id 递增，重连从任务快照恢复；不支持事件日志重放。已结束任务发终态快照后关闭，EOF 不表示成功，断开 SSE 不取消生成。

脚本模式可依次发送 `学习 Agent`、`追问：Runtime 是什么？`、`继续`、`回答：Runtime 执行工具。`。追问保留待答题，继续可复用原题；评价与原输入关联，默认学习时长为 20 分钟并保存说明。脚本评价仅用于联调，不代表真实教学质量。

服务端已支持停止、重试与重启核对。`script` / `real` 另开放 `POST /api/v1/tasks/{taskId}/stop` 和 `/retry`，正文均为 `{ "requestId": "新的 UUID" }`，data 直接是 TaskSnapshot。停止活跃任务返回 202/stopping，执行退出并按业务规则中断后才返回终态；停止已结束任务返回 200，不改写终态。每次控制操作都可通过原 requestId 查询或幂等重发。

重试只接受最近一次已接受发送/重试的 failed/cancelled 任务，且须 canRetry=true、没有活跃任务或直接后继。它复用原用户消息、确认过的动作和原题；已保存评价不再评价，下一题已保存则展示，否则继续生成。一个原任务只有一个直接重试后继；同 ID 重发返回 200/原后继，另一个 ID 返回 409/retry_not_allowed 与 details.existingTaskId。接受新消息/重试会持久撤销旧任务资格并递增 revision，GET 和停止不会改变 latestTask。

同一个数据库只运行一个聊天服务进程。启动先将遗留 running/stopping 核对为 failed/server_restarted，按已保存成果设置 canRetry，再开放请求；不自动重放模型或业务写入。未完成路由、目标会话缺失，以及开始会话时尚未确认会话标识的任务 canRetry=false；保留原消息，由用户明确发起下一步。Ctrl+C 先停止接受、取消并等待执行收尾，再释放 HTTP/SSE 和数据库；CLI 最多等待 10 秒，超时退出留下记录供下次核对。

运行 `npm run chat:acceptance` 验证真实本地 HTTP/SSE、停止重试、部分成果及子进程强制退出恢复，使用脚本模型和临时数据库。`npm run chat:acceptance -- --real` 显式调用配置的真实模型，使用临时模拟资料做回复冒烟；缺少凭据报告未执行并返回退出码 2。故障注入仍由脚本模式验证。HarmonyOS API 20 模拟器已完成脚本模型与真实服务端的聊天、停止、重试和恢复联调；真实模型端到端教学质量与真机验证仍待验收。此处 chat:acceptance 的 --real 冒烟沿用手写模型链路；LangChain 真实链路使用下述 langchain:compare -- --real。

## Agent 执行器

两种执行器共用学习业务、受控工具和聊天 API：

| 引擎 | 用途 |
| --- | --- |
| manual（默认） | 手写模型—工具循环，便于跟读每轮上下文、工具结果与终止条件 |
| langchain | 使用 LangChain createAgent 驱动循环，通过中间件保留工具校验、串行执行、写后刷新、上下文预算和取消限制 |

[config/agent-runtime.json](config/agent-runtime.json) 在启动时选择执行器：

```json
{ "engine": "manual" }
```

将 `engine` 改为 `langchain` 后重启生效；聊天服务和学习演示支持通过 `--runtime` 指定另一份配置。
引擎选择与 `script` / `real` 模式独立，配置错误直接报错，不自动回退；`read` 模式不创建模型。
最小 `agent:demo` 保留手写循环演示定位。

```sh
npm run langchain:basics
npm run langchain:compare
npm run langchain:compare -- --real
```

前两条默认离线。`basics` 展示工具调用、结果回填与节点 updates；`compare` 在两套独立临时
SQLite 和本地 HTTP 服务中对照聊天及学习结果。`--real` 显式访问配置的真实模型，要求环境凭据，
可能产生模型费用；真实输出不要求逐字或轮次数一致。

学习材料见 [LangChain Agent 学习说明](docs/learning/langchain-agent.md)，离线检查结果见
[双引擎验收记录](docs/acceptance/langchain-agent-acceptance.md)。后者记录 2026-09-07 的
167 项自动化检查通过，真实供应商调用未执行。
依赖版本由 `package-lock.json` 锁定。

## 代码导航

| 目录 | 职责 |
| --- | --- |
| `src/business/learning/` | 学习、聊天消息、掌握度与复习规则 |
| `src/business/knowledge/` | 资料版本、切块、证据检索与引用校验 |
| `src/business/ingestion/` | 白名单来源与固定采集工作流 |
| `src/agent/` | Runtime、上下文、工具和学习动作编排 |
| `src/application/chat/` | 聊天应用契约与服务编排 |
| `src/infrastructure/` | SQLite、模型、HTTP、来源和文件存储实现 |
| `src/bootstrap/` | 配置、依赖注入与资源生命周期 |
| `scripts/` | 演示、运维与真实采集检查入口 |
| `tests/` | 类型契约、业务规则、Agent 与集成检查 |
| `config/`、`fixtures/` | 运行配置与固定示例资料 |

可从 `scripts/demo/learning-demo.ts` 阅读业务调用方式，再看 `src/bootstrap/business.ts` 的组装。Agent 循环入口位于 `src/agent/runtime/runtime.ts`，聊天 HTTP 入口由 `src/bootstrap/chat/api.ts` 组装。

业务服务依赖领域类型与 ports，基础设施提供具体实现。Agent 只获得受控学习与查询能力；掌握度和复习安排由业务规则结算，模型不直接写入长期学习状态。

## 基础教材准备与覆盖检查

主题目录、资料采集和聊天共用同一数据目录。示例命令中的 `var/learning` 是显式选择的目录，
不会自动迁移已有 `var/chat-api` 或联调库；使用旧库时把每条命令的目录统一换成原路径。

```sh
npm run build
node dist/scripts/operations/learning/topics.js prepare --dir var/learning
node dist/scripts/operations/ingest.js once --dir var/learning --source langchain-foundations
node dist/scripts/operations/ingest.js once --dir var/learning --source mcp-foundations
node dist/scripts/operations/learning/coverage.js --dir var/learning
node dist/scripts/operations/chat-server.js --dir var/learning --mode real
```

采集命令访问官方网络，real 聊天要求模型密钥。两个新来源是人工维护的明确页面清单：
[LangChain Agents](https://docs.langchain.com/oss/python/langchain/agents) 和
[MCP Architecture overview](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture)。
`config/sources.json` 使用它们的 Markdown 地址以获取正文，不递归爬站；页面重定向默认拒绝，
URL 变化需维护者更新清单。MCP 来源固定文档版本，升级版本同样需要显式更新 URL；保留 stableId
可继续同一资料版本链。没有发布日期时保存 null，重新采集内容不变不新建版本，旧引用不改绑。

`config/learning/coverage.json` 将规范主题、预期来源和诊断查询对应起来。
`npm run learning:coverage` 使用统一默认配置，只做本地读取检查，不调用模型或隐式采集。
首次打开仍会执行必要数据库初始化/迁移。输出分别标明主题缺失、教材未发布、无匹配、
存储不可用、命中其他教材，以及预期教材有证据但待内容复核；存在技术缺口时退出码为 1。
每题列出核心要点、证据正文、版本及切块位置，必须逐项复核，退出码 0 **不代表教学充分**。
诊断查询经过选词，仅覆盖两个主题的基础概念，不保证任意自然语言问题都能获得足够证据。

验收入口提供三个明确模式，均使用隔离数据库：

```sh
npm run learning:materials
node dist/scripts/acceptance/learning/materials.js --mode sources
node dist/scripts/acceptance/learning/materials.js --mode live
```

默认离线固定响应；sources 使用真实官方资料和脚本模型验证 HTTP 保存/引用/重启，不验证模型质量；
live 才调用真实模型，可能产生费用，支持 `--config` / `--runtime`，缺少密钥直接报错。
联网模式会打印并保留临时数据库目录用于复核，失败也保留；不会修改现有运行库。
当前开发环境未配置模型密钥，真实模型教学验收仍待执行。

## 开发检查

开发约定见 [AGENTS.md](AGENTS.md)。

```sh
npm run typecheck
npm run format:check
npm test
```

使用 `npm run format` 格式化源码、脚本与测试。`npm run business:acceptance` 和 `npm run ingest:acceptance` 涉及真实网络，应按需单独执行。
