# 业务层使用说明

完整目录说明见 [项目导航](../README.md)。源码按职责分层，脚本位于 `scripts/demo/`、`scripts/operations/` 和 `scripts/acceptance/`，npm 命令名称保持不变。

从项目根目录运行。当前运行基线为 Node 22.17+（22.x）与 TypeScript，SQLite 使用 Node 内置驱动；仍会出现实验性提示。

## 本地入口

```sh
npm ci
npm test
npm run business:demo
npm run business:acceptance
```

`business:demo` 使用明确标注的本地固定资料，无网络依赖。`business:acceptance` 读取真实 OpenAI Agents Python 官方 Release，通过采集、发布、检索、保存引用、评价、结算、版本切换和重启历史读取完成阶段验收。两者每次创建独立临时目录，输出 database 路径，保留结果供检查，不修改正常用户数据库。

两个入口中的新版正文均为**本地模拟更新**，并非官方新发布内容；学习评价也由固定结构化输入提供，不调用模型。不依赖上游恰好发生更新才能验证旧引用稳定性。真实模式需要最近 30 天内存在可发布条目，网络失败会明确失败，不降级冒充真实验收成功。

## 集成入口与边界

```ts
import { openBusinessSystem } from './src/bootstrap/business.js';

const app = openBusinessSystem();
try {
  const evidence = app.knowledge.query.query({
    requestId: 'request-1', query: 'agent', intent: 'learning',
  });
  // app.learning exposes topics/sessions/steps/reviews/completion/context.
  // A trusted request handler supplies userId, sessionId and operationId.
} finally {
  await app.close();
}
```

| 入口 | 调用方与职责 |
|---|---|
| `learning` | 学习动作服务；管理主题、会话、步骤、复习、结算及范围限定的上下文读取 |
| `knowledge.query` | 上层检索入口，返回 Evidence 或明确的无证据/不可用状态 |
| `management.publish` | 仅采集或管理脚本发布完整资料；不能注册为模型工具 |
| `management.history` | 管理侧按不可变版本读取原文和切块，不返回原始文件路径 |
| `ingestion.run` | 管理侧采集，支持 sourceId、itemKey、retryFailed、dueOnly、signal |
| `close` | 可重复调用的异步关闭；取消并等待已开始的采集完成最终记录，再关闭共享数据库 |

入口共用一个 SQLite 连接，支持 `:memory:`；事务由服务内部协调。关闭前上层应停止接收新的用户动作；关闭开始后拒绝新采集。提供 config、sources、clock、ids、events、http、sleeper 注入。学习层的 `createLearningServices` 可注入学习存储、主题存储和 ReferenceValidator；这是底层组装接口，不是用户请求接口。

原有 `openBusiness` 是兼容的独立学习入口，只校验引用结构；需要真实来源校验时使用 `openBusinessSystem`。独立 `createKnowledge` 和 `createIngestion` 仍可使用，各自关闭自有连接；内部注入数据库时由外层统一拥有关闭权。

公开类型从 `business/learning/index.ts`、`business/knowledge/index.ts`、`business/ingestion/index.ts` 获取，不把 SQLite 表、事务和驱动类型暴露给 Agent。调用方必须依据可信用户动作决定工具集，不把整个 app 对象直接交给模型。

## 引用保存与历史

`learning.steps.append` 接收完整 Evidence，最多 5 条。统一入口验证版本存在、切块属于该版本，且原文、标题、链接、日期、来源类型、区间和章节路径与发布记录一致；不一致返回 invalid_input，步骤与操作记录回滚。

Evidence 按快照保存。`context.getReferences(userId, sessionId, {offset, limit})` 按学习步骤分页，返回每步引用及 scope/stateVersion；offset 非负、limit 为 1–100，校验会话归属。`getSteps` 可回顾完整教学内容。当前版本变化不会改写这些记录，历史读取不重新执行检索。

