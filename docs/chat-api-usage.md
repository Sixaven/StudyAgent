# 聊天 API 使用说明

M5–M7 已交付 v0.3 服务端读取、接受、查询、SSE、停止、重试和重启核对。HarmonyOS API 20 模拟器已完成脚本模型与真实 HTTP/SSE、SQLite 的联调；真实模型端到端教学质量、真机和来源外链成功打开仍待验收。

2026-10-04 的 v0.4 扩展接入预览缓存、HTTP/SSE 与 UI 预览链路。当前模型正文生产 F01–F03 尚未接入，原 script／real 聊天仍按现有流程保存完整回复；新增检查使用可信受控执行器验证预览先于保存，不把它记录为真实模型流式完成。实施范围见 [跨层任务](tasks/streaming/streaming-cross-layer-tasks.md)。

## 启动

使用 Node.js 22.17+（22.x）：

```powershell
npm run chat:serve
npm run chat:serve -- --host 127.0.0.1 --port 3001 --user alice --dir var/chat-api-alice
npm run chat:serve -- --mode script --dir var/chat-api-script
npm run chat:serve -- --mode real --config config/agent-model.json --dir var/chat-api-real
```

默认 `--mode read` 只读，不需要模型凭据。支持 `--host`（默认 127.0.0.1）、`--port`（3000）、`--user`（local-user）和可选 `--dir`；未传目录且没有环境覆盖时数据库为 `var/studyagent.sqlite`。`script` 只替换模型，并通过真实业务发布明确标记的本地 Agent 模拟资料；`real` 使用既有模型配置与环境变量凭据，需要预先准备该库的主题和资料，不自动创建主题或调用采集。凭据缺失时真实模式直接报告配置错误。

读取已有数据时同时使用原目录和原用户。旧默认目录 `var/chat-api` 不会自动搬迁；已有用户应传 `--dir var/chat-api`，以免把新默认库的空记录误认为数据丢失。

脚本模式支持固定文字：`学习 Agent`、`继续`、`回答：Runtime 执行工具。`、`追问：Runtime 是什么？`、`切换：已有主题名称`；其他文字产生澄清。真实模式才使用模型识别自然语言。脚本结果不证明真实教学质量。

默认仅本机连接。设备联调可显式设置 `--host 0.0.0.0`，客户端使用电脑局域网 IP；该单用户 Demo 无身份认证。Ctrl+C 停止接受连接，取消并等待执行收尾，关闭 SSE/HTTP 后释放数据库。CLI 最多等待 10 秒，超时退出由下次启动核对遗留任务；同一数据库只运行一个聊天服务进程。

## 数据配置与规范主题准备

`db:init`、`topics`、`ingest`、`learning:coverage` 和 `chat:serve` 共用配置优先级：显式 `--dir` → `STUDY_DATABASE_PATH` / `STUDY_RAW_FILES_PATH` → 默认 `var/studyagent.sqlite` / `var/raw`。`--dir` 同时指定该目录下的 `studyagent.sqlite` 和 `raw`；路径相对启动命令的工作目录解析。启动诊断显示最终绝对路径，不自动合并或迁移不同数据库。

在同一目录准备主题、采集白名单来源并启动聊天：

```sh
npm run db:init -- --dir var/study-local
npm run topics -- prepare --dir var/study-local
npm run topics -- list --dir var/study-local --limit 20
npm run ingest -- once --dir var/study-local
npm run chat:serve -- --mode real --dir var/study-local
```

`ingest once` 访问配置的真实来源。来源白名单见 [config/sources.json](../config/sources.json)；采集是固定工作流，Agent 只通过受控工具查询已发布证据。

主题配置见 [config/learning/topics.json](../config/learning/topics.json)，首批为 Agent 与 MCP。Agent 复用原演示 ID `agent-m4-topic`，不自动合并其他同名主题。主题存在或检索命中不表示教材已充分覆盖，仍需人工复核证据是否支持学习问题。

`topics prepare --config PATH` 校验完整配置后逐主题提交：缺失则创建、完全相同则跳过、不同则报错；只有显式 `--update` 才替换已有主题名称和别名，不改 ID、父主题或历史学习事实。名称/别名碰撞拒绝更新；删除配置条目不会删除库中主题。批处理中后续冲突不会撤销此前成功项，可修正配置后幂等重跑。

可先 `topics list` 核对目标库；使用返回的 `nextAfterId` 作为 `--after ID` 读取下一页，例如 `npm run topics -- list --dir var/study-local --after ID --limit 20`。Agent 不获得这些维护写能力。

聊天路由读取最多 20 个规范主题，并按输入预算进一步限制候选大小；候选不完整时会明确提示。模型将规范名称与学习目标分开，例如 topic=MCP、goal=理解 MCP 的原理；可信代码再次调用业务 resolve 校验，未知、歧义或不在本次候选中的主题不创建会话。大目录的自动候选检索不在当前 Demo 范围内。重试沿用原动作和主题 ID，不重新路由原文。脚本模型验证不代表真实模型的语义识别质量已验收。

## 基础教材准备与覆盖检查

