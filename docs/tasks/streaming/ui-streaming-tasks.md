# UI 流式回复任务：F08、F09

2026-10-04 拆分，2026-10-05 完成实施与检查。状态：2 个 Milestone、4 个 Task 已交付。依据 [流式回复技术方案](./streaming-response-design.md) 第 11–12 节，遵循 [Task 编写约定](../task-format.md)。本清单包含 2 个 Milestone、4 个 Task，完成标记仅在对应工作实际交付并检查后更新。

## 工程与本次范围

- **UI 工程**：`D:/Harmony/Project/StudyAgent`。下文文件工作清单默认相对此根目录，使用现有 API 20、ArkTS、ArkUI 状态管理 V2、原生 Markdown 和 Hypium 入口。
- **规划库**：`D:/VsCode/Project/StudyAgent`。本文与实施记录保存在规划库；实现位于独立 UI 工程。
- 本次只实施 **F08 客户端预览归并**、**F09 流式气泡和 Markdown**。统一方案第 2、17 节列出的其他 UI 配合事项，留在跨层规划中，不分配到本清单。
- F01–F07 的模型、投影、正式保存、版本生产和协议对接，以及 F10–F14 的停止收尾、断线/前后台恢复、重试、后端及联合验收，均不拆任务。
- F08 包含收到有效终态快照后的纯状态归并：先合并正式成果，再清预览。这里不增加停止请求、失败收尾协调、重新订阅、服务重启核对或重试流程。
- F09 的设备检查使用明确的模拟服务场景，检查展示、刷新和阅读行为；真实 HTTP/SSE、SQLite、双引擎及真实模型检查属于 F14。

首版 UI 任务见 [原 UI 清单](../ui/ui-layer-tasks.md)，作为本次共同基线。读码时正式消息去重、Markdown、来源和阅读滚动已存在；流式类型、事件校验和部分预览归并正在并行修改。实施每个 Task 前核对最新源码，复用满足要求的实现并补齐缺项，不重复实现已经交付的能力。已完成源码核对、SDK 构建、Hypium 与明确 fake 配置的设备检查，实际结果及并行改动处理见 [实施记录](./ui-streaming-implementation.md)。

## 外部输入门槛

下表只引用统一方案已经确定的输入，不为这些功能新建任务，也不判定其当前交付状态。

| 外部功能 | 本清单消费的交付 | 开始条件 |
| --- | --- | --- |
| F05 预览版本 | `ReplyPreview` 的 `draftId/order/text/revision`，任务的 `streamRevision/previews`；预览 revision 取对应 streamRevision，order 创建后固定 | F08 按第 8 节既定语义归并，不产生服务端版本 |
| F06 客户端协议对接 | `ChatService` 能交付已校验的任务快照，以及 `reply_preview`、`reply_discarded`、扩展后的 `message_saved`；旧协议缺省值在对接层归一化 | F08 开始前需要可用的 ArkTS 类型和受控事件入口；真实传输不属于本清单 |
| F04 正式提交关联，经 F06 对外提供 | `message_saved.committedDraftId` 明确指向本次提交预览，允许 null；正式 messageId 来自保存结果 | F08 清除匹配预览、F09 转移代码展开状态只使用这项关联 |

`entry/src/main/ets/chat/contracts/ChatTask.ets`、`chat/streaming/ChatEvents.ets`、`TaskSubscription.ets`、`SseDecoder.ets`、`chat/transport/ResponseValidation.ets` 的公共类型、解析、订阅及帧预算扩展由 F06 的客户端对接交付，均不列为本清单修改项。F08 在 ViewModel 消费已校验事件，不重复解析原始 JSON 或 SSE。

若实施时缺少字段、关联或一致快照，记录具体外部门槛，交给跨层规划处理。改变版本规则、提交关系或公开字段前同步统一方案；不得在 UI 按正文、最近消息或消息 DTO 的 `draftId` 猜测关联。

## 路径与实施约定

