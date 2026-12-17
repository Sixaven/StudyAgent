# StudyAgent 流式回复技术方案

2026-10-04。状态：F01–F14 已实施并验收，后端回归、UI 构建与测试、双引擎设备联调及真实模型冒烟均通过。本方案依据当前前后端源码制定；具体进度见 [跨层任务](../tasks/streaming.md)。

后端工程：`D:/VsCode/Project/StudyAgent`。UI 工程：`D:/Harmony/Project/StudyAgent`。

## 1. 目标与核心选择

在模型实际生成内容时，聊天页逐步展示讲解、题目、实践、总结、评价反馈和独立追问。完整内容经过现有校验并保存后，预览由正式消息替换；已保存内容仍可在失败、停止和重新进入后恢复。

本期选择以下实现方式：

- 沿用 Single Agent、`save_step`、`submit_evaluation` 和现有 HTTP 接受／独立 SSE 订阅链路。
- Agent 提取允许展示的正文字段，应用配套管理独立回复预览，UI 展示生成中的内容。
- SSE 每约 100 ms 合并发送一次累计预览全文；模型继续真实流式生成，客户端直接替换同一预览文本。
- 正式消息仍以完整校验与事务提交结果为依据。引用入口在正式保存后出现。
- 临时预览只保存在服务端和客户端内存；同一服务进程中的重连可以恢复当前预览。任务终止或服务重启后，只恢复正式消息。

累计全文预览比逐 token 追加多传一些文本，但可以简化缺口修复、重复事件及快照合并。本 Demo 内容长度有界，先选可读、可验证的方案；若后续出现传输瓶颈，再把事件改为带基线版本的文本增量。

澄清、无证据说明和默认时长说明等代码生成的短消息继续直接保存、整条显示。它们没有模型正文生成过程，不增加模拟打字效果。

## 2. 功能分工

业务层继续拥有长期学习事实与正式聊天消息。模型适配虽位于 infrastructure，仍由 Agent／后端实施会话负责；application/chat 和 HTTP/SSE 属于 Agent 面向 UI 的应用/API 配套，不另建第四个产品功能层。

| 功能点 | 主要负责功能层 | 配合层及交付 |
| --- | --- | --- |
| F01 模型原始片段归一化 | Agent 层，模型适配配套 | manual、LangChain 提供统一普通文本及工具参数片段 |
| F02 教学正文投影 | Agent 层 | 从允许的工具字段提取预览，不显示路由 JSON 和执行说明 |
| F03 独立追问流式输出 | Agent 层 | 仅追问阶段接通普通正文回调，保持检索及保存规则 |
| F04 来源身份及写入关联 | Agent 层 | 应用/API 配套把当前预览关联到确定的正式 messageId |
| F05 预览内存与版本 | Agent 层，应用/API 配套 | UI 层按相同规则归并版本和草稿顺序 |
| F06 SSE 事件及一致快照 | Agent 层，应用/API 配套 | UI 层同步事件定义、响应校验和订阅处理 |
| F07 正式内容校验与原子保存 | 业务层 | Agent 层复用现有写入入口，返回明确保存结果 |
| F08 客户端预览归并 | UI 层 | 应用/API 配套提供累计文本、版本及提交关联 |
| F09 流式气泡和 Markdown | UI 层 | 合并刷新、稳定气泡身份及阅读滚动 |
| F10 停止和失败收尾 | Agent 层，应用/API 配套；UI 层共同负责 | 后端确认事实，UI 保留正式内容并清理临时预览 |
| F11 断线与前后台恢复 | Agent 层，应用/API 配套；UI 层共同负责 | 同进程快照恢复预览，服务重启仅恢复正式消息 |
| F12 重试与幂等复用 | Agent 层，应用/API 配套 | 业务层核对不重复提交；UI 不复制用户消息或旧回复 |
| F13 协议及双引擎验收 | Agent 层，应用/API 配套 | 业务层配合提交故障检查 |
| F14 UI 与跨层联合验收 | UI 层主导，Agent 层配合 | 真实 SSE、SQLite、设备上的生成中展示及恢复 |



