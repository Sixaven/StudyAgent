# 聊天 API 使用说明

2026-09-06：M5–M7 已交付 v0.3 服务端读取、接受、查询、SSE、停止、重试和重启核对。设备联调仍需 UI 验证。

## 启动

使用 Node.js 22.17+（22.x）：

```powershell
npm run chat:serve
npm run chat:serve -- --mode script --dir var/chat-api-script
npm run chat:serve -- --mode real --config config/agent-model.json --dir var/chat-api-real
```

默认 `--mode read` 只读。支持 `--host`（默认 127.0.0.1）、`--port`（3000）、`--user`（local-user）、`--dir`（var/chat-api），数据库为目录中的 studyagent.sqlite。`script` 只替换模型，并通过真实业务发布明确标记的本地 Agent 模拟资料；`real` 使用既有模型配置与环境变量凭据，需要预先准备该库的主题和资料，不自动创建主题或调用采集。凭据缺失时真实模式直接报告配置错误。

脚本模式支持固定文字：`学习 Agent`、`继续`、`回答：Runtime 执行工具。`、`追问：Runtime 是什么？`、`切换：已有主题名称`；其他文字产生澄清。真实模式才使用模型识别自然语言。脚本结果不证明真实教学质量。

默认仅本机连接。设备联调可显式设置 `--host 0.0.0.0`，客户端使用电脑局域网 IP；该单用户 Demo 无身份认证。Ctrl+C 停止接受连接，取消并等待执行收尾，关闭 SSE/HTTP 后释放数据库。CLI 最多等待 10 秒，超时退出由下次启动核对遗留任务；同一数据库只运行一个聊天服务进程。

## 接口

前缀 `/api/v1`，成功 `{ data: ... }`，失败 `{ error: { code, message, details? } }`。userId 来自服务配置。

| 方法与路径 | data / 行为 |
|---|---|
| GET `/chat` | `{ chatId, messages, olderCursor, activeTask, latestTask }`，最新 50 条 |
| GET `/chat/messages?before={cursor}&limit=50` | `{ messages, olderCursor }`，limit 1–100 |
| GET `/chat/requests/{requestId}` | `{ requestId, kind, task }` |
| GET `/tasks/{taskId}` | TaskSnapshot |
| POST `/chat/messages` | `{ userMessage, task }`，首次 202，同请求重放 200 |
| GET `/tasks/{taskId}/events` | SSE，四类公共事件 |
| POST `/tasks/{taskId}/stop` | `{ requestId }`，data=TaskSnapshot，活跃 202，终态 200 |
| POST `/tasks/{taskId}/retry` | `{ requestId }`，data=TaskSnapshot，首次 202，重放 200 |

POST 和 SSE 接口只在 script/real 模式开放。发送只接受 application/json：

```powershell
$request = @{ requestId = [guid]::NewGuid().ToString(); text = '学习 Agent' } | ConvertTo-Json
$accepted = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/v1/chat/messages -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($request))
Invoke-RestMethod "http://127.0.0.1:3000/api/v1/tasks/$($accepted.data.task.taskId)"
curl.exe -N "http://127.0.0.1:3000/api/v1/tasks/$($accepted.data.task.taskId)/events"
```

text 保留原文，最长 2000 Unicode 码点；空白、格式错误和超长输入先拒绝，意图不明则先保存用户消息再保存澄清。未知字段（如客户端 sessionId）拒绝。同 ID 不同正文返回 request_conflict；忙时新请求返回 busy 和 existingTaskId，旧请求重放优先于 busy。客户端响应丢失时查询 requestId 或用同 ID/原文重发，不生成新 ID。

用户消息、请求记录、任务、成果关联及最新指针同一 SQLite 事务接受；之后才运行模型。运行错误体现在任务，GET 仍返回 200。模型只提出意图，代码绑定用户、会话和原题；主题仅匹配已有项，歧义要求澄清。未给时长按 20 分钟并保存说明。追问独立保存，不推进待答题；评价读取已接受原消息。继续时可复用已保存原题，不新增相同气泡。

任务 savedMessages 按原任务 ArtifactLink 收集，包含创建或引用的消息，因此同一任务可能包含保留旧 requestId/taskId 的原题。legacy/local 的归属允许空值。引用保留 Evidence 快照，citationId 在消息内按原顺序生成；previews=[]、draftId=null。

revision 随公开状态、原因、错误、canRetry 或已关联消息集合改变而递增。GET 不递增，内部 runtimeTaskId 和解析目标更新不递增。模型终止不直接等于公开完成；应用核对保存结果后才确定终态，失败也可带已保存评价。仅最近已接受发送/重试的 failed/cancelled 任务，且能按已确认目标安全恢复、没有直接后继或活跃任务时 canRetry=true。接受新消息/重试原子撤销旧资格并递增版本，停止和查询不推进 latestTask。

启动先读取原任务成果，中断仍在进行的已确认学习会话，再把遗留 running/stopping 标记 failed/server_restarted，核对 canRetry 后才监听 HTTP。路由未完成、会话目标丢失、开始会话尚未确认会话 ID 时不可安全重试，canRetry=false。原消息仍可查询，不猜测当前题目，不自动调用模型或重放业务写入。

