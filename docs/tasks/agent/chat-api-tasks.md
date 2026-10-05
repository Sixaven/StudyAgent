# 聊天编排与 API 对接任务

2026-09-06 建立；2026-10-04 核对状态：M5–M7 已完成服务端交付。HarmonyOS API 20 模拟器已完成脚本模型与真实 HTTP/SSE、SQLite 的联调，见 [UI M4 验收](../../acceptance/ui-milestone-4-acceptance.md)；真实模型端到端教学质量与真机验证仍待验收。依据 [UI/API v0.3](../ui/ui-api-contract-draft.md)、[Agent 已有任务](./agent-layer-tasks.md)及 [业务 M6](../business/chat-persistence-tasks.md)。沿用 [任务格式](../task-format.md)，不修改原 Agent M1–M4 的编号和完成记录。

## 工程、范围与实现约定

所有工作项相对 `D:\VsCode\Project\StudyAgent`。UI 工程 `D:\Harmony\Project\StudyAgent` 由 UI 清单管理，本清单不修改 ArkTS。当前已具备 Agent 学习循环、真实 SQLite 接入，以及业务聊天消息、原子成果关联和历史迁移；这些不重复实现。新增的请求任务表是应用执行记录，不是另一套学习事实。

采用单 Node 进程、内置 node:http、现有 SQLite 和模型适配器，不增加 Web 框架、队列、SSE 日志存储或分布式协调。首版只输出进展和完整已保存消息；不实现逐字气泡、行内引用或消息编辑。所有 API 以 `/api/v1` 为前缀，userId 来自服务端单用户配置。

应用层负责跨 Agent/业务的请求生命周期，Agent 负责自然语言与教学，HTTP 只解析和映射协议。新增 `src/application/chat/` 的少量文件隔离这些职责，不让 Runtime 直接处理 HTTP 或 SQL。原 `src/bootstrap/chat/index.ts` 仍是业务组装入口。

```text
src/application/chat/
  contracts.ts                  请求、外部任务、解析目标与执行结果
  ports.ts                      请求任务存储及业务事务协作边界
  services/
    queries.ts                  一致快照和原任务成果读取
    acceptance.ts               接受消息、去重、登记与派发
    execution.ts                执行、产物核对和终态收尾
    lifecycle.ts                停止、重试与启动核对
src/agent/chat/
  contracts.ts                  受限聊天意图与可信执行输入
  router.ts                     text 到明确意图
  runner.ts                     学习、追问和独立回复编排
  tools.ts                      聊天专用持久化工具接入
src/infrastructure/http/chat/
  dto.ts                        DTO、错误和分页游标映射
  server.ts                     HTTP 路由及请求校验
  events.ts                     SSE 订阅和公共事件发布
src/infrastructure/sqlite/chat-api/
  task-store.ts                 请求索引、外部任务及聊天指针
src/infrastructure/sqlite/schema/
  005-chat-api.ts               新增应用记录迁移
src/bootstrap/chat/
  api.ts                        API 应用与业务、模型的组装
scripts/operations/
  chat-server.ts                服务启动入口
tests/integration/chat-api/
  reading.test.ts                读取、DTO、存储与版本
  acceptance.test.ts             接受、回复及原子性
  events.test.ts                 SSE 与终态
  lifecycle.test.ts              停止、重试和重启
tests/agent/chat/
  routing.test.ts                路由与聊天行为
docs/chat-api-usage.md           实际启动、接口和联调说明
```

目录只在实施相应任务时创建。schema 的有序迁移文件属于合理同类文件例外，不重排旧迁移。若实施时 005 已被其他变更占用，采用下一迁移号并同步清单。新子目录测试必须加入现有 npm test 的显式匹配；保留原有测试、格式化和 NodeNext 配置。

## Milestone 5：启动真实聊天读取与查询服务

阶段成果：真实 SQLite 下可加载聊天、历史分页及查询请求/任务。空库合法返回空状态，未知请求/任务返回 404；本阶段尚不开放发送，不伪造运行任务或回复。UI 可以先验证读取，完整“读取/接受/查询”交付由 M6 完成。

### AG-API-01：落实公开 DTO 和应用契约

任务职能：把 v0.3 转成服务端可执行的数据与边界定义。

前置依赖：
- BIZ-CHAT-01：确定消息与成果关联契约。

修改范围：
- 协议映射和应用类型，不新增学习领域对象。

文件与工作清单：
- [x] 新建 `src/application/chat/contracts.ts`、`src/application/chat/ports.ts`
  定义外部任务、请求 kind、原用户消息、可信解析动作及目标、最新任务/当前会话指针和重试后继；外部 taskId 与 runtimeTaskId 区分。声明同一事务的读写参与者，事务接口不向 Agent 暴露驱动。