## 3. 实施前的基础

| 环节 | 当前事实 | 方案涉及文件 |
| --- | --- | --- |
| manual 模型 | 已请求流式；普通 content 调用 onDelta，工具 arguments 累积到结束才解析 | `src/infrastructure/models/chat-model.ts`、`chat-stream.ts` |
| LangChain 模型 | 已开启 streaming；单次模型流可取得 tool_call_chunks，学习引擎目前只使用文本 token 回调 | `src/infrastructure/models/langchain/model.ts`、`src/agent/engines/langchain/engine.ts` |
| 教学写入 | `save_step.content` 和 `submit_evaluation.feedback` 形成正式助手消息 | `src/agent/tools/learning-tools.ts`、`src/business/learning/services/chat/learning-message-service.ts` |
| 聊天执行 | hooks 仅有进展和已保存通知；普通 model_delta 不进入公开聊天事件 | `src/agent/chat/runner.ts`、`src/application/chat/services/execution.ts` |
| 公开快照 | DTO 固定 `previews=[]`、消息 `draftId=null` | `src/infrastructure/http/chat/dto.ts` |
| UI | 已有 RCP/SSE 解码；非空 previews 被拒绝，状态和列表仅展示正式消息 | UI 的 `chat/transport/ResponseValidation.ets`、`chat/state/ChatViewModel.ets`、`chat/components/MessageList.ets` |

预览采用 reply_preview 和 reply_discarded，见[聊天 API](chat.md)。

## 4. F01 模型片段归一化

负责功能层：Agent 层，模型适配配套。

保留现有第三参数 `onDelta(text)`，增加可选工具片段回调，避免迫使所有脚本模型同时改写签名：

```ts
interface ToolCallDelta {
  index: number;
  id?: string;
  nameDelta?: string;
  argumentsDelta?: string;
}

type Model = (
  context: ContextSnapshot,
  signal: AbortSignal,
  onDelta?: (text: string) => void,
  onToolCallDelta?: (fragment: ToolCallDelta) => void,
) => Promise<ModelAction>;
```

manual 在原有 `tool_calls` 累积处交付片段，同时保留最终 finish reason、完整 JSON 和调用身份检查。LangChain 单次 Model 在 `bound.stream()` 中读取 `AIMessageChunk.tool_call_chunks`；学习引擎继续使用现有 createAgent 执行流程，从 `handleLLMNewToken` 第六参数的 `fields.chunk.message.tool_call_chunks` 取得工具片段。

本地已安装的 LangChain 模型适配即使普通 token 为空，也会调用该回调并附带工具 chunk。不能在读取附带 chunk 前使用 `if (!token) return`，否则主要教学正文的 tool-only 响应会被遗漏。

LangChain 的 chunk 归一化集中在模型适配文件；Agent 公共事件与应用层只使用项目类型。需要在实施时针对已安装库的类型与真实回调验证 tool-only chunk，不仅测试带普通文本的响应。

普通文本与工具参数片段必须分开，避免同一片段从两个回调重复投影。每次模型调用都检查取消和截止时间；结束或取消后的迟到片段忽略。预览观察失败不触发额外模型调用，也不重复执行工具。

## 5. F02 教学正文投影

负责功能层：Agent 层。

增加共享、可单独检查的正文投影器，两种引擎共用以下展示白名单：

| 场景 | 展示来源 | 正式保存来源 |
| --- | --- | --- |
| 讲解、题目、实践、总结及显式反馈步骤 | `save_step` 根对象的 `content` 字符串 | appendStep 返回的步骤助手消息 |
| 答案评价反馈 | `submit_evaluation` 根对象的 `feedback` 字符串 | submitEvaluation 返回的评价助手消息 |
| 独立追问 | 追问调用的普通 content | appendAssistant 的保存结果 |

路由 JSON、其他工具参数、模型工具调用前导说明和 Runtime 最终执行说明不进入聊天预览。现有 model_delta 不直接作为 UI 正文。

工具参数正文使用小型增量 JSON tokenizer 提取，按工具 index 分开维护状态：

