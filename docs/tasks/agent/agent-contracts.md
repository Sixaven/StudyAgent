# Agent 跨模块契约（M1）

2026-09-05。M1 实际实现，不代表 M2–M4 已实现。对应 AG-CORE-01、AG-TOOL-01、AG-RUN-01。

## 数据与职责

- TaskInput：taskId 是一次执行标识；scope 包含可信 userId、sessionId、requestId 和 action，text 是当前输入。由调用方提供，不从模型参数读取。
- ModelAction：final 携带 text，tools 携带有序 calls；每项有 callId、name、arguments。整批先检查调用标识完整性与唯一性，再执行工具。
- ToolResult：success 携带面向模型的 JSON data；其他状态携带安全 reason。工具定义负责只返回面向模型的数据；系统对抛出的异常统一脱敏，不回传异常 message 或堆栈。
- ToolExecutionObservation：关联轮次、调用 ID、名称、校验状态、结果、耗时。参数摘要固定省略，输出摘要仅记录状态，不默认记录用户答案。
- RuntimeTaskState：Runtime 独占消息追加权；对外传递脱离原对象且递归冻结的快照。ContextBuilder 只选择输入，不保存第二份历史；M1 无预算算法。
- ContextSnapshot：system、messages、tools。注册表按可信 action 筛选不可变工具描述，Runtime 保持注册表提供的工具集合，不采用构建器替换的 tools。
- TaskResult：reason、text 和最终只读 state。completed 在 M1 只表示模型循环输出最终回复，不表示学习已保存或结算；教学成功条件属于 M3。
- 当前事件为 task_started、tool_finished、task_finished，由 Runtime 唯一发送。完整流式事件和保障归 M2。

模型输入示例：先有 user；第一轮追加 assistant/tools（call-a、call-b），随后依次追加对应 tool 结果，第二轮模型收到完整配对记录。未知工具、参数校验失败、业务冲突也产生 tool 结果，不跳过配对。

## 工具扩展方式

ToolDefinition 提供 description、actions、validate、execute。输入 schema 面向模型提示，validate 在服务端执行真实校验；演示拒绝多余字段。通用机制额外拒绝模型提供 userId、sessionId、stepId、requestId、taskId、operationId、answer。

execute 接收校验后冻结的 JSON 参数，以及独立的可信 scope、operationId 和 AbortSignal。单次执行不决定重试或任务结束。注册表拒绝重复名字，隔离调用方对描述的后续修改。

工具抛 BusinessError 时保留错误码并使用固定安全说明；其他异常变为 internal_error。正常返回结果必须已经安全，通用框架无法猜测任意业务文本是否包含敏感信息。success 内可含业务 no_evidence；success 不代表 found。

同步工具保留真实返回结果，不把已完成事务假装取消。异步调用默认 10 秒超时，传播取消信号并返回标准结果；执行器须响应信号，机制无法回滚忽略信号后产生的副作用。M1 仅注册只读演示工具。实际写操作保护由 M3/M4 对接业务实现。

## 业务映射与后续边界

AgentBusinessPort 引用业务公开 index.ts 的服务类型，以 Pick/ReturnType 复用真实签名；仅声明 resolve、会话操作、步骤提交、完成、上下文与知识查询，不包含管理发布、采集和关闭入口。M1 未创建真实业务适配器。

- BIZ-LS-01：复用真实学习对象，不创建另一套领域模型。
- BIZ-LS-02：评价与 assessmentLevel 继续由业务类型定义。
- BIZ-LS-04：保留 append/submit 的 operationId 和状态约束。
- BIZ-LS-06：LearningSnapshot 取自 ContextService.getSession，保留 scope/stateVersion。
- BIZ-KN-01：复用 KnowledgeQueryPort 与实际 Evidence 结构。

Runtime 的 requestId:demo:callId 只用于 M1 演示观测，不能用作学习写入幂等方案。M3 需按实现约定第 4 节注入业务操作标识并保留原始参数。M1 不模拟长期学习状态、不发真实模型请求、不读取数据库。

M1 仅保留 8 轮基础边界、调用前取消检查和单工具超时。任务截止时间、模型请求超时、工具总数、重复调用策略和预算裁剪在 M2 实现；不要将本阶段当作完整生产运行保障。


## M2 更新（2026-09-06）

以上 M1 范围说明为历史记录。M2 已实现 deadline、model_timeout、tool_limit、repeated_call、context_overflow，配置见 runtime/limits.ts；round_limit 和取消仍保留。新增事件 context_built、model_delta、tool_started，task_finished 仍唯一。step_saved 等真实业务事件留到 M3，不为演示伪造保存记录。

Model 第三个参数是可选文本增量回调；ContextSnapshot 增加来源片段、可信 facts 和预算报告。TaskInput 可以提供初始 facts/fragments，Runtime 更新后的 facts 独立于原始输入。写后刷新使用注入的 refreshFacts(observation,state)，只接受同范围不倒退的业务版本。工具返回值不能冒充可信快照。

createAgent 默认构建只读预算快照；自定义构建器由调用方负责预算，注册表仍是工具集合唯一来源。取消中止于半批工具时，终态历史会保留未执行意图用于诊断，不再送模型；下一任务从业务事实开始，不重放这个半批协议。

