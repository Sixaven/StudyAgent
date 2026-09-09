# LangChain Agent 跟读：M1 / M2 / M3

2026-09-07。M1 已实现离线例子与执行边界，M2 已接入模型适配和受控业务循环。M3 已接通配置切换与 SQLite/HTTP 对照；真实供应商调用尚未验证。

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

lockfile 中间接安装 `@langchain/langgraph@1.4.14`；项目不直接导入它，所以没有另加直接依赖。M2 已安装 @langchain/openai@1.5.11。`npm ls langchain @langchain/core @langchain/langgraph zod` 可以检查本地版本。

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

M1 只建立执行边界；现在 M3 已通过 `config/agent-runtime.json` 切换学习与聊天入口，默认 manual。

## 自己动手的两个练习

1. 修改工具返回的固定文本并运行示例：第三条消息改变，但最后一条脚本回答不变。说明脚本模型没有真正阅读内容推理；M2 的真实模型才可能据此改变回答。
2. 把 `args.topic` 改为数字再运行：Zod 校验失败，原工具函数不会执行，会出现错误观察。最后回答仍由脚本决定。把这个现象和手写注册表的参数验证对照阅读。

M1 检查命令为 `npm run typecheck`、`npm run format:check`、`npm test` 和 `npm run langchain:basics`。学习保存与重复答案等旧行为由全套回归和新增引擎注入检查共同覆盖；真实模型连通及教学质量仍未验收。
## M2：跟读受控执行器

现在可以把 `createLangChainEngine(createLangChainChatModel(loadModelConfig()))` 传给已有学习入口的 `engine` 参数。
默认仍是手写实现；M3 的切换方式见下文，UI 契约保持一致。

跟读顺序：

1. `src/infrastructure/models/langchain/model.ts`：`ChatOpenAI` 接收现有模型配置，密钥只从指定环境变量读取。
   `asProjectModel` 将 `stream()` 的 chunks 聚合成项目单次 Model 调用结果；这个适配用于后续路由和追问，学习循环直接传框架模型给 `createAgent`。
2. `src/infrastructure/models/langchain/messages.ts`：观察 system/user/assistant/tool 的映射，以及 `tool_call_id` 怎样把结果绑定到调用。
   参数分片完成且有正常 finish_reason 后，才允许执行工具。脚本模型不要求供应商结束标记，生产适配器要求。
3. `src/agent/engines/langchain/engine.ts`：`createAgent(...).invoke(...)` 承担循环，没有再写模型 while 循环。
   回答文本不决定学习成功，`finalReason` 仍读取业务结果。
   成功工具刷新事实后还会调用 `afterToolReason`：本次已保存待答题或结算完成时，直接结束，不再请求最终文本。
   `EngineStop('completed')` 通过既有受控终止边界停止工具链；未执行的调用没有伪造结果，也不会连同不完整批次进入下一次模型输入。取消和截止检查先于成功交付判断。
4. `middleware.ts`：`wrapModelCall` 从框架消息生成只读投影，再调用原 context builder；裁剪只影响这次模型输入。
   `afterModel` 按工具数组顺序预建 Promise 依赖；`wrapToolCall` 等前序完成后进入 registry，并刷新业务事实。
   这里直接返回 `ToolMessage`，因此 schema 只是模型说明，可信字段、引用和业务规则仍由 registry 校验。

`TaskResult.state` 是观测投影，框架消息是执行历史来源。工具 observation 表只保存安全结果与耗时，
并在工具节点尚未提交就被取消时保留已完成写入的观测。模型轮数、工具次数与相同状态下的重复次数独立限制，
`recursionLimit` 只是更宽松的图执行保险。截止时间和取消会阻止下一项工具，已提交的同步事务不会回滚。

流式 API 有两个层次：最小示例的 `streamMode=updates` 展示节点更新；生产执行器通过模型 callback 实时发布
`model_delta`，并在 registry 调用前后发布 `tool_started/tool_finished`。`step_saved` 只表示业务已保存步骤，
`task_finished` 每次任务只发布一次。现有聊天服务仍负责把这些内部事件转换为 UI 契约。