1. 先以当前模型调用内的 index 累积工具名与参数；确认该工具是当前动作允许的白名单工具后，才能输出预览。
2. 只提取根对象的目标字符串，正确识别键和值、对象/数组深度；字段顺序不固定，嵌套同名字段和字符串中的同名文本不匹配。
3. 跨片段处理引号、反斜杠、换行、`\uXXXX` 和 Unicode 代理对。未解码完整的转义或字符暂留缓存。
4. 支持同轮多个工具参数交错；拒绝把不同调用拼成一条回复。
5. 投影发现重复目标字段、类型变化、工具身份变化、解析异常或超出预览上限时，丢弃该预览，继续原有完整响应校验路径。
6. 完整 ModelAction 返回后，核对预览来源和完整字段值；不一致时丢弃预览，正式消息展示保存后的完整结果。

投影器负责展示数据提取，不补全残缺 JSON，不提前调用业务写入，也不替代工具 schema 和引用校验。正文字符串已经闭合仍不代表整个调用合法或保存成功。

## 6. F03 独立追问流式输出

负责功能层：Agent 层。

为 `callChatModel` 增加可选正文观察回调。路由阶段不传该回调；follow_up 阶段在选定完整 Evidence 后传入，逐步更新该追问的预览。

模型完整结束、回复类型和正文合法后，仍通过 saveReply 保存全文与选定引用。预览期间只显示“生成中”，来源入口在正式消息提交后出现。追问保持只读学习行为，不提交原题答案、不产生新的教学步骤。

## 7. F04 来源身份和正式消息关联

负责功能层：Agent 层；应用/API 配套负责对外关联。

内部来源身份使用 `externalTaskId + runtimeTaskId/独立调用标识 + round + toolIndex + field`。首批片段可能没有完整 callId，因此先按轮次和 index 分流；完整响应后再与最终 callId 核对。

应用为每个来源分配独立、不透明的 draftId，排序由模型轮次与调用 index 确定。普通追问使用独立来源。一条任务可以同时有讲解和题目等多个预览，不能用 taskId 充当唯一气泡标识。

工具执行上下文增加可信 callId 和 round。学习工具在实际保存前，通过内部可选观察入口明确登记“本次调用来源 → 现有业务 operationId → 预计保存的内容类型”；该登记覆盖 memo 命中和已评价复用分支。数据由代码传递，不加入模型工具参数。

现有 memo 只缓存 ToolResult，`save_step` 的 operationId 在实际执行闭包中按 nextSequence 计算。实施时让 memo 条目同时保存首次执行的 operationId、stepId 和成果类型；复用分支报告这些原始关联，不再按已经变化的 nextSequence 推算。正式 messageId 由聊天适配器通过确定的步骤／评价关联核对。已评价分支以原 submission.stepId 和 evaluation link 找回反馈消息，同样报告复用结果并清理当前预览。

聊天写适配器使用业务写入返回的 step、messages 及关联类型，确认哪一条是当前正文对应的正式助手消息。评价操作可能返回原题、用户答案和反馈，只把反馈关联到评价预览。禁止按相同正文、最近一条消息或本任务所有成果推断对应关系。

本期在 `message_saved` 的事件 payload 增加可空 `committedDraftId`，表示“本次要替换的预览”。业务消息的 origin 不因此重写，既有消息 DTO 的 draftId 本期继续按原行为保留 null；客户端不把它当作本次替换依据。

这样可沿用现有业务写入指纹：不把随机预览身份加入持久业务输入，不引入重复请求因 draftId 变化而冲突的问题。若以后要持久记录首次生成来源，再由业务层单独设计其幂等语义。

工具失败、未被执行、memo 命中或已保存成果复用也必须收束对应预览。新写入有明确 messageId 时提交关联；复用旧成果时丢弃当前重复预览并按现有成果关联展示旧消息。重试不修改旧消息 origin，不重新生成已保存评价。

## 8. F05 预览缓存和版本

负责功能层：Agent 层，应用/API 配套。

增加任务内存预览容器 ReplyStreams。它只保存当前活跃执行的展示状态，不进入 SQLite 任务记录，不维护另一份学习事实库。

