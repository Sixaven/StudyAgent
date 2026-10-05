# Agent 流式正文任务（F01–F04）

2026-10-04 建立。状态：M1/M2/M3 已实施，AG-STREAM-01–06 已完成。工程根目录：`D:\VsCode\Project\StudyAgent`。

遵循 [Task 编写约定](../task-format.md)。依据：[流式回复技术方案](./streaming-response-design.md)，并已核对当前 manual、LangChain、学习工具和聊天适配源码。

## 本次范围

本清单只拆分本会话负责的 F01、F02、F03，以及 F04 的 Agent 部分。方案中“Agent／后端会话”的宽泛分工不扩大本清单范围。

| 功能 | 对应任务 | Agent 交付结果 |
| --- | --- | --- |
| F01 模型片段归一化 | AG-STREAM-01、04 | 两种模型适配与学习引擎提供一致的工具参数片段 |
| F02 教学正文投影 | AG-STREAM-02、03、04 | 提取允许展示的正文，并与完整模型结果核对 |
| F03 独立追问流式输出 | AG-STREAM-06 | 追问生成期间交付正文，结束后保存全文与引用 |
| F04 来源身份及写入关联 | AG-STREAM-03、04、05、06 | 确定生成来源、实际业务操作及对应正式消息，区分新保存与复用 |

F05、F06、F10 等多层功能不在这里拆分。应用预览缓存、版本、节流、快照、HTTP/SSE、UI、任务终态与跨任务恢复由对应会话负责。F07 沿用业务已有校验与原子保存，不安排业务改造；各任务包含必要的局部检查，不另建 F13/F14 跨层验收任务。

学习 Demo 只增加少量共享类型、正文读取器、投影器和成果关联辅助函数。保持现有模型—工具循环、业务事务和两种引擎，不引入流处理框架、第二套任务状态或持久预览。

## Milestone 1：模型片段可以独立投影为允许展示的正文

阶段成果：通过离线模型片段和本地观察器，可以检查两种适配器、增量字段读取及完整结果核对；此阶段不宣称 UI 已能显示流式回复。

### AG-STREAM-01：统一模型工具片段与内部观察契约

任务职能：让现有 Model 在返回完整结果之外，可选地交付普通文本和工具参数片段，并定义后续接入所需的最小观察类型。

前置依赖：
- 无。

修改范围：
- Agent 模型契约、manual 与 LangChain 模型适配；本任务不改学习执行循环或公开协议。

文件与工作清单：
- [x] 修改 `src/agent/contracts.ts`
  增加项目类型 `ToolCallDelta`，包含 index、可选 id、nameDelta 和 argumentsDelta。保留 Model 第三参数 onDelta，追加可选第四参数 onToolCallDelta；已有脚本模型和不观察预览的调用继续有效。
- [x] 新建 `src/agent/streaming/contracts.ts`
  定义来源身份、正文更新、完整核对、丢弃及写入关联所需的内部可选观察契约；区分生成来源、业务 operationId、stepId、messageId 与新保存/复用。只携带项目类型，不引入 LangChain 类型、公开 SSE payload 或应用 draftId；身份均由可信代码提供。观察异常不能改变模型结果或触发重复执行。
- [x] 修改 `src/infrastructure/models/chat-stream.ts`
  在已有 tool_calls 累积处交付 index 对应的工具名及参数增量，普通 content 仍走原回调。保留 finish reason、完整 JSON、调用身份及响应完整性检查；不移动或覆盖已有 usage 回调参数。预览观察异常与主解析路径隔离。
- [x] 修改 `src/infrastructure/models/chat-model.ts`
  将新增回调传给流读取器，保留取消、模型预算、usage 记录及最终 ModelAction 行为；没有回调时保持原调用方式。
- [x] 修改 `src/infrastructure/models/langchain/model.ts`
  在 asProjectModel 的 bound.stream 路径交付 tool_call_chunks，并集中提供学习引擎可复用的归一化函数。按已安装库的 chunk 语义转换 index、id、name 和 args；无法可靠识别的片段不猜测来源，完整结果仍按原规则校验。普通文本与工具参数分别交付，不重复投影。
