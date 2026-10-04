# Agent 演示与学习使用说明

本文收录命令行演示、模型配置与执行器切换操作。M1–M4 的原理、内存和持久化演示保留为学习入口；当前持续聊天、独立消息及请求/任务恢复已通过后续聊天 API 实现，操作见 [聊天 API 使用说明](chat-api-usage.md)。

M3 内存入口和 M4 持久化入口分别保留。M4 使用真实 SQLite、全文检索、引用校验及业务结算；默认脚本模型的评价仍为预设，不能作为真实教学质量验收。M3 的历史真实模型样本不代表 M4 已执行真实模型联调。

## 演示命令索引

使用 Node.js 22.17+（22.x），在项目根目录执行。以下 npm 演示命令均先构建，再运行入口；默认使用固定资料和脚本模型，不需要网络。

| 命令 | 用途 |
|---|---|
| `npm run learning:demo` | 演示学习状态、评价与结算 |
| `npm run knowledge:demo` | 演示资料发布、检索与引用 |
| `npm run business:demo` | 运行离线业务闭环 |
| `npm run chat:demo` | 演示聊天消息持久化与恢复 |
| `npm run agent:demo` | 观察手写模型—工具循环、执行限制和取消 |
| `npm run agent:learning` | 使用脚本模型进行内存学习交互 |
| `npm run agent:persistent` | 使用脚本模型和真实 SQLite 演示持久化学习 |
| `npm run langchain:basics` | 观察 LangChain 工具调用与节点更新 |
| `npm run langchain:compare` | 在独立临时数据库中对照 manual / langchain 聊天行为 |

启动聊天服务和 HTTP/SSE 检查使用 `npm run chat:serve` / `npm run chat:acceptance`，模式、数据准备和接口详见 [聊天 API 使用说明](chat-api-usage.md)。LangChain 原理与跟读路径见 [LangChain Agent 学习说明](learning/langchain-agent.md)。

## M4 持久化入口

```sh
npm run agent:persistent
# 或先构建后分次执行，每条命令都是一个新进程
npm run build
node dist/scripts/demo/agent/agent-learning-demo.js init
node dist/scripts/demo/agent/agent-learning-demo.js start Agent
node dist/scripts/demo/agent/agent-learning-demo.js resume SESSION_ID
node dist/scripts/demo/agent/agent-learning-demo.js answer SESSION_ID STEP_ID "原始答案"
node dist/scripts/demo/agent/agent-learning-demo.js show SESSION_ID
node dist/scripts/demo/agent/agent-learning-demo.js update 2
```

SESSION_ID / STEP_ID 替换为输出中的实际标识。默认 auto 命令完成预设题目、保存预设评价并执行真实业务结算，同时检查相同答案重放与不同答案冲突。手动 start 前先 init 发布固定资料；update 2 模拟同一资料版本变化，再 show 原会话检查旧引用。不要把本地 example.org 模拟资料当作官方发布；此入口不启动采集。

默认数据库为 var/agent-m4-demo/learning.sqlite，与常规业务数据库隔离；可用 --dir 指定独立演示目录。auto/init 会发布版本 1，版本演进演示中不要重复初始化。--real 在生成动作中使用 config/agent-model.json 指定模型及环境凭据；show/resume/interrupt/init 不需要模型凭据。可用 --config 指定配置文件。

continue、resume、interrupt 都接受显式会话 ID；answer 接受显式步骤 ID，因此可以再次提交旧题验证重放/冲突，原始答案保持原样。show 展示前 100 个步骤和当前结算状态；需要更多历史时调用业务分页读取。模型失败后可先 show 核对已保存评价，再 continue；不自动重评。Ctrl+C 取消生成后等待 Runner 退出，按可用会话状态中断，再关闭数据库。

调用链：openBusinessSystem → createAgentBusiness（绑定最小公开方法）→ createLearningAgent → Runtime/工具 → 真业务服务。管理发布、历史检查和 close 仅由脚本持有，Agent 工具不获得这些能力。retrieval 日志是业务检索观测，agent 日志是 Runtime 事件，两者通过 requestId 关联，不重复视为一次工具调用。

M4 演示恢复学习步骤、答案及评价；这是该历史阶段的范围。当前 UI 持续聊天、独立消息和请求/任务恢复由聊天 API 提供，详见 [聊天 API 使用说明](chat-api-usage.md)。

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

默认模型配置文件是 [config/agent-model.json](../config/agent-model.json)，启动时加载。修改后重启脚本生效；支持 `--config` 的入口可指定另一份模型配置：

| 字段 | 用途 |
|---|---|
| baseUrl | Chat Completions 服务根地址，代码追加 /chat/completions |
| model | 模型名称 |
| apiKeyEnv | 保存 API 密钥的环境变量名称，不是密钥本身 |
| thinking | DeepSeek 使用 disabled；不接受该扩展字段的兼容服务设为 null（省略） |
| temperature | 生成采样参数 |
| maxOutputTokens | 单次输出上限，同时用于上下文输出预留 |
| contextTokens | 本应用使用的上下文总预算，不是模型官方最大窗口 |
| protocolTokens | 可选协议预算，默认 1024；输入预算为 contextTokens - maxOutputTokens - protocolTokens |
| modelTimeoutMs | 单次模型请求及 Runtime 模型等待超时 |

默认配置使用 DeepSeek 非思考模式。先在运行进程环境中设置 `DEEPSEEK_API_KEY`；脚本不会自动读取 `.env`，也不会在终端打印密钥。缺少密钥时明确报告缺少哪个变量。密钥正文只放在 `apiKeyEnv` 指定的环境变量中，不写入 JSON。

