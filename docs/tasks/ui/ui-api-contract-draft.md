# UI 与 Agent 层通信契约 v0.4：回复预览扩展

2026-10-04：新增累计全文预览、独立 streamRevision 和 committedDraftId。当前字段及事件见第 2、4 节；[跨层任务](../streaming/streaming-cross-layer-tasks.md) 由本会话统一实施两端。原 v0.3 首版范围和阶段确认保留为历史，预览的完整行为以 [流式方案](../streaming/streaming-response-design.md) 为准。正文生产器 F01–F03 已接入；2026-10-05 双引擎设备联调及真实模型流式冒烟通过，结果见流式联合验收记录。

2026-09-06。交付更新：M5–M7 的 v0.3 服务端全部端点已实现，真实本地 HTTP/SSE、SQLite 与子进程故障恢复已有自动化验收；真实模型及 HarmonyOS 设备联调未执行。见 [M7 验收](../../acceptance/chat-api-acceptance.md) 和 [启动说明](../../chat-api-usage.md)。下文原代码核对表保留为设计背景，不再代表实现进度。

Agent 侧评审见 [UI/API 草案 v0.2：Agent 层评审](./ui-api-contract-agent-review.md)。该文件保留原评审意见；后续明确确认的约定以本文第 6 节为准，其余候选或建议仍按标注处理，不将协议确认视为实现完成。

v0.3 范围确认：用户已同意首版显示处理提示、每条内容保存后完整展示，并提供消息级来源入口。逐字生成与行内引用延后，不属于首版验收；原任务成果关联、重试资格及版本、输入与澄清、历史消息字段已由 Agent 层确认，详见第 6 节。

