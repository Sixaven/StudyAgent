# StudyAgent

面向 AI 工程、Agent 与 AI Coding 学习的单用户 Demo 后端。通过手写 Single Agent 的模型—工具循环，结合可信资料检索、学习评价和复习安排，探索可恢复、可追溯的学习交互。

后端使用 Node.js、TypeScript 和 SQLite，包含资料采集、全文检索、学习与聊天记录持久化、Agent 执行和聊天查询 API。HarmonyOS 原生 UI 位于独立工程。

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
| `npm run db:init` | 初始化业务数据库 |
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

默认监听 `http://127.0.0.1:3000`，使用用户 `local-user` 和数据库 `var/chat-api/studyagent.sqlite`。读取已有数据时需指定原数据目录和用户。按 Ctrl+C 停止服务并关闭数据库。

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

当前完成 M6 的读取/接受/查询/SSE，停止、重试与启动恢复核对留待 M7；新任务的 canRetry=false。启动发现遗留 running/stopping 时拒绝新写入，仍可查询和重放旧请求。关闭时先停止接收、取消并等待执行收尾，再释放 HTTP/SSE 和数据库。真实模型端到端效果和 HarmonyOS 设备联调尚未验收。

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

## 开发检查

开发约定见 [AGENTS.md](AGENTS.md)。

```sh
npm run typecheck
npm run format:check
npm test
```

使用 `npm run format` 格式化源码、脚本与测试。`npm run business:acceptance` 和 `npm run ingest:acceptance` 涉及真实网络，应按需单独执行。