复用现有 `chat/state/`、`chat/components/`、`chat/content/`、`chat/demo/` 和 `pages/Index.ets`。新增文件仅承担流式展示所需的独立职责：

```text
entry/src/main/ets/chat/preview/
  ReplyPreviewItem.ets          临时回复组件
  ReplyPresentationState.ets    预览/正式回复的代码展开状态与显式转移
  PreviewRefresh.ets            展示刷新合并与待发更新取消
entry/src/test/chat/preview/
  PreviewMerge.test.ets         版本、快照和顺序归并
  PreviewFlow.test.ets          保存、丢弃和任务边界归并
  PresentationState.test.ets    展示状态的显式转移
  PreviewRefresh.test.ets       刷新时序与取消
entry/src/ohosTest/ets/test/
  PreviewView.test.ets          模拟服务下的设备展示与阅读检查
```

ChatState 的 `replyPreviews` 是预览内容的单一状态来源。展示刷新允许暂存下一次要显示的最新状态，但不反向修改版本、不新增另一套聊天事实。代码展开等状态仅服务展示，保持在内存中；只有明确提交关联才从预览身份转移到正式 messageId。

模拟服务用固定累计文本和显式事件推进，不模拟业务路由或学习结算。检查继续注册到已有 Hypium 入口；不为简单组件样式增加镜像测试。构建、Lint 和必要设备检查沿用 UI 工程的开发说明，不引入跨 SDK 兼容性扫描。

## Milestone 1：受控事件可正确归并预览与正式消息

对应功能：F08。

阶段成果：通过现有 ViewModel 和模拟服务运行可控制的预览序列，正确处理同稿更新、多个预览、旧快照、正式提交与丢弃。正式消息和用户输入草稿保持独立，清除的预览不会被迟到事件恢复。此阶段以状态检查形成可运行结果，不以真实网络或气泡展示作为完成条件。

### UI-STREAM-01：建立预览版本与快照归并规则

任务职能：让客户端按任务身份和流版本管理独立预览，避免重复追加正文或旧快照覆盖新内容。

前置依赖：
- 本清单内无 Task 依赖；以已完成首版 UI 为基线。
- 外部输入：F05 的版本约定、F06 已校验的任务和预览事件类型及受控交付入口。

修改范围：
- UI 页面状态、ViewModel 的预览归并和相应固定样例；消费既定协议，不修改传输层。

文件与工作清单：
- [x] 修改 `entry/src/main/ets/chat/state/ChatState.ets`
  增加或完善独立 `replyPreviews`，保持用户输入 `draft`、待确认用户消息和正式 `messages` 的原有职责。预览按当前 taskId 和 draftId 管理、order 排序，不插入正式消息集合，不分配正式 sequence。
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  分开归并正式消息、持久任务状态和预览。正式消息始终先按现有规则合并；持久状态按 task.revision 防止回退；同一持久版本的新预览仍可更新。活跃预览快照只有在任务身份一致、持久版本不低于已观察版本且 streamRevision 不低于当前预览版本时整体替换。预览事件按 streamRevision 去重，以累计全文替换同稿文本，不执行字符串追加。保持现有订阅代次与 chatId/taskId/requestId 隔离，不让旧任务回调切换当前任务或污染新预览。
- [x] 修改 `entry/src/main/ets/chat/demo/ChatFixtures.ets`
  补充本任务使用的累计正文、多 draftId/order、相同持久版本不同流版本及新旧快照样例；所有字段使用 F06 已交付的统一类型，不定义第二套协议。不同 taskId 的版本独立，固定样例不依赖模型或数据库。
- [x] 新建 `entry/src/test/chat/preview/PreviewMerge.test.ets`
  覆盖重复累计全文不翻倍、同稿文本替换、多预览 order 顺序、相同 task.revision 的更新、旧 HTTP 快照不清新预览、旧快照仍补充正式消息，以及任务身份/旧订阅回调隔离。通过状态结果检查，不把 raw SSE 解析或断线重连列入用例。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 PreviewMerge，保留已有状态、发送、协议和恢复检查入口。