主题目录、资料采集和聊天使用同一数据目录。下面的 `var/learning` 是显式选择的目录；使用旧库时，将每条命令的目录统一换成原路径。

```sh
npm run topics -- prepare --dir var/learning
npm run ingest -- once --dir var/learning --source langchain-foundations
npm run ingest -- once --dir var/learning --source mcp-foundations
npm run learning:coverage -- --dir var/learning
npm run chat:serve -- --dir var/learning --mode real
```

采集命令访问官方网络，real 聊天要求模型凭据。两个基础来源使用人工维护的明确页面清单：`langchain-foundations` 对应 LangChain Agents，`mcp-foundations` 对应 MCP Architecture overview。[来源配置](../config/sources.json)使用 Markdown 页面地址获取正文，不递归爬站；页面重定向默认拒绝，URL 变化需维护者更新清单。MCP 来源固定文档版本，升级同样需要显式更新 URL；保留 stableId 可继续同一资料版本链。没有发布日期时保存 null，重新采集内容不变不新建版本，旧引用不改绑。

[config/learning/coverage.json](../config/learning/coverage.json)将规范主题、预期来源和诊断查询对应起来。`learning:coverage` 只做本地读取检查，不调用模型或隐式采集；首次打开仍执行必要数据库初始化/迁移。可用 `--config PATH` 指定覆盖配置、`--sources PATH` 指定来源配置。

输出分别标明主题缺失、教材未发布、无匹配、存储不可用、命中其他教材，以及预期教材有证据但待内容复核；存在技术缺口时退出码为 1。每题列出核心要点、证据正文、版本及切块位置，必须逐项复核，退出码 0 **不代表教学充分**。诊断查询只覆盖两个主题的基础概念，不保证任意自然语言问题都能获得足够证据。

资料验收入口提供三个模式，均使用隔离数据库：

```sh
npm run learning:materials
npm run learning:materials -- --mode sources
npm run learning:materials -- --mode live --config config/agent-model.json --runtime config/agent-runtime.json
```

默认 offline 使用固定响应执行本地集成检查；sources 采集真实官方资料，并以脚本模型检查 HTTP 保存、引用与重启；live 才调用真实模型，缺少配置的密钥直接报错。联网模式打印并保留临时数据库目录供复核，失败也保留；不修改现有运行库。

sources/live 执行前核对验收脚本与正式运行限制一致，结果仍需人工复核。已完成的真实来源与脚本模型验收范围见[教材验收记录](acceptance/learning-materials-acceptance.md)；完整教学、评价与推荐质量仍需另行验收。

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

任务 savedMessages 按原任务 ArtifactLink 收集，包含创建或引用的消息，因此同一任务可能包含保留旧 requestId/taskId 的原题。legacy/local 的归属允许空值。引用保留 Evidence 快照，citationId 在消息内按原顺序生成；正式消息 draftId=null。活跃任务可带 previews 和独立 streamRevision，终态返回空预览；预览不进入 SQLite 或历史消息。

revision 随公开状态、原因、错误、canRetry 或已关联消息集合改变而递增。GET 不递增，内部 runtimeTaskId 和解析目标更新不递增。模型终止不直接等于公开完成；应用核对保存结果后才确定终态，失败也可带已保存评价。仅最近已接受发送/重试的 failed/cancelled 任务，且能按已确认目标安全恢复、没有直接后继或活跃任务时 canRetry=true。接受新消息/重试原子撤销旧资格并递增版本，停止和查询不推进 latestTask。

启动先读取原任务成果，中断仍在进行的已确认学习会话，再把遗留 running/stopping 标记 failed/server_restarted，核对 canRetry 后才监听 HTTP。路由未完成、会话目标丢失、开始会话尚未确认会话 ID 时不可安全重试，canRetry=false。原消息仍可查询，不猜测当前题目，不自动调用模型或重放业务写入。

重试关联原用户消息和全部原成果，不增加用户气泡；原动作和原题保持不变。评价已保存则转为 continue，下一题已保存则 display，保留旧消息的原 requestId/taskId。同一目标只有一个直接后继；原 retry requestId 重发先返回旧后继，新的 requestId 重试已有后继的任务返回 409/retry_not_allowed 和 details.existingTaskId。

停止事务保存独立请求记录和 stopping 后发送取消信号，等待执行退出、业务中断和成果核对后才释放槽位并发 task_finished。无会话的准备/追问同样支持取消；追问不会中断它仅用于参考的学习会话。已完成任务的 stop 返回现有终态，不改 revision。

## SSE

六类事件的 data 都含 chatId、taskId、requestId：

| event | payload |
|---|---|
| task_snapshot | `{ task }`，第一帧 |
| task_progress | `{ phase }`，仅 processing/searching/saving |
| reply_preview | `{ taskRevision, streamRevision, preview }`，累计全文、稳定 draftId/order |
| reply_discarded | `{ taskRevision, streamRevision, draftId, reason }`，丢弃确定无效的预览 |
| message_saved | `{ message, taskRevision, streamRevision, committedDraftId }`，完整已提交消息及可空替换关联 |
| task_finished | `{ task }`，收尾和槽位释放后的最终快照 |