- [x] 新建 `src/infrastructure/http/chat/dto.ts`
  定义 ChatMessage、TaskSnapshot 和统一错误/响应外壳。业务 origin.kind 的 interaction 映射为 interactive，legacy/local 原样映射；展开可空初始归属。Citation 从原 Evidence 映射为消息内稳定 ID，不添加行内标记。游标绑定聊天和 beforeSequence，校验格式、范围及作用域。
- [x] 修改 `docs/tasks/agent/agent-contracts.md`
  链接 v0.3，记录内部/外部任务及消息类型映射；首版 previews=[]、draftId=null，phase 仅 processing/searching/saving，错误详情支持 existingTaskId。协议字段不反向污染 Runtime 类型。

### AG-API-02：持久化外部请求与任务

任务职能：让请求去重和任务状态在进程退出后仍可查询。

前置依赖：
- AG-API-01：落实公开 DTO 和应用契约。
- BIZ-CHAT-03：提供可组合的同步事务边界。

修改范围：
- 应用执行记录存储，与业务消息共用连接和短事务，不保存模型循环。

文件与工作清单：
- [x] 新建 `src/infrastructure/sqlite/schema/005-chat-api.ts`
  建立请求指纹、任务摘要和聊天执行指针；唯一约束保护用户/聊天 requestId、单聊天活跃任务及唯一直接重试后继。保存原输入、已校验动作目标及关联，终态不因资格变化改写；revision 在可观察状态变化时递增。
- [x] 新建 `src/infrastructure/sqlite/chat-api/task-store.ts`
  实现事务参与者，复用现有 chatTransactions.run 的同连接协调，禁止嵌套 BEGIN 或事务中 await。请求指纹覆盖 HTTP 操作、目标及原始正文；操作结果记录只引用业务消息/ArtifactLink，不复制正式消息正文为新真源。
- [x] 修改 `src/infrastructure/sqlite/connection/migrations.ts`
  注册新迁移，保留 001–004 的内容和顺序；不操作日常 var 数据作为测试。
