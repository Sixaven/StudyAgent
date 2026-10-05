# StudyAgent 流式回复：本会话跨层任务

2026-10-04。依据 [技术方案](./streaming-response-design.md) 与 [Task 编写约定](../task-format.md)。本清单在同一会话拆分、实现和核对服务端与 UI；不将一个跨层功能拆成必须由用户转述的多个会话任务。

后端工程：`D:/VsCode/Project/StudyAgent`。默认文件工作项相对该根目录。

UI 工程：`D:/Harmony/Project/StudyAgent`。UI 工作项显式标记 `[UI 工程]`，相对该根目录。

## 范围与功能层

| 功能 | 本会话交付 | 涉及功能层 |
| --- | --- | --- |
| F05 预览缓存与版本 | 服务端内存容器、统一快照、客户端独立预览状态 | Agent 应用/API 配套、UI |
| F06 SSE 与快照 | 累计全文事件、提交关联、版本过滤、两端帧预算与解码 | Agent 应用/API 配套、UI |
| F04 的提交桥接 | 可信 sourceId 与已保存 messageId 的显式关联；不改业务输入指纹 | Agent 应用/API 配套、UI；业务能力复用 |
| F08／F09 配套 | 版本归并、临时气泡、正式替换、Markdown 与阅读位置 | UI |
| F10 停止与失败 | 冻结到真实收尾、保留正式成果、清理临时预览 | Agent 应用/API 配套、UI |
| F11 恢复 | 同进程重连恢复已发布快照，重开／服务重启清临时内容 | Agent 应用/API 配套、UI |
| F12 幂等复用 | 同版本的正式关联事件、新任务预览隔离，沿用原请求和成果 | Agent 应用/API 配套、UI；业务能力复用 |
| F13／F14 的基础链路检查 | 受控执行器、真实 HTTP/SSE 与 SQLite，客户端协议与恢复检查 | Agent 应用/API 配套、UI |

F01 原始模型片段、F02 教学正文投影、F03 追问生产以及 F04 的学习工具／memo 来源登记由 Agent 清单负责，2026-10-05 已完成接入。本清单提供 `ExecutionHooks.preview`、`discardPreview` 和 `saved({sourceId,messageId})`，供这些能力接入。正文生产器已接入；代码生成的短说明仍整条保存，不模拟打字。真实供应商与设备检查按联合验收记录核对。

跨层 Task 的编号沿用主导模块前缀，执行范围由文件清单确定；每项均由本会话完整处理。原业务、Agent 与 UI 清单中的已完成任务不重编号、不改写。

## Milestone C1：两端具备可运行的预览与正式替换链路

阶段成果：可信执行器在完整正文保存前交付预览；HTTP 和 SSE 返回相同已发布基线，UI 接收并展示累计正文。正式消息提交后准确移除对应预览。模拟及受控执行检查只能证明跨层协议，真实模型正文接入另列。

### AG-STREAM-C01：落实预览缓存与两端契约

任务职能：让服务端与 UI 对预览身份、顺序、版本和提交关联使用同一数据定义。

前置依赖：

- 无；依据技术方案第 8–9 节。

修改范围：

- Agent 应用/API 配套和 UI 契约；不新增业务表，不把 draftId 加入持久业务指纹。

文件与工作清单：

- [x] 新建 `src/application/chat/streaming/contracts.ts`、`src/application/chat/streaming/reply-streams.ts`
  定义累计预览与丢弃事件；按来源分配 draftId，首片立即发布、后续约 100 ms 合并。快照只包含已发布状态，preview.revision 使用 streamRevision。限制 UTF-8 缓存，提交／丢弃防复活，终态释放文本与定时器。
- [x] 修改 `src/application/chat/ports.ts`、`src/application/chat/services/queries.ts`
  扩展预览观察与 TaskView；聊天、任务、接受、停止、重试及请求核对共用同一内存快照投影。持久 task.revision 不随文本更新，终态始终为空预览。