### UI-STREAM-02：关联正式提交并收束客户端预览

任务职能：收到保存、丢弃或有效终态输入后，保留正式成果并结束对应预览，向展示层提供可信的提交关联。

前置依赖：
- UI-STREAM-01：建立预览版本与快照归并规则。
- 外部输入：F04 经 F06 交付的 `committedDraftId` 和正式消息身份。

修改范围：
- 已校验事件的客户端状态处理及模拟服务场景，不新增停止、恢复、重试流程。

文件与工作清单：
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  `message_saved` 无论是否认识 committedDraftId，都先幂等合并正式消息，再移除匹配预览并记下本任务内已结束 draftId。`reply_discarded` 移除指定预览并阻止迟到事件复活；版本过滤不得阻止正式成果归并。有效终态快照先合并 savedMessages，再清该任务全部预览，终态优先于流版本，包括 streamRevision 归零。旧持久版本或旧任务输入不得误清当前预览。可信的新任务切换重置旧任务预览缓存，保留历史正式消息；不为切换主动发起重试或网络核对。
- [x] 修改 `entry/src/main/ets/chat/state/ChatState.ets`
  向展示层保留当前任务内的临时提交关联，用于 F09 将 draftId 的展示状态转移到 messageId。关联只来自事件的 committedDraftId，不改写消息 origin 或 DTO 的 draftId，不写入本地待确认请求存储；重复保存不得重复转移，缓存随任务边界有界释放。
- [x] 修改 `entry/src/main/ets/chat/demo/FakeReplies.ets`
  增加累计预览、同任务多回复、明确保存关联、预览丢弃和最终正文与预览存在差异的固定序列。完善这些场景所需的快照复制，避免之后的样例变更污染已返回快照；澄清和无证据短消息保留直接保存、整条展示。
- [x] 修改 `entry/src/main/ets/chat/demo/FakeChatService.ets`
  通过现有受控推进入口提供“预览先到、随后保存”“两个预览分别提交”“丢弃后新稿”“仅最终快照补成果”等场景，支持关闭自动推进并精确注入重复/迟到事件。生成展示样例不能冒充已保存消息，不扩展停止竞争、断线恢复或业务重试场景。
- [x] 新建 `entry/src/test/chat/preview/PreviewFlow.test.ets`
  覆盖未知/null committedDraftId 仍合并正式消息、只清匹配预览、重复保存、丢弃后的迟到事件、终态快照补齐遗漏保存消息、有效终态流版本归零，以及新任务清缓存但保留正式消息。按收到的输入检查归并结果，不调用新增停止/重试/恢复行为。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 PreviewFlow，与 PreviewMerge 一起运行，保留既有首版检查。

## Milestone 2：在设备上稳定阅读流式气泡

对应功能：F09。

阶段成果：API 20 设备或模拟器上的聊天页可显示多条生成中预览，并在明确提交后显示正式回复和来源；代码展开状态可转移，半成品 Markdown 可读，更新按约 100 ms 合并。跟随底部、上滑阅读、历史分页和键盘缩放均遵循原有阅读规则。阶段检查使用模拟服务，完成范围不包含 F14 联合验收。

### UI-STREAM-03：呈现流式气泡并转移代码展示状态

任务职能：用独立临时气泡呈现预览，在保存替换时显示正式内容并保留可明确关联的代码展开状态。

前置依赖：
- UI-STREAM-02：关联正式提交并收束客户端预览。

