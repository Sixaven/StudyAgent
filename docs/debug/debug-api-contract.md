# StudyAgent 调试接口契约

日期：2026-10-05。接口基线 DBG-2；状态：后端已实现，前端按契约接入。`1.0` 调试协议和 `0.4` 聊天写协议保持不变。

本文固定前后端共同消费的 JSON 形状。技术方案描述功能行为，本文描述线格式，两者同时
适用。代码示意中的 interface 名称不要求跨语言相同，但字段名、枚举、必填/可空语义必须
一致。内部端口、类名和算法可由对应 fork 决定；本文没有定义的新增公共行为先由主对话裁定。

## 1. 通用规则与版本

- HTTP 前缀固定 `/api/v1`；普通响应使用 `application/json`。成功仅含 `{ data: T }`。
  错误为 `{ error: { code: string, message: string }, requestId?: string }`；沿用聊天错误时
  可以保留现有 `details.existingTaskId`，不随意增加新的 details 结构。
- 调试协议 `debugProtocolVersion: '1.0'`，聊天写协议 `protocolVersion: '0.4'`。
  DBG-2 是文档基线，不能用它替代响应中的两个协议版本。前端遇到不支持的版本显示
  协议不兼容，禁止发起重置，不回退 fake。
- ID 为非空不透明字符串，不能从 ID 推导排序或业务类型。requestId 沿用现有聊天
  ID 校验规则，重置客户端生成 UUID；taskId、callId、chatId 采用现有服务端标识规则。
- 时间为 UTC ISO 8601，字段名 `checkedAt` 表示服务端读取时间，`occurredAt` 表示
  事件发生时间；UI 往返耗时由客户端计算，不用两个设备的时钟差计算。
- 必填字段即使没有值也返回 null，不省略；集合无成员返回 `[]`。计数、revision、
  stateVersion 和 eventId 为安全整数，耗时 elapsedMs 为非负有限数或 null。
  不返回 NaN、Infinity 或 undefined；client 不使用类型断言代替原始 JSON 校验。
- 新增对象字段可以被旧客户端忽略；必填字段缺失或已知枚举外的值按协议错误处理。
  改字段含义、删字段、新增枚举或新增必须消费的字段需要主对话评估版本升级。
- 调试接口限定服务端当前用户、当前 chat。重置后旧 task 统一返回 404/not_found，
  不重新暴露旧缓存。重置回执是例外，按当前用户和 requestId 跨 chat 查询。
- 三个只读详情手动刷新，不增加调试 SSE。GET 可重试读取；POST 不因网络错误自动
  生成新 ID。重置轮询串行、最多每秒一次，后台停止；进入前台重新核对。

### 1.1 端点与响应对应

下表使用完整路径。GET 无请求正文；除事件分页外首版不新增可选筛选参数。
固定 latest 路由在动态 taskId 之前匹配，路径参数按字符串编码。

| 方法与路径                                                 | 成功 data / HTTP                    | 对应功能 |
| ---------------------------------------------------------- | ----------------------------------- | -------- |
| `GET /api/v1/debug/environment`                            | DebugEnvironment / 200              | F02      |
| `GET /api/v1/debug/tasks/latest`                           | DebugTaskRead，task 可为 null / 200 | F03      |
| `GET /api/v1/debug/tasks/{taskId}`                         | DebugTaskRead，task 必须存在 / 200  | F03      |
| `GET /api/v1/debug/tasks/{taskId}/events?after=0&limit=50` | DebugEventPage / 200                | F03      |
| `GET /api/v1/debug/tasks/{taskId}/model-calls/{callId}`    | DebugModelCallRead / 200            | F05      |
| `GET /api/v1/debug/learning-context`                       | 第 5 节学习状态 DTO / 200           | F04      |
| `POST /api/v1/debug/reset-learning`                        | 第 9.2 节 completed 回执 / 200      | F06      |
| `GET /api/v1/debug/reset-learning/requests/{requestId}`    | completed / 200 或 running / 202    | F06      |

