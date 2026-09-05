# 持续聊天：业务持久化扩展方案

2026-09-06。业务 M6 已按本方案实现，验收见 [阶段记录](../../acceptance/business-milestone-6-acceptance.md)。不表示完整 UI/API 已实现。

依据：[UI/API 草案](../ui/ui-api-contract-draft.md)、[Agent 评审](../ui/ui-api-contract-agent-review.md)及当前源码；未重新核实草案引用的飞书原文。执行清单见 [业务 M6](./chat-persistence-tasks.md)。

## 1. 结论与复用边界

这是满足完整聊天契约的必要补齐，不是重做学习业务，也不是消息平台建设。原 Agent M4 的“恢复步骤”可先实现，但不能据此承诺“恢复完整聊天”。

| 当前能力 | 复用方式 | 必要扩展 |
| --- | --- | --- |
| StepService.append / submit | 保留完整步骤、状态校验、原始答案精确比较和评价规则 | 同事务保存正式消息及关系；评价前先保存用户消息 |
| learning_operations | 保留操作作用域、原输入指纹、重放结果和冲突语义 | 消息自身去重及关联去重；不能替代 HTTP 请求索引 |
| ContextService | 继续用于学习上下文、原题提交结果和会话历史 | 跨会话消息游标分页、按外部任务/请求查询产物 |
| Evidence / ReferenceService | 复用版本快照和真实引用校验 | 消息保存引用快照；不重查当前版本覆盖历史 |
| 完成、掌握度、复习及事务结算 | 原样复用 | 无新的结算算法或掌握度写入口 |
| SqliteDatabase / 有序迁移 | 继续单库同步短事务 | 显式事务内操作入口；当前禁止嵌套事务 |

AnswerSubmission 仍要求答案与评价完整，不改成“半条提交”。评价前的文字属于 ChatMessage；只有真正提交评价时才成为学习答案。追问、澄清、无证据说明走独立消息路径，不调用 append/submit 推进学习。

## 2. 最小数据模型

在 learning 内增加聊天职责，不新建另一套学习事实库。

- Chat：id、userId、nextSequence、version。V1 每个用户唯一一个持续聊天，跨主题不换 chatId。不在业务层推断当前主题或自然语言意图。
- ChatMessage：id、chatId、sequence、role、format、content、createdAt、references，以及可空的初始 requestId/taskId/draftId。正文和初始归属提交后不可改写；origin 取 interactive（交互）、legacy（旧数据导入）、local（本地业务入口），与 UI/API 已确认字段一致。
- MessageLink：关联消息与 sessionId、stepId，以及 step 的 answer/evaluation 角色；现有答案没有独立 ID，以 userId + sessionId + stepId 定位，不额外造一张答案表。
- ArtifactLink：以 userId + chatId + 外部 requestId/taskId 或业务 operation 作用域关联消息和学习成果，区分本次创建与引用旧成果。只存不透明标识和关系，不存外部任务状态、路由意图或 Runtime 循环。

建议 SQLite 表：chats、chat_messages、chat_message_links、chat_artifact_links、chat_operations、chat_backfills。用户/聊天归属必须逐层校验，唯一键包含正确作用域；关系需校验真实会话和步骤，不允许跨用户引用。

sequence 在写事务中从聊天计数器分配，并有 UNIQUE(chat_id, sequence)，不使用时间戳排序。普通追加、关系变更推进 chat.version；它不同于学习 stateVersion 和 API task revision。正文不编辑，关系允许幂等补充；历史接口返回同一读取快照的版本。

同一个步骤正文、同一个评价各有唯一正式助手消息，以业务来源键去重，不按文本去重。已有同答案重放复用原评价消息；新的真实发送即使文本相同，仍可有自己的用户消息，但不会产生第二份学习答案或评价。后续任务引用旧消息不改变消息的初始归属。

## 3. 最小接口方案

以下职责已实现；准确参数以 TypeScript 导出类型和 [调用说明](../../business-layer-usage.md) 为准。所有入口带可信 userId，作用域由应用代码提供，不能让模型填写任意用户或任务 ID。