修改范围：
- 页面、消息组件、Markdown/代码组件和临时展示状态，复用现有原生渲染方式。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/preview/ReplyPreviewItem.ets`
  直接接收预览数据，复用助手回复版式和 MarkdownContent，显示轻量“生成中”提示。预览不伪装成正式 ChatMessage，不展示推断引用或来源按钮；正式保存后的来源仍由正式消息自带 citations 决定。
- [x] 新建 `entry/src/main/ets/chat/preview/ReplyPresentationState.ets`
  管理代码块展开等临时展示状态，预览按 taskId/draftId 归属，正式回复按 messageId 归属。只根据明确提交关联转移仍存在的代码块状态，并为代码块使用稳定的块位置标识；最终正文变化时丢掉不存在的块状态。没有关联的快照补齐按正式消息建立展示状态，不按正文匹配。丢弃、任务替换和组件销毁后释放不再使用的临时状态，不持久化。
- [x] 修改 `entry/src/main/ets/chat/components/MessageList.ets`
  增加独立预览列表输入，按 order 排序，使用带任务命名空间的稳定 draftId key；正式消息仍按 messageId/sequence 展示。当前单活跃任务的未提交预览呈现在正式消息之后，不为预览虚构正式顺序。一次保存更新中转移展示状态、移除匹配预览并呈现正式消息，避免双气泡；空态判断同时考虑预览，不能在生成中显示空聊天提示。
- [x] 修改 `entry/src/main/ets/chat/components/MessageItem.ets`
  将正式 messageId 对应的展示状态传递给 MarkdownContent，继续直接呈现保存后的 content、format 和 citations。只增加展示协作，不在组件内查询任务、识别业务动作或推断预览关系。
- [x] 修改 `entry/src/main/ets/chat/content/MarkdownContent.ets`
  接收回复展示身份和代码状态协作入口，复用已有 MarkdownParser，保持代码块在同稿更新中的稳定标识；已保存历史消息不因另一个预览变化而重建其内容组件。
- [x] 修改 `entry/src/main/ets/chat/content/CodeBlock.ets`
  通过参数与事件协作读取/更新展开状态，满足同 draftId 更新和 draftId 到 messageId 的显式状态转移。保留等宽字体、横向阅读和长代码展开能力，不随正文增长自动收起用户已展开的代码。
- [x] 修改范围核对 `entry/src/main/ets/chat/content/MarkdownParser.ets`（复用已有实现，无需改码）
  核对并补齐流式前缀的可读降级：未闭合代码围栏、强调和链接保留可见正文，完整后按现有语法渲染。复用已有可满足要求的逻辑，不自行补写模型正文或执行 HTML/代码，不为本任务扩大 Markdown 语法范围。
- [x] 修改 `entry/src/main/ets/pages/Index.ets`
  将 ChatState 的预览与临时提交关联传入列表，在同一页面状态更新中完成展示；仍由 ViewModel 提供内容，不在页面创建新网络观察者。
- [x] 修改 `entry/src/main/resources/base/element/string.json`
  增加生成中提示所需文案，沿用已确认版式和配色，不把 draftId、版本或模型字段作为用户提示。
- [x] 修改 `entry/src/test/chat/content/Markdown.test.ets`
  增加连续累计前缀中未闭合/刚闭合围栏、强调和链接的可读结果检查，覆盖中文、emoji、缩进和长代码；只验证解析行为，不为字号、颜色等样式写测试。
- [x] 新建 `entry/src/test/chat/preview/PresentationState.test.ets`
  检查同稿更新保留代码展开、明确提交转移一次、未知关联不猜测、最终代码块减少时清理多余状态，以及丢弃后释放缓存。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 PresentationState，继续运行现有 Markdown 和预览归并检查。

### UI-STREAM-04：合并预览刷新并保持阅读位置

任务职能：让连续预览更新平稳显示，用户阅读旧内容时保持位置，关键替换不被延迟刷新覆盖。

前置依赖：
- UI-STREAM-03：呈现流式气泡并转移代码展示状态。

修改范围：
- 预览展示调度、列表滚动和明确模拟模式下的设备检查，不扩展网络生命周期。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/preview/PreviewRefresh.ets`
  仅合并展示刷新：同稿连续文本更新约每 100 ms 显示最新累计内容，不延迟 F08 的版本和正式消息归并。新预览、保存替换、丢弃和有效终态立即刷新，并取消会恢复旧气泡的待发更新；高频持续输入也要按周期显示，不能等到事件停下才刷新。调度支持受控时钟/定时器检查，组件销毁时释放回调和定时器。