业务层验证“证据来自真实已发布记录”；是否确实来自当前 Agent 任务的某次检索，由后续工具层依据实际返回的 Evidence 集合校验，不能仅凭模型传入 URL 判断。

## 持续聊天持久化（业务 M6）

`openBusinessSystem().learning` 和兼容的 `openBusiness()` 均新增 `chat`、`chatLearning`、`chatTransactions`。前者使用真实 ReferenceValidator；后者仍只校验引用结构。底层 `createLearningServices` 仅组装原学习规则，用于替身或历史数据准备，不是完整聊天入口。

```ts
const learning = app.learning;
const chat = learning.chat.getOrCreate('local-user');
const scope = { userId: 'local-user', chatId: chat.id };

// 这里只展示独立业务保存。HTTP 接受还须采用下方的共享事务协议。
const accepted = learning.chat.appendUser({
  ...scope,
  operationId: 'send-1',
  requestId: 'request-1',
  taskId: 'external-task-1',
  content: '  原始答案\n',
});

// 模型评价发生在消息提交之后；失败时 accepted 不会被撤销。
const result = learning.chatLearning.submitEvaluation({
  ...scope,
  sessionId, // 可信编排绑定的原会话和原题，不取“当前最新题”替代。
  stepId,
  operationId: 'evaluate-1',
  acceptedUserMessageId: accepted.id,
  evaluation: { result: 'correct', feedback: '保存的正式反馈' },
  requestId: 'request-1',
  taskId: 'external-task-1',
});

const history = learning.chat.getMessages({ ...scope, limit: 50 });
const saved = learning.chat.getArtifacts({
  ...scope,
  key: { kind: 'task', id: 'external-task-1' },
});
```

`chatLearning.appendStep` 接收原步骤参数，加 chatId、可选初始关联标识及 acceptedUserMessageId，返回 step、messages、chatVersion、stateVersion。`submitEvaluation` 从已保存用户消息读取原文，不再接收另一份 answer。评价正文直接投影为正式消息，不新增相同 feedback 步骤；相同已提交答案返回原评价，不覆盖模型后来给出的不同评价。不同答案精确冲突，已保存的新用户输入仍保留。

`chat.appendAssistant` 用于追问解释、无会话澄清等独立完整回复，接收 references 及可选 context `{sessionId, stepId?}`，不推进学习状态。新用户输入上限为 2000 Unicode 码点，不 trim 或改换行；该上限不施加于旧答案回填。正式消息不提供编辑/删除接口。

`getMessages` 缺省取最新 50 条、页内升序；将返回的非空 nextBeforeSequence 传给下一页 beforeSequence。limit 为 1–100，不透明 HTTP cursor 由 API 编解码。消息包含 origin（kind、可空 requestId/taskId/draftId）、references，关系单独放在 links；DTO 适配负责 messageId 字段映射和 Citation 标签，不要求客户端直接使用业务类型。chatVersion 是聊天快照版本，不能与学习 stateVersion 或外部 task revision 比较。

`getArtifacts` 接受 request/task key，或 `{kind:'operation', resourceId, action, operationId}`，返回消息、学习关系、创建/引用关系。`linkArtifacts` 为 display/retry 幂等引用已有 messageIds，不复制正文或改写 origin。新请求真正再次发送相同文字可以产生新用户消息，但不会重复创建学习答案或评价。

聊天学习写入的消息操作按原业务作用域及外部 requestId/taskId 区分。新重试任务可以携带原 operationId 和完全相同的业务输入，复用原事实并增加关联；不能用相同业务 operationId 换一份评价。只需展示时优先读取成果并 linkArtifacts，不再次评价。

### 与服务端共同接受输入

可信服务端使用 `learning.chatTransactions.run(createParticipant, callback)`。createParticipant 接收同一个 SqliteDatabase，只用于组装服务端自己的同步请求/任务存储；callback 得到业务 LearningWork 和受有效期保护的服务端参与者。参与者仅暴露同步方法，不在构造或方法里启动网络、模型、异步写入或另一个事务。