- [x] 修改 `[UI 工程] entry/src/main/ets/chat/contracts/ChatTask.ets`、`entry/src/main/ets/chat/transport/ResponseValidation.ets`、`entry/src/main/ets/chat/streaming/ChatEvents.ets`
  接收 order、streamRevision、reply_preview、reply_discarded 和 committedDraftId；正式消息 draftId 继续 null。严格校验身份、版本和有限枚举；旧服务缺失新字段时仅按约定兼容空预览。
- [x] 新建 `tests/streaming/reply-streams.test.ts`；修改 `package.json`
  检查已发布基线、累计合并、多来源、限额、冻结、提交及观察错误隔离；把新增目录加入 npm test 实际匹配。

### AG-STREAM-C02：接通一致 SSE、解码与正式提交桥接

任务职能：把内存预览及确定的保存结果传给 UI，支持晚订阅、重连与同持久版本的提交关联。

前置依赖：

- AG-STREAM-C01：落实预览缓存与两端契约。

修改范围：

- 执行 hooks、HTTP/SSE、资源组装及 UI 传输；正文来源由可信执行器提供，不向客户端开放伪造预览的接口。

文件与工作清单：

- [x] 修改 `src/application/chat/services/execution.ts`、`src/bootstrap/chat/api.ts`
  注入共享 ReplyStreams，增加可选 preview／discardPreview 观察和保存关联。关联消息必须是已提交的本任务助手成果；同消息复用也能收束当前预览。可信 run 注入用于受控集成，不增加公开模拟路由。
- [x] 修改 `src/infrastructure/http/chat/events.ts`、`src/infrastructure/http/chat/dto.ts`
  先注册监听再取同步快照，按内存与持久版本分别过滤缓冲事件。公开累计全文及 committedDraftId，保留正式消息初始归属。完整帧按 UTF-8 限制为 8 MiB，单连接积压为 16 MiB，心跳 15 秒；单连接异常不阻断其他观察者。
- [x] 修改 `[UI 工程] entry/src/main/ets/chat/streaming/SseDecoder.ets`
  按 UTF-8 字节核对 8 MiB 完整帧；沿用已支持事件转发的 `entry/src/main/ets/chat/streaming/TaskSubscription.ets`，核对同持久版本更新、初始快照、连接内 ID、缺口修复和 EOF 不等于终态的规则，不为列出文件而强制重写。
- [x] 修改 `tests/integration/chat-api/events.test.ts`；新建 `tests/streaming/execution.test.ts`
  使用真实 HTTP/SSE 和隔离 SQLite 证明预览先于完整保存、同进程重连不取消执行、同持久版本仍传递提交关联，以及合法大帧不会被旧 256 KiB 阈值拒绝。

### UI-STREAM-C01：在聊天页归并并展示独立回复预览

任务职能：让多条生成中回复可读，并在正式保存时完成正确替换。

前置依赖：

- AG-STREAM-C02：接通一致 SSE、解码与正式提交桥接。

修改范围：

- UI 状态、列表和 Markdown；沿用正式消息与用户输入草稿，临时预览不进入历史或 Preferences。

文件与工作清单：

- [x] 修改 `[UI 工程] entry/src/main/ets/chat/state/ChatState.ets`、`entry/src/main/ets/chat/state/ChatViewModel.ets`
  分开归并正式消息、持久任务状态与预览版本。移除相同 task.revision 的整体早退；旧 HTTP 响应不得清新 SSE 预览。提交先合并正式消息再结束对应 draft，终态先补成果再清全部预览。
- [x] 修改 `[UI 工程] entry/src/main/ets/chat/components/MessageList.ets`、`entry/src/main/ets/chat/components/MessageItem.ets`、`entry/src/main/ets/chat/content/MarkdownContent.ets`、`entry/src/main/ets/chat/content/CodeBlock.ets`、`entry/src/main/ets/pages/Index.ets`
  使用稳定 draftId 与 RepeatItem 的可观测绑定展示预览和动态 Markdown，累计文本归并刷新，正式替换沿 committedDraftId 转移代码展开状态。预览不显示未确认引用；用户原本跟随底部时才随正文增长滚动，半成品 Markdown 可读。