```ts
interface ReplyPreview {
  draftId: string;
  order: number;
  text: string;
  revision: number;
}

// TaskSnapshot 在现有字段基础上新增：
interface StreamSnapshot {
  streamRevision: number;
  previews: ReplyPreview[];
}
```

| 版本或标识 | 管理范围 | 规则 |
| --- | --- | --- |
| task.revision | 持久任务状态、成果集合和重试资格 | 保持现有语义；不随 token 更新 |
| streamRevision | 同一任务的已发布预览状态 | 内存计数器；发布更新、移除、正式替换时递增 |
| preview.revision | 某一预览最后修改的版本 | 取该次修改的 streamRevision，不再增加独立计数器 |
| order | 同任务的预览展示顺序 | 创建后固定，不同活跃来源不重复，按轮次与工具 index 排序 |
| SSE id | 当前连接内帧顺序 | 保持现有去重和缺口检测，不用于持久回放 |

容器区分待合并的文本和已发布状态。快照只读取已发布状态，避免同一个 streamRevision 对应不同文本。首次可展示正文立即发布，后续约 100 ms 合并一次；保存、丢弃和终止时立即收束并取消待发定时器。

建议初始上限：单预览 128 KiB UTF-8 文本、任务全部预览与待发布文本合计 512 KiB，单个工具参数投影缓存 128 KiB；均作为内部可配置默认值。业务既有 12000 字符校验仍按现有语义执行。超过预览限制时结束该预览，完整消息继续走原有校验与保存，不截断正式内容。

容器不依赖是否有 SSE 订阅者，允许生成先于订阅建立。终态后释放正文、解析器和定时器；再次查询终态始终返回 previews=[]，streamRevision 可返回 0。新进程不恢复旧内存计数器，客户端依据持久终态清理旧预览。

## 9. F06 公共协议和一致快照

负责功能层：Agent 层，应用/API 配套；UI 层共同对接。

普通 HTTP 路径和发送请求体不变。现有 TaskSnapshot 增加 streamRevision，启用 previews；所有返回任务快照的读取、接受、停止和重试接口使用相同投影。

新增事件采用累计全文，公共信封继续包含 chatId、taskId、requestId：

| 事件 | payload | 处理语义 |
| --- | --- | --- |
| task_snapshot | `{ task }` | 任务快照包含 streamRevision 和当前全部已发布预览 |
| reply_preview | `{ taskRevision, streamRevision, preview }` | 新建或整体更新同一个 draftId；preview.revision 等于本事件 streamRevision |
| reply_discarded | `{ taskRevision, streamRevision, draftId, reason }` | 清除确定不会成为当前正式回复的预览 |
| message_saved | `{ message, taskRevision, streamRevision, committedDraftId }` | 合并正式消息，清除匹配的预览；committedDraftId 可为 null |
| task_progress | `{ phase }` | 沿用 processing/searching/saving |
| task_finished | `{ task }` | 最终快照包含全部保存成果，previews=[] |

reply_discarded.reason 使用有限枚举：invalid_generation、tool_rejected、superseded、preview_unavailable。终态通过 task_finished 清理全部预览，无需逐条补发 discarded。非法事件字段按协议错误处理，未知扩展事件保持现有忽略规则。

示例：

```json
{
  "chatId": "chat-1",
  "taskId": "task-1",
  "requestId": "request-1",
  "taskRevision": 1,
  "streamRevision": 3,
  "preview": {
    "draftId": "draft-1",
    "order": 1,
    "text": "Agent Runtime 负责驱动模型与工具之间的执行循环。",
    "revision": 3
  }
}
```

服务端先注册并缓冲事件，再在不跨 await 的观察点读取持久任务、正式成果和内存已发布预览，发送 task_snapshot 后释放缓冲。预览事件按 streamRevision 过滤已被快照覆盖的更新；保存事件仍按持久 taskRevision 及消息身份处理。

正式提交后同步移除匹配预览、递增内存版本并发布 message_saved，使快照不会同时表示“预览仍在生成”和“同一回复已提交”。应用发布失败不回滚已完成事务；收尾查询从真实成果补齐正式消息并清理遗留预览。