在 callback 内通过 `chatTransactions.appendUser(work, input)` 保存输入，同时写请求指纹与外部任务登记。查重先于 busy，整个事务失败则全回滚；不要调用会自行开启事务的 `chat.appendUser`。返回后才能通知 UI/启动模型。GET 快照可以同理组合 `chatTransactions.getMessages/getArtifacts` 与服务端任务查询，避免跨时刻拼接。

示例见 `scripts/support/chat/acceptance-fixture.ts`：其中 demo_requests/demo_tasks 只是事务协作样例，不是生产 API 的请求状态机。真实 HTTP 接受、停止、重试后继、启动核对和 SSE 仍由后续 API 配套实现；不能把这个参与者或整个 learning 对象注册为模型工具。

### 升级与历史兼容

升级前停止写入并正常关闭应用，备份数据库文件（若另行启用了 WAL，先完成 checkpoint，或使用完整 SQLite 备份流程，不能只拷贝活跃主文件）。新入口按顺序执行 004-chat 结构迁移及一次事务内回填，成功前不暴露服务。失败会关闭连接：数据回填全部回滚，已完成的结构迁移可保留；修正失败原因后重新启动，来源唯一键和完成标记保证不重复。部署回退时使用备份和旧程序，不把新库交给旧代码继续写。

旧库按 session(startedAt,id)、步骤 sequence 展开请求、步骤、答案、评价；保留原时间、长答案、引用快照及所有学习事实。这个顺序是重建顺序，不声称是真实跨会话聊天时间线。旧业务 operation 的关联可以读取；不存在的 HTTP requestId/taskId 保留 null，不创建虚假外部任务，旧失败输入和追问无法找回。旧数据中已有的重复反馈步骤不按文字擅自删除。

旧 steps.append/submit 在正常打开入口也原子生成消息，参数、返回结构及业务操作指纹不变。本地来源没有请求标识；旧 submit 只能在评价提交时同步生成答案消息，不能替代接受即保存。新本地会话的 originalRequest 在首次步骤投影时形成消息；UI 应先保存实际用户消息，再用 acceptedUserMessageId 建立会话/步骤上下文关系。

运行 `npm run chat:demo` 检查接受回滚、请求重放、追问、正式反馈与文件库重启恢复；每次使用独立临时数据库并输出路径，不触碰正常 var 数据。完整旧库回填、故障注入和真实引用检查见 `tests/integration/chat-persistence.test.ts`，由 `npm test` 执行。阶段记录见 [业务 M6 验收](./acceptance/business-milestone-6-acceptance.md)。

## 配置、运行和错误

正常数据默认保存在 `var/studyagent.sqlite` 与 `var/raw/`。可配置 `STUDY_DATABASE_PATH`、`STUDY_RAW_FILES_PATH`、`STUDY_SQLITE_BUSY_TIMEOUT_MS`（默认 5000）。来源文件为 `config/sources.json`，管理入口可注入经校验的来源列表；配置更新后重建实例生效。

定时采集使用 `npm run ingest -- schedule`，按 Ctrl+C 停止；一次采集、定向重跑、状态查询及来源限制见 [Milestone 4 验收记录](./acceptance/milestone-4-acceptance.md)。HTTP 默认直连；本阶段真实验收只证明被执行的 Release 来源，未宣称 RSS 网络可用性已恢复。

学习操作错误通过 BusinessError.code 区分 invalid_input、not_found、conflict、unavailable 等。检索结果 found/no_evidence/unavailable 保持不同语义，非法查询参数直接拒绝；发布结果为 published/unchanged/invalid_input/unavailable。上层按状态生成提示，不泄漏 SQL 或原始驱动错误，也不将 unavailable 解释为没有资料。