| 拟公开能力 | 输入与输出 |
| --- | --- |
| learning.chat.getOrCreate | userId → 唯一 Chat |
| learning.chat.appendUser | chatId、operationId、原文、初始关联标识 → 已保存 Message；支持加入接受事务 |
| learning.chat.appendAssistant | chatId、operationId、完整正文、references、可选上下文关系和关联标识 → 已保存 Message；用于独立回复 |
| learning.chat.getMessages | chatId、beforeSequence?、limit → 升序 messages、nextBeforeSequence、chatVersion；缺省最新 50，范围 1–100 |
| learning.chat.getArtifacts | chatId、完整业务操作作用域或 requestId/taskId → 已创建及复用消息、session/step/answer/evaluation 标识；不计算 canRetry |
| learning.chat.linkArtifacts | 稳定 operationId、关联标识及已有成果标识 → 幂等关系；供 display/retry 引用，必须验证归属 |
| learning.chatLearning.appendStep | 原 AppendStepInput + chatId、关联标识 → step、正式消息与版本 |
| learning.chatLearning.submitEvaluation | 原提交作用域 + acceptedUserMessageId、evaluation、关联标识 → 原题提交结果、用户消息关系、正式 feedback 消息与版本；答案从已保存消息读取 |

实现细化：消息初始关联放在 origin 中；业务事务协作入口为 learning.chatTransactions，提供 run 及事务内消息/历史方法。组装文件使用 `src/bootstrap/chat/index.ts`，使 bootstrap 根目录继续保持 4 个直接文件。业务新用户消息已采用 2000 码点上限；UI 草案仍需同步该限制和可空 requestId，本文不静默修改草案。

HTTP 不透明 cursor 编解码和 DTO Citation 的 citationId/label 由适配层处理；业务使用稳定 sequence 边界。历史每页查询 sequence < before，倒序取 limit 后翻转，不使用 offset。首次最新页之后追加消息不扰动向前翻页。完整历史通过分页读全，不一次装入模型上下文。

保留旧 steps.append/submit 的参数、返回类型、操作指纹和领域规则。升级后它们也经过同一原子消息投影：缺少聊天上下文时使用用户默认 Chat，标记本地来源；旧 submit 没有先保存的消息，则在提交事务中生成答案消息。该兼容入口不承诺“接受即保存”，UI 必须用先保存 + submitEvaluation。旧入口不能继续产生没有消息关系的新步骤。

chatLearning 不复制领域判断：提取 StepService 的事务内实现供两种外观复用。学习操作指纹仍只针对旧业务输入；新增消息上下文有独立指纹校验，不能让同一个消息操作标识换目标或换正文。重放学习结果也必须核对对应消息和关联，不能因操作日志提前返回而漏建关系。

消息操作作用域包含业务操作及外部 requestId/taskId：不同重试任务可以用同一个业务 operationId 和原输入重放，并建立自己的引用关系；同一消息操作内改变 acceptedUserMessageId/draftId 等上下文仍冲突。HTTP requestId 与 taskId 的登记一致性由服务端请求索引保证，业务层不复制该索引。

## 4. 三个提交边界

### 接受用户输入：由应用协调一个事务

应用层的接受服务拥有请求索引与任务登记，业务仅提供可加入同一事务的消息操作。顺序如下：

1. 校验请求结构和文字，保留原文，不 trim 后存储。UI 新发送采用已确认的 2000 Unicode 码点上限；格式错误、全空白和超长接受前拒绝，意图不明确则先保存再澄清。不追溯限制旧数据。
2. 查询同 requestId：一致则返回原任务快照，不一致冲突；此项先于 busy 判断。事务内再次检查，防止检查与插入之间竞争。
3. 在单聊天串行保护下开启一次 SQLite 事务；检查无活跃任务，写用户消息、请求指纹、任务登记及初始产物关联。任何一项失败全部回滚；新请求 busy 不插入用户消息。
4. 提交后才返回接受成功和启动模型。失败释放进程内槽位；重启从持久任务记录重建判断，不能只依赖内存锁。提交后尚未启动便崩溃的任务由服务端启动核对标记失败，消息仍可恢复。

