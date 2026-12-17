# 调试接口速查

排查一次回复时，先查环境和最新任务，再用返回的 taskId 查事件，用 callId 看模型输入。下表列出全部[调试路由](../../src/infrastructure/http/debug/routes.ts)。各节链接到实际响应类型，便于核对字段、枚举和可空性。

## 1. 通用规则与版本

前缀为 `/api/v1/debug`。成功返回 `{ data }`，错误返回 `{ error: { code, message, details? }, requestId? }`。调试协议为 `1.0`，聊天写协议为 `0.4`。版本不兼容时停止重置，提示检查两端版本。

| 方法与相对路径 | 成功响应中的 data |
| --- | --- |
| GET `/environment` | DebugEnvironment |
| GET `/tasks/latest` | DebugTaskRead，无任务时 task 为 null |
| GET `/tasks/{taskId}` | DebugTaskRead |
| GET `/tasks/{taskId}/events?after=0&limit=50` | DebugEventPage |
| GET `/tasks/{taskId}/model-calls/{callId}` | DebugModelCallRead |
| GET `/learning-context` | DebugLearningContext |
| POST `/reset-learning` | 200 ResetCompleted |
| GET `/reset-learning/requests/{requestId}` | 200 ResetCompleted 或 202 ResetRunning |

服务端限定当前用户和聊天，重置回执可跨聊天核对。ID 按不透明字符串处理，时间用 UTC ISO 8601。缺少必填字段或收到未知枚举应报告协议错误，允许忽略新增字段。

## 2. 环境与能力

[DebugEnvironment](../../src/application/debug/contracts/environment.ts) 返回服务模式、引擎、模型、能力和 serverInstanceId。只读模式下引擎或模型可为空。服务实例变化后重新读取任务和事件，旧游标失效。

## 3. 任务摘要、事件页与工具详情

[任务、事件和工具字段](../../src/application/debug/contracts/trace.ts)中，任务执行结果与调试记录可用性相互独立。失败任务仍可查询成功。

- 无任务时 latest 返回 `task=null`、`modelCalls=[]` 和 `traceUnavailableReason=no_task`。指定任务不存在则返回 404。
- `traceAvailability=available` 时原因是 null，即使事件页为空。未记录、过期或重启导致的缺失见 `traceUnavailableReason`。
- `after` 默认 0，`limit` 默认 50、最大 100。按 eventId 升序读取，使用 nextAfter 续页，空页保持原游标。用 firstAvailableEventId、droppedEventCount 和 truncated 判断缺口。
- 工具输出为空字符串时仍是有效文本，null 表示没有摘要。证据元数据不能替代已保存的原文引用。modelCalls 只列仍能读取的调用，检查 modelCallsTruncated。

## 4. 模型调用与输入预览

[DebugModelCallRead 与 DebugBudget](../../src/application/debug/contracts/trace.ts)区分三类信息。

| 字段 | 如何解读 |
| --- | --- |
| preview | 脚本上下文或供应商请求的脱敏文本，最多 64 KiB，截断后可能不是完整 JSON。按纯文本展示。submitted 只表示已发起调用 |
| budget | 本地估算。根据 estimateUnit 和 estimatorKind 区分 token、旧字节与注入估算。tokenizer 可缺失或为 null，分项不能直接相加 |
| usage | 供应商报告的用量。缺失或未知分项保留 null，不能用本地估算补齐 |

本地超限可能有预览但 submitted 为 false。调用已淘汰时显示记录不可用，不重新调用模型。计量细节见[预算方案](token-budget.md)。

## 5. 当前学习状态

[DebugLearningContext](../../src/application/debug/contracts/learning.ts) 返回会话、当前步骤、掌握度和待复习任务。没有当前会话时 scope、stateVersion 和 learning 均为 null。stateVersion 只标识学习事实版本，不能与聊天任务 revision 比较。

## 6. 重置与聊天写协议

[重置请求与回执](../../src/application/debug/contracts/reset.ts)中，POST 只接受 `{ requestId, expectedChatId }`。发送消息还需 text，停止和重试使用相同的两个身份字段。路径见[聊天 API](chat.md)。

聊天写入先核对当前 chatId，再查历史请求。重置先查同一用户的完成回执，再校验聊天身份，这样旧聊天已被清除后仍能确认重置结果。

## 7. 错误与恢复动作

| HTTP 与错误码 | 客户端动作 |
| --- | --- |
| 400 invalid_input | 核对请求字段和分页参数 |
| 404 debug_disabled | 提示调试关闭，保留重置记录，恢复配置后核对 |
| 404 not_found / trace_unavailable | 前者刷新最新任务，后者仅提示调用详情不可用 |
| 404 reset_receipt_not_found | 确认连接原服务后，仅用原 ID 和原请求体继续 |
| 409 request_conflict / reset_in_progress | 核对原请求或等待进行中的重置，保留本地记录 |
| 409 stale_chat | 重读当前聊天，禁止把旧请求改绑到新聊天 |
| 503 reset_wait_timeout / unavailable | 读取可重试。重置结果未知时查询原回执 |

## 8. 验证入口

[调试设计](debug.md) · [扩展教程](debug-extension.md) · [验收与回归](../acceptance/debug.md)

## 9. 重置协调与恢复协议

重置清除当前用户全部学习会话、掌握度、复习、聊天及关联任务，保留主题、知识资料、采集记录、配置和重置回执。

1. 客户端先持久化 endpoint、requestId 和 expectedChatId。失败则不发请求。暂停聊天写入和普通恢复，丢弃旧订阅的迟到响应。
2. 服务端等待执行收尾，在同一事务内清理旧数据、创建新聊天并保存回执。事务回滚后可用原请求继续，提交后同一请求只返回原回执。
3. 遇到断网、超时或响应身份异常，保留本地记录并查询原回执。running 核对 requestId、expectedChatId 和阶段 stopping 或 clearing。completed 核对 requestId、previousChatId，再读取新 chatId 和 completedAt。
4. 确认完成后清除旧待确认操作和界面缓存，重新读取当前聊天。若已有更新的聊天，以当前快照为准。清理成功后才删除本地记录并恢复写入。失败只重试本地收尾。

应用重开先恢复重置记录，再处理普通待确认请求。若旧重置返回 stale_chat 且确认聊天已更换，清理旧本地状态并加载当前快照，避免再次删除新数据。
