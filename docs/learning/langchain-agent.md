# LangChain Agent 跟读：M1

2026-09-07。M1 已实现离线例子与执行边界；真实模型、业务工具桥接和配置切换留在 M2/M3。

## 先运行，再读代码

```sh
npm ci
npm run langchain:basics
```

入口是 `scripts/demo/langchain/basics.ts`。无需 API Key，不加载业务数据库。先运行 `invoke` 得到完整消息，再用一个新实例运行 `stream` 观察节点更新；这是两次独立任务。

例子里的模型是 `tests/support/langchain/scripted-model.ts`。它继承框架的 `BaseChatModel`，按脚本返回工具意图和最后回答。LangChain 的调度、工具参数校验、工具执行及消息回填都实际发生；远程模型推理没有发生，最后回答是预先写好的，不能据此判断模型学习效果。

## 五个 API 各做什么

| API | 输入 | 输出与职责 |
| --- | --- | --- |
| `BaseChatModel` / `model.invoke` | 消息列表与运行选项 | 一次模型回复；本例 `_generate` 返回 `AIMessage`，不会自己执行工具 |
| `model.bindTools` | 工具描述、参数 schema | 让模型知道可以提出哪些调用；离线替身记录绑定，真实供应商如何发送见 M2 |
| `tool(fn, { name, description, schema })` | 普通函数与 Zod 参数定义 | 可供框架校验、调用的工具对象；本例只读固定文本 |
| `createAgent({ model, tools })` | 模型与工具 | 建立模型节点、工具节点及继续/结束条件，内部使用 LangGraph |
| `agent.invoke` / `agent.stream` | `{ messages: [...] }` | 前者等待最终状态；后者按指定模式逐次给出更新 |

可以在例子里单独尝试 `await lookupConcept.invoke({ topic: 'Agent' })`：它只执行工具，不询问模型。相反，单独调用脚本模型只会得到 `tool_calls`，不会得到工具执行结果。这是“提出调用”和“执行调用”的区别。

## 一次完整往返

1. 用户消息 `human`：什么是 Agent？
2. 框架调用模型，模型返回 `ai` 消息，其中 `tool_calls[0]` 为 `{ id: 'lookup-1', name: 'lookup_concept', args: { topic: 'Agent' } }`。
3. 框架按名称找到工具，用 schema 检查参数，再执行普通函数。
4. 返回 `tool` 消息，`tool_call_id` 为 `lookup-1`；模型据此知道结果对应哪一次调用。
5. 框架再次调用模型，输入包含用户消息、工具意图和工具结果。
6. 模型返回没有工具调用的 `ai` 消息，循环结束。

示例的 `streamMode: 'updates'` 输出依次是 `model_request → tools → model_request`。这是节点更新，不能当作逐字 token 流；脚本模型也没有模拟供应商 token 流。M2 接真实模型时再讲流式参数聚合和事件转换。

## 当前版本与可跟读源码

实测 Node `22.17.0`，项目使用 TypeScript NodeNext/ESM。直接依赖精确锁定：

- `langchain@1.5.10`，要求 Node >=20，peer core 为 `^1.2.9`。
- `@langchain/core@1.2.9`，用于模型基类、消息与返回类型。
- `zod@4.5.4`，用于工具参数 schema。

lockfile 中间接安装 `@langchain/langgraph@1.4.14`；项目不直接导入它，所以没有另加直接依赖。供应商集成包在 M2 实际使用时安装。`npm ls langchain @langchain/core @langchain/langgraph zod` 可以检查本地版本。

从以下安装源码入口阅读，升级后应重新验证行为：

- `node_modules/langchain/dist/agents/index.js`：`createAgent` 入口。
- `node_modules/langchain/dist/agents/ReactAgent.js`：框架组装和执行入口（文件名以安装目录为准）。
- `node_modules/langchain/dist/agents/nodes/ToolNode.js`：`run`、`runTool`、`#handleError`，工具调度、执行和异常转换。
- `node_modules/langchain/dist/agents/middleware/types.d.ts`：`afterModel`、`wrapToolCall` 的准确输入与返回类型。
- `node_modules/@langchain/core/dist/language_models/chat_models.js`：`invoke` 到 `_generate` 的模型基类流程。
- `node_modules/@langchain/core/dist/utils/async_caller.js`：重试与取消封装。

