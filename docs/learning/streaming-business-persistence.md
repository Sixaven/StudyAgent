# 流式回复 F07：业务保存与正式消息定位

本说明固化业务层的完整提交约定，对应 [业务任务清单](../tasks/streaming/streaming-response-business-tasks.md)。实际检查见 [F07 验收记录](../acceptance/streaming-business-acceptance.md)。内容来自本会话对本地 `docs/business-layer-usage.md` 的 F07 补充，单独纳入版本控制，不包含旧说明的其他内容。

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

本说明仅覆盖 F07 业务边界，不定义预览缓存、SSE、停止或 UI 展示协议；不新增业务接口、数据库结构或跨层任务。