reset POST 只接受 `{ requestId, expectedChatId }`，多余或缺少字段返回 invalid_input。
F01 使用本地静态入口，不新增“获取可执行插件”接口。聊天写接口的路径保持现有
`POST /api/v1/chat/messages`、`POST /api/v1/tasks/{taskId}/stop` 与
`POST /api/v1/tasks/{taskId}/retry`，正文升级见第 6 节。

## 2. 环境与能力

`GET /api/v1/debug/environment` 返回：

```typescript
interface DebugEnvironment {
  protocolVersion: '0.4';
  debugProtocolVersion: '1.0';
  serverInstanceId: string;
  checkedAt: string;
  serviceMode: 'read' | 'script' | 'real';
  engine: 'manual' | 'langchain' | null;
  model: string | null;
  debugEnabled: true;
  capabilities: {
    environment: true;
    execution: boolean;
    learningContext: true;
    resetLearning: true;
  };
}
```

read 模式 engine/model 为 null、execution=false；script/real 返回实际启动引擎和
模型，execution=true。execution=false 表示不产生新的模型执行，仍可读取已有持久任务
摘要；详情明确无执行器。服务端关闭调试时整个接口返回 404/debug_disabled，不返回
伪造的 `debugEnabled: false` 成功体。serverInstanceId 每次进程启动生成，不持久复用。
客户端 fake/real、baseUrl、两个超时由 UI 本地配置展示，不放入此服务端 DTO。

服务端 `config/debug.json` 固定字段与开发默认值：`enabled=true`、
`maxTasksPerUser=20`、`maxEventsPerTask=500`、`maxBytesPerTask=1048576`、
`maxEventPageBytes=131072`、`maxModelPreviewBytes=65536`。容量按 UTF-8 字节，
后端启动校验；单条记录能装入一页，超大详情投影截断。UI `DebugConfig.ets` 首版只新增
本地 `enabled`，通信模式、地址和超时复用 ChatConfig，不重复保存另一套连接配置。

## 3. 任务摘要、事件页与工具详情

事件公共字段如下，事件详情和响应组合见随后定义：

```typescript
interface DebugTraceEvent {
  eventId: number; // 一个外部任务内严格递增，与聊天 revision 无关。
  occurredAt: string; // UTC ISO 8601。
  taskId: string;
  runtimeTaskId: string | null;
  stage: 'route' | 'learning' | 'follow_up' | 'settlement';
  kind:
    | 'route_resolved'
    | 'model_started'
    | 'model_finished'
    | 'tool_started'
    | 'tool_finished'
    | 'context_checked'
    | 'message_saved'
    | 'task_finished';
  round: number | null;
  callId: string | null;
  summary: string;
  elapsedMs: number | null;
}
```

```typescript
interface DebugTaskSummary {
  chatId: string;
  taskId: string;
  requestId: string;
  parentTaskId: string | null;
  runtimeTaskId: string | null;
  revision: number;
  status: 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled';
  outcome: 'reply' | 'display' | 'needs_clarification' | 'no_evidence' | null;
  reason: string | null;
  runtimeReason: string | null;
  error: { code: string; message: string } | null;
  canRetry: boolean;
  createdAt: string;
  updatedAt: string;
}

interface DebugTraceInfo {
  traceAvailability: 'available' | 'unavailable';
  traceUnavailableReason: 'no_task' | 'not_recorded' | 'expired_or_restarted' | null;
  firstAvailableEventId: number | null;
  droppedEventCount: number;
  truncated: boolean;
}

interface DebugTaskRead extends DebugTraceInfo {
  chatId: string;
  task: DebugTaskSummary | null;
  serverInstanceId: string;
  checkedAt: string;
  modelCalls: DebugModelCallIndex[];
  modelCallsTruncated: boolean;
}

interface DebugEventPage extends DebugTraceInfo {
  chatId: string;
  taskId: string;
  serverInstanceId: string;
  checkedAt: string;
  events: DebugEventRecord[];
  nextAfter: number;
  hasMore: boolean;
}

interface DebugEventRecord extends DebugTraceEvent {
  tool: DebugToolDetail | null;
}

interface DebugToolDetail {
  name: string;
  inputSummary: string;
  validation: 'not_checked' | 'valid' | 'invalid';
  resultStatus: 'running' | 'succeeded' | 'failed' | 'cancelled' | null;
  outputSummary: string | null;
  evidence: DebugEvidenceMetadata[];
  truncated: boolean;
}

interface DebugEvidenceMetadata {
  documentVersionId: string;
  chunkId: string;
  title: string;
  publishedAt: string | null;
  originalUrl: string;
}
```