Evidence 原文既可存在已完成工具结果中，也可通过明确标记的 fragments 提供可裁剪视图。最新整批工具结果固定保留，过大的单批结果会 context_overflow，不能截断来源来硬塞。没有新增模型摘要、数据库或长期记忆。

## M3 实现补充（2026-09-06）

模型配置集中到 config/agent-model.json，使用 createLearningAgent 读取模型参数并组装；createAgent 保持通用循环工厂。ModelProtocolError 区分响应协议错误；学习 Runtime 通过 finalReason 检查保存事实，增加 incomplete/no_evidence 结果及 step_saved 事件。

LearningAction 明确 start/continue/submit_answer/resume/interrupt 的可信输入，用户作用域与原始答案不进入模型工具参数。LearningResult 返回任务结果和最新业务快照；相同答案返回 display，不重复评价。评价已保存、后续生成失败时保留评价，通过继续动作恢复教学。

save_step 使用 evidenceIds 引用本任务检索证据或当前步骤保存的证据；转换为原始 Evidence 后调用业务。任务内相同规范化写参数重放原结果；保存位置由最新 nextSequence 决定，operationId 使用 requestId 与业务位置，不用模型 callId。业务长期状态和评价类型继续复用公开出口。

M3 的教学步骤要求至少一个可用证据引用；资料不足直接说明，不保存没有依据的课程。evaluation.feedback 已是持久反馈，不再重复写相同 feedback 步骤。真实业务适配与跨进程恢复留在 M4；本阶段只使用内存替身。

## 结构化错误与职责（2026-09-06）

ToolResult 失败分支增加可选 field、hint，保留 status、reason。ToolInputError 表达可公开的字段校验问题，ToolError 表达已知操作前置条件；任意业务/基础设施异常正文不直接透传。工具协议转换保留完整结果，让模型按具体提示修正下一次请求；错误提示不自行改变任务路由。

learningPrompt 只承担动作目标、教学与证据原则；参数用法归工具描述，业务幂等和状态约束归工具执行与业务服务，finalReason 判断保存事实。提示词不重复参数 schema，也不把具体函数调用序列写成教学目标。

## M4 真实业务接入（2026-09-06）

createAgentBusiness 位于 src/bootstrap/agent/business-adapter.ts，通过绑定公开方法复用 AgentBusinessPort，无需扩展领域类型。它不暴露 management、ingestion、数据库或 close；调用方负责等待 Runner 退出后关闭 openBusinessSystem。业务错误继续由已有工具机制归一化，不更改领域异常。

学习 steps.append/submit、completion.complete 与 knowledge.query 全部访问真实业务。getSession/getSubmission 提供持久快照与重复答案查询；完整历史与原引用回顾由外层脚本调用 getSteps。引用通过实际检索结果映射，并由真实 ReferenceService 校验；资料更新不重绑旧步骤。

测试覆盖跨进程恢复、单次结算、答案冲突、历史版本、引用伪造、无证据，以及评价提交后响应丢失与模型失败。步骤恢复不是完整聊天恢复；业务 M6 与 UI/API 请求生命周期另行集成。本 M4 默认预设模型，真实模型入口复用现有配置但此次未在线验收。

## 聊天 API M5 实现映射

公开协议采用 [UI/API v0.4](../ui/ui-api-contract-draft.md)，实现见 `src/application/chat/` 与 `src/infrastructure/http/chat/`。外部 taskId 独立于可空 runtimeTaskId，请求、可信动作目标和聊天执行指针属于应用层，不反向扩展 Runtime 协议。

业务消息 id 映射 messageId，origin.kind 的 interaction 映射 interactive，legacy/local 保留；requestId/taskId 可空并保留初始归属。Citation 使用保存的 Evidence 快照，按引用顺序分配消息内稳定 c1/c2 标识；不插入行内标记。正式消息 draftId=null，phase 限 processing/searching/saving，错误 details 可携带 existingTaskId。

v0.4 的 ReplyStreams 管理任务内存预览；streamRevision 与持久 task.revision 独立。正文生产器通过 ExecutionHooks.preview({sourceId,order,text}) 交付累计文本，通过 discardPreview(sourceId,reason) 结束拒绝的来源。完整业务写入提交后调用 saved({sourceId,messageId})；messageId 必须是该任务已关联的正式助手成果。应用生成 committedDraftId，不把随机草稿身份加入业务指纹。停止／超时冻结预览，真实终态清空，断开订阅不取消执行。模型正文生产 F01–F03 和学习工具来源登记已接入，双引擎设备联调及真实模型冒烟通过，见 [跨层任务](../streaming/streaming-cross-layer-tasks.md)。

消息页、activeTask、latestTask 在同一短事务读取；savedMessages 根据原 taskId 的 ArtifactLink 获取并去重，不以 currentStep 替代。读取不增加 revision，终态不能逆转，canRetry 变化增加版本。任务/请求记录通过 chatTransactions.run 的同连接参与者提交，不保存第二份正式消息正文。M5 仅开放读取，发送和成果版本协调由 M6 实现，恢复核对由 M7 实现。见 [M5 验收](../../acceptance/chat-api-milestone-5-acceptance.md)。