先订阅缓冲、再同步读取快照，按持久版本与 streamRevision 分别过滤覆盖事件。连接内 id 递增，不提供 Last-Event-ID 持久重放；重连重新核对当前已发布正文及正式成果。终态订阅只发快照后关闭。默认 15 秒心跳，完整 UTF-8 帧上限 8 MiB、单连接积压上限 16 MiB；慢客户端超限断开后重新核对。断开不取消生成，EOF 也不是完成证据。预览仅来自允许展示的正文，不转发原始工具参数或推理。

### 正文生产器接入

可信执行器可使用 `ExecutionHooks.preview({sourceId, order, text})` 更新累计正文；应用立即发布首片，后续约 100 ms 合并。完整校验和业务保存成功后调用 `saved({sourceId, messageId})`，应用核对该 messageId 属于当前任务助手成果，再发布正式替换关联。无效来源调用 `discardPreview(sourceId, reason)`；停止信号到达后忽略迟到预览与丢弃，已提交成果仍可通知。sourceId 是内部来源身份，不是模型或 UI 自行提供的业务操作标识。

`openChatApi` 的可选 `run` 是可信依赖注入，用于受控检查与后续执行器接入；不能与 model／engine 同时指定，不新增客户端模拟接口。跨层检查入口为 `tests/streaming/execution.test.ts`，覆盖预览、断线、真实保存、停止等待收尾、失败及原成果复用。

外部任务默认总时限 180 秒，路由和追问各调用一次模型，单次默认 60 秒，均支持取消；真实模式使用配置的单次超时和上下文预算。学习循环继续沿用已有轮数和工具次数限制。独立调用使用保守字节估算，必需上下文超限时失败，不截断原问题或证据后假装完整回答。

## 验证

运行 `npm run chat:acceptance`：使用隔离 SQLite、真实本地 HTTP/SSE 和脚本模型，覆盖停止重试、评价/下一题复用及子进程崩溃恢复。`npm run chat:acceptance -- --real` 是显式真实模型冒烟，不进入 npm test；使用模拟资料，缺少配置的凭据时报未执行（退出码 2），不将脚本结果记作真实教学效果。

HarmonyOS API 20 模拟器已完成脚本模型与真实服务端的聊天、停止、重试和恢复联调；真实模型端到端教学质量、真机和来源外链成功打开仍待验收。`chat:acceptance -- --real` 的冒烟沿用手写模型链路；LangChain 真实链路使用 `langchain:compare -- --real`。

## LangChain 引擎切换（M3）

### 模型与执行器配置

[config/agent-model.json](../config/agent-model.json)配置模型名称、Chat Completions 服务地址、密钥环境变量名、上下文与输出预算及超时。API 密钥通过 `apiKeyEnv` 指定的进程环境变量提供，不写入 JSON；脚本不会自动加载 `.env`。切换兼容 Chat Completions、SSE 和 Tool Calling 的服务时调整配置；其他协议需要相应适配器。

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

学习路径见 [LangChain 跟读](learning/langchain-agent.md)，验证范围见 [验收记录](acceptance/langchain-agent-acceptance.md)。真实供应商调用与教学质量仍待验收。


## 上下文预算与内部诊断

`config/agent-model.json` 可选 `protocolTokens`，默认 1024；可用输入预算为 `contextTokens - maxOutputTokens - protocolTokens`，没有余额则启动失败。默认仍为 16384 / 4096 / 1024。路由、追问、manual 与 langchain 学习共用预算，按模型可见消息及工具定义计量，消息固定开销统一计算；UTF-8 字节加开销是保守估算，并非真实 token 数。

`chat:serve` 在 stderr 输出每次模型调用前的 `agent_context` JSON，包含 requestId、外部 taskId、可空 runtimeTaskId、stage、round、engine/model、裁剪前后估算及分项。`outcome=overflow` 且 `rejectionSource=local` 表示本地保护阻止调用；`built` 仅表示完成上下文构建，不代表模型或任务成功。分项 `componentsAreAdditive=false`，不可相加冒充总数。

程序调用 `openChatApi()` 时可注入 `diagnostic(record)` 和 `modelName`；不注入则不输出内部日志。同步或异步日志失败不会改变任务状态。诊断不包含消息/答案/证据原文，也不加入公开 SSE；UI 继续根据任务状态和 canRetry 操作。

上下文治理 M1–M3 已完成并通过离线检查：两种学习引擎共用场景事实投影和精简写回执，按版本/切块去重证据正文；评价保留完整原题和答案，追问在预算内选择完整证据。全部可选证据装不下时给出明确预算说明，最小必需输入超限则拒绝，不把资料不可用或预算不足伪装为无匹配。

manual 在请求序列化后、LangChain 在最终发送边界再次检查消息和工具定义。本地拒绝不发网络请求；只有供应商明确的窗口错误才分类为上下文超限，普通 HTTP 错误仍为模型错误。可用 usage 归一化为 input/output/total，缺失则记录 null；本地保守估算不冒充供应商真实 token。实施与离线证据见[上下文核实与方案](agent-context-review.md)，真实供应商效果仍待验收。