- [x] 修改 `[UI 工程] entry/src/main/ets/chat/demo/FakeChatService.ets`、`entry/src/main/ets/chat/demo/FakeReplies.ets`、`entry/src/main/ets/chat/demo/ChatFixtures.ets`
  提供显式流式、多稿、丢弃与失败场景，复制快照时保留 previews。原短消息仍整条显示，模拟场景不宣称真实模型生成。
- [x] 新建 `[UI 工程] entry/src/test/chat/streaming/PreviewProtocol.test.ets`、`entry/src/test/chat/streaming/PreviewFlow.test.ets`；修改 `[UI 工程] entry/src/test/List.test.ets`、`entry/src/test/chat/transport/ProtocolTransport.ets`
  检查兼容与非法字段、双版本、旧快照、未知提交 draft、迟到事件、防复活及终态修复；注册到真实测试入口。

## Milestone C2：停止、失败、断线与重试保持一致消息事实

阶段成果：停止立即冻结预览但等待真实执行收尾；断线不取消服务端任务，重连恢复当前已发布状态；任务终止或服务重启后只保留正式成果。既有 requestId 与业务幂等规则继续生效。设备与真实模型检查按实际执行情况记录。

### AG-STREAM-C03：完成两端生命周期与跨层检查

任务职能：让缓存、订阅、UI 状态及正式成果在异常和恢复中一致收束。

前置依赖：

- UI-STREAM-C01：在聊天页归并并展示独立回复预览。

修改范围：

- Agent 执行生命周期与 UI 恢复；复用已有业务停止、重试资格和启动核对，不自动重放模型。

文件与工作清单：

- [x] 修改 `src/application/chat/services/execution.ts`
  user_stop、超时与关闭均冻结缓存并停止待发更新；执行收尾释放缓存及监听。观察通知失败不撤销正式事实，最终查询补齐成果；取消期间保存的完整结果仍保持可读。
- [x] 修改 `[UI 工程] entry/src/main/ets/chat/state/ChatViewModel.ets`、`entry/src/main/ets/chat/state/ChatState.ets`
  stopping／checking 冻结预览，真实终态才恢复发送；订阅代次隔离旧连接。新 taskId 清旧预览，重发保持原 requestId，资格只取服务端 canRetry；前后台切换只解除观察，不停止执行。
- [x] 扩展 `tests/streaming/execution.test.ts` 和 `[UI 工程] entry/src/test/chat/streaming/PreviewFlow.test.ets`；新建 `[UI 工程] entry/src/test/chat/streaming/PreviewRecovery.test.ets`
  检查停止等待收尾、迟到内容忽略、失败保留正式消息、终态空预览、重连及重试隔离；已有重启和幂等检查继续执行，不重复镜像实现。
- [x] 修改 `docs/tasks/ui/ui-api-contract-draft.md`、`docs/tasks/agent/agent-contracts.md`、`docs/chat-api-usage.md`、`docs/tasks/streaming/streaming-response-design.md`
  同步当前 v0.4 预览协议、本会话实施边界及正文生产器接入方式；保留旧阶段完成事实，明确受控执行与真实模型／设备检查的差别。

## Milestone C3：本会话完成 F14 联合验收与收尾

### AG-STREAM-C04：设备闭环、真实模型冒烟与证据归档

任务职能：由本会话统一核对 Agent、HTTP/SSE、SQLite 与设备 UI，不转交分层会话。

前置依赖：AG-STREAM-C03 与 Agent F01–F04、UI F08–F09 的已完成实现。

修改范围：新增验收入口和设备检查，同步状态与记录；不改变产品业务规则。

文件与工作清单：