重试关联原用户消息和全部原成果，不增加用户气泡；原动作和原题保持不变。评价已保存则转为 continue，下一题已保存则 display，保留旧消息的原 requestId/taskId。同一目标只有一个直接后继；原 retry requestId 重发先返回旧后继，新的 requestId 重试已有后继的任务返回 409/retry_not_allowed 和 details.existingTaskId。

停止事务保存独立请求记录和 stopping 后发送取消信号，等待执行退出、业务中断和成果核对后才释放槽位并发 task_finished。无会话的准备/追问同样支持取消；追问不会中断它仅用于参考的学习会话。已完成任务的 stop 返回现有终态，不改 revision。

## SSE

四类事件的 data 都含 chatId、taskId、requestId：

| event | payload |
|---|---|
| task_snapshot | `{ task }`，第一帧 |
| task_progress | `{ phase }`，仅 processing/searching/saving |
| message_saved | `{ message, taskRevision }`，完整已提交消息 |
| task_finished | `{ task }`，收尾和槽位释放后的最终快照 |

先订阅缓冲、再同步读取快照，过滤快照覆盖的保存事件。连接内 id 递增，不提供 Last-Event-ID 持久重放；重连重新核对快照。终态订阅只发快照后关闭。默认 15 秒心跳，单连接缓冲上限 256 KiB，超限断开后客户端查询恢复。断开不取消生成，EOF 也不是完成证据。不发送 token 增量、工具参数或推理。

外部任务默认总时限 180 秒，路由和追问各调用一次模型，单次默认 60 秒，均支持取消；真实模式使用配置的单次超时和上下文预算。学习循环继续沿用已有轮数和工具次数限制。独立调用使用保守字节估算，必需上下文超限时失败，不截断原问题或证据后假装完整回答。

## 验证

运行 `npm run chat:acceptance`：使用隔离 SQLite、真实本地 HTTP/SSE 和脚本模型，覆盖停止重试、评价/下一题复用及子进程崩溃恢复。`npm run chat:acceptance -- --real` 是显式真实模型冒烟，不进入 npm test；使用模拟资料，缺少配置的凭据时报未执行（退出码 2），不将脚本结果记作真实教学效果。

本次结果见 [M7 验收](acceptance/chat-api-acceptance.md)、[任务清单](tasks/agent/chat-api-tasks.md)。真实模型及 HarmonyOS 设备联调未执行。UI-NET-01/02、UI-CTRL-01/02、UI-REC-01 所需服务能力已具备，UI 自行完成设备验证，不代勾客户端任务。仓库忽略 docs/，本文保留为本地学习资料；可提交启动说明维护于 README.md。

## LangChain 引擎切换（M3）

`config/agent-runtime.json` 默认 `{ "engine": "manual" }`；改为 `{ "engine": "langchain" }` 并重启即可切换。两个引擎使用相同业务与聊天契约。`--runtime 路径` 指定引擎配置，`--config 路径` 指定模型配置，不能在同一个文件混写。引擎配置严格校验，不做热切换或失败回退。

```sh
npm run langchain:basics
npm run langchain:compare
npm run agent:learning -- --auto
npm run agent:persistent -- auto --dir var/langchain-demo
npm run chat:serve -- --mode script --dir var/langchain-chat
```

agent:learning、agent:persistent 和 chat:serve 都使用所选引擎。脚本模式无需密钥；真实学习用 `--real`，聊天用 `--mode real`，密钥仍只从 agent-model.json 指定的环境变量读取。read 模式仅查询，不创建模型、不要求密钥。日志显示引擎与模型名称。

`langchain:compare` 在两套临时数据库比较开始、继续、追问、作答和完成后的业务事实；默认离线。`--real` 显式访问真实供应商并报告结果，不保证自由文本、工具调用次数或教学效果相同。锁定版本为 langchain 1.5.10、core 1.2.9、openai 集成 1.5.11、zod 4.5.4。

学习路径见 [LangChain 跟读](learning/langchain-agent.md)，验证范围见 [验收记录](acceptance/langchain-agent-acceptance.md)。真实供应商调用与教学质量未在本轮验收。


## 上下文预算与内部诊断（2026-09-21，M1）

`config/agent-model.json` 可选 `protocolTokens`，默认 1024；可用输入预算为 `contextTokens - maxOutputTokens - protocolTokens`，没有余额则启动失败。默认仍为 16384 / 4096 / 1024。路由、追问、manual 与 langchain 学习共用预算，按模型可见消息及工具定义计量，消息固定开销统一计算；UTF-8 字节加开销是保守估算，并非真实 token 数。

`chat:serve` 在 stderr 输出每次模型调用前的 `agent_context` JSON，包含 requestId、外部 taskId、可空 runtimeTaskId、stage、round、engine/model、裁剪前后估算及分项。`outcome=overflow` 且 `rejectionSource=local` 表示本地保护阻止调用；`built` 仅表示完成上下文构建，不代表模型或任务成功。分项 `componentsAreAdditive=false`，不可相加冒充总数。

程序调用 `openChatApi()` 时可注入 `diagnostic(record)` 和 `modelName`；不注入则不输出内部日志。同步或异步日志失败不会改变任务状态。诊断不包含消息/答案/证据原文，也不加入公开 SSE；UI 继续根据任务状态和 canRetry 操作。

M1 已贯通计量与诊断；精简回执、正文去重、追问证据选择及供应商最终检查仍属后续阶段，不能将 M1 当作全部超限问题已修复。