API 背景可参考官方 [Agents](https://docs.langchain.com/oss/javascript/langchain/agents) 和 [Custom middleware](https://docs.langchain.com/oss/javascript/langchain/middleware/custom)。本项目的具体行为以锁定版本源码和测试为准。

## 已验证的框架行为

`tests/agent/langchain/basics.test.ts` 使用真实 createAgent 配合脚本模型验证：

- 同轮多工具结果带正确调用 ID 进入下一次模型输入，节点更新可以被流式观察。
- 默认工具执行存在并发，不能因为回填消息排列有序就认定实际执行串行。
- 普通工具函数抛错会回填文本并让模型继续，测试中工具只执行一次。这个版本默认异常回填没有设置 `ToolMessage.status='error'`，M2 需要显式转换项目的标准观察，也不能把内部异常文本直接暴露给用户。
- 模型继承的 AsyncCaller 默认支持重试。替身明确 `maxRetries: 0` 并通过 caller 执行；失败测试观察到只有一次实际尝试。未配置任何 retry middleware。真实供应商 SDK 的重试关闭还需 M2 检查。
- AbortSignal 能到达正在等待的模型调用，取消后没有后续工具。底层网络/工具必须配合取消；这不代表框架可以撤销已经完成的同步写入。

### 如何确保同轮工具顺序

M1 的实验在 `tests/support/langchain/ordered-tools.ts`，尚未接生产业务。

`afterModel` 先按完整 `tool_calls` 数组建立依赖链；每个 `wrapToolCall` 等待前一项完成后才调用真正的 handler，并在 finally 释放下一项。顺序来自模型数组，不来自哪个钩子先抢到锁。测试故意让第二个调用先到达排序钩子，仍得到 `start:a → end:a → start:b → end:b`。

这个实验为每个任务创建独立 middleware 实例，只支持当前无 checkpointer 的简单任务。M2 必须补齐业务刷新、标准错误回填、写入限额及取消后的排队工具检查，不能直接把实验当作完整生产工具适配器。尤其经 middleware 传播的普通执行异常和默认无 middleware 路径可能采用不同的错误策略。

## 手写引擎现在怎么走

```text
createLearningAgent / createLearningRunner
  → 共用会话准备、答案预查询、互斥、上下文和学习工具
  → engine.run(input, dependencies, signal)
  → manual.run
  → 原有 runtime.runTask
  → 业务事实检查与最终结果
```

`src/agent/engines/contracts.ts` 只定义名称、单次 `model` 能力和 `run` 能力。`model` 留给聊天路由等单次调用；未来 LangChain 引擎内部可以持有原生模型来驱动 createAgent，不必用手写 ModelAction 再造循环。

执行参数复用现有工具注册表、上下文策略、限制和回调。`manual.ts` 只是把绑定的模型传回原 `runTask`，未修改循环算法。旧的 `{ model }` 注入继续有效，也可以传 `{ engine }`；类型上禁止两者同时指定。三个组装入口都有注入测试。

当前正式服务仍默认手写实现，没有 `config/agent-runtime.json`。M3 才通过配置切换完整学习与聊天入口。M1 不接入真实 LangChain 学习写入。

## 自己动手的两个练习

1. 修改工具返回的固定文本并运行示例：第三条消息改变，但最后一条脚本回答不变。说明脚本模型没有真正阅读内容推理；M2 的真实模型才可能据此改变回答。
2. 把 `args.topic` 改为数字再运行：Zod 校验失败，原工具函数不会执行，会出现错误观察。最后回答仍由脚本决定。把这个现象和手写注册表的参数验证对照阅读。

M1 检查命令为 `npm run typecheck`、`npm run format:check`、`npm test` 和 `npm run langchain:basics`。学习保存与重复答案等旧行为由全套回归和新增引擎注入检查共同覆盖；真实模型连通及教学质量仍未验收。