- [x] 同步本清单已有文件工作项的状态，保留各阶段历史检查事实。
- [x] 新建 `scripts/acceptance/streaming/fixture.ts`、`server.ts`、`real-smoke.ts`、`device.ps1`，提供受控慢供应商、隔离数据库、双引擎真实冒烟和受控进程重启编排。
- [x] 新建 `[UI 工程] entry/src/ohosTest/ets/test/StreamingReal.test.ets`，注册到 `List.test.ets`；两种引擎完成真实网络设备闭环、服务重启和页面关闭重开。
- [x] manual、LangChain 各完成学习正文与追问的真实供应商冒烟，核对部分预览、正式关联和终态清理。
- [x] 完成 `streaming-joint-acceptance.md` 的最终记录与本地日志归档，并关闭本会话创建的临时服务。

## 完成记录

所有工作项最初未勾选。仅在代码与相应检查实际完成后更新；设备运行、真实模型正文生产和教学质量不得由协议测试替代。

2026-10-04 本轮记录：

- 服务端缓存、快照、六类 SSE 事件、提交桥接及停止／失败收尾已实现。最终 `npm test` 295/295 通过，`npm run typecheck`、修改源码的 Prettier 与 diff 检查通过。包含受控执行器、真实 HTTP/SSE 与 SQLite，预览更新不推进持久任务版本。
- UI 协议、状态、Repeat 动态预览／Markdown、正式替换、停止锁、恢复及模拟场景已写入工程。lint 为 0 错误，保留 6 条组件拆分建议；diff 检查通过。新增 19 项检查已注册：PreviewProtocol 7、PreviewFlow 7、PreviewRecovery 5。
- 本轮 UI build／Hypium 在 CompileResource 阶段被 SDK 的 `libimage_transcoder_shared.dll` 加载错误 126 阻断，未进入完整 ArkTS 编译／测试运行。进程级路径修正仍未解决，未修改 SDK 或全局配置。UI 工作项暂未勾选，待实际构建和测试确认；19 项只表示已编写，不表示已通过。
- C1／C2 尚不标记整阶段验收完成。F01–F03 真实模型正文生产、学习工具来源登记和设备展示仍待后续接入／验证；不能以当前基础协议检查替代。

2026-10-05 状态核对：

- 上述文件级工作项已实现并完成相应检查，本次补齐勾选；每项跨层任务继续由本会话负责收尾，UI 路径表示修改位置，不表示转交其他会话。
- Agent F01–F04 正文生产及来源登记已经接入。后端复跑 346/346 通过，类型和格式检查通过。
- UI 实际主包、测试包构建及 Hypium 118/118、模拟器 5/5 均已核对；此前资源工具阻断已通过临时工具环境解决。详见 ui-streaming-implementation.md。
- 2026-10-04 的记录保留为当时事实，不再代表当前代码进度。
- F14 使用真实 HTTP/SSE、SQLite 和设备 UI 的慢模型联合验收，以及双引擎真实供应商冒烟仍待执行；文件工作项勾选不替代这些验收。



2026-10-05 联合验收最终记录：

- C1、C2、C3 的实现与验收已完成，由本会话统一收尾。
- API 20 / Mate 70 Pro / HarmonyOS 6.0.0.48：manual 2/2、LangChain 2/2。均连接真实 HTTP/SSE、模型适配与隔离 SQLite；受控供应商在保存前流出正文。包含累计展示、精确正式替换、重连、评价保存后失败与幂等重试、停止、服务进程强制重启及真实 EntryAbility 关闭重开。
- deepseek-v4-flash：两种引擎的学习正文与追问共 4/4 真实冒烟通过；每项均收到部分正文及保存关联，终态无预览。
- 最终后端回归 346/346，类型与格式检查通过；新设备检查包构建通过。已有 UI 118/118 和 fake 设备 5/5 结果继续保留为独立证据。
- 完整记录与复跑方式见 streaming-joint-acceptance.md，本地最终日志在 var/streaming-acceptance/。真实资料采集和教学质量不在本次流式验收范围内。