`DebugTraceEvent` 的公共字段见本节前述定义。tool_started/tool_finished 的 tool 为具名对象，
其他事件为 null；没有工具结果时 outputSummary=null。无检索证据返回空 evidence，
不能据此把失败工具判为 no_evidence。完整证据正文仍从已保存引用读取，元数据不是引用替代品。

latest 和指定任务接口的 data 均为 DebugTaskRead。latest 无任务时 task=null、
modelCalls=[]、availability=unavailable、reason=no_task；指定不存在的任务返回 404。
可用缓存尚无事件时 firstAvailableEventId=null，但 availability=available。缓存丢失时
计数仅表示当前可知值，droppedEventCount=0 不代表从未有记录；以 availability 为准。
modelCalls 只包含仍可读取调用详情的调用，最多 500 项，不能声称是完整模型调用历史；有淘汰
或溢出时 modelCallsTruncated=true。任务失败但可查询仍返回 HTTP 200。

事件页 after 默认 0，limit 默认 50，上限 100；严格按 eventId 递增。nextAfter 为本页
最后 eventId，无记录时为输入 after；hasMore 仅表示本次读取时还有可用记录。缺口由
firstAvailableEventId、droppedEventCount 与 truncated 提示，UI 不用 nextAfter 作为永久
恢复依据。页最多 128 KiB（含 JSON 外壳），固定元数据也计入上限；没有新记录返回空页。
缓存不存在仍返回 200 空页及 unavailable，不返回业务 no_evidence。

## 4. 模型调用与输入预览

```typescript
interface DebugModelCallIndex {
  callId: string;
  stage: 'route' | 'learning' | 'follow_up';
  round: number;
  model: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'rejected';
}

interface DebugModelCallRead {
  chatId: string;
  taskId: string;
  serverInstanceId: string;
  checkedAt: string;
  call: DebugModelCallIndex;
  elapsedMs: number | null;
  rejectionSource: 'local' | 'provider' | null;
  stateVersion: number | null;
  evidence: DebugEvidenceMetadata[];
  budget: DebugBudget | null;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
  preview: {
    source: 'provider_request' | 'script_context';
    submitted: boolean;
    redacted: boolean;
    redactedFields: string[];
    truncated: boolean;
    originalBytes: number;
    text: string;
  } | null;
}
```

DebugBudget 的线格式固定如下：

```typescript
interface DebugBudget {
  estimatedInput: number;
  inputLimit: number;
  removed: string[];
  retained: string[];
  estimatedBeforeTrimming: number | null;
  estimatedBeforeEvidenceSelection: number | null;
  reservedOutput: number | null;
  reservedProtocol: number | null;
  estimateUnit: 'utf8_bytes_with_overhead' | 'estimator_units' | 'tokens' | null;
  estimatorKind: 'utf8_bytes_conservative' | 'injected' | 'model_tokenizer' | null;
  tokenizer?: { profile: string; tokenizerRevision: string; templateRevision: string } | null;
  componentsAreAdditive: boolean | null;
  componentsAreApproximate: boolean | null;
  components: Record<string, number> | null;
  evidenceSelection: {
    callId: string;
    selected: string[];
    skipped: {
      id: string;
      reason: 'item_too_large' | 'total_budget' | 'count_limit';
    }[];
  }[];
}
```

