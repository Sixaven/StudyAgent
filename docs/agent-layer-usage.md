# Agent 运行与阅读入口

当前完成 M1：脚本模型 + 只读演示工具 + 显式执行循环。真实模型、上下文预算和持久化学习交互尚未实现。

运行：

```sh
npm run agent:demo
```

不需要 API Key、数据库或网络。第一轮提出两个 lookup_concept 调用，Runtime 按顺序执行；第二轮脚本模型从实际工具结果生成最终回复。终端显示轮次、调用标识、工具状态和 completed 终止原因。

推荐阅读顺序：

1. scripts/demo/agent/agent-demo.ts：观察模型两轮输入输出及事件。
2. src/agent/runtime/runtime.ts：看模型意图如何分支，以及工具结果如何追加。
3. src/agent/tools/tools.ts：看静态白名单、动作范围、参数校验及异常转换。
4. src/agent/contracts.ts：对照消息、调用与观测类型。
5. tests/agent/runtime.test.ts：看非法参数、失败回填、串行顺序和不可变状态的检查。

执行 npm run typecheck、npm test、npm run format:check 检查实现。M1 验收见 [记录](./acceptance/agent-milestone-1-acceptance.md)，跨层约定见 [契约](./tasks/agent/agent-contracts.md)。完成一次演示任务不代表完成学习会话；真实业务接入按后续里程碑推进。