重连重新取得快照，累计正文无需补齐旧连接每个 token。保留现有 15 秒心跳和慢连接断开策略；现有 256 KiB 单连接发送缓冲不足以容纳本方案的最大预览快照，必须同步调整。

首版建议完整 SSE 帧上限为 8 MiB UTF-8 字节，单连接待发送缓冲上限为 16 MiB，UI 解码器单帧上限同步为 8 MiB。服务端按完整序列化帧计量，包含信封、正式成果、预览、JSON 转义和 SSE 分隔符；客户端按接收的 UTF-8 字节计量，替换当前仅按字符串 length 计量的 1 Mi 上限。HTTP 快照仍受现有 8 MiB 响应上限约束。正文缓存上限与网络帧上限分别管理，不能直接用未转义正文大小推断帧大小。

实施阶段必须构造当前合法内容长度、运行工具次数和引用上限下的最大快照，证明它能在空发送缓冲中完整发出并被 UI 解码；这是上述默认预算的验收条件。若最大合法快照超限，先同步修订服务端、HTTP 与 UI 的预算，再交付，不以截断正式成果或持续重连解决。慢客户端的积压超限仍可断开，客户端随后通过完整快照恢复。SSE EOF 仍不等于任务成功，释放订阅也不停止任务。

本方案作为 v0.4 扩展实施。新 UI 对旧服务缺失 streamRevision 的空预览快照按 0 兼容，缺失 committedDraftId 按 null 处理；旧 UI 会拒绝新增非空预览，因此启用功能时需同步升级前后端。

## 10. F07 正式内容校验和原子保存

负责功能层：业务层；Agent 层负责提交合法完整输入。

完整响应继续经过模型协议、工具 schema、可用证据、会话状态和业务幂等校验。步骤／评价与正式消息、引用关系沿用当前原子保存入口；生成中的预览不会推进题目、掌握度或复习状态。

预计复用以下能力，不要求新增业务表或修改学习结算规则：

- appendAssistant 返回完整正式消息。
- appendStep 返回对应步骤和关联消息。
- submitEvaluation 返回原题、答案与反馈的保存结果。
- 已有成果查询和 ArtifactLink 为重复提交、重试及收尾核对提供依据。

业务层需核对预览产生后写入失败会整体回滚、已提交消息不因观察通知失败消失，以及重复操作返回原结果。若现有返回值不足以明确反馈消息身份，才扩展业务返回契约；不得让 UI 推断关系。

## 11. F08 客户端预览归并

负责功能层：UI 层；应用/API 配套提供版本与提交关系。

在 ChatState 增加独立 replyPreviews，用户输入仍使用现有 draft。正式 messages 继续按 messageId 去重、sequence 排序；预览按 taskId/draftId 管理、order 排序，不插入正式消息集合。

ChatViewModel 分别处理正式消息、持久任务状态和预览，避免当前 applyTask 在相同 task.revision 时早退而丢掉新预览：

1. 正式消息始终独立幂等合并；旧快照、重复保存事件也不能导致消息丢失。
2. 持久任务状态按 task.revision 更新，忽略状态回退。不同 taskId 的版本不比较。
3. 活跃任务预览快照仅在身份一致、持久版本不低于已观察版本且 streamRevision 不低于当前预览版本时整体替换；旧 HTTP 响应不能清除新 SSE 预览。
4. reply_preview 按 streamRevision 去重后整体替换文本，不执行字符串追加。reply_discarded 移除预览并记录本任务内已结束的 draftId。
5. message_saved 无论是否认识 committedDraftId，都先合并正式消息；再清匹配预览并标记该 draft 已结束，防止迟到事件恢复旧气泡。
6. 有效终态快照先合并 savedMessages，再清该任务所有预览；终态优先于内存版本，即使服务重启后 streamRevision 归零也必须清理。

订阅代次继续隔离旧连接回调。同一新订阅的初始快照可修复遗漏事件，不能因持久 task.revision 未变化而忽略。新任务接受后丢弃旧任务的展示缓存；旧正式消息保留。