预算 DebugBudget 是现有 ContextBudgetReport 的显式投影：必填 estimatedInput、
inputLimit、removed、retained；原可选数值 estimatedBeforeTrimming、
estimatedBeforeEvidenceSelection、reservedOutput、reservedProtocol 缺失返回 null。
estimateUnit、estimatorKind、componentsAreAdditive、componentsAreApproximate、
components 缺失也返回 null；components 为具名预算分项的非负数值字典。
evidenceSelection 缺失返回 []，成员固定 `{ callId, selected: string[], skipped:
{ id, reason: 'item_too_large' | 'total_budget' | 'count_limit' }[] }`。
estimateUnit=tokens、estimatorKind=model_tokenizer 表示本地模型分词估算；tokenizer 提供
profile、tokenizerRevision 和 templateRevision，缺失时返回 null。旧客户端记录可以没有
这个可选字段；旧字节和 injected 枚举继续有效，不能将它们显示为 token。分项为近似参考，
不能相加替代完整输入成本。供应商私有模板使用协议余量覆盖，估算不等于实际 usage。
预算未知时 budget=null，不能填零假装已检查。

preview.text 是允许字段投影的 JSON 文本，截断后可能只是文本片段，UI 按纯文本展示和
复制，不再 JSON.parse 后执行、渲染 HTML 或直接序列化 SDK 对象。originalBytes 指
脱敏后、截断前投影的 UTF-8 长度；text 最多 64 KiB，redactedFields 使用字段路径名称，
不保存被删内容。没有形成输入时 preview=null；本地预算拒绝可有预览但 submitted=false。
submitted 表示交给模型适配器/发起供应商调用，不证明供应商接收成功。script 使用
script_context，与真实请求明确区分。stateVersion 无对应学习事实时为 null；没有 usage
为 null，有 usage 时未知分项为 null，不从字节估算或加总猜出供应商未返回的 totalTokens。
model call 被淘汰或未捕获时返回 404/trace_unavailable，不为 UI 重新调用模型。

## 5. 当前学习状态

`GET /api/v1/debug/learning-context` 的 data 固定字段如下：

| 字段              | 类型与语义                                                                 |
| ----------------- | -------------------------------------------------------------------------- |
| chatId、checkedAt | 当前聊天 ID、服务端快照读取时间                                            |
| scope             | `{ topicId: string, sessionId: string }` 或 null；不暴露/接受客户端 userId |
| stateVersion      | 非负安全整数或 null，无当前学习会话为 null；不等同聊天 revision            |
| learning          | 下述学习摘要或 null，无当前会话不伪造一个空会话                            |

learning 固定为 `{ session, currentStep, mastery, pendingReview, truncated }`：

- session：`{ sessionId, topicId, topicName, status, availableMinutes, goal }`。
  topicName 为 string；status 沿用 in_progress/awaiting_answer/interrupted/failed/completed；
  availableMinutes 为正整数。goal 为受限摘要，不重新解释原业务状态。
- currentStep：null 或 `{ stepId, sequence, kind, status, content, hasEvaluation }`。
  kind 沿用 explanation/question/practice/feedback/summary，status 沿用
  awaiting_answer/completed，sequence 沿用业务序号；hasEvaluation 从已保存 submission
  判断。content 是必要正文预览，不包含所有历史步骤。
- mastery：null 或 `{ level, lastLearnedAt, updatedAt }`，level 为 0–4。
- pendingReview：null 或 `{ reviewTaskId, dueAt, reason, status }`，只返回当前主题的
  pending 复习任务，因此 status 固定 pending，不返回用户全部复习历史。
- truncated：boolean，goal/content/reason 单字段上限 4 KiB（UTF-8，按字符边界截断）；
  任何字段删减为 true，UI 标注摘要。topicName、标识、枚举和时间不截断。

由当前 pointer 解析 session，再在一致的读取边界内获取 ContextService 事实，不能
混合两个会话的版本。scope 和 learning 同时为 null 或同时有值；无会话仍返回 200。
不存在的引用或存储故障显示明确不可用，不把它们当成“首次使用”。

## 6. 重置与聊天写协议

重置 POST 和 completed 回执字段完全按 9.2。查询 running 回执固定为：

```json
{
  "data": {
    "requestId": "原 requestId",
    "expectedChatId": "原 chatId",
    "status": "running",
    "phase": "stopping"
  }
}
```

phase 只允许 stopping/clearing，clearing 仅为进程内可观察阶段；同步事务很短，不保证
UI 一定看到它。HTTP 202 只用于此 GET 的运行状态，POST 不把“接受重置”误报为完成。
POST 200 返回 completed；HTTP 等待超过 15 秒返回 503/reset_wait_timeout 并保留协调
操作，客户端不能据此解除屏障。FakeDebugService 解包后使用相同 DTO 和恢复语义。