- [x] 新建 `tests/agent/streaming/models.test.ts`
  使用本地流与脚本模型检查普通文本、只有工具参数的响应、交错工具、迟到片段及观察器抛错；覆盖 manual 与 LangChain 的单次 Model 路径，确认旧三参数模型仍可调用、最终协议检查没有放宽。
- [x] 修改 `package.json`
  在现有 npm test 路径中追加 `dist/tests/agent/streaming/*.test.js`，保留其他会话已登记的检查入口，不新增真实模型验收命令。

### AG-STREAM-02：增量读取工具根对象中的正文字符串

任务职能：从任意切分的工具参数 JSON 中正确读取目标字符串，不把其他字段或其他调用混入正文。

前置依赖：
- AG-STREAM-01：统一模型工具片段与内部观察契约。

修改范围：
- Agent 内部增量字段读取；不执行工具，不替代最终 JSON 或业务校验。

文件与工作清单：
- [x] 新建 `src/agent/streaming/tool-text-reader.ts`
  实现小型增量 JSON tokenizer，只读取根对象指定字段的字符串。识别键/值及对象、数组深度，支持任意字段顺序；嵌套同名字段与字符串里的同名文本不匹配。跨片段保留未完成的引号、反斜杠、换行转义、\uXXXX 与 Unicode 代理对，完整解码后才交付字符。
  重复目标字段、目标类型错误、解析异常或缓存超限时报告该来源不可预览；不修补残缺 JSON，不截断正式内容。单工具参数缓存和单正文分别按 128 KiB UTF-8 的内部默认上限控制，可通过内部参数调整；任务总预览上限属于应用侧。
- [x] 新建 `tests/agent/streaming/projection.test.ts`
  覆盖中文、emoji、引号和转义的不同切分位置、嵌套对象/数组、字段换序、重复键、非字符串值、不完整输入和 UTF-8 字节边界；检查异常只影响预览读取，不产生业务调用。

### AG-STREAM-03：建立共享正文投影与来源核对

任务职能：为每段允许展示的正文建立独立来源，在完整 ModelAction 返回后确认它对应的实际调用与字段值。

前置依赖：
- AG-STREAM-02：增量读取工具根对象中的正文字符串。

修改范围：
- F02 正文白名单及 F04 的 Agent 来源身份；不分配应用 draftId，不维护预览版本。

文件与工作清单：
- [x] 新建 `src/agent/streaming/reply-projector.ts`
  两种引擎共用投影器。按本次任务、运行任务、模型轮次、tool index 与字段分开管理来源；先累积工具名和参数，只在工具名确认且本次动作允许时输出 save_step.content 或 submit_evaluation.feedback。工具名前尚未归属的参数有界暂存；后续工具名或身份发生冲突时丢弃来源。
  完整 ModelAction 返回后，核对最终 callId、工具名及完整目标字符串；不一致、缺失调用或最终不是对应工具时丢弃。向聊天适配交付稳定 sourceId 及按轮次/index 确定的顺序信息；没有增量的脚本模型正常保存，不伪造生成过程。
  路由 JSON、其他工具字段、工具调用前导说明和 Runtime 最终说明不进入正文预览。正文闭合只表示读取完成，后续 schema、引用及业务校验通过并保存后才能关联正式消息。提供单来源丢弃/关闭入口，观察异常不影响执行。
- [x] 修改 `src/agent/streaming/contracts.ts`
  补足投影器使用的来源元数据与完整调用绑定结果，支持尚无 callId 的早期片段；提供独立追问的来源形式，避免 taskId 被当作唯一回复身份。
- [x] 修改 `tests/agent/streaming/projection.test.ts`
  增加多工具交错、工具名晚于参数、动作不允许、同轮讲解与题目、身份变化、最终字段不一致和普通文本过滤检查；确认每个来源独立，失败后完整工具调用仍由原执行路径处理。

## Milestone 2：两种学习引擎交付正文，并关联到确定的正式成果