- [x] 新建 `tests/integration/chat-api/reading.test.ts`；修改 `package.json`
  检查请求冲突、持久版本、唯一后继及事务失败回滚；将 tests/integration/chat-api/*.test.js 纳入编译后测试匹配，保留原有匹配。

### AG-API-03：提供真实读取接口与启动入口

任务职能：让客户端通过 HTTP 读取真实聊天和请求任务快照。

前置依赖：
- AG-API-02：持久化外部请求与任务。
- BIZ-CHAT-07：组装业务入口并交付事务协作样例。

修改范围：
- 读取服务、HTTP 与资源组装；不实现模型路由。

文件与工作清单：
- [x] 新建 `src/application/chat/services/queries.ts`
  在同一短读取边界组合消息、activeTask、latestTask；按原任务 ArtifactLink 收集已创建/复用消息并去重，保留消息初始归属。实现请求查询及任务快照，不用 currentStep 替代聊天历史，不在无变化 GET 上增加 revision。
- [x] 新建 `src/infrastructure/http/chat/server.ts`
  实现 GET /chat、GET /chat/messages、GET /chat/requests/{requestId}、GET /tasks/{taskId}，按契约返回 data 或错误；明确未知路由/方法处理。只映射请求，不读取 SQL 或调用模型。
- [x] 新建 `src/bootstrap/chat/api.ts`、`scripts/operations/chat-server.ts`
  复用 openBusinessSystem 和请求事务参与者，统一拥有连接关闭权。默认 host=127.0.0.1、port=3000，支持显式 host/port/userId/隔离数据位置；真实模式读取现有模型配置，未配置时不假装已能生成回复。M5 仅开放读取，已存在遗留活跃记录时须提示初始化未完成，M7 补齐核对后才允许写入口启动。
- [x] 新建 `docs/chat-api-usage.md`；修改 `package.json`、`README.md`
  添加 chat:serve 命令指向 dist/scripts/operations/chat-server.js，记录实际已开放接口、模式和设备访问方式；不默认开放局域网。更新目录导航，不把可运行读取等同于发送已交付。
- [x] 修改 `tests/integration/chat-api/reading.test.ts`
  通过真实本地 HTTP 检查空库、分页、origin/可空归属、未知请求、已有部分成果及一致快照，关闭连接不残留服务进程。

## Milestone 6：接受原始消息并交付完整回复

阶段成果：POST 保存用户输入和任务，Agent 处理 text 并保存真实消息；UI 可查询状态并订阅首版四类事件。脚本模型模式明确标注，只替换模型，HTTP/SQLite/业务均真实。真实模型模式单独验收，不能以协议假服务替代。

### AG-CHAT-01：建立受限自然语言路由

任务职能：把原始文字转换为可校验的学习或独立回复意图。

前置依赖：
- AG-API-01：落实公开 DTO 和应用契约。
- AG-LEARN-01：定义学习动作入口与最小业务替身。

修改范围：
- Agent 聊天输入和意图识别，不把自然语言判断放进 HTTP。

文件与工作清单：
- [x] 新建 `src/agent/chat/contracts.ts`、`src/agent/chat/router.ts`
  定义开始、继续、回答、追问、切换主题及澄清的受限输出。模型只提出意图和主题文字，用户/聊天/会话/原题标识由代码绑定；待答状态不能将所有文字当答案。不明确就澄清，不自动建主题。未提供时长默认 20 分钟并在回复说明。
- [x] 修改 `src/application/chat/contracts.ts`
  保存经校验的意图、目标 session/step 和原始消息关联，重试使用已确认目标，不再次路由原文到另一题。当前主题指针属于应用状态，不修改业务 Chat 的职责。
- [x] 新建 `tests/agent/chat/routing.test.ts`；修改 `package.json`
  覆盖明确回答、追问不提交、主题歧义和越权模型标识；新增相应 node:test 匹配。复用真实模型适配器及其取消/超时，路由调用计入外部任务预算，不另建无限识别循环。

### AG-CHAT-02：接入聊天专用写入与独立回复

任务职能：把学习结果、追问和澄清保存为可按原任务恢复的正式消息。

前置依赖：
- AG-CHAT-01：建立受限自然语言路由。
- AG-INT-03：整理完整演示与关键异常场景。
- BIZ-CHAT-07：组装业务入口并交付事务协作样例。

修改范围：
- Agent 聊天编排和受控业务映射，保留原 LearningRunner 的脚本使用方式。

文件与工作清单：
- [x] 新建 `src/agent/chat/runner.ts`、`src/agent/chat/tools.ts`
  学习动作复用既有循环，保存步骤走 chatLearning.appendStep，评价走 submitEvaluation 并传 acceptedUserMessageId 与原任务关联；答案从已保存用户消息取得。独立澄清、无证据说明和追问走 appendAssistant，不伪造会话或推进待答题。
- [x] 复用 `src/agent/learning/learning-task.ts`、`src/agent/tools/learning-tools.ts`（既有 AgentBusinessPort 已支持注入；实际不修改这两个文件）
  增加可注入的受控写入协作或复用函数，使聊天与旧学习入口共享规则；仅改接入必需部分。接入原成果查询，display 复用消息不重复气泡，反馈以已保存评价为准；引用仍只能来自可用 Evidence。
- [x] 修改 `src/bootstrap/chat/api.ts`
  注入聊天专用受控能力和模型；当前会话切换仅在对应业务操作成功后更新指针。旧会话保持可恢复，必要时中断而非自动结算；切换失败不能把指针指到不存在的会话。
- [x] 修改 `tests/agent/chat/routing.test.ts`
  检查追问保留原题、无会话澄清、主题切换、评价后生成失败保留反馈，以及内部消息与原任务的关联；正式持久化场景使用隔离 SQLite。

### AG-API-04：实现原子接受与外部任务执行

任务职能：打通真实发送、请求查询和结果查询，保证接受后输入不丢失。

前置依赖：
- AG-API-03：提供真实读取接口与启动入口。
- AG-CHAT-02：接入聊天专用写入与独立回复。

修改范围：
- 接受服务与执行收尾，业务消息和任务记录同事务。

文件与工作清单：
- [x] 新建 `src/application/chat/services/acceptance.ts`
  验证请求结构、UUID 与 2000 Unicode 码点上限，原文不 trim；同 requestId 重放先于 busy，事务内再次核对。原子保存用户消息、请求指纹、任务和 ArtifactLink、更新 latestTask 及旧 canRetry/revision；提交后才派发，任务可在响应前结束。
- [x] 新建 `src/application/chat/services/execution.ts`
  控制单聊天执行槽位、取消信号和外部截止时间；持久保存已解析动作及目标后执行，finally 核对原任务成果、终态和释放槽位。Runtime completed 不自动等于公开 completed，评价已存但后续失败返回部分成果。消息提交后任务摘要更新失败也不得重写已有消息。
- [x] 修改 `src/infrastructure/http/chat/server.ts`、`src/bootstrap/chat/api.ts`
  接入 POST /chat/messages，返回 202 data={userMessage,task}，重放返回 200 相同结构；请求/任务查询均不触发执行。接受后的错误写入 TaskSnapshot，不返回伪装为未接受的 HTTP 错误。启动发现遗留任务时暂拒绝写入口，直到 AG-API-07 实现恢复核对。
- [x] 新建 `tests/integration/chat-api/acceptance.test.ts`
  检查接受事务任一写失败整体回滚、忙时原请求可查、新请求不插消息、响应丢失后同 ID 重发不多调模型、格式错误先拒绝、意图不明先保存再澄清；通过真实 HTTP 查询最终消息与状态。
- [x] 修改 `docs/chat-api-usage.md`
  标注读取/接受/查询已开放的实际版本和限制；此时可交 UI-NET-01 联调，不宣告完整 v0.3 已完成。

### AG-API-05：提供首版 SSE 事件

任务职能：让 UI 安全接收进展、完整消息和外部终态。

前置依赖：
- AG-API-04：实现原子接受与外部任务执行。

修改范围：
- 公共事件映射和单进程订阅，不持久事件日志。

文件与工作清单：
- [x] 新建 `src/infrastructure/http/chat/events.ts`
  实现 task_snapshot、task_progress、message_saved、task_finished；先注册缓冲再读取快照，按版本去掉已覆盖事件后转为实时发送，无 await 缝隙丢事件。连接内递增 id，不承诺 Last-Event-ID 重放；终态订阅发快照后关闭。
- [x] 修改 `src/application/chat/services/execution.ts`、`src/infrastructure/http/chat/server.ts`
  接入 /tasks/{taskId}/events 和抽象公共观测接收函数。只发 processing/searching/saving，正文保存后整条发送；评价提交也收集正式消息。公开 task_finished 晚于完整收尾和槽位释放，不能直接转发 Runtime 事件。首版不发送 reply_*，不暴露工具参数或推理。
- [x] 修改 `src/bootstrap/chat/api.ts`
  组装观测回调。心跳默认 15 秒，慢连接缓冲有界，超限断开让客户端查询恢复；断开 SSE 不取消生成，连接关闭释放订阅，进程关闭释放所有连接。
- [x] 新建 `tests/integration/chat-api/events.test.ts`；修改 `docs/chat-api-usage.md`
  检查订阅建立时恰好保存消息、中文帧、重连、已结束任务和评价后失败；验证所有公开消息均已提交，EOF 不是成功信号。记录供 UI-NET-02 使用的真实接口及启动方式。

## Milestone 7：完成停止、重试和服务端重启恢复

阶段成果：真实 HTTP 与 SQLite 下验证停止竞争、唯一重试后继和启动核对；交付全部 v0.3 能力，按实际模型/设备联调结果标记验收。

### AG-API-06：实现停止与按成果重试

任务职能：可靠停止外部任务，并从保存事实重试剩余工作。

前置依赖：
- AG-API-05：提供首版 SSE 事件。

修改范围：
- 外部生命周期控制，复用业务中断、原题提交和成果查询。

文件与工作清单：
- [x] 新建 `src/application/chat/services/lifecycle.ts`
  实现 stop：独立 requestId，活跃 202、终态 200；准备/路由/无会话阶段均可取消，有会话时等待执行退出再按规则中断，正常完成竞争保留真实终态。同聊天停止不被生成忙保护拒绝。
- [x] 修改 `src/application/chat/services/lifecycle.ts`、`src/application/chat/services/acceptance.ts`
  实现 retry：只允许最近已接受发送/重试的 failed/cancelled 任务，事务内重查资格及唯一后继；旧 requestId 重放先处理，已有后继返回 retry_not_allowed 和 details.existingTaskId。新任务复用原用户消息、动作目标及 ArtifactLink，已评价不重评，下一题已存则 display，否则选择 continue；不因查询/stop 更新 latestTask。
- [x] 复用 `src/application/chat/services/queries.ts`，修改 `src/infrastructure/http/chat/server.ts`（查询继续读取持久版本；资格由执行、接受与恢复服务更新）
  接入 stop/retry 路由和真实 canRetry；资格变化持久递增任务 revision，不改终态或重复发 task_finished。停止/重试 data 直接为 TaskSnapshot；查询失败任务仍为 HTTP 200 的读取结果。
- [x] 新建 `tests/integration/chat-api/lifecycle.test.ts`
  覆盖准备阶段停止、写入后停止、完成竞争、已有评价继续、原任务下一题已存、切换主题后旧 retry 被拒、同请求重放及多个新请求争抢后继。

### AG-API-07：实现启动核对与有序关闭

任务职能：重启后恢复可查询状态，防止遗留任务被误当成不存在。

前置依赖：
- AG-API-06：实现停止与按成果重试。

修改范围：
- 应用启动/关闭，不恢复半次模型输出或自动重放写操作。

文件与工作清单：
- [x] 修改 `src/application/chat/services/lifecycle.ts`、`src/bootstrap/chat/api.ts`
  启动读取遗留 running/stopping，按原 task/request 成果核对并标记 failed/server_restarted，更新 revision 和 canRetry，清理活跃槽位后才接收写请求；修复半途中会话状态采用既有业务规则，不自动评价或生成。没有可安全恢复目标时 canRetry=false，不猜测当前题目。
- [x] 修改 `scripts/operations/chat-server.ts`、`src/infrastructure/http/chat/server.ts`
  收到退出信号先停止接受新操作，取消并等待外部执行及状态提交，关闭 SSE/HTTP，最后调用业务 close 等待采集并释放数据库。保持有限关闭等待；意外退出由下次启动核对，不伪造已成功收尾。
- [x] 修改 `tests/integration/chat-api/lifecycle.test.ts`
  使用子进程和临时数据库覆盖接受后未开始即退出、评价提交后未收尾即退出、stopping 时退出；重启后按原请求查到消息和失败摘要，且不自动重复模型调用或业务写入。
- [x] 修改 `docs/chat-api-usage.md`
  记录完整恢复边界和关闭方式，删除阶段性写入口限制；不得把业务 M6 协作样例当成真实重启 API 验收。

### AG-INT-04：交付真实聊天 API 联调入口

任务职能：用明确启动方式和结果记录完成 UI v0.3 服务端交付。

前置依赖：
- AG-API-07：实现启动核对与有序关闭。

修改范围：
- Node 服务端集成、协议对照和文档；ArkTS 修正由 UI-INT-01 负责。

文件与工作清单：
- [x] 新建 `scripts/acceptance/chat-api.ts`；修改 `package.json`
  提供完整 HTTP 场景运行入口：真实消息读取/接受/查询、SSE、停止、重试、部分成果和重启。支持明确标注的脚本模型与真实模型模式，后者不进入默认 npm test；凭据缺失明确报告未执行。调用真实接口而不是直接操作存储生成预期状态。
- [x] 修改 `docs/chat-api-usage.md`、`README.md`
  给出实际 host/port、启动和关闭命令、模型模式、2000 码点限制、DTO 样例及设备连接方式；说明脚本模型只证明通信/持久化，不证明真实教学质量。不得把 UI 协议替身当作本服务。
- [x] 新建 `docs/acceptance/chat-api-acceptance.md`
  按实际结果记录各接口、故障恢复和运行模式，区分本地 HTTP 检查、真实模型及 HarmonyOS 联调；未执行的项保留未通过状态。
- [x] 修改 `docs/tasks/ui/ui-api-contract-draft.md`、`docs/tasks/ui/ui-layer-tasks.md`
  更新准确的服务交付状态、已验证端点和 UI 依赖门槛；只有 UI 侧实际验证后才关闭对应设备联调项，不代勾 ArkTS 任务。协议差异先记录并同步实现，不让 UI 以假数据绕过。

## 交付顺序与 UI 门槛

按 M5 → M6 → M7 推进。AG-CHAT-01/02 可在读取接口完成前按自身依赖推进，但没有真实接受服务时不能对外承诺接受即保存。

| UI 所需能力 | 对应交付 |
|---|---|
| 真实读取、接受、请求/任务查询（UI-NET-01） | AG-API-03 + AG-API-04 |
| 首版四种 SSE 事件（UI-NET-02） | AG-API-05 |
| 停止与重试（UI-CTRL-01/02） | AG-API-06 |
| 服务端重启核对（UI-REC-01） | AG-API-07 |
| 全部真实服务交付（UI-INT-01） | AG-INT-04，并由 UI 完成设备联调 |

本清单共 10 项任务，M5 的 3 项和 M6 的 4 项已完成，M7 的 3 项已完成服务端交付，见 [M7 验收](../../acceptance/chat-api-acceptance.md)。HarmonyOS API 20 模拟器联调已在 [UI M4 验收](../../acceptance/ui-milestone-4-acceptance.md)完成；真实模型端到端教学质量与真机验证仍待验收。M6 验收见 [验收记录](../../acceptance/chat-api-milestone-6-acceptance.md)。M5 验收见 [验收记录](../../acceptance/chat-api-milestone-5-acceptance.md)。检查复用项目类型、格式和 node:test；仅有文档变化时检查链接、依赖和路径，不运行付费模型、真实采集或操作日常数据库。