## 12. F09 流式气泡和 Markdown

负责功能层：UI 层。

预览使用稳定 draftId 作为组件 key，显示轻量“生成中”状态；正式保存后移除预览并显示真实 messageId 的消息，避免双气泡或把未保存内容当作已完成。

复用 MarkdownContent 和 CodeBlock，预览更新约每 100 ms 归并一次；新预览、保存替换、丢弃和终态立即刷新。预览期的代码展开等展示状态按 draftId 保存，正式替换时按 committedDraftId 转移到 messageId。正式正文、引用和格式以保存结果为准。

验证未闭合代码围栏、强调和链接等半成品 Markdown 的可读降级，避免每个 token 全量重建所有消息。预览期不展示推断出的引用关系。

用户原本跟随底部时，当前预览增长后继续跟随；用户上滑阅读时保持位置。正式替换、历史分页和键盘缩放也保持原有阅读规则。

## 13. F10 至 F12 停止失败与恢复

负责功能层：Agent 层，应用/API 配套；UI 层共同负责。业务层继续提供持久事实和幂等保护。

| 场景 | 后端职责 | UI 职责 |
| --- | --- | --- |
| 点击停止 | 沿用 stop 请求和 stopping；取消生成、停止预览更新，等待执行及业务收尾 | 保留当前预览但冻结；等待真实终态，不提前允许发送 |
| 正常完成 | 核对正式成果、清空预览、释放执行槽位后发终态 | 合并 savedMessages、清预览、恢复发送 |
| 停止或失败 | 保留已保存成果，清理未提交预览，按原规则给 canRetry | 清除未保存预览，保留正式回复与错误／停止提示 |
| SSE 断线 | 不取消任务，继续维护内存已发布预览 | 冻结已有预览并进入 checking；发送限制不解除 |
| 重连同一服务进程 | 返回持久成果及当前预览快照 | 用较新快照替换基线，不拼接旧连接剩余字符 |
| 应用退后台再回来 | 任务继续；新观察返回最新状态 | 沿用释放订阅／恢复核对流程，丢弃后台迟到回调 |
| 服务进程重启 | 沿用遗留任务核对，failed/server_restarted；预览缓存为空 | 合并正式消息并清旧预览，由用户决定后续操作 |
| 网络重发 | 仍按原 requestId 和原体查询／重发，不重跑已接受操作 | 复用原请求，不创建重复用户气泡 |
| 业务失败重试 | 新 taskId 使用新预览来源，复用原用户消息和已保存评价 | 清旧预览，按新任务观察；资格只取 canRetry |
| 工具被拒绝后模型纠正 | 丢弃失败调用预览，下一调用分配新的 draftId | 移除被拒绝草稿，显示后续有效预览 |

本期默认清除终态未保存预览，不将其写入聊天历史。这样终态显示、应用重开和服务重启保持同一事实依据。若以后要保留停止残稿，应另列为明确的本地临时内容能力。

## 14. 代码修改范围

下表是方案级修改边界，正式实施时依职责细化任务文件清单。新增模块名称为建议，实施会话可在相同边界内调整并同步本文。