聊天 v0.4 升级范围固定为三个正文：send `{ requestId, expectedChatId, text }`，stop/retry
`{ requestId, expectedChatId }`。响应、正式消息、四种公共 SSE 和已交付累计回复预览语义
保持；不把调试记录塞入 task_progress。旧 expectedChatId 的请求一律 stale_chat，
新 chat 内同 ID 重放继续幂等。ResetJournal 和 PendingOperation 保留各自原 chat 身份，
不改绑；既有设备 pending 若没有 chat 身份，先核对现有服务端请求，只恢复已接受结果，
不能把未知旧请求补成新 chatId 后重发。前后端各自 task 必须包含宿主脚本和 fake 的升级。

## 7. 错误与恢复动作

| HTTP / code                   | 含义                                                 | UI 动作                                                        |
| ----------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| 400 / invalid_input           | 参数、必填 expectedChatId 或查询整数无效，未接受操作 | 展示协议/输入错误，不自动改体重发                              |
| 404 / debug_disabled          | 调试配置关闭                                         | 提示配置关闭；若有重置 journal，保留并等待恢复配置后核对       |
| 404 / not_found               | 当前用户当前 chat 的任务不存在                       | 清除选中详情并刷新 latest，不跨 chat 查询                      |
| 404 / trace_unavailable       | 指定模型预览不存在或已淘汰                           | 保留任务摘要，提示记录不可用，不执行模型                       |
| 404 / reset_receipt_not_found | 无持久回执且本进程未执行该 reset                     | 只允许原 ID、原请求体继续重置；若不在原 endpoint，先恢复原连接 |
| 409 / request_conflict        | 同 ID 不同请求指纹                                   | 明确拒绝；保留 journal，核查身份，不能生成新 ID 自动绕过       |
| 409 / reset_in_progress       | 其他重置屏障阻止新 reset 或聊天写操作                | 保留当前意图，核对原回执/当前聊天，不创建新 reset              |
| 409 / stale_chat              | 请求绑定的旧 chat 已不是当前 chat                    | 按 9.4 核对当前聊天；不能改绑重发                              |
| 503 / reset_wait_timeout      | HTTP 等待到期，重置仍可能继续                        | 保留屏障与 journal，查询原回执                                 |
| 503 / unavailable             | 存储、查询或协调能力不可用                           | 读取可刷新；重置结果未知，保留 journal 并核对                  |

网络错误、无法解析 JSON、响应身份不匹配以及 POST 的未知错误均不能被当作完成或
明确未接受。成功回执必须校验 requestId 和 previousChatId；running 必须校验
requestId、expectedChatId。404/debug_disabled 与 404/reset_receipt_not_found 不可仅按
HTTP 状态合并处理。旧聊天请求检查先于其历史幂等记录读取；reset 已完成回执检查先于
expectedChatId 检查，两种顺序不同，不能复用一个无差别校验器。

## 8. 两边可独立决定的内容

后端可决定窄接口的具体名称、类拆分、SQL 删除次序、缓存结构及显式作用域/AsyncLocalStorage
的内部组织，只要满足隔离、事务和故障语义。前端可决定配色、间距、摘要排版和功能状态
类的内部拆分，只要保留入口、生命周期和恢复顺序。新增平台 SDK、动态插件、其他调试
功能或运行时热切换不属于这次自主实现范围。任何公共约定改动先回主对话裁定，再同步
更新两份 task，不把讨论中的建议直接当成已批准的新契约。

## 9. 重置协调与恢复协议

### 9.1 清除范围

按钮名称使用“重置学习数据”。当前应用只有一个持续 chat，但它包含多次学习会话；
本操作清除服务端当前用户的全部学习事实，不只删除 currentSessionId。

| 范围           | 需要清理的当前表                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------- |
| 外部执行记录   | chat_api_requests、chat_api_pointers、chat_api_tasks                                                |
| 聊天事实和关联 | chat_message_links、chat_artifact_links、chat_operations、chat_messages、chats                      |
| 学习记录       | learning_steps、learning_sessions、learning_operations、learning_state_versions、completion_results |
| 掌握度与复习   | topic_mastery、mastery_changes、review_tasks、review_history                                        |