配置凭据后，可显式运行真实模型：

```sh
npm run agent:learning -- --real --config config/agent-model.json
npm run agent:persistent -- auto --real --config config/agent-model.json --dir var/agent-real-demo
npm run chat:serve -- --mode real --config config/agent-model.json --dir var/learning
```

前两条仍使用本地固定演示资料；持久化入口保存到独立演示数据库。聊天真实模式需要事先在选定数据库准备规范主题和已发布资料，准备步骤见 [聊天 API 使用说明](chat-api-usage.md)。真实模式会访问配置的模型服务；脚本模型输出不能代替真实教学质量验收。

切换支持同一 Chat Completions / SSE / Function Calling 协议的模型，只修改这个 JSON 的模型名、地址、密钥变量和必要参数；新供应商的对应环境变量仍需设置。不同协议或必须回填推理内容的模型不能靠改名称兼容，本版本不实现这类适配。配置不允许明文 apiKey 或未知字段。无效地址、预算或超时在启动时拒绝。

协议按 [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) 实现。适配器保留工具调用标识并聚合完整参数；响应截断、JSON 无效、缺少完整结束标记时不执行本轮工具。模型服务错误仅公开受控分类或 HTTP 状态码，不把供应商原始错误正文暴露给模型。

## 调用链与边界

1. learning-task.ts 解析用户动作，查询重复答案，读取可信会话，限制同会话并发。
2. learning-tools.ts 提供五个静态工具；代码注入用户、会话、原始答案和业务操作标识。
3. Runtime → Context → 模型适配器 → 工具 → 刷新事实 → 检查本次交付；未交付才进入下一轮。
4. 工具把 evidenceId 映射为完整原始 Evidence，模型不能传自造 URL 或片段。
5. Runtime 发布 step_saved；manual/langchain 都在成功工具及快照刷新后调用 afterToolReason。本次保存待答题，或成功结算会话即可返回 completed，无需额外一轮最终文本；同轮剩余工具不再执行，也不伪造工具结果。提交答案必须先保存评价；只有讲解、评价或未结算总结仍未交付。模型最终文本仍由 finalReason 核对保存事实。completed 表示本次任务交付，整个学习会话是否结束仍看 snapshot.session.status。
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

源码按 runtime、tools、learning、infrastructure/models 和 bootstrap/agent 分组。演示脚本在 scripts/demo/agent，替身在 scripts/support/agent，固定输入在 fixtures/agent。框架与手写执行器的跟读入口见 [LangChain Agent 学习说明](learning/langchain-agent.md)，当前双引擎验证范围见 [验收记录](acceptance/langchain-agent-acceptance.md)。

## 工具错误反馈

失败结果采用 status、reason、可选 field 和 hint：field 指出错误字段（根对象使用 $），reason 说明原因，hint 给出修正方式。已知参数错误、引用错误和学习状态冲突返回具体说明，例如 count 超范围、题目等待回答、未保存总结。模型会在下一轮收到完整失败结果，不仅是错误码。

只有显式编写的 ToolInputError / ToolError 携带可公开指导；内部异常继续脱敏。业务服务未提供公开细节时，只给出错误类别与保守处理建议，不根据异常文本猜测字段。hint 是建议，不会自动触发工具重试或绕过 Runtime 限制。

learningPrompt 描述教学目标与原则，工具参数和状态前置条件由工具说明及校验反馈提供；重复评价读取原结果，交付成功依据代码检查。离线工具检查和真实模型教学质量需要分别验收。

## Agent 执行器切换

[config/agent-runtime.json](../config/agent-runtime.json) 在启动时选择执行器，默认内容为：

```json
{ "engine": "manual" }
```

| 引擎 | 用途 |
|---|---|
| manual（默认） | 手写模型—工具循环，便于跟读每轮上下文、工具结果与终止条件 |
| langchain | 使用 LangChain createAgent 驱动循环，通过中间件保留工具校验、串行执行、写后刷新、上下文预算和取消限制 |

将 `engine` 改为 `langchain` 并重启即可切换。两个引擎使用相同业务与聊天契约。`--runtime 路径` 指定引擎配置，`--config 路径` 指定模型配置，不能在同一个文件混写。引擎选择与脚本/真实模型模式独立；引擎配置严格校验，不做热切换或失败回退。

```sh
npm run langchain:basics
npm run langchain:compare
npm run langchain:compare -- --real
npm run agent:learning -- --auto
npm run agent:persistent -- auto --dir var/langchain-demo
npm run chat:serve -- --mode script --dir var/langchain-chat
```

agent:learning、agent:persistent 和 chat:serve 都使用所选引擎，均支持 `--runtime config/agent-runtime.json`。最小 `agent:demo` 保留手写循环演示定位，不读取引擎配置。脚本模式无需密钥；真实学习用 `--real`，聊天用 `--mode real`，密钥仍只从 agent-model.json 指定的环境变量读取。read 模式仅查询，不创建模型、不要求密钥。日志显示引擎与模型名称。

`langchain:compare` 在两套临时数据库比较开始、继续、追问、作答和完成后的业务事实；默认离线。`--real` 显式访问真实供应商并报告结果，不保证自由文本、工具调用次数或教学效果相同。锁定版本为 langchain 1.5.10、core 1.2.9、openai 集成 1.5.11、zod 4.5.4。

学习路径见 [LangChain 跟读](learning/langchain-agent.md)，验证范围见 [验收记录](acceptance/langchain-agent-acceptance.md)。离线对照用于检查业务与 API 行为，真实供应商调用与教学质量的验收范围以该记录为准。