| 负责功能层 | 已有文件或目录 | 预期改动 |
| --- | --- | --- |
| Agent 层，模型适配 | 后端 `src/agent/contracts.ts`、`src/infrastructure/models/chat-model.ts`、`chat-stream.ts`、`langchain/model.ts` | 原始工具片段契约和两适配器回调 |
| Agent 层，执行器 | 后端 `src/agent/runtime/runtime.ts`、`src/agent/engines/langchain/engine.ts`、`middleware.ts` | 统一来源身份、片段及调用结果观测 |
| Agent 层，正文投影 | 建议新增后端 `src/agent/streaming/contracts.ts`、`tool-text-reader.ts`、`reply-projector.ts` | 共享的增量字段读取、完整核对与生命周期 |
| Agent 层，聊天编排 | 后端 `src/agent/chat/runner.ts`、`routing/router.ts`、`tools.ts`、`src/agent/tools/tools.ts`、`learning-tools.ts`、`src/agent/learning/learning-task.ts` | 追问回调、可信工具上下文、业务操作与来源的显式登记 |
| Agent 层，应用/API 配套 | 建议新增后端 `src/application/chat/streaming/contracts.ts`、`reply-streams.ts`；修改 `ports.ts`、`services/execution.ts`、`queries.ts` | 内存预览、版本、正式替换和快照一致性 |
| Agent 层，HTTP 与组装 | 后端 `src/infrastructure/http/chat/events.ts`、`dto.ts`、`src/bootstrap/chat/api.ts` | 新事件、快照投影、订阅版本过滤和统一缓存注入 |
| 业务层 | 后端 `src/business/learning/services/chat/` 及公开契约 | 先核对；仅在明确保存结果身份不足时扩展返回值 |
| UI 层，协议与状态 | UI `chat/contracts/ChatTask.ets`、`chat/streaming/ChatEvents.ets`、`TaskSubscription.ets`、`SseDecoder.ets`、`chat/transport/ResponseValidation.ets`、`chat/state/ChatState.ets`、`ChatViewModel.ets` | 事件校验、帧大小预算、独立预览、版本归并与恢复 |
| UI 层，展示 | UI `chat/components/MessageList.ets`、`MessageItem.ets`、`chat/content/MarkdownContent.ets` | 临时气泡、保存替换、刷新和滚动 |
| UI 层，模拟服务 | UI `chat/demo/FakeChatService.ets`、`FakeReplies.ets` | 多条预览、提交、丢弃、断线和终态场景 |

UI 的上述相对路径均以 `entry/src/main/ets/` 开始。业务输入 schema 不新增模型可填写的 draftId；预览数据不进入学习上下文或业务事实库。

## 15. F13 至 F14 验收要求

### F13 后端与双引擎

负责功能层：Agent 层，应用/API 配套；业务层配合提交检查。

- 字段顺序变化、转义、中文／emoji 任意切分、多工具参数交错，能投影正确正文。
- 路由、检索参数和工具前导说明不会成为用户预览。
- manual 和 LangChain 的 tool-only 响应都有正文预览；真实供应商回调另作明确冒烟记录。
- 用受控慢模型证明：第一条预览在模型完整返回与正式保存之前到达，不以完整回复之后的模拟打字代替验收。
- 讲解与题目各有独立预览；评价只关联反馈，原题和用户答案不被替换。
- 预览后引用拒绝、模型截断、工具未执行、写入失败和取消均无半条正式消息；已提交成果保持可读。
- memo 命中、已评价分支、同操作重放和跨任务重试不重复写入、不遗留预览、不改写旧 origin。
- 晚订阅、快照捕获、慢连接、保存事件遗漏和终态重连都能核对正确成果；无订阅者时任务仍正常执行。
- 最大合法快照按完整序列化帧计量，服务端发送与 UI 解码都通过；大量转义字符、多条预览和正式成果同时存在时不会形成重连循环。
- token 更新不增加 SQLite task.revision，终态后无迟到预览或未释放定时器。

建议新增后端 `tests/agent/streaming/` 的投影与引擎检查，扩展 `tests/integration/chat-api/events.test.ts` 和 `lifecycle.test.ts`；同步 npm test 的文件匹配，避免新增测试未执行。

### F14 UI 与联合链路

负责功能层：UI 层主导，Agent 层配合。

- 新预览、同稿更新、重复事件、较旧 HTTP 快照、相同持久版本的新预览以及较旧订阅回调都按规则归并。
- 未见过 committedDraftId 也能显示正式消息；漏掉 message_saved 后终态快照可以修复。
- 一次任务多条回复、失败调用纠正、评价后失败、停止竞争、应用重开及服务重启无重复／残留气泡。
- 代码块、未闭合 Markdown、长文本、键盘与历史滚动在 API 20 设备／模拟器可读；用户阅读旧内容时不被拉回底部。
- 使用真实 HTTP/SSE 与 SQLite、受控慢脚本模型完成设备闭环；再分别为两种引擎记录真实模型流式冒烟，不把脚本正文当作真实模型质量验收。

