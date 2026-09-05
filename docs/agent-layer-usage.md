# Agent 学习入口（M1–M2）

当前可运行的是脚本模型与受控演示工具，尚未接入真实模型或学习写入。先运行 `npm run build`，再选择场景：

```sh
node dist/scripts/demo/agent/agent-demo.js --scenario success
node dist/scripts/demo/agent/agent-demo.js --scenario fallback
node dist/scripts/demo/agent/agent-demo.js --scenario repeat
node dist/scripts/demo/agent/agent-demo.js --scenario cancel
node dist/scripts/demo/agent/agent-demo.js --scenario budget
```

`npm run agent:demo` 运行默认成功场景。直接执行编译后的命令可避免不同 shell/npm 对带连字符参数的转发差异。可追加 `--budget 8192` 设置总预算，需大于输出预留 4096 加协议余量 1024；无法容纳必要信息时返回 context_overflow 并退出为失败。

- success：工具成功后，下一轮模型根据实际工具结果生成回复。
- fallback：第一轮参数不合法，下一轮收到 invalid_input 后改用合法参数，第三轮回复。
- repeat：相同调用执行两次，第三次执行前终止 repeated_call；变化的 callId 不会绕过限制。
- cancel：收到第一段模型预览后主动取消，不执行本轮工具。
- budget：移除超出预算的旧历史，打印保留/移除片段标识，继续正常执行。

预期的取消和到限场景退出码为 0，因为演示确认了对应行为；实际终止原因仍明确打印，不冒充 completed。

## 阅读代码

1. `src/agent/runtime/runtime.ts`：任务独占消息追加，发布有序事件，控制每轮模型与同轮串行工具。
2. `src/agent/runtime/limits.ts`：180 秒任务、60 秒模型、10 秒异步工具、8 轮模型、16 次工具、相同状态下两次重复调用的默认边界。
3. `src/agent/runtime/context.ts`：只读选择、预算估算与成组裁剪，不修改原始 Runtime 历史。
4. `scripts/support/agent/agent-fakes.ts`：可控脚本响应，便于观察失败如何改变下一轮决策。

`createAgent()` 默认注入预算上下文，也可传入 ContextOptions 的 estimate 函数和预算，以及 RuntimeLimits 的局部配置。显式 buildContext 用于可控检查；调用方负责自定义构建器的预算策略，Runtime 仍强制使用注册表的工具集合。

ContextSnapshot 提供 system/messages/tools、可选可信 facts、来源标记 fragments 和预算报告。Evidence/历史片段可标为 required；必要题目与答案放在可信基础事实中。最新完整工具往返不可裁掉，普通片段移除时保留项原文不变。工具批次与对应结果不可拆开；固定内容仍超限则明确失败。TokenEstimator 是保守估算，不是账单数值。

工具结果保持在 RuntimeTaskState 中作为历史观察。写工具成功后可注入同步 refreshFacts 回调读取可信业务快照；Runtime 验证用户/会话/主题范围及单调版本再替换 facts。当前演示没有真实写工具，刷新通过单元检查覆盖，业务适配仍属 M3/M4。

模型可通过第三个回调发送文本增量；任务取消、模型超时或响应结束后的迟到增量被忽略。同步工具已经提交的结果仍保留，不声称超时回滚了数据库。异步执行器应响应 AbortSignal；运行器不能撤销忽略信号的外部副作用。

事件包括 task_started、context_built（仅预算摘要）、model_delta、tool_started、tool_finished 和唯一 task_finished。阶段结果由 run() 返回。step_saved 与学习业务完成条件在 M3 接入；当前 completed 仅代表模型循环正常结束，不代表学习结算。