安装版本差异：`@langchain/openai` 1.5.11 的流式 `invoke` 在结束后估算 tokens，会下载 tokenizer。
本项目在小型 `CompleteChatModel` 子类中复用 SDK 流解析、聚合完整响应，省略这段估算；预算仍使用已有保守估算。
`withConfig` 保留该子类，保证 `bindTools` 后保护仍有效。没有额外 tokenizer 网络请求，也没有宣称得到精确供应商 token 用量。

验证命令：`npm test`、`npm run typecheck`、`npm run format:check`、`npm run langchain:basics`。
真实模式：`npm run langchain:basics -- --real`，读取 `config/agent-model.json` 和其指定环境变量，只调用固定只读工具。
缺少凭据会明确失败；不生成密钥，不回退离线模型。本次环境无凭据，真实供应商调用未执行；HTTP 契约使用受控 SSE 验证。
M2 新增 13 项检查，完整测试 140/140 通过。M3 的持久化/HTTP 对照见下文。

可尝试将运行限制设为 `maxToolCalls: 1`，观察同轮第二个工具被阻止；再运行
`tests/agent/langchain/runtime.test.ts` 中的取消场景，确认保存次数为 1 且 stateVersion 保留。

官方参考：[自定义 middleware](https://docs.langchain.com/oss/javascript/langchain/middleware/custom)、
[ChatOpenAI 集成](https://docs.langchain.com/oss/javascript/integrations/chat/openai)。具体行为以本项目锁定依赖和测试为准。

## M3：从配置走到一次聊天

先运行 `npm run langchain:compare`。它会建立两套独立临时 SQLite，依次发送学习、继续、追问、作答、继续，通过真实本地 HTTP 保存成果，最后关闭并删除临时数据。命令不读取你的业务数据库，也不改默认引擎配置。模型意图是固定脚本，LangChain 的 createAgent 与工具调度实际执行。

输出的 `modelCalls` 包括路由、追问和学习模型轮次；`runs` 只列进入学习引擎的任务。继续展示已有题目不需要执行学习循环；提交答案的任务负责评价、保存总结和完成会话。工具列表是调用尝试，不能把重复的 submit_evaluation 当成两次保存：裁剪历史可能让脚本再次提出调用，业务幂等保证原评价不被重写。

要在正常入口使用 LangChain，把 `config/agent-runtime.json` 改成：

```json
{ "engine": "langchain" }
```

```sh
npm run agent:learning -- --auto
npm run agent:persistent -- auto --dir var/langchain-learning
npm run chat:serve -- --mode script --dir var/langchain-chat
```

`--runtime 路径` 可指定另一份引擎配置。它与 `--config config/agent-model.json` 是两个文件：前者选执行器，后者选供应商、模型、预算及密钥环境变量名称。只在启动时读取，不热切换；未知引擎、未知字段、文件错误都会失败，langchain 不会偷偷退回 manual。显式 `{ engine }` 或旧 `{ model }` 注入用于测试和程序调用，优先于默认配置；旧 Model 注入固定使用手写循环。

真实模式分别使用 `agent:learning -- --real`、`agent:persistent -- auto --real`、`chat:serve -- --mode real`。`npm run langchain:compare -- --real` 则显式对两个引擎发起真实请求，有模型费用，仍使用临时数据库；真实文本和行动可能不同，因此只报告实际结果，不断言脚本答案或教学效果相同。本次未执行真实供应商调用。

### 选一条调用链跟读

以“学习 Agent”为例，按以下顺序打开文件，每次只看这一层的输入输出：

1. `src/bootstrap/agent/engines/factory.ts`：读 runtime 配置，创建 `AgentEngine { name, model, run }`。真实 LangChain 的模型是 ChatOpenAI 子类；离线的是 `fixtures/agent/langchain/script.ts` 的 LearningScriptModel。后者把消息还原成已有脚本需要的数据，仅负责返回意图，没有工具执行循环。
2. `src/bootstrap/chat/api.ts` → `src/agent/chat/runner.ts`：外部 task/request 保持原值。先调用 `engine.model` 做 CHAT_ROUTER 分类，再把同一个 engine 交给 createLearningRunner。追问用 engine.model 单次调用；不是重新开启一个允许业务写入的 Agent。
3. `src/agent/learning/learning-task.ts`：业务确认会话、动作与工具范围，准备 TaskInput 和受控依赖。这里仍负责锁、原答案、重复提交与最终业务检查。
4. `src/agent/engines/langchain/engine.ts`：`createAgent({ model, tools, middleware })` 得到可执行对象；`invoke({ messages }, { signal, recursionLimit, callbacks })` 等待最终状态。框架负责决定是否继续进入工具节点。业务层并不调用 LangChain API。
5. `middleware.ts` 的 wrapModelCall 收到 request/handler，构建受预算限制的消息并交给 handler，返回 AIMessage。afterModel 建立工具依赖顺序；wrapToolCall 收到调用后等待前项，再交给注册表，返回包含成功或失败结果的 ToolMessage。
6. `src/agent/tools/tools.ts` → `learning-tools.ts`：验证 scope、参数和引用，调用业务服务提交同步 SQLite 事务。写入后中间件刷新 facts；最后依据持久事实产生 TaskResult，再由应用服务将外部任务收尾。

| 要理解的机制 | 手写入口 | LangChain 入口 | 共用部分 |
|---|---|---|---|
| 模型—工具循环 | runtime/runtime.ts 的 runTask | createAgent 内部图调度 | 学习动作和任务输入 |
| 单次模型回复 | infrastructure/models/chat-model.ts | model.ts 的 asProjectModel / ChatOpenAI | ModelAction |
| 工具调用结果 | registry.execute 后回填 | wrapToolCall 返回 ToolMessage | 工具注册表与业务服务 |
| 上下文裁剪 | 调用 buildContext | wrapModelCall 中调用 buildContext | 事实和完整消息组预算 |
| 完成与停止 | Runtime 限制、finalReason / afterToolReason | middleware 限制、finalReason / afterToolReason | 同一业务成功条件、取消信号 |

学习 API 时先读最小例子，再读扩展点，最后按需进入安装源码：`langchain/dist/agents/ReactAgent.js` 看 createAgent 的执行对象，`nodes/ToolNode.js` 看工具节点，`@langchain/core/dist/language_models/chat_models.js` 看 invoke/stream 如何进入模型实现。不要把整个框架源码当作前置课程。

### 三个可以自己做的练习

1. **添加只读工具**：在 basics.ts 用 `tool` 再定义 `lookup_runtime`，schema 为 `z.object({})`，返回一句固定说明；将其加入 tools，并把脚本工具调用 name 改成 lookup_runtime、args 改成 `{}`。运行 `langchain:basics`，应看到同一 tool_call_id 的结果回填。脚本最后一句回答仍不会自行改变。
2. **缩小预算**：复制 agent-model.json，保留 maxOutputTokens=4096，将 contextTokens 改成 5121，以 `agent:learning -- --auto --config 复制文件` 运行。配置满足最小算术要求，但几乎没有输入空间，预期 context_overflow、未保存新题。把 contextTokens 提高后再跑；不要修改用户数据库中的事实去“适配”预算。
3. **观察失败回填**：在 basics.ts 的工具函数中 `throw new Error('练习：资料暂不可用')`，运行例子观察错误 ToolMessage；再读 `tests/agent/langchain/runtime.test.ts` 的受控工具错误场景，区分框架例子的错误文本和项目生产注册表返回的脱敏 status/reason/hint。失败进入下一轮输入，不表示写入成功。

完整记录见 [LangChain 验收](../acceptance/langchain-agent-acceptance.md)。检查覆盖配置、聊天持久化、停止、重试和重启，不据此推断真实模型教学质量提高。