实现方式：一个同步 UnitOfWork 提供绑定当前连接的 LearningTransaction、ChatTransaction；服务端增加自己的请求/任务事务参与者。事务能力在 bootstrap/基础设施组装，不向 Agent 暴露数据库。现有 executeOperation 拆出事务内版本，外层旧入口负责开事务，事务内入口不再 BEGIN。禁止 await、网络、模型和任意跨连接写入，不能简单嵌套当前公共服务。

服务端请求/任务表及其真实接受协调器是独立 API 配套，业务任务只交付事务协作能力与真实 SQLite 协作样例，不声称实现 HTTP 接受边界。

### 保存完整步骤：业务原子提交

现有步骤校验、步骤写入、会话推进、操作结果，加上助手正文消息、Evidence 快照及成果关联，一起提交。消息写入失败则整个本次事务回滚。模型增量与最终自由文本不是自动保存的步骤或正式消息。

### 提交评价：业务原子提交

从 acceptedUserMessageId 读取原文，核对聊天、用户和原题目标，复用原 submit 的精确答案比较与冲突规则。答案/评价、状态更新、答案消息关系、evaluation.feedback 正式助手消息和产物关系一起提交。feedback 内容来自实际保存的评价，包括重放返回的旧评价，不采用后来重新生成的评价。

不额外 append 一条内容相同的 feedback LearningStep。为展示保存一份消息正文快照不等于新增学习步骤。评价失败只回滚本次评价事务，不能删除此前接受的用户消息。评价已提交后模型失败，getArtifacts 仍可读出正式反馈。评价本身没有独立 Evidence 字段，默认不凭空复制题目引用来证明反馈；原题引用仍可通过关系读取。

## 5. 历史与迁移

新增 `004-chat.ts`，不修改有校验和的 001–003。部署前备份 SQLite；结构迁移与数据回填均完成后才开放业务写入。回填使用短期停写的本地事务，失败回滚、可重复执行，来源唯一键和完成标记防重；不引入后台迁移系统。

每个已有用户建立默认 Chat，将保存的 session.originalRequest、步骤正文、submission.answer、evaluation.feedback 投影为正式消息并关联原事实。保留原始内容、原时间和完整 Evidence，不重新检索，不修改步骤、操作日志、状态版本、掌握度或复习记录。

旧数据没有真实全局聊天顺序：采用 session(startedAt,id) 排序，再按步骤 sequence 展开“步骤 → 已提交答案 → 评价”，会话请求在该会话之前；明确标记 legacy，不能冒称恢复了不存在的真实逐条发送时间。旧反馈步骤若与评价文字相同，也不单凭相同文字删除或合并，以免丢失事实；新写入路径禁止重复反馈步骤。

旧数据和本地业务入口没有真实 HTTP requestId/taskId，保留 null，不伪造请求或历史外部任务。因此 UI 草案 ChatMessage.requestId 必须允许 null，并补来源说明。不存在的旧失败输入、追问、预览无法恢复。旧 operation 重放通过来源关系找到既有消息，不再分配新 sequence。

服务端恢复外部任务时用原 task/request 的 ArtifactLink 查询成果，而不是以“当前最新题”猜测旧任务产物。重试先记录复用成果关系，再调度后续动作；解析后的动作、目标和唯一重试后继由服务端保存/校验。GET /chat 的消息与任务摘要也需由应用在同一短读取边界组合，不能分别异步查询后拼成声称一致的快照。

## 6. 推进与阻塞

- 原 AG-INT-01～03 可以与业务 M6 并行：真实学习持久化、检索、重复提交及恢复原题均不依赖 UI 完整聊天。共同修改 StepService/组装入口时协调接口；不借机改写 Runtime。
- 完整聊天联调必须等业务 M6：独立消息保存、原子学习回复、历史迁移和成果查询缺一不可。只做表结构或只把模型文本写进消息均不能验收。
- UI 渲染与模拟 DTO、Agent 原始 text 路由、API 请求/任务设计可以并行；正式接受、重试、停止与重启验收还依赖真实服务端事务接入和 Agent 受控聊天工具。
- 本方案不承担 HTTP/SSE、外部状态机、当前主题路由、stop 收尾或重试资格计算。原 Agent M4 完成和业务 M6 完成都不单独等于完整聊天联调完成。
