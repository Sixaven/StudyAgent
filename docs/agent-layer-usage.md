# Agent 学习入口（M1–M3）

M3 已实现单模型流式适配、受控学习工具和终端学习交互。学习模式使用内存业务替身：关闭进程后数据丢失，掌握度/复习结算为预设结果；真实 SQLite 业务接入属于 M4。真实模型生成、评价及自动保存下一题已完成一次联调复验，详见 M3 验收记录；不代表每次模型运行都能无误完成。

## 运行方式

在项目根目录执行：

```sh
npm run build
node dist/scripts/demo/agent/learning-demo.js --auto
node dist/scripts/demo/agent/learning-demo.js
node dist/scripts/demo/agent/learning-demo.js --real
```

第一条演示命令用脚本模型完成“题目 → 作答 → 反馈 → 总结 → 完成”；第二条进入脚本模型交互；第三条使用配置文件指定的真实模型。也可用 npm run agent:learning 启动默认交互。直接执行编译后的 node 命令可避免 shell/npm 参数转发差异。

交互命令：

```text
start Agent 20
answer 原始答案（第一个分隔空格之后保持原样）
continue
resume
interrupt
quit
```

等待回答时 continue 展示原题。resume 展示已保存状态，不调用模型；interrupt 可以打断正在生成的任务，保留此前完整步骤。同一会话忙时拒绝新生成请求。输出中的“已保存步骤”与模型流式预览不同；生成中断不会保存半个步骤。已保存评价会单独展示，提交同一原始答案不重评，不同答案冲突。

本地资料明确标为演示内容，来源使用 example.com，不声称来自真实 RAG。真实模型模式仍只使用这些固定资料，并非接入在线知识库。新进程需要重新开始，不能通过内存模式验证持久化恢复。

## 模型配置

唯一配置文件是 [config/agent-model.json](../config/agent-model.json)，启动时加载。修改后重启脚本生效：

| 字段 | 用途 |
|---|---|
| baseUrl | Chat Completions 服务根地址，代码追加 /chat/completions |
| model | 模型名称 |
| apiKeyEnv | 保存 API 密钥的环境变量名称，不是密钥本身 |
| thinking | DeepSeek 使用 disabled；不接受该扩展字段的兼容服务设为 null（省略） |
| temperature | 生成采样参数 |
| maxOutputTokens | 单次输出上限，同时用于上下文输出预留 |
| contextTokens | 本应用使用的上下文总预算，不是模型官方最大窗口 |
| modelTimeoutMs | 单次模型请求及 Runtime 模型等待超时 |

默认 DeepSeek 非思考模式。先在运行进程环境中设置 DEEPSEEK_API_KEY；脚本不会自动读取 .env，也不会在终端打印密钥。缺少密钥时明确报告缺少哪个变量。可用 --config config/agent-model.json 指定其他配置文件。

切换支持同一 Chat Completions / SSE / Function Calling 协议的模型，只修改这个 JSON 的模型名、地址、密钥变量和必要参数；新供应商的对应环境变量仍需设置。不同协议或必须回填推理内容的模型不能靠改名称兼容，本版本不实现这类适配。配置不允许明文 apiKey 或未知字段。无效地址、预算或超时在启动时拒绝。

协议按 [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) 实现。适配器保留工具调用标识并聚合完整参数；响应截断、JSON 无效、缺少完整结束标记时不执行本轮工具。HTTP 错误仅保留状态码，不把供应商原始错误正文暴露给模型。

## 调用链与边界

1. learning-task.ts 解析用户动作，查询重复答案，读取可信会话，限制同会话并发。
2. learning-tools.ts 提供五个静态工具；代码注入用户、会话、原始答案和业务操作标识。
3. Runtime → Context → 模型适配器 → 工具 → 刷新事实 → 下一轮。
4. 工具把 evidenceId 映射为完整原始 Evidence，模型不能传自造 URL 或片段。
5. Runtime 发布 step_saved；最终文本只有满足当前动作的保存条件才返回 completed。completed 表示本次任务交付，整个学习会话是否结束仍看 snapshot.session.status。
6. 评价已经保存但后续生成失败时保留评价；再次提交不重评，用户用 continue 推进。

Evidence、学习步骤和评价复用业务公开类型；AgentBusinessPort 不含管理发布入口或数据库关闭能力。内存替身只模拟可观察状态，不复制掌握度算法。业务幂等依靠 requestId/操作位置/完整原参数，模型 callId 仅做协议关联。任务内相同写请求返回缓存的原业务结果。

上下文包含 system/messages/tools、可信 facts、引用 fragments 和预算报告；必需信息装不下时返回 context_overflow。模型错误为 model_error，协议问题为 model_protocol_error；纯资料不足为 no_evidence，未达到交付条件为 incomplete。任务超时、调用上限和取消仍沿用 M2。任何失败都不会宣称已有写入被撤销。

## M1–M2 原理演示

```sh
node dist/scripts/demo/agent/agent-demo.js --scenario success
node dist/scripts/demo/agent/agent-demo.js --scenario fallback
node dist/scripts/demo/agent/agent-demo.js --scenario repeat
node dist/scripts/demo/agent/agent-demo.js --scenario cancel
node dist/scripts/demo/agent/agent-demo.js --scenario budget
node dist/scripts/demo/agent/agent-demo.js --real
```

原理演示只使用 lookup_concept；学习演示使用真实教学工具边界。原理演示 --real 使用同一配置文件。预期取消/到限场景退出码为 0，实际原因仍打印为 cancelled/repeated_call。

## 验证与阅读入口

npm test 覆盖原有业务检查及 M3 流式分片、配置切换、工具校验、重复答案、中断、保存事件和教学闭环。测试中的 HTTP/SSE 为可控响应，不等同于真实模型验收。

源码按 runtime、tools、learning、infrastructure/models 和 bootstrap/agent 分组。演示脚本在 scripts/demo/agent，替身在 scripts/support/agent，固定输入在 fixtures/agent。详情见 [M3 验收记录](acceptance/agent-milestone-3-acceptance.md)。

## 工具错误反馈

失败结果采用 status、reason、可选 field 和 hint：field 指出错误字段（根对象使用 $），reason 说明原因，hint 给出修正方式。已知参数错误、引用错误和学习状态冲突返回具体说明，例如 count 超范围、题目等待回答、未保存总结。模型会在下一轮收到完整失败结果，不仅是错误码。

只有显式编写的 ToolInputError / ToolError 携带可公开指导；内部异常继续脱敏。业务服务未提供公开细节时，只给出错误类别与保守处理建议，不根据异常文本猜测字段。hint 是建议，不会自动触发工具重试或绕过 Runtime 限制。

learningPrompt 描述教学目标与原则，工具参数和状态前置条件由工具说明及校验反馈提供；重复评价读取原结果，交付成功依据代码检查。本轮修改经过离线回归，在线样本记录与限制见验收文档。
