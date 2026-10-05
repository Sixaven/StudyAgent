# 流式回复：业务层任务清单

2026-10-04。状态：BIZ-STREAM-01、BIZ-STREAM-02 已完成，F07 业务阶段检查通过。实际结果见 [验收记录](../../acceptance/streaming-business-acceptance.md)。

2026-10-05 复查：类型检查、全项目格式检查和 npm test 均通过，346 项检查全部成功，包含 F07 的 7 项业务检查；未发现新增业务缺口。

依据：[流式回复技术方案](./streaming-response-design.md)第 10 节 F07；格式遵循 [Task 编写约定](../task-format.md)。工程根目录：`D:/VsCode/Project/StudyAgent`，文件工作项以此为基准。

## 范围

本清单只处理 F07：正式内容校验和原子保存。F05、F06、F10 等跨层功能整项排除；F12、F13 中的业务配合也不另拆功能任务。任务内核对的操作重放与故障回滚，仅证明 F07 现有业务保存契约，不承担外层重试、停止、事件或联合验收流程。

流式正文在完整生成并通过校验后，仍调用现有业务写入入口。预览片段不写入业务库，不推进学习事实，不成为提交成功依据。校验分属现有层级：业务继续负责学习状态、评价结构、引用和操作冲突；模型协议与工具 schema 由 Agent 校验。

## 当前能力与复用结论

拆分时核对了当前源码、公开组装入口及现有检查用例；本轮已完成以下任务，新增 7 项及既有 26 项业务检查通过，实际结果见 [F07 业务验收记录](../../acceptance/streaming-business-acceptance.md)。业务 M6 已实现，不能继续按旧规划把消息持久化列为新增工作。

| F07 要求 | 当前依据 | 本轮处理 |
| --- | --- | --- |
| 独立回复完整保存 | `MessageService.appendAssistant` 返回正式 ChatMessage，引用、上下文与成果关系同事务写入 | 复用 |
| 步骤与消息原子保存 | `LearningMessageService.appendStep` 使用同步 UnitOfWork，共同保存步骤、状态、操作记录和消息关系 | 复用 |
| 评价形成正式反馈 | `submitEvaluation` 读取已保存用户原文，反馈来源为实际保存的 evaluation.feedback，不额外创建同文步骤 | 复用 |
| 明确正式消息身份 | `MessageLink.kind` 区分 step/answer/evaluation；公开 `chat.getArtifacts` 返回 messages、artifacts 和 links | 固化精确读取约定 |
| 保存失败共同回滚 | SQLite 事务异常回滚；现有聊天集成用例已注入步骤消息和评价反馈写入失败 | 复用已有覆盖，补最后关联写入失败的检查 |
| 提交后外部失败保留成果 | 业务同步提交后返回；演示已有提交后模型失败与重启读取场景 | 补返回后观察失败的独立业务检查 |
| 重复操作与历史引用 | 现有操作指纹、来源唯一键、原答案精确比较及 Evidence 快照；聊天集成用例已有相应覆盖 | 复用，按正式关系核对身份 |

当前学习写入返回 `{ step, messages, chatVersion, stateVersion }`，其中 messages 不直接标注每条消息的用途。现有公开成果查询已经补足这项信息，因此本轮没有确定的生产代码或数据库结构扩展任务。

正式消息的确定读取方式如下。所有操作均在可信 userId/chatId 范围内查询。

| 写入入口 | 成果查询 key | 确定消息的条件 |
| --- | --- | --- |
| `chat.appendAssistant` | 无需额外查询即可获得返回消息的 id；恢复时可按其 append_assistant 操作查询 | 返回的完整 ChatMessage 就是正式回复 |
| `chatLearning.appendStep` | `{ kind: 'operation', resourceId: sessionId, action: 'append_step', operationId }` | links 中 sessionId、返回 step.id 与 kind='step' 对应的 messageId |
| `chatLearning.submitEvaluation` | `{ kind: 'operation', resourceId: stepId, action: 'submit_answer', operationId }` | links 中 sessionId、原 stepId 与 kind='evaluation' 对应的 messageId |

按确定的 messageId 从成果查询返回的 messages 取正文。不能按正文相同、数组位置、role='assistant' 或最新一条消息识别反馈；评价成果中也可能有原题消息。业务 Message.id 到 DTO messageId 的映射及预览替换由其他层处理。

操作 key 使用调用方保存的原始业务 operationId，不能拿新生成的模型 callId 代替。重放命中时仍按原业务关系核对消息；读取操作成果不重新评价、不新建气泡，也不改变旧消息 origin。

## Milestone：F07 的业务保存契约可直接复用