依据：[设计文档](https://vcn3s0sgzcjc.feishu.cn/docx/Aay7dXfS8o6P8Cx1GTPca16nnEh) revision 217 的 7.1.1、7.2 和 7.3，以及 [Agent 实现约定](../agent/agent-layer-decisions.md)。本文提出客户端需要的接口行为，不代表现有 Agent 函数已经支持这些 HTTP 接口。UI 只与 Agent 层确认契约；Agent 层协调服务端适配和业务依赖。发现现有业务能力无法满足的地方必须明确提出，不隐含到 UI Task 中。

## 0. 代码核对结论与阻塞依赖

| 能力 | 当前代码事实 | 对草案的影响 |
|---|---|---|
| 学习动作入口 | [learning-task.ts](../../../src/agent/learning/learning-task.ts) 已实现 start / continue / submit_answer / resume / interrupt；start 接收 topic、availableMinutes、goal | 复用该入口；原始聊天 text 到明确动作、追问和切换主题仍需 Agent 衔接，UI 不推断 |
| 恢复、中断和重复答案 | 同文件已实现 resume 返回 display；interrupt 取消后等待执行退出再更新会话；相同答案返回 display，不同答案 conflict | 不重做这些规则；API 补外部任务状态及结果映射 |
| 步骤与评价保存 | [learning-tools.ts](../../../src/agent/tools/learning-tools.ts) 已实现保存步骤、评价、引用选择、写后刷新和完成条件 | 复用现有写能力；不能把工具返回或模型最终文本自动当作已保存聊天消息 |
| 持久学习事实 | [模型](../../../src/business/learning/domain/models.ts)、[StepService](../../../src/business/learning/services/session/step-service.ts) 和 [SQLite 迁移](../../../src/infrastructure/sqlite/schema/001-learning.ts) 保存步骤正文、Evidence，以及答案和评价 | 尚无独立 ChatMessage、跨主题聊天顺序或先保存用户消息的能力；见阻塞项 B1 |
| 历史读取 | [ContextService](../../../src/business/learning/services/context-service.ts) 有 getSteps / getReferences；getSession 只含当前步骤及基础状态；[AgentBusinessPort](../../../src/agent/learning/business-port.ts) 只暴露 getSession / getSubmission / getHistory | 当前 snapshot 不是完整聊天历史；Agent 应提供面向 UI 的读取结果，客户端不直接访问业务接口 |
| 事件 | [contracts.ts](../../../src/agent/contracts.ts) 和 [runtime.ts](../../../src/agent/runtime/runtime.ts) 已有 model_delta、step_saved、tool_started/finished、task_finished 等 | 可复用运行观测；还没有 messageId、draftId、聊天保存事件和公开任务快照 |
| 幂等和恢复边界 | 业务 learning_operations 保存业务操作指纹与结果；Runner 的 running/starting 和工具 memo 是内存状态 | 不能等同于 HTTP requestId 去重、可查询任务或服务端重启恢复；这些由 Agent 侧安排服务端配套 |
| 集成进度 | [M3 验收记录](../../acceptance/agent-milestone-3-acceptance.md) 标明离线检查已完成、M4 未实施；[当前演示](../../../scripts/demo/agent/learning-demo.ts) 的 --real 仍使用 createLearningFake | 已有真实模型适配器和学习编排，但不能声称持久业务集成已验收 |

**B1：最新业务设计与当前实现存在差距，影响正式聊天契约落地。** 7.1.1 要求聊天消息独立保存、消息关联步骤、用户消息先于评价落库；当前 LearningStep 直接拥有 content/references，AnswerSubmission 同时要求 answer 和 evaluation，LearningStore 及迁移中没有聊天消息读写。这不是 UI 能补齐的问题，也不能靠 API 在步骤写入后再写一份聊天记录来满足同事务要求。

请 Agent 层明确是否安排业务配套实现及迁移，或提出显式缩减的阶段性交付。业务层扩展仍归原学习状态服务，不能由 Agent 另建一套长期学习事实。若暂不补齐，只能做基于已保存步骤/评价的有限展示，不能承诺本草案的完整聊天恢复、无会话消息持久化和接受即保存。此问题已向用户指出，需 Agent 层反馈，不再要求 UI 单独找业务层确认。

本次只读检查了源码、测试用例和验收记录，未重新运行测试、真实模型或持久化集成，也未修改现有实现。上述引用是当前能力的证据，不把旧验收结果称为本次执行结果。

## 1. 范围和职责

V1 为单用户、一个持续聊天窗口。客户端提交原始文字，显示正式消息和请求状态；不上传自行判断的 action、topicId、sessionId、stepId、评价或掌握度。

首版交付范围（用户已确认）：

- 生成期间展示简短处理提示；每条正式消息保存后整条显示，无需等整个任务结束。例如讲解已保存即可显示，随后仍可继续处理题目。
- 消息提供来源入口，点击查看该消息关联的资料；不要求关键结论旁的行内标记。
- HTTP/SSE 仍保留，用于接收进展、消息保存和任务终态；不接收或展示模型正文增量。
- 停止后保留已保存消息及任务状态提示；首版没有生成残稿需要保留。用户自己编辑的输入草稿不受影响。
- 逐字生成、临时回复替换和行内引用属于后续阶段，不作为首版必做 Task 或验收条件。完整消息持久化、停止确认、重试和恢复仍属于首版目标。

- Agent 侧负责提供聊天入口，理解自然语言，区分开始、继续、回答、追问、切换主题或需要澄清，并绑定可信业务作用域。现有 LearningAction 尚无自由聊天入口；此项为待补齐行为，不把自然语言路由放进 HTTP 控制器或 UI。
- 业务层负责消息与引用持久化、消息和学习步骤关联，以及原有学习状态规则。7.1.1 已明确这些职责；普通交流允许没有学习会话，追问不自动提交待答题。
- API 侧负责 HTTP/SSE、请求去重、客户端任务查询与停止入口，将 Agent 结果和业务事实映射为下面的 DTO。Runtime 继续输出传输无关事件。
- 客户端不接触模型密钥。userId 由服务端的单用户配置确定；本文不新增账户体系。

同一聊天同时最多接受一个生成任务。客户端不排队；服务端也校验，避免应用重开或多个连接导致并发。此限制比现有 Agent 的单会话互斥更外层，不改变业务事务。

## 2. 标识与数据模型

以下是 JSON 传输字段，不要求 ArkTS 与 Node 共享源码类型。时间均为 UTC ISO 8601 字符串，客户端按设备时区显示。ID 为不透明字符串；sequence、revision 为安全整数。

| 字段 | 生成方 | 语义 |
|---|---|---|
| chatId | 服务端 | 持续聊天标识；不同于按主题划分的学习会话 |
| requestId | 客户端 UUID | 一次发送、重试或停止操作；网络重发保持 ID 和请求体完全相同 |
| messageId | 服务端 | 正式消息标识；用户消息和 Agent 消息均使用 |
| taskId | 服务端 | 接受时创建的外部任务标识，覆盖准备、Runtime 执行、保存核对和停止收尾；不直接等同于 Runtime taskId |
| draftId | 服务端 | 某次任务内的一条临时回复；提交后通过该 ID 替换为正式消息 |
| sequence | 服务端 | 单聊天内正式消息的递增顺序，允许不连续，不由时间排序 |
| revision | 服务端 | 单个任务快照的递增版本；不可与业务 stateVersion 混用 |

当前 Runner 在完成动作准备后才创建 Runtime taskId；display、needs_clarification 等结果可能完全没有 Runtime 任务。因此外部 taskId 独立生成，服务端内部关联可空 runtimeTaskId，UI 不依赖它。requestId 可沿用到可信学习动作；如果一次外部操作需要多个内部动作，Agent 必须稳定派生操作标识并保留对应输入，不能用新的模型 callId 代替幂等身份。

### 正式消息 ChatMessage

```ts
interface ChatMessage {
  messageId: string;
  chatId: string;
  sequence: number;
  role: 'user' | 'assistant';
  format: 'plain' | 'markdown';
  content: string;
  createdAt: string;
  requestId: string | null;
  taskId: string | null;
  origin: 'interactive' | 'legacy' | 'local';
  draftId: string | null;
  citations: Citation[];
}

interface Citation {
  citationId: string;
  label: string;
  title: string;
  originalUrl: string;
  sourceType: 'official_release' | 'official_documentation' | 'official_blog' | 'paper_abstract';
  publishedAt: string | null;
  text: string;
  documentVersionId: string;
  chunkId: string;
  location: {
    sectionPath: string[];
    start: number;
    end: number;
    anchor?: string;
  };
}
```

Citation 直接沿用现有 Evidence 字段，仅增加消息内 citationId 和 label，避免重复命名和把结构化定位压成字符串。location.start/end 是规范化原文的 Unicode 码点范围 [start, end)，不是回复中的字符位置。缺失日期显示“日期未知”，不使用采集日期冒充发布日期。

首版从 citations 渲染消息级来源入口，外部原文仅允许 http/https。缺失引用关系时不自行补造来源。正式消息的引用使用保存时的版本快照。正文中的 `[1](citation:c1)` 行内协议仅为后续候选，本版不要求输出或实现。

现有代码只保存步骤级 references 和正文，未建立结论片段到 citationId 的关系。Agent 侧需确认如何输出可验证标记；在该能力补齐前，可按后端 references 显示消息级来源入口，但不得由 UI 猜测哪个引用支持哪句结论。

正式消息不因某次生成失败而撤销。用户消息的 requestId 指向初次发送；重试不复制或改写该消息。重试生成的新 Agent 消息关联本次重试 requestId。V1 不提供消息编辑和删除。

### 任务快照 TaskSnapshot

```ts
interface TaskSnapshot {
  chatId: string;
  taskId: string;
  requestId: string;
  userMessageId: string;
  revision: number;
  streamRevision: number;
  status: 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled';
  outcome: 'reply' | 'display' | 'needs_clarification' | 'no_evidence' | null;
  runtimeReason: string | null;
  reason: string | null;
  error: { code: string; message: string } | null;
  savedMessages: ChatMessage[];
  previews: { draftId: string; order: number; text: string; revision: number }[];
  canRetry: boolean;
}
```

savedMessages 包括本任务已确认的用户消息及已保存回复；重试任务仍引用原用户消息。v0.4 启用活跃任务的 previews，按 order 展示；streamRevision 是内存已发布状态的版本，不写入任务持久 revision。preview.revision 是它最后修改时的 streamRevision。ChatMessage.draftId 继续固定 null，当前预览替换由保存事件的 committedDraftId 表达。终态 previews=[]，streamRevision 可归零；同进程重连恢复当前已发布预览，服务重启只恢复正式消息。

completed 表示本次交互满足服务端交付条件，所有作为正式回复交付的内容已经保存；不等于 LearningSession 已完成。澄清问题和无证据说明可以是已保存的正常回复，通过 outcome 区分。failed / cancelled 也可能含已保存的部分成果。

runtimeReason 保留现有 TerminationReason 枚举值；无 Runtime 执行时为 null。reason 描述外部任务结束原因，可包含消息保存失败或 server_restarted。两者分开，避免 Runtime completed 但消息保存失败时误报成功。

| 当前 LearningResult / Runtime 结果 | 对外处理要求 |
|---|---|
| display | 不强制创建模型任务；返回已保存内容，完成外部操作，outcome=display；现有提示文案若作为正式消息展示，仍须先保存 |
| needs_clarification | 当前只是返回 message，没有持久消息；补齐保存后可 completed / needs_clarification |
| completed | 表示既有教学交付检查通过，不保证 TaskResult.text 已保存；需核对正式消息后才对外 completed |
| no_evidence | 当前可在没有任何已保存步骤时返回 text；说明保存后可 completed / no_evidence，保存失败则 failed |
| cancelled | 等待 Runner 退出及所需中断/状态核对完成后再对外终止 |
| model_error / model_protocol_error / model_timeout / runtime_error / deadline / round_limit / tool_limit / repeated_call / context_overflow / incomplete | 对外 failed，保留 runtimeReason 和此前保存成果；是否可重试由服务端决定 |
| busy / conflict / not_found / invalid_input | 接受前可返回对应 HTTP 错误；接受后才发现时结束为 failed，不能删除已接受用户消息 |

canRetry 由服务端根据保存事实判断。客户端不根据错误字符串或是否有文本猜测可否重试。资格规则、revision 更新与刷新方式按第 6 节已确认约定执行；终态 status 不变不代表 canRetry 永远不变。

## 3. HTTP 接口

统一前缀 `/api/v1`。普通响应为 JSON；成功 `{ data: ... }`，失败 `{ error: { code, message, details? }, requestId? }`。错误 message 为安全、可展示文案，不带底层异常。SSE 使用独立事件信封。

后端交付后的兼容确认：错误外壳的 `requestId` 可省略；若提供，客户端校验它与原写请求一致。有效的 400/404/409 错误按明确拒绝处理，保留 code/message/details。POST 503 可能发生在接受后读取成果失败时，客户端必须保留原请求并核对，不能据此当作未接受或自动重新发送。非法响应、身份不匹配和网络故障仍按结果未知处理。

UI-CORE-01 对接确认：首版 `details` 为可选对象 `{ existingTaskId?: string }`。对同一原任务用另一个新 requestId 请求重试，若已有直接后继，返回 409 `retry_not_allowed`，并通过 `error.details.existingTaskId` 指向该后继。服务端先处理原 requestId 的幂等重放，再检查既有后继，最后检查一般重试资格；同 ID 重发仍返回原成功结果。其他无后继的资格失败不携带该字段，不构造虚假 ID。客户端可据此查询任务并刷新聊天，不自动发送新的 retry。客户端错误类型及错误转换必须保留 details；未知扩展字段可忽略。

响应外壳确认：发送的 data 为 `{ userMessage, task }`；停止/重试/单任务查询的 data 直接为 TaskSnapshot，不再嵌套 `{ task }`；请求查询的 data 为 `{ requestId, kind, task }`，kind 固定为 send/retry/stop；聊天及分页的 data 按下表对象返回。客户端 ChatService 解包 data 后返回对应类型；只有拒绝和网络错误走错误通道，HTTP 200 携带 failed TaskSnapshot 仍是成功读取任务状态。

| 方法与路径 | 请求 | 返回和语义 |
|---|---|---|
| GET `/chat` | 无 | 单聊天 chatId、最新 50 条正式消息、olderCursor、当前 activeTask 快照或 null、latestTask 快照或 null；作为初始加载及恢复入口 |
| GET `/chat/messages?before={cursor}&limit=50` | 不透明分页游标 | `{ messages, olderCursor }`；页内按 sequence 升序，游标按稳定消息顺序分页 |
| POST `/chat/messages` | `{ requestId, text }` | 首次 202：`{ userMessage, task }`；用户消息已保存且任务已登记后才返回接受成功 |
| GET `/chat/requests/{requestId}` | 无 | `{ requestId, kind, task }`；查询发送/重试结果，停止请求关联被停止任务；未知返回 404 |
| GET `/tasks/{taskId}` | 无 | 最新 TaskSnapshot；不触发模型或业务重试 |
| GET `/tasks/{taskId}/events` | 无 | SSE，订阅时先发 task_snapshot，再发送后续事件 |
| POST `/tasks/{taskId}/stop` | `{ requestId }` | 活跃任务返回 202 和快照；已终止返回 200 和现有终态，不修改终态 |
| POST `/tasks/{taskId}/retry` | `{ requestId }` | 仅允许 canRetry=true 的终态任务；首次返回 202、新任务快照，复用原用户消息及已保存事实 |

`GET /chat` 的消息页和 activeTask 必须来自一致的观察点，防止“消息尚未读到、任务已经结束”造成恢复遗漏。初次发送返回前也可能任务已结束，响应必须允许终态。

latestTask 返回最近一次发送/重试任务，即使已经失败或取消；没有任务历史时为 null。否则应用重开只有正式用户消息、没有活跃任务时，无法显示上次失败状态和重试入口。此接口是新增聊天读取能力，不能用 ContextService.getSession 的 currentStep 代替消息列表。

limit 默认 50，允许 1–100。text 必须为字符串、非全空白，且不超过 2000 个 Unicode 码点；结构错误、空白或超长在接受前返回 400 invalid_input，不写入用户消息或创建任务。计数按 Unicode 码点，不按 UTF-16 长度；原文不 trim、不归一化或改写。主题或意图不明确属于接受后的澄清：先保存用户消息，再保存澄清回复，以 completed / needs_clarification 结束。2000 是新输入上限，不限制旧历史读取，也不保证组装后一定满足模型上下文预算。

网络重发命中已有 requestId 时返回 200 和原操作关联的最新快照，不再次执行。同一 requestId 被用于不同路径或请求体返回 409 `request_conflict`。繁忙且未接受的新操作返回 409 `busy`，不先插入用户消息；沿用已交付后端的公共错误码，替代早期草案中的 `chat_busy`。

其他错误：400 `invalid_input`、404 `not_found`、409 `retry_not_allowed`、503 `unavailable`。UI 区分 HTTP 未接受与“任务已接受但执行失败”：后者通过 TaskSnapshot 表达，即使查询的 HTTP 状态为 200。

## 4. SSE 事件

v0.4 使用以下六类事件。累计全文 reply_preview 替代旧候选 reply_started／reply_delta；客户端整体替换正文，不按 token 追加。普通短消息仍直接保存，不发送模拟打字事件。

每条完整 SSE 帧包含 event、data（JSON）和连接内递增 id。id 仅用于当前订阅去重和缺口检测，不承诺持久化回放或 Last-Event-ID 续传。

通用 data 字段为 `{ chatId, taskId, requestId, ...payload }`。

| event | payload | 客户端处理 |
|---|---|---|
| task_snapshot | `{ task }` | 第一条事件；按 messageId 合并正式消息，更新任务状态；若已终止即可结束观察 |
| reply_preview | `{ taskRevision, streamRevision, preview }` | 按 draftId 新建或替换累计正文；preview.revision 等于本次 streamRevision |
| reply_discarded | `{ taskRevision, streamRevision, draftId, reason }` | 移除确定不会成为正式消息的预览并结束该 draft；不删除正式消息 |
| message_saved | `{ message, taskRevision, streamRevision, committedDraftId }` | 先合并正式消息，再清除对应预览；committedDraftId 可为 null |
| task_progress | `{ phase }` | 首版完整枚举为 processing / searching / saving，具体语义见下文；不暴露工具参数或推理 |
| task_finished | `{ task }` | 用最终快照核对全部保存内容和终态；结束本次生成状态 |

reply_discarded.reason 限 invalid_generation、tool_rejected、superseded、preview_unavailable。正式消息、持久状态和预览版本分别归并；相同 taskRevision 不阻止新的预览或提交关联。旧 HTTP 快照不得覆盖更高 streamRevision。终态先合并 savedMessages 再清全部预览，即使内存版本归零。旧服务缺失 streamRevision 仅在空预览时按 0 兼容，保存事件缺 committedDraftId 按 null 兼容。

完整 SSE 帧上限 8 MiB UTF-8 字节，单连接待发送积压 16 MiB，心跳 15 秒；UI 按相同字节预算解码。断线不取消任务，stopping／checking 冻结现有预览，真实终态清理未保存内容。

UI-CORE-01 进展确认：`processing` 表示准备、意图解析、模型调用或一般处理；`searching` 表示证据检索；`saving` 表示正式消息/学习事实提交和结果核对。进展不是严格顺序或百分比，可以重复、回到 processing，也可因操作很快而跳过。只有实际保存或核对阶段才使用 saving；task_progress 不表示保存已成功。stopping 由任务 status 表达，失败/完成由终态快照表达，不新增对应 phase。重连只要求恢复任务状态，不要求补发最后一次进展；running 且尚无进展时 UI 显示 processing，stopping 优先显示停止中。未来收到未知 phase 时客户端可降级显示 processing，不将提示扩展视为任务失败。

示例：

```text
id: 3
event: task_progress
data: {"chatId":"chat-1","taskId":"task-1","requestId":"req-1","phase":"searching"}

```

服务端保证“快照捕获 + 后续事件订阅”无丢失窗口。已结束任务也可以订阅，返回终态快照后关闭。重连从新的快照开始，不把旧连接的增量继续追加；客户端用订阅代次丢弃旧连接迟到回调。

一个任务允许多条正式回复，例如讲解和题目分别保存；不能假设一个 taskId 只对应一个消息气泡。保存通知只在提交成功后发出，模型中途文本和工具调用前导文字不能自动成为正式回复。

首版不转发 Runtime 的 model_delta；公开 message_saved 从正式消息提交结果产生，不把仅含 stepId 的 step_saved 原样当作聊天消息。

后续逐字生成的依赖：当前 model_delta 只有 taskId、round、text；模型适配器发送的是 content 增量，save_step 的教学正文在工具参数中，二者没有一对一保证。不同模型轮次不能拼成一篇正式回复，也不能把工具 JSON 当正文流。后续需要边生成教学正文边替换同气泡时，由 Agent 提供明确的语义关联；此项不阻塞首版完整消息展示。

当前 step_saved 仅在 save_step 成功时发送，不覆盖 submit_evaluation。评价反馈保存在 submission.evaluation.feedback；即使后续生成失败，也必须进入正式消息结果。不能只监听 step_saved 来收集全部保存成果；Agent 应从实际提交结果/持久事实构建消息，并避免同时复制一条相同 feedback 步骤。

当前 Runtime task_finished 只携带 reason，且早于 Runner 的最终快照返回、锁释放，以及 interrupt 的业务收尾。它仅供服务端开始收尾，不能直接改名转发为公开 task_finished。公开终态必须等外部操作收尾完成、保存结果核对及聊天槽位释放后发送；这段时间 status 保持 running/stopping，可提示 saving。

通信层维护 UTF-8 解码与 SSE 帧缓冲，支持跨数据块文字、CRLF/LF、多行 data 和注释心跳；忽略未知事件类型。JSON 无效或已知事件必填字段不合法时报告协议异常，进入状态核对。EOF、心跳和 HTTP 200 都不能作为任务完成依据。

## 5. 发送、停止、重试与恢复

### 正常发送

1. UI 生成 requestId，以 requestId 展示待确认用户消息，发送原始 text。
2. 服务端在接受边界保存用户消息、登记请求与任务、占用聊天生成槽位；任一步失败不能留下无法查询的已接受请求。
3. UI 用 userMessage 替换待确认项，订阅任务事件；处理中展示简短提示。
4. 每次保存事件整条展示正式消息；终态快照再次核对，避免事件遗漏造成正式消息缺失。

### 点击停止

UI 进入 stopping，发送独立 requestId 的停止请求。202 仅表示停止已接受，直到查询或事件确认任务终止才解除发送限制。停止失败或响应丢失时继续核对；不能只关闭 SSE 就声称已经停止。

服务端取消后续模型/工具执行，保留已经完成的写入。停止与正常完成竞争时返回真实结果，可能是 completed。首版 UI 保留已保存消息并展示真实终止状态；没有未保存回复预览。

停止生成对 LearningSession 的中断语义，复用后端既有规则；无学习会话的普通聊天仅取消任务。客户端不选择或改写会话状态。

已有会话时可复用 Runner 的 interrupt 动作，它会 abort 并等待 active.finished。仅给 run 传 AbortSignal 会取消 Runtime，并不等于执行业务 interrupt；服务端必须明确采用哪条路径及其收尾。当前正在准备、尚无会话的外部任务和普通聊天没有此现成入口，需要 Agent 侧补齐；stop 接口不得假定总有 sessionId。

### 两种不同的重试

- **网络重发**：结果未知时先按原 requestId 查询；不存在时可用相同 ID 和原体重发。迟到的原请求与重发由服务端去重。查询暂时不可用时维持“状态待确认”，不生成另一个业务请求。
- **任务失败后重试**：调用 retry 接口，用新的 requestId 创建新的 taskId，关联原用户消息。服务端从保存事实决定剩余工作；已保存评价不重评、已保存步骤不重复，可能转入继续生成。它不是原模型调用的回放。

同一个失败任务只允许创建一个直接后继重试任务。另一个新 requestId 重试同一目标返回冲突并附已有后继 taskId；后继再次失败时针对后继重试。原 retry 请求的网络重发返回原后继。

现有代码已经保证相同答案不重评，但该路径只返回 display，不会自动继续生成。因此“评价已存、后续失败”的 retry 需要 Agent 查询原步骤提交结果后选择 continue；若下一题也已保存，应展示它，不能继续推进。resume 当前默认只恢复展示，不等于 retry。canRetry 与动作选择以这些真实状态为依据，不简单把失败请求重新传给 Runner。

当前业务 operationId 的持久去重只覆盖特定业务操作；工具 memo 只存在于单次任务。它们不能阻止重复 HTTP continue 触发新模型调用，因此公开 requestId 记录仍是新增配套，不需要重写已有业务幂等规则。

### 断线和重新进入

- 断线不默认取消任务。UI 保留内容，查询 taskId；若仍运行可重新订阅，若已终止合并保存结果。
- 重新进入加载 GET /chat；有 activeTask 就恢复观察，无任务即可发送。历史学习事实是否等待回答，不等于客户端网络请求正在运行。
- 任务状态未知时不推断成功或直接重评。服务端需持久保留请求关联和终态摘要，至少满足 V1 的应用重开、服务端重启后核对；不要求保存所有 SSE 事件或半次模型输出。
- 服务端重启时将遗留 running/stopping 记录核对为 failed，reason=`server_restarted`，附真实已保存结果及可否重试；恢复核对完成前不得作为“无任务”重新接受冲突操作。不得自动重放写操作。

## 6. Agent 对接记录与已确认约定

以下七项保留原评审请求作为追溯记录，不表示需要再次逐项确认。Agent 反馈见评审文档，四项细节的最终约定见本节后文；待完成的服务端工作应作为实现依赖进入任务清单。

1. **优先反馈 B1**：代码已确认尚无独立聊天持久化。请 Agent 层协调业务配套及迁移；若暂不支持，请明确哪些 UI 行为必须延后，不将该依赖隐藏在通信适配中。
2. 基于现有 LearningAction，如何提供 text 入口，并处理追问、切换主题和无会话澄清？UI 不新增自然语言动作判断。
3. 是否接受外部 taskId 独立于 runtimeTaskId，以及 display/澄清不启动 Runtime 的结果映射？请给出请求到可信动作的稳定关联方式。
4. 首版完整正式消息与评价反馈使用 message_saved，处理期间使用 task_progress。用户已同意不展示正文增量，预览关联延后，不阻塞首版。
5. 请安排聊天互斥、请求幂等记录、查询/停止和重启核对的服务端适配任务；公开终态必须晚于 Runner/interrupt 收尾。
6. 请确认按保存事实选择 continue/display 的 retry 适配，以及 latestTask 恢复失败入口的字段。复用已有答案与步骤幂等保护。
7. 请确认沿用 Evidence 字段的 Citation、HTTP DTO 和无丢失窗口的订阅方式；首版仅显示消息级来源，行内引用延后。同时说明何时接入真实业务实例，内存替身不足以承诺重启恢复。

Agent 层反馈以“现成可用 / 需要适配 / 依赖业务扩展 / 建议调整协议”标注即可。无需重新讨论已实现的学习结算、答案冲突、引用版本隔离等业务规则。

### Agent 已确认的四项对接约定（2026-09-06）

以下四项由 Agent 侧完成确认，可用于 UI 和服务端任务拆分；业务 M6 与 Agent M5–M7 配套现已实现；设备侧联调仍待验证。

1. **原任务成果关联。**采用 [业务扩展方案](../business/chat-persistence-design.md) 的 ArtifactLink。新消息、步骤、评价及其任务关联原子保存；Agent 恢复/重试使用可信 userId、chatId、原外部 taskId/requestId 调用 getArtifacts，结合持久动作及目标选择 display/continue，不以当前最新题猜测成果。复用旧成果调用 linkArtifacts 幂等关联，保留消息原始归属。业务未实现前不得用内存工具 memo 代替此保证。
2. **重试资格及版本。**仅当前聊天最近一次已接受的发送/重试任务有资格重试，还须处于 failed/cancelled、没有直接后继、没有活跃聊天任务，并能按保存事实安全恢复；其他均 canRetry=false。停止请求、查询、拒绝接受的发送和原请求网络重发不改变“最近一次”身份。接受新发送/重试时，在同一接受事务中使旧任务 canRetry=false；若其值变化则旧任务 revision 加一，并登记新任务与最新指针。资格改变不改写旧 status，也不再次发送 task_finished。其他资格变化（如启动核对或保存事实变化）同样持久更新 revision；GET 返回该版本，不在每次无变化读取时递增。retry 在聊天互斥和事务保护下重新核对资格，不能信任客户端缓存。
   UI 在新操作接受成功后隐藏旧重试入口，并用 GET /chat 核对 latestTask；重新进入、断线恢复及 retry 冲突后也核对。对同一 taskId 只接受更高 revision，相同版本幂等忽略，较低版本丢弃；latestTask 不由不同任务的 revision 大小排序。终态任务不保留长期 SSE 订阅，不要求推送其后续资格变化；过期按钮即使仍显示，服务端也会拒绝不合法 retry。原 retry requestId 网络重发优先返回已有后继，不因旧任务资格已失效而拒绝重放。
3. **输入与澄清。**采用第 3 节 2000 Unicode 码点上限。格式错误、非字符串、全空白和超长接受前拒绝；原文保持不变。意图/主题不清先保存用户消息，澄清回复保存成功后 completed / needs_clarification；保存失败则 failed，保留已经接受的消息。
4. **历史消息字段。**公开 ChatMessage 的 requestId/taskId 允许 null，新增必填 origin：interactive（正式聊天入口）、legacy（旧业务数据回填）、local（本地业务/演示入口）。API 沿用或映射业务来源，不凭正文猜测。旧消息缺少真实归属时保留 null，不伪造任务；稳定 messageId 与迁移顺序保持不变，legacy 顺序不冒称真实聊天发送顺序。origin 表示生成来源，不代表模型提供商。重试入口只来自真实 TaskSnapshot.canRetry，不能从消息来源或可空 ID 推导；后续任务复用消息不修改其 origin 或初始 requestId/taskId。

## 7. 工程与后续任务格式

服务端执行清单：[聊天编排与 API 对接任务](../agent/chat-api-tasks.md)。AG-API-03/04 对应读取、接受和查询，AG-API-05 对应 SSE，AG-API-06/07 对应停止、重试及重启核对，AG-INT-04 对应整体联调交付；当前为待实现规划。

UI 工程根目录：`D:\Harmony\Project\StudyAgent`。2026-09-06 只读核对：Index.ets 为 Hello World；targetSdkVersion 和 compatibleSdkVersion 均为 `6.0.0(20)`，设备类型 phone，尚未引入运行时组件依赖。以该配置作为拆分起点，不声称已验证 RCP 或 Markdown 兼容性。

Node / Agent / API 工程根目录：`D:\VsCode\Project\StudyAgent`。本文暂存于该仓库，方便 Agent 层评审；不修改 HarmonyOS 工程或飞书原文。

UI 任务沿用 Milestone → Task → 文件工作清单，正式任务标明所属工程和明确相对路径；UI 前缀建议 `UI-`。通信契约评审结果先更新本文，再落实依赖字段和文件清单，不将草案行为标为已确认或已实现。