以上共 17 个现有表，只清指定 user_id。保留 topics/topic_aliases、知识资料版本与
全文索引、采集运行和原始文件、配置、schema_migrations、全局 chat_backfills。
删除结束后建立一个新 chat，next_sequence=1、version=0，无当前会话、任务和消息。

不删除数据库文件，不手工重建表，不清全局回填标记。必须同时清除学习操作与旧事实，
防止后续兼容投影重新生成旧聊天。reset 的最小完成回执是操作元数据，作为下面的
恢复依据保留，不含对话或学习内容。

### 9.2 请求和持久回执

```json
{
  "requestId": "客户端生成的 UUID",
  "expectedChatId": "确认时的当前 chatId"
}
```

POST 只在完整收尾和清理提交后返回 HTTP 200：

```json
{
  "data": {
    "requestId": "同一 UUID",
    "status": "completed",
    "previousChatId": "旧 chatId",
    "chatId": "新 chatId",
    "completedAt": "UTC ISO 8601"
  }
}
```

新增独立 `debug_reset_receipts` 表：主键 `(user_id, request_id)`，保存请求指纹、
旧/新 chatId、完成时间和稳定响应；无指向 chats 或 tasks 的外键，不保存正文。
同 ID 同输入返回原回执，不再次清理；同 ID 不同输入返回 409/request_conflict。
回执不能随下一次重置删除，首版不做自动过期，保证旧重放不会删掉后来新建的数据。

回执查询：200 为已完成；202 为当前进程正在处理同一请求，data 包含 requestId、
expectedChatId、status=running、phase=stopping/clearing；404/reset_receipt_not_found
表示没有完成回执且本进程也没有执行该请求。客户端可使用原 ID、原 expectedChatId
继续重置，不能
换新 ID。网络或 503 是未知状态，保留本地日志并继续核对。

404/debug_disabled 表示调试能力关闭，不能当作回执不存在；保留日志并提示重新开启
调试后核对。查询接口不会因为旧 chatId 已删除而拒绝读取本用户的完成回执。

### 9.3 服务端执行顺序

1. 校验请求，从独立回执表查询原 requestId；幂等重放优先于当前 chatId 校验。
2. 建立用户级进程内重置屏障。同 ID 同体共享一个 Promise；不同请求返回
   409/reset_in_progress。核对 expectedChatId，不匹配返回 409/stale_chat。
3. 屏障阻止新的 send、retry、stop 接受；正常只读查询仍可用。执行对象仍允许已有
   任务执行自己的收尾。屏障必须接入 ChatAcceptance 和 ChatLifecycle，不能只改按钮。
4. 若有任务，取消并等待 active.done，覆盖 saved、业务中断、终态写入和最终事件通知。
   使用新增可恢复的 pause/drain 方法，不复用会永久 closing 的 close()。
5. 在一笔同步事务中重新校验旧 chatId，清理该用户 17 表，创建新 chat，写完成回执。
   不在事务中 await 模型或网络。事务失败全部回滚，不能先独立删除消息再删除学习记录。
6. 清理旧 chatId 的调试缓存，关闭旧任务 SSE 连接，释放屏障。缓存清理失败不否定
   已提交回执；查询按新 chatId 隔离，旧记录不可再读。返回完成回执。

HTTP 连接断开不取消已经确认启动的重置。Promise 注册在应用协调器中，独立于 response
生命周期；关闭服务时纳入等待，避免数据库先关闭。等待任务使用现有有界执行取消机制。
HTTP 等待超过 15 秒可以返回 503/reset_wait_timeout，仅结束这次 HTTP 等待，协调器
Promise 继续暂停、等待和清理；GET 仍返回 202，完成后变为 200，同 ID POST 共享这个
Promise，不创建第二次重置。不能确认执行已收尾时绝不进入删除事务。