阶段成果：通过脚本模型、本地业务存储与观察器，能够运行讲解、题目、实践、总结及评价反馈的生成—核对—保存链路，确认多个来源和原成果复用的关联结果。

### AG-STREAM-04：接通两种学习引擎与可信调用身份

任务职能：让 manual 与 LangChain 学习循环使用同一投影器，并把最终调用身份交给受控工具。

前置依赖：
- AG-STREAM-01：统一模型工具片段与内部观察契约。
- AG-STREAM-03：建立共享正文投影与来源核对。

修改范围：
- 学习执行循环、内部依赖注入与工具执行上下文；保持现有终止条件、工具串行执行和业务权限。

文件与工作清单：
- [x] 修改 `src/agent/runtime/runtime.ts`
  RuntimeDependencies 增加可选正文观察入口；每轮接收工具片段、调用共享投影器，完整 ModelAction 校验后绑定调用身份，执行前传入运行任务、round 与 tool index。普通 model_delta 保留原观测用途，不直接交付为聊天正文。
  沿用现有取消与截止时间检查，关闭本次调用后忽略迟到片段。工具拒绝、未执行及交付早停留下的本轮调用需关闭对应来源；只处理 Agent 内部来源，不扩展外部任务终态协议。
- [x] 修改 `src/agent/engines/langchain/engine.ts`
  保留 createAgent 执行流程，从 handleLLMNewToken 第六参数 fields.chunk.message.tool_call_chunks 读取片段，使用模型适配处的归一化函数。先读取附带 chunk，再处理普通 token；空 token 的工具响应也必须交付，不能因文本为空提前返回。
- [x] 修改 `src/agent/engines/langchain/middleware.ts`
  在实际模型轮次中交付工具片段，完整 response 校验后使用同一投影器绑定 callId/index；工具执行上下文传入与 manual 一致的可信身份。沿用已有模型期限、工具 gates 和交付早停，关闭拒绝或未执行的局部来源，不用框架工具结果冒充已保存消息。
- [x] 修改 `src/agent/tools/tools.ts`
  为 ToolInvocation、ToolExecutionContext 增加所需的可信运行任务/round/index 元数据；callId 从真实 ToolCall 注入。保留既有普通调用兼容性，不要求模型提供这些字段，并将新增关联字段纳入模型不可覆盖的校验。超时、schema 校验及同步事务已提交的既有语义保持不变。
- [x] 修改 `src/agent/learning/learning-task.ts`
  从 LearningRunner 的可选观察依赖向所选引擎传递同一任务观察入口，保持无观察器的演示和业务调用可用；外部任务身份从聊天调用注入，不让模型决定。
- [x] 修改 `tests/agent/streaming/models.test.ts`
  增加两种学习引擎的实际离线执行检查，特别覆盖 LangChain 空 token 附带工具 chunk、完整调用绑定、取消后的迟到片段与回调抛错；确认模型和工具调用次数没有因观察失败增加。
- [x] 修改 `tests/agent/streaming/projection.test.ts`
  通过两种引擎检查同轮多个来源、无预览的普通执行说明，以及保存题目后提前完成时其余调用的来源关闭；不扩展为 HTTP/SSE 或 UI 验收。

### AG-STREAM-05：关联实际写入结果与原成果复用

任务职能：把每个学习正文来源关联到对应业务操作和确切助手消息，复用成果时收束当前重复来源。

前置依赖：
- AG-STREAM-04：接通两种学习引擎与可信调用身份。

修改范围：
- F04 的学习工具、Agent 聊天写适配及成果关联；不修改业务输入指纹、事务或应用/API 实现。

文件与工作清单：
- [x] 新建 `src/agent/streaming/write-association.ts`
  提供任务内最小关联辅助函数，登记“生成来源 → 实际业务 operationId/原 stepId → 预计成果类型”，并接收保存或复用结果。通过业务写返回的 step、messages 及受控查询取得的 links/artifacts 确认准确 messageId；步骤正文匹配 step 关系，答案反馈匹配 evaluation 关系，评价返回的原题和用户答案不作为反馈提交。
  原成果复用按原 operationId，或 sessionId、原 stepId 与关联类型查找；不按正文相等、最新消息或本任务全部成果猜测。对可能重放的写入，在保存前按已登记操作核对既存成果；不能只凭返回的 messages 或首次 artifacts.usage 判断本次新建，因为幂等重放可能返回首次结果。查询需要翻页时按明确关联查找，不用第一屏缺失推断成果不存在。无法确认时只丢弃预览，保留正常保存/展示；不重新执行写入，也不改旧消息 origin。