- [x] 修改 `entry/src/main/ets/chat/components/MessageList.ets`
  接入展示刷新调度，在实际渲染前缀、替换和移除后更新滚动。用户原本跟随底部时，正文增长后继续跟随；不能因内容变高使 isAtEnd 暂时为 false 就错误取消跟随。用户主动上滑后保持阅读位置，回到最新后才恢复跟随；正式替换、历史分页、代码展开和列表缩放维护可见内容位置，不按每个事件强制滚底。
- [x] 修改 `entry/src/main/ets/chat/content/MarkdownContent.ets`
  从已合并的展示文本触发解析，只更新变化的回复内容；保留已有历史组件和代码块身份。确认新稿与正式替换能立即呈现，未闭合内容向完整语法转换时没有正文丢失或整页闪动。
- [x] 修改 `entry/src/main/ets/pages/Index.ets`
  核对预览增长时现有键盘 RESIZE 和列表布局的协作，保持标题、输入区及当前阅读内容可见；只在确有布局缺项时补齐页面参数，不新增前后台恢复编排。
- [x] 修改 `entry/src/main/ets/chat/bootstrap/ChatDependencies.ets`
  为明确 fake 模式提供本清单的流式展示场景选择入口，使用 UI-STREAM-02 的固定事件序列；选择发生在开发组装处，不把模拟场景选择器放进聊天页面，也不把真实服务失败自动改为模拟成功。
- [x] 新建 `entry/src/test/chat/preview/PreviewRefresh.test.ets`
  使用受控调度检查高频更新按周期交付最新全文、新稿立即显示、保存/丢弃/终态立即覆盖待发更新，以及组件销毁后没有迟到刷新。无需依赖实际等待 100 ms，不测试模型或网络节流。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 PreviewRefresh，保证新增检查由现有 Hypium 入口执行。
- [x] 新建 `entry/src/ohosTest/ets/test/PreviewView.test.ets`
  仅在显式模拟配置下检查生成中先出现、同稿更新、多预览分别保存且无双气泡、保存后来源入口、代码展开转移，以及上滑阅读不被拉底、返回最新、历史分页和键盘缩放。使用可控制的场景阶段确认保存前展示，不能只等待最终正文再称为流式；不启动真实 API/SQLite 或调用模型。适合自动化的交互运行设备检查，其余视觉结果记录到开发说明。
- [x] 修改 `entry/src/ohosTest/ets/test/List.test.ets`
  注册 PreviewView，保留 Ability 与 ChatFlow；真实联调仍通过原有明确配置运行，不成为本清单新增检查的默认依赖。
- [x] 修改 `docs/ui-development.md`
  补充 F08/F09 的状态和组件调用链、模拟场景选择方法、API 20 构建/Lint/Hypium 及设备检查实际结果。说明已完成的客户端目标、外部输入门槛和剩余跨层工作；不将本次模拟检查记作 F14 联合验收。

## 建议执行顺序与完成标记

建议按 **UI 流式 M1 → UI 流式 M2** 推进：先交付受控输入下的预览归并，再交付设备上的气泡、Markdown、刷新和阅读行为。这两个 Milestone 是本清单的 UI 阶段，F08/F09 整体对应统一方案 M1 的客户端工作，不替代统一方案 M2–M4 的追问、教学和联合链路阶段。

每个 Task 的直接依赖是开始条件；外部字段或事件入口未交付时保留具体门槛，不在本清单中增补 F05/F06。任务完成以文件职责、状态行为和适当检查为依据，新增文档、空组件或部分同名字段不代表完成。已存在的并行实现先核对再复用，只有满足完整目标后才更新复选框。

本次不安排跨层功能的后续执行顺序。F10–F14 由跨层规划继续拆分；若这些任务修改同一个 ViewModel 或列表文件，按本文的 F08/F09 边界衔接，避免重复承担停止、恢复、重试和联合验收职责。

本文为本地任务资料，沿用 docs 默认忽略规则；本轮不添加 README 公共导航或提交规划文件。