如果协调器实际失败，未写入完成回执，释放该请求的进程内登记，查询返回
reset_receipt_not_found，可按原 ID 继续；写入屏障只有在旧执行确定结束后才能解除。
不能把一个已拒绝的 Promise 永久留在正在执行集合中，也不能在旧执行仍可能写入时
提前开放业务请求。事务清理失败时旧数据回滚，但此前的取消/会话中断可能已经生效。

Schema 中 learning_sessions 与 review_tasks 有循环引用，重试任务也有 parent 自引用。
SQLite 实现在这一笔事务中启用 `PRAGMA defer_foreign_keys=ON`，删除后执行
foreign_key_check，再提交；保持 foreign_keys=ON，不中途关闭 deferral。
该设置在 COMMIT/ROLLBACK 后自动复位，需每次事务设置。
依据：[SQLite PRAGMA 官方说明](https://www.sqlite.org/pragma.html#pragma_defer_foreign_keys)。

同一个运行库仍由一个聊天服务进程独占，重置期间不通过其他 CLI 写入学习数据。
资料采集不涉及清除范围，可以继续运行。

### 9.4 UI 协调和恢复

独立 `ResetJournal` 保存 endpoint、expectedChatId、requestId，在设备 Preferences 中
持久化。它不扩充成另一份聊天数据库，也不覆盖旧 send/stop/retry 未确认记录。

确认后先保存 journal；保存失败不发 POST。随后设置 shared reset barrier，锁住聊天
发送、停止、重试和自动恢复，释放旧 SSE，并递增 load / operation / observation
generation，使旧 HTTP、分页、调试查询回调失效。

后端完成后依次执行：

1. 清除旧 send/stop/retry journal；失败时保留 ResetJournal，继续本地收尾，不再次清后端。
2. 清空 messages、pending、draft、task、cursor、notice、来源选择和旧调试详情缓存，
   重置分页与初始化标志。用受控方法替换状态，不能只调用现有归并式 load。
3. GET /chat，加载服务端当前快照，确认当前 chatId 已不属于旧聊天。通常等于回执
   的新 chatId；若另一次重置已产生更新聊天，以当前服务端事实为准。
4. 本地清理和读取均成功后删除 ResetJournal，解除屏障。如果新快照已有新消息，
   显示这些新事实，不再次清除。

结果未知或本地收尾失败时保留 ResetJournal；回执已完成时按钮叫“完成本地清理”，
只做本地操作。确认后端完成后不重新创建已清除的旧 pending。

如果原请求尚无回执而 POST 返回 409/stale_chat，重新读取 GET /chat。确认当前 chatId
不同于原 expectedChatId 后，将旧重置判为“已被后续重置替代”，清理旧本地状态、加载
当前快照、删除 journal 并解除屏障；不把旧请求改绑新 chatId，不再次删除后端。
404/debug_disabled 或无法读取当前 chat 时继续保留 journal，不能猜测重置成功。

应用重开先恢复 ResetJournal，再处理普通 PendingRequestStore。明确没有 reset journal
时，普通 pending 中的 expectedChatId 仍与 GET /chat 比较；旧代请求终止恢复、显示
“聊天已重置”，不能把它改绑新 chatId 后重发。

前后台切换遵守同一屏障。重置待核对时允许阅读已显示内容，但不允许发送。成功后
旧 SSE/快照只能被丢弃；新服务端消息按新 chatId 正常处理。

### 9.5 崩溃语义

| 中断位置                              | 重启后行为                                                     |
| ------------------------------------- | -------------------------------------------------------------- |
| 等待执行结束，尚未清理                | 旧学习数据仍在；先按既有逻辑核对遗留任务，客户端原 ID 继续重置 |
| 删除事务中                            | SQLite 回滚，旧数据保留；没有完成回执，原 ID 可继续            |
| 事务已提交、响应尚未到达              | 新 chat 与完成回执同时存在；查询即可确认，不再删除             |
| 后端已完成、本地 Preferences 清理失败 | 保留 reset journal，按已完成回执继续本地清理                   |

没有完成回执不等于可以生成新的 reset 请求。已发起的用户意图通过原 ID 保持一致。
取消旧任务可能已将原会话中断，所以失败时描述“清理未完成，已保存内容保留”，
不能承诺所有会话状态完全未变化。