建议新增 UI 的 PreviewFlow、PreviewRecovery 检查，扩展协议解析、FakeChatService 和现有设备 ChatFlow，注册到已有 Hypium 入口。纯展示检查不写与实现逐行对应的测试。



## 完整内容的保存入口

流式生成的内容完整结束并通过上层协议、工具参数校验后，使用现有业务入口保存。业务继续校验学习状态、评价结构、引用及操作冲突。生成中的正文片段不是业务输入，也不能推进题目、掌握度或复习状态。

通过 `openBusinessSystem().learning` 获取 `chat` 和 `chatLearning`。正式回复按保存结果和业务关系确定，所有读取都限定在可信的 userId/chatId 范围内：

| 写入入口 | 正式消息定位方式 |
| --- | --- |
| `chat.appendAssistant` | 返回的 ChatMessage.id 就是正式回复身份；恢复时使用 resourceId=chatId、action=append_assistant、原 operationId 查询操作成果 |
| `chatLearning.appendStep` | 按 resourceId=sessionId、action=append_step、原 operationId 查询成果，再匹配 sessionId、返回的 step.id 与 link.kind=step |
| `chatLearning.submitEvaluation` | 按 resourceId=原 stepId、action=submit_answer、原 operationId 查询成果，再匹配 sessionId、原 stepId 与 link.kind=evaluation |

上述查询 key 的 kind 均为 operation。学习写入返回的 messages 是成果集合，评价时可能同时包含原题、用户答案和反馈，不能按相同正文、数组位置、assistant 角色或最新消息选择正式反馈。反馈正文以已保存的 evaluation.feedback 为准，不采用重放时另一次生成的文字。

`submitEvaluation` 从已保存用户消息读取原文，不再接收另一份 answer。评价正文直接投影为正式消息，不新增相同 feedback 步骤。对已完成题目，使用新的业务 operationId 提交相同原始答案时返回原评价，不覆盖原评价；复用原 operationId 却改变评价仍冲突。不同答案精确冲突，已保存的新用户输入仍保留。

## 按业务关系读取正式反馈

以下片段假定评价已保存，`learning` 来自统一业务入口；scope、sessionId、stepId 和 evaluationOperationId 均由可信调用方保留。evaluationOperationId 是保存评价时使用的原始业务标识，不能换成新的模型 callId。

```ts
const evaluationArtifacts = learning.chat.getArtifacts({
  ...scope,
  key: {
    kind: 'operation',
    resourceId: stepId,
    action: 'submit_answer',
    operationId: evaluationOperationId,
  },
});
const feedbackLinks = evaluationArtifacts.links.filter(
  (link) =>
    link.sessionId === sessionId &&
    link.stepId === stepId &&
    link.kind === 'evaluation',
);
const feedbackLink = feedbackLinks[0];

if (feedbackLinks.length !== 1 || !feedbackLink) {
  throw new Error('Expected one saved evaluation message');
}

const feedbackMessage = evaluationArtifacts.messages.find(
  (message) => message.id === feedbackLink.messageId,
);

if (!feedbackMessage) {
  throw new Error('Saved evaluation message is unavailable');
}
```

这套定位方式也用于操作重放后的成果读取，读取本身不提交评价或新建消息。关系必须存在且指向此次明确业务目标；关系缺失时报告核对失败，不能猜测另一条消息替代。业务 id 映射为 HTTP DTO 的 messageId，以及与临时预览的替换关联，由适配层负责。

## 事务与外部观察边界

独立助手消息的正文、引用、上下文和成果关系共同提交；学习步骤或评价与正式消息、关联、操作记录及状态推进共同提交。任一事务内写入失败均回滚本次变化，此前接受的用户消息和此前已提交成果仍保留。

业务调用同步成功返回后才进行外部观察或通知。通知抛错不撤销已完成提交，调用方可按原操作查询成果并恢复显示。

本期流式预览不把临时 draftId 加入持久业务输入或操作指纹，预览内容也不写入业务库。现有可选 draftId 的原有语义保持有效；同一消息操作作用域和标识下改变 draftId 会触发指纹冲突，因此不能用每次生成的新预览身份重放业务写入。