- [x] 修改 `src/agent/tools/learning-tools.ts`
  增加内部可选写入观察入口，在实际保存前登记可信来源、实际 operationId 和内容类型，保存后报告 stepId。保留当前业务 operationId 生成规则，不把 sourceId/draftId 加入模型参数、业务写入或 memo 指纹。
  memo 条目除 ToolResult 外，保存首次实际 operationId、stepId 和成果类型；命中时报告原关联及 reused，不按已经变化的 nextSequence 推算。submit_evaluation 已保存分支单独报告原 submission.stepId 的评价复用，不绕过来源收束；取不到原 operationId 时使用原 stepId 与 evaluation link，不拼接当前请求冒充原操作。保留不同答案冲突规则。
- [x] 修改 `src/agent/learning/learning-task.ts`
  将同一来源/写入观察对象传给学习工具与引擎；已保存评价或当前待答题直接展示的分支保持现有行为，不再启动模型生成已保存成果。
- [x] 修改 `src/agent/chat/tools.ts`
  保留 appendStep、submitEvaluation 返回的完整 step/messages，向关联辅助函数报告确切成果，再向学习能力返回现有 step 类型。查询已有成果仅使用 ChatBusiness 的受控能力；业务事务成功后才交付消息关联。memo/已评价分支没有调用写适配时，也能消费复用通知查回原成果。
- [x] 修改 `src/agent/chat/runner.ts`
  在外部 task 与内部 LearningRunner 之间建立本次观察对象，接通应用已经提供的可选 hooks.preview、hooks.discardPreview 及 hooks.saved({ sourceId, messageId })。新保存交付确切消息关联；复用旧成果丢弃当前重复预览并沿用既有成果展示。没有可选 hooks 时正常完成原执行，不在本任务修改 ExecutionHooks、应用缓存或 SSE。
- [x] 修改 `src/agent/streaming/reply-projector.ts`
  接收已确认保存、复用、工具拒绝和未执行结果，关闭对应来源；预览提取或关联失败不会阻止原业务保存。避免已关闭来源被后续片段重新打开。
- [x] 新建 `tests/agent/streaming/association.test.ts`
  用真实本地业务能力及两种脚本引擎检查讲解/题目分别关联、评价只关联反馈、保存前无正式消息、memo 在 nextSequence 变化后复用、已保存评价复用及同 operationId 重放。检查没有重复写入、错误替换或旧 origin 改写；这些只验证 Agent 交付，不实现跨任务重试策略。

## Milestone 3：独立追问也具备相同的正文与保存交付

阶段成果：在原题待回答等现有场景下，可以用本地观察器逐步接收追问正文，完整后取得正式 messageId 与引用，学习状态保持既有只读语义。接入真实 UI 仍由应用/API 和 UI 会话完成。

### AG-STREAM-06：为独立追问接通正文观察和保存关联

任务职能：仅在 follow_up 模型生成时交付普通正文，完整合法回复保存后关联确切助手消息。

前置依赖：
- AG-STREAM-05：关联实际写入结果与原成果复用。

修改范围：
- F03 追问调用与 F04 的独立来源关联；不改变自然语言路由、Evidence 选择或学习状态规则。

文件与工作清单：
- [x] 修改 `src/agent/chat/routing/router.ts`
  为 callChatModel 在现有参数之后增加可选普通正文观察回调，传给 Model 第三参数。回调只接受调用有效期内的片段，隔离观察异常；沿用取消、超时、上下文预算与模型错误分类。routeChat 不传回调，路由 JSON 不进入预览。