阶段成果：三个完整写入口具有清晰的正式消息定位约定；真实 SQLite 下验证提交前故障不会留下部分学习事实、消息或关系，提交后观察失败不会撤销正式成果。对应技术方案 M3 的业务核对，能够独立执行，不依赖预览缓存、SSE 或 UI 已完成。

阶段完成以业务契约说明与实际检查记录为依据。覆盖精确消息定位、最后关系写入失败、提交后读取恢复，并复用现有答案冲突、幂等及引用隔离检查；本阶段不表示流式展示或跨层联调完成。

### BIZ-STREAM-01：固化正式保存与消息定位约定

任务职能：让调用方通过现有业务入口和确定的业务关系识别正式回复，明确完整内容的提交边界。

前置依赖：
- 无；所需消息服务、学习写服务及成果查询已实现。

修改范围：
- 业务公开接口的使用说明；现有写入返回与成果查询组合已满足要求。

文件与工作清单：
- [x] 修改 `docs/business-layer-usage.md`
  在聊天业务入口说明中补充 F07 的完整提交约定：appendAssistant 直接返回正式消息；appendStep 和 submitEvaluation 通过完整 operation key、sessionId/stepId 与 MessageLink.kind 定位对应消息。写明消息集合不等于单条反馈，不按正文或顺序猜测身份；反馈始终来自已保存评价。
- [x] 修改 `docs/business-layer-usage.md`
  说明事务提交与外部观察的边界：业务只接收完整输入；同步返回后才进行外部通知，通知异常不能补偿删除已提交消息。临时预览身份不加入本次业务输入或指纹；现有可选 draftId 保持原有契约，本次流式预览不使用它。
- [x] 新建 `docs/learning/streaming-business-persistence.md`
  将上述 F07 使用约定单独保存并纳入 Git，避免遗漏在被忽略的旧使用说明中；保留原说明的其他内容。正式保存约定见 [F07 业务保存说明](../../learning/streaming-business-persistence.md)。

### BIZ-STREAM-02：补齐正式提交的关系与故障检查

任务职能：证明业务保存结果可被精确读取，提交前后故障均保持正确的学习事实和正式消息。

前置依赖：
- BIZ-STREAM-01：固化正式保存与消息定位约定。

修改范围：
- 真实 SQLite 下的 F07 业务检查及阶段记录，复用现有服务和端口。

文件与工作清单：
- [x] 新建 `tests/streaming/business-persistence.test.ts`
  建立独立临时数据库，仅调用业务公开保存与读取入口。构造正文相同但业务关系不同的消息，通过原操作作用域和 step/evaluation 关系定位唯一正式回复，覆盖首次提交、原参数重放及文件库重开；不以文本或 messages 下标断言身份。
- [x] 新建 `tests/streaming/business-persistence.test.ts`
  在 chat_artifact_links 的写入阶段注入故障，覆盖独立助手回复、步骤和评价三条写入路径。检查本次消息、关系、操作记录、聊天序号/版本和适用的学习状态一同回滚；已接受用户消息及此前提交的内容保持原样。解除故障后用原输入再次执行应能成功，不能残留阻止重放的操作记录。
- [x] 新建 `tests/streaming/business-persistence.test.ts`
  在业务调用已返回后，用调用方的本地观察函数抛错，随后按原操作关系读取并重开文件库核对正式内容、messageId 和 origin；原参数再次提交返回原成果。该观察函数只是检查中的调用方，不新增业务通知机制或实现 SSE。
- [x] 新建 `docs/acceptance/streaming-business-acceptance.md`
  实际执行后记录 F07 检查结果、复用的原聊天集成检查、正式消息定位方式及未覆盖的跨层范围。当前 npm test 已包含 dist/tests/streaming/*.test.js，新增文件可沿用该入口；实施时核对构建后的用例确实执行。没有执行前不写“通过”。
- [x] 修改 `docs/tasks/streaming/streaming-response-business-tasks.md`
  按实际完成情况勾选工作项，补充阶段记录链接；文档编写不代表上述检查已执行。

## 实施期间的缺口处理

若业务检查发现当前实现违反上述已有契约，先记录具体输入、故障点及违反的约束，再在本清单补充最小修复工作项。不能仅因使用流式输出而新增业务字段或表。

当前不要求增加 links 或 feedbackMessageId 到写入返回。若后续明确要求一次写入返回即可识别消息，需另行形成具体契约变更任务，并处理 chat_operations 中已缓存的旧返回 JSON；不能只修改 result() 后假定旧操作重放具备新字段。

本文件、F07 验收记录和独立使用说明已单独纳入 Git，docs 目录的默认忽略规则保持不变；本次不新增 README 公共链接，不修改统一方案或其他层任务。
