# 用同一堂课对照两种 Agent 引擎

在仓库根目录运行 `npm run langchain:compare`。它依次用 manual 和 langchain 跑同一组学习动作，各用独立的临时 SQLite 数据库，无需改配置或提供密钥。

先看两份输出中的 `runs`，比较任务状态和工具调用顺序。再看 `facts`，比较最终保存的学习事实。[对照脚本](../../scripts/demo/langchain/compare.ts)在离线模式下断言两者分别一致。HTTP、数据库和框架实际运行，模型回复与评价由脚本预设。

## 追踪一次工具调用

先运行 `npm run langchain:basics`，在[最小示例](../../scripts/demo/langchain/basics.ts)中观察模型返回的 `tool_calls`。模型提出调用时工具还没执行。等工具返回结果，下一次模型调用才有这份信息。

| 步骤 | 手写引擎 | LangChain 引擎 |
| --- | --- | --- |
| 谁决定下一轮 | [runTask](../../src/agent/runtime/runtime.ts) 显式循环 | [createAgent](../../src/agent/engines/langchain/engine.ts) 调度模型与工具节点 |
| 何时准备上下文 | 调用模型前构建输入 | `wrapModelCall` 在模型调用前构建输入 |
| 如何保证顺序 | 依次执行调用数组 | [中间件](../../src/agent/engines/langchain/middleware.ts)的 `afterModel` 按数组建立依赖，`wrapToolCall` 等前一项完成 |

例如同一轮先保存讲解再保存题目，顺序必须跟随调用数组。两种引擎都通过[同一注册表](../../src/agent/tools/tools.ts)检查参数和调用业务服务。业务层负责事务、幂等和掌握度结算，切换框架不会改变这些规则。

## 在聊天中切换

将[执行器配置](../../config/agent-runtime.json)的 `engine` 设为 `manual` 或 `langchain`，重启服务。配置错误会阻止启动。[模型配置](../../config/agent-model.json)独立生效，选择 LangChain 仍可使用脚本模型。

如需比较真实模型，配置凭据后执行 `npm run langchain:compare -- --real`。这会调用供应商，可能产生费用。真实回答和调用次数会变化，脚本只输出结果，需人工评估教学质量。

[Agent 演示](agent.md) · [历史验收](../acceptance/langchain.md)