- [x] 修改 `src/agent/chat/runner.ts`
  follow_up 在完整 Evidence 选择结束后建立独立调用来源，传入正文回调并沿用同一关联辅助函数。完整 ModelAction 必须是非空 final 回复，核对最终正文后才按原 saveReply 路径保存全文与选定引用；保留 appendAssistant 返回的确切 messageId 后再交付保存关联。
  不在预览中提前发布正式引用，不把追问当作提交答案或新教学步骤。澄清、无证据、预算说明及默认时长说明继续整条保存，不伪造分段生成。生成非法、调用失效或已有回复直接复用时关闭当前来源；只提供内部通知，外层任务收尾继续由其他功能负责。
- [x] 修改 `src/agent/streaming/write-association.ts`
  支持追问 appendAssistant 直接返回的助手消息，沿用现有 operationId；将独立来源关联到该结果，不通过学习 step 查找，不把预览身份写入持久输入。
- [x] 新建 `tests/agent/streaming/follow-up.test.ts`
  通过 manual 与 LangChain 单次 Model 接口检查路由无预览、追问逐段正文、全文一致性、保存后引用及确切 messageId、取消后的片段忽略、观察器抛错和无证据整条回复。检查待答题与学习状态未因追问改变，已保存回复展示不重复生成。

## 与其他会话的交接

Agent 交付 sourceId、稳定 order 与当前完整正文；正式保存后交付确定的 sourceId/messageId，复用或不能展示时交付对应来源丢弃通知。应用负责 draftId、节流、缓存、版本和公开事件；这里不拆这些配套任务。

当前工作区已出现应用侧可选 preview/discardPreview hooks 和带来源的 saved hook。本清单只消费这些接口；实施前核对它们最终合并的签名。应用尚未接入时，各 Milestone 可用本地观察器检查，不能把 Agent 局部完成宣称为整个 UI 流式链路完成。

业务继续拥有正式内容、引用校验、原子保存和幂等。Agent 不提交半成品、不提前把预览当作正式消息、不为预览新增数据库字段。遇到真实业务契约缺口时记录具体缺口交给对应会话，不将业务改造扩入本清单。

清单中的复用、取消和局部关闭是 F01–F04 必需的内部正确性约束；不包含 F10–F12 的全任务收尾、SSE 断线、服务重启或跨任务重试方案。

## 实施记录

AG-STREAM-01–06 均已完成，工作项按实际实现勾选。本次只修改 Agent、模型适配、对应检查与测试入口；应用/HTTP/SSE/业务/UI 实现继续由各自会话负责。

- 两种适配器分别交付普通文本和工具参数片段；LangChain 在完整返回边界严格累计原始片段、拼接工具名并执行 JSON.parse，避免 SDK 的部分 JSON 修复让残缺参数进入工具执行。
- 两种学习引擎共用增量读取与投影规则；预览只来自允许的 content/feedback，完整结果核对后才绑定可信调用身份。观察异常、预览超限、调用失败或未执行只收束对应来源。
- 写入关联按实际 operationId、sessionId、stepId 和 step/evaluation 关系定位正式消息。memo 保存首次成果关联；已评价分支可跨历史分页找回原反馈，复用只为当前请求/任务建立确定的成果链接，不修改旧 origin。
- 独立追问只在 follow_up 阶段观察正文，保存完整回复与选定 Evidence 后交付 messageId；路由和代码生成的说明不伪造预览，超时/取消后忽略迟到片段。
- 实施时另补 `tests/agent/runtime.test.ts`、`tests/agent/langchain/engine.test.ts` 的引擎局部检查；新增 `tests/agent/streaming/support/fixtures.ts` 提供临时 SQLite 和标准模型流模拟。每次模拟响应具有独立消息 ID，同一响应的片段保持相同 ID，符合框架消息历史语义。
- 已通过 npm run typecheck、npm run format:check、npm test；完整工作区回归 346/346 通过。全部使用离线模型、本地业务数据或本地 HTTP，未调用真实供应商。

以上结果确认 Agent 交付及当前工作区回归，不代表真实模型教学质量或独立 UI 工程已经验收完成。
