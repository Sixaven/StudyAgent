# UI 层开发任务

2026-09-06。状态：M1–M4 全部完成；M3 真实 Agent API 连通门槛已在 M4 设备联调关闭。M4 本地 71 项检查、真实服务设备 3 项检查及后端 25 项验收通过。详见 [M4 验收记录](../../acceptance/ui-milestone-4-acceptance.md)。

Agent 交付更新（2026-09-06）：M7 已提供全部 v0.3 服务能力，含 stop/retry、server_restarted 核对及按原成果恢复。启动及验收见 [聊天 API 使用说明](../../chat-api-usage.md)、[M7 验收](../../acceptance/chat-api-acceptance.md)。UI-NET-01/02、UI-CTRL-01/02、UI-REC-01 和 UI-INT-01 可连接真实服务验证；本次不改客户端设备验收勾选，真实连通门槛由 UI 实测后关闭。

依据：[UI/API 契约 v0.3](./ui-api-contract-draft.md)、[Agent 评审](./ui-api-contract-agent-review.md)及本会话已确认的首版范围。格式遵循 [Task 编写约定](../task-format.md)。以 Milestone 为阶段性可运行结果，以 Task 为执行单元，不按单个文件机械拆分。

## 工程与范围

视觉与交互采用用户已确认的 [UI 原型与落地约定](./prototype/README.md)，可打开 [本地交互预览](./prototype/studyagent-chat.html)。UI-VIEW-01/02、UI-SOURCE-01、UI-SEND-01、UI-CTRL-01/02、UI-REC-01 和 UI-INT-01 执行前均须参考；原型是 ArkUI 实现依据，不新增一个 WebView 开发任务，也不代表已有 Task 完成。

- **UI 工程**：`D:\Harmony\Project\StudyAgent`。下文文件清单默认均相对此根目录；已核对为 phone 类型的 Hello World 模板，目标及最低兼容配置均为 HarmonyOS 6.0.0（API 20）。采用 ArkTS、ArkUI 状态管理 V2、轻量 ViewModel 和 RCP。
- **规划库**：`D:\VsCode\Project\StudyAgent`。仅明确标记“规划库”的文件以此为根目录；任务文档及阶段验收记录保存在这里，UI 开发文档保存在 UI 工程。
- 首版为一个持续聊天页，无新建聊天、历史会话列表、独立测验页、账户体系或并发发送队列。用户输入原始文字，主题、答案和追问的识别均由服务端负责。
- Agent 回复保存后整条展示，支持基础 Markdown、代码块和消息级来源；处理期间显示简短提示。逐字生成、临时回复、行内引用属于后续阶段，不拆入本清单。
- UI 管理草稿、待确认用户消息、正式消息、请求状态和来源弹层；不维护第二份学习事实或修改掌握度。停止、重试及完整聊天恢复属于首版。
- 当前 API 尚不能仅依据规划视为可用。M1–M2 使用同一 ChatService 契约的模拟实现；M3 实现真实通信适配；M4 完成可靠交互及真实联调。模拟成功不能代替真实服务端验收。

## 路径与实施约定

计划按以下职责组织，路径将在对应 Task 创建；现有入口继续使用 `pages/Index.ets`：

```text
entry/src/main/ets/
  entryability/EntryAbility.ets
  pages/Index.ets
  chat/
    contracts/        ChatMessage.ets、ChatTask.ets、ChatService.ets
    state/            ChatViewModel.ets、ChatState.ets、MessageCollection.ets
    components/       MessageList.ets、MessageItem.ets、Composer.ets、RequestStatus.ets
    content/          MarkdownContent.ets、CodeBlock.ets
    sources/          SourceSheet.ets、SourceLink.ets
    transport/        RcpTransport.ets、ChatApi.ets、ApiError.ets
    streaming/        SseDecoder.ets、ChatEvents.ets、TaskSubscription.ets
    recovery/         PendingRequestStore.ets
    bootstrap/        ChatDependencies.ets、ChatConfig.ets
    demo/             ChatFixtures.ets、FakeChatService.ets
entry/src/test/chat/
  state/              复杂状态与消息归并检查
  transport/          SSE、响应校验和网络错误检查
  recovery/           停止、重试和恢复检查
entry/src/ohosTest/ets/test/
  List.test.ets、Ability.test.ets、ChatFlow.test.ets
docs/
  ui-development.md
```

组件只通过参数和事件协作。ViewModel 统一拥有跨组件状态；代码块展开等展示状态归组件。使用 V2 可观察状态及组件参数/事件方式，执行时核对 API 20 的实际 SDK 约束，不混用模板中的 V1 状态设计。

用户确认：不执行跨 SDK 版本兼容性扫描，也不将 `devecocli check compat` 列为待办或验收门槛。检查以当前 API 20 的 ArkTS 构建、Code Linter、适当的自动化测试及设备/模拟器运行为准；新增依赖仍需验证其在当前 SDK 下可用。

各目录通常不超过 4 个直接文件。检查文件按职责分组，沿用现有 Hypium 入口；不把 Node 侧测试命令当作 ArkTS 编译或设备验证。只为消息归并、状态竞争、协议解析和恢复等行为添加有意义的检查，不为简单展示写镜像测试。

Markdown 原生组件依赖在 UI-VIEW-02 中完成选择，RCP 具体用法在 UI-NET-01 中核对。两者是实施验证任务，不预先虚构包名或声称 SDK 兼容性已通过；发现无法满足已确认范围时记录具体限制再反馈。

## 服务端依赖与对接门槛

UI 只向 Agent 层对接以下能力，服务端代码不在本清单修改范围。现有 [Agent M4](../agent/agent-layer-tasks.md) 的持久学习集成不等于完整聊天 API；业务配套见 [BIZ-CHAT-01～07](../business/chat-persistence-tasks.md)。

| 依赖 | 需要交付的能力 | UI 受影响阶段 |
|---|---|---|
| 聊天读取与接受接口 | GET /chat、历史分页、接受消息、请求查询、任务查询；消息 origin/可空归属及 2000 码点约束符合契约 | UI-NET-01 可用协议替身开发，真实接入依赖此项 |
| SSE 事件接口 | 无丢失窗口的 task_snapshot、task_progress、message_saved、task_finished；完整消息及版本关联 | UI-NET-02 的真实接入 |
| 停止与重试接口 | 停止收尾后才终止；原 requestId 重放；latestTask/canRetry/revision；重复重试冲突可识别 | UI-CTRL-01、UI-CTRL-02 的真实接入 |
| 持久化和重启核对 | 消息/学习成果/ArtifactLink 原子关联；原任务成果查询；历史迁移；重启先核对后接收写请求 | UI-REC-01、UI-INT-01 的真实验收 |

服务端正式任务见 [聊天编排与 API 对接清单](../agent/chat-api-tasks.md)：读取/接受/查询依赖 AG-API-03、AG-API-04；SSE 依赖 AG-API-05；停止/重试依赖 AG-API-06；重启核对依赖 AG-API-07；整体交付依赖 AG-INT-04。以上服务端任务已交付；M4 已使用真实 API/SQLite 完成对应设备场景。原模拟与协议替身记录保留为历史证据，不重新编号 UI Task。

错误详情的具体 JSON 字段、进展事件枚举及 HTTP/SSE 样例在 UI-CORE-01 与 Agent 层整理为协议样例。沿用已有评审结论，不重新讨论已确认的首版范围、重试资格或业务规则；字段差异先同步契约，再更新双方实现，不能让组件猜测。

## Milestone 1：在设备或模拟器中运行模拟聊天页

阶段成果：现有工程能打开持续聊天页，显示模拟正式消息、用户输入草稿和明确请求状态。页面、状态及服务边界已建立，尚不发真实网络请求。

### UI-CORE-01：建立客户端契约与可替换的服务入口

任务职能：将已确认的 UI/API 数据和操作落实为 ArkTS 契约，使页面可在模拟服务与真实服务之间替换。

前置依赖：
- 无；以 UI/API 契约第 6 节已确认约定为基础。

修改范围：
- UI 工程的数据契约、依赖组装和固定样例，不创建业务领域模型或自然语言路由。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/contracts/ChatMessage.ets`
  定义正式消息、Citation 和历史分页 DTO；保留稳定 messageId、sequence、origin、可空初始 requestId/taskId，以及 Evidence 版本和定位。请求 ID 为空不影响消息渲染。
- [x] 新建 `entry/src/main/ets/chat/contracts/ChatTask.ets`
  定义 TaskSnapshot、状态、终止原因、已保存消息和首版四种事件；区分网络错误、外部任务失败和业务说明。draftId/previews 按首版空值处理，不引入预览状态机。
- [x] 新建 `entry/src/main/ets/chat/contracts/ChatService.ets`
  声明加载聊天、分页、发送、按 requestId 查询、任务查询、订阅、停止和重试的方法；订阅返回释放入口，取消观察与停止任务是不同操作。明确 HTTP 未接受与已接受任务的返回类型。
- [x] 新建 `entry/src/main/ets/chat/demo/ChatFixtures.ets`
  提供固定的用户/助手消息、中文与代码、多个来源、legacy/local 记录、跨页重叠、失败后部分成果和高低版本任务；样例不得依赖真实模型或数据库。
- [x] 新建 `entry/src/main/ets/chat/demo/FakeChatService.ets`
  实现同一服务契约，以显式场景及可控制事件推进模拟流程；不复制学习评价算法。支持响应丢失、已接受查询、停止竞争和旧重试被拒绝的后续扩展。
- [x] 新建 `entry/src/main/ets/chat/bootstrap/ChatDependencies.ets`
  集中创建和注入 ChatService，首阶段选择模拟服务，保留真实适配切换入口；组件不自行创建客户端实例。
- [x] 新建 `docs/ui-development.md`
  记录 API 20 工程基线、模拟入口及协议样例；与 Agent 层对齐错误详情、首版进展枚举和响应结构，将偏差记录到契约。明确文档样例不代表后端已运行。Agent 已确认（2026-09-06）：processing/searching/saving 是首版完整公共枚举；采纳可选 error.details.existingTaskId，同一原任务已有后继时返回 409 retry_not_allowed 和后继 ID；发送返回 data={userMessage,task}，停止/重试/任务查询返回 data=TaskSnapshot。详见通信契约第 3、4 节，不再等待后端实现来确认协议。UI 已同步：ServiceError 增加可选 details.existingTaskId，ChatServiceError 构造器及 fromServiceError 保留详情；使用文档已更新进展枚举、响应结构及 409 冲突样例。构建通过，11 项测试通过，Lint 0 错误（保留原 4 条组件建议）。UI 提交 537da10。本项完成，无 Agent 待确认事项；真实 HTTP 联调留在后续任务。

### UI-STATE-01：建立聊天状态与正式消息归并规则

任务职能：让页面以单一状态来源展示历史、输入草稿及请求状态，避免快照和事件重复显示消息。

前置依赖：
- UI-CORE-01：建立客户端契约与可替换的服务入口。

修改范围：
- UI 工程的页面状态与消息集合，不计算业务学习状态。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/state/ChatState.ets`
  定义可观察页面状态，包含正式消息、待确认发送项、输入草稿、加载/就绪/发送中/处理中/正在停止/核对中/失败状态。分别表达 canSend 和可用控制动作，不以多个组件的布尔值拼接生成状态。
- [x] 新建 `entry/src/main/ets/chat/state/MessageCollection.ets`
  按 messageId 合并正式消息、sequence 排序；按 requestId 将待确认用户消息替换为正式记录。分页、display、终态和保存事件重复携带同一消息时只显示一份，不改写初始归属，不按正文去重。
- [x] 新建 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  负责初始加载、输入草稿和页面事件入口，集中调用 ChatService；将客户端请求状态与服务端任务/学习事实分开。初始加载失败可重试，未核对活跃任务前禁止新发送。
- [x] 新建 `entry/src/test/chat/state/ChatState.test.ets`
  覆盖跨页重复、同内容不同 ID、legacy 空归属、待确认消息转正式及初始加载失败；检查保留最新草稿和正式消息顺序。
- [x] 修改 `entry/src/test/List.test.ets`
  注册聊天状态检查，保持已有测试入口有效。

### UI-VIEW-01：用原生组件搭建持续聊天页面

任务职能：在已有页面入口显示可交互的消息列表、输入框和请求提示。

前置依赖：
- UI-STATE-01：建立聊天状态与正式消息归并规则。

修改范围：
- UI 工程的页面和基础组件，采用 ArkUI 状态管理 V2；首次使用纯文本消息即可运行。

文件与工作清单：
- [x] 修改 `entry/src/main/ets/pages/Index.ets`
  按已确认原型替换 Hello World，落实阅读版式、用户气泡、配色和底部输入区，组装 ViewModel、列表及状态提示；通过参数和回调连接子组件，使用稳定页面布局处理安全区和键盘，不增加导航页面。不照搬原型场景选择器或模拟系统栏，不嵌入 HTML。
- [x] 新建 `entry/src/main/ets/chat/components/MessageList.ets`
  用原生列表显示正式消息和待确认用户消息，稳定标识列表项；用户处于底部时跟随新消息，上滑后保持阅读位置，提供返回最新入口，预留加载更早消息事件。
- [x] 新建 `entry/src/main/ets/chat/components/MessageItem.ets`
  区分用户与助手消息、发送未确认和正式内容；用户内容按普通文本呈现，不因存在 Markdown 符号被解释为指令或格式。
- [x] 新建 `entry/src/main/ets/chat/components/Composer.ets`
  提供多行输入和发送/停止操作回调；处理中仍可编辑草稿但不可再次发送。不引入发送队列，按钮状态来自 ViewModel。
- [x] 新建 `entry/src/main/ets/chat/components/RequestStatus.ets`
  呈现加载、处理、停止、核对及失败提示和操作入口；有已保存消息但任务失败时同时保留成果及错误提示。
- [x] 修改 `entry/src/main/resources/base/element/string.json`
  增加首版页面标题、输入提示、按钮及请求状态文案；不把数据库、模型工具或内部任务标识放进普通用户流程。

## Milestone 2：用模拟服务完成首版消息交互

阶段成果：完整助手消息可阅读 Markdown 和代码、查看来源；用户可以发送文字并看到接受、处理中、正式回复及任务终态。此阶段不实现逐字生成。

### UI-VIEW-02：渲染完整 Markdown 与代码块

任务职能：使保存后的教学消息具备可读的基础排版和代码展示。

前置依赖：
- UI-VIEW-01：用原生组件搭建持续聊天页面。

修改范围：
- UI 工程的完整消息内容渲染和实际需要的依赖；不做流式 Markdown 拼接。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/content/MarkdownContent.ets`
  评估原生 ArkUI 渲染组件并封装，覆盖标题、段落、列表、强调、链接和代码块；验证 API 20 编译和长消息展示。输入不完整或不支持的语法保留可读文本，不丢失内容、不执行 HTML 或脚本。
- [x] 新建 `entry/src/main/ets/chat/content/MarkdownParser.ets`
  解析固定 Markdown 子集，保留未闭合围栏、HTML、图片等不支持语法的可读文本；与原生显示组件分离。
- [x] 新建 `entry/src/test/chat/content/Markdown.test.ets`
  检查完整/不完整输入、代码缩进、长正文及非 Web 链接拒绝；来源打开共用此检查入口。
- [x] 新建 `entry/src/main/ets/chat/content/CodeBlock.ets`
  统一代码字体、缩进和长行阅读，局部展开状态由组件拥有；不执行代码，不为首版引入编辑器。
- [x] 修改 `entry/src/main/ets/chat/components/MessageItem.ets`
  仅对助手 markdown 消息启用内容渲染；完整消息到达后一次更新，重复快照不重建用户阅读状态。
- [x] 修改 `entry/oh-package.json5`
  写入经兼容性验证的实际渲染依赖；若无合适组件，记录证据并采用满足上述子集的最小原生实现。仅在确需新增依赖时更改清单，由工程包管理工具更新 `oh-package-lock.json5`，不手填锁文件。实施结果：采用经 API 20 编译与模拟器验证的最小原生实现，无需新增依赖，本项以条件不适用关闭，包清单与锁文件未变更。
- [x] 修改 `docs/ui-development.md`
  记录组件选择、支持语法及运行证据；不得把未验证的包名作为既定技术方案。

### UI-SOURCE-01：提供消息级来源查看

任务职能：用户可以从消息查看后端提供的来源信息及原文。

前置依赖：
- UI-VIEW-02：渲染完整 Markdown 与代码块。

修改范围：
- UI 工程的来源弹层和外部链接打开，复用正式消息中的 citations。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/sources/SourceSheet.ets`
  展示消息级来源列表及资料标题、来源类型、发布日期和可选展开证据片段；无日期显示未知。多个来源按后端顺序呈现，历史引用保持原版本，不重新检索。
- [x] 新建 `entry/src/main/ets/chat/sources/SourceLink.ets`
  统一打开 http/https 原文链接并处理系统打开失败；拒绝其他 scheme，不把未实现的 citation 链接当外部地址。
- [x] 修改 `entry/src/main/ets/chat/components/MessageItem.ets`
  根据 citations 显示来源入口，使用事件交由页面展示弹层；没有引用时不伪造来源，不推断句子级证据关系。
- [x] 修改 `entry/src/main/ets/chat/components/MessageList.ets`
  将消息来源与链接失败事件传递到页面，不在列表中保存来源或创建服务。
- [x] 修改 `entry/src/main/ets/pages/Index.ets`
  接入来源弹层，并将打开/关闭状态限定在展示职责；切换来源不触发学习动作。
- [x] 修改 `entry/src/main/ets/chat/content/MarkdownContent.ets`
  普通正文链接也经 SourceLink 的统一打开逻辑处理；行内来源标记不列入首版。

### UI-SEND-01：完成接受消息到正式回复的状态闭环

任务职能：使用模拟服务验证发送、接受、保存事件和终态之间的完整客户端流程。

前置依赖：
- UI-VIEW-01：用原生组件搭建持续聊天页面。

修改范围：
- UI 工程的发送协调和首版事件处理，不实现答案识别或学习推进规则。

文件与工作清单：
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  发送前校验字符串、全空白和 2000 Unicode 码点上限；保留原文。生成 requestId 和不可变待发送输入，立即展示待确认项，接受后合并正式用户消息并观察任务。用户发送后继续编辑的新草稿不能被迟到响应清空或失败恢复覆盖。
- [x] 新建 `entry/src/main/ets/chat/state/InputText.ets`
  为发送校验与输入计数提供同一个 Unicode 码点函数及上限；不改写原文。
- [x] 修改 `entry/src/main/ets/chat/contracts/ChatService.ets`
  将观察者与释放回调声明为显式函数属性，满足 ArkTS 对对象字面量的类型要求；不改变公共协议字段或语义。
- [x] 修改 `entry/src/main/ets/chat/state/ChatState.ets`
  明确发送中、处理中和终态转换。task_progress 只显示处理提示；message_saved 立即显示完整消息；task_finished 或终态 task_snapshot 合并保存成果后结束等待，completed 不解释为课程结束。
- [x] 修改 `entry/src/main/ets/chat/components/Composer.ets`
  呈现码点计数及超限提示，生成期间保持草稿可编辑、发送不可用；计数不用 UTF-16 字符串长度代替。
- [x] 修改 `entry/src/main/ets/chat/demo/FakeChatService.ets`
  提供正常回复、澄清、无证据、先讲解后题目、已保存部分成果后失败及重复事件场景；正式结果完整发送，不模拟正文逐字生成。
- [x] 新建 `entry/src/main/ets/chat/demo/FakeReplies.ets`
  保存显式场景的完整回复样例及不可变任务快照复制；不依据输入文字实现业务路由。
- [x] 新建 `entry/src/test/chat/state/SendFlow.test.ets`
  覆盖中文/emoji 码点、双击发送、接受前拒绝、接受后澄清、保存早于终态、终态快照直接完成、迟到响应与新草稿。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 SendFlow 检查，保留已有状态检查。

实施记录：M2 三个 Task 已完成。API 20 构建通过，Code Linter 0 错误/6 条组件拆分建议，26 项 Hypium 测试通过。模拟器已核验发送、代码展开/横向阅读、来源与证据片段；系统缺少原文打开方式，失败提示已验证，浏览器成功展示仍需有可用浏览器的设备复核。详见 [M2 验收记录](../../acceptance/ui-milestone-2-acceptance.md)。

## Milestone 3：通过 RCP 接入 HTTP 与 SSE

阶段成果：通过同一 ChatService 切换到真实服务端地址，读取聊天、发送用户消息并接收完整保存消息和终态。协议替身可用于开发，真实连通结果须单独记录。

### UI-NET-01：封装 RCP 普通请求与响应校验

任务职能：为 ViewModel 提供符合契约的真实 HTTP 能力和明确的网络错误。

前置依赖：
- UI-SEND-01：完成接受消息到正式回复的状态闭环。
- 服务端能力门槛：聊天读取与接受接口；实现适配可用协议替身，真实接入必须由 Agent 层提供实际接口。

修改范围：
- UI 工程通信适配、开发地址配置和必要网络权限；不持有页面状态。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/transport/RcpTransport.ets`
  核对 SDK 的 RCP 请求、超时和资源释放方式，统一编码、请求取消和生命周期；主动释放请求与调用 stop 接口分别处理。对未知接受结果不进行隐式 POST 重试。
- [x] 新建 `entry/src/main/ets/chat/transport/ChatApi.ets`
  实现 ChatService 的普通请求方法，校验响应 envelope、ID、枚举、消息字段和 task revision；将服务端 JSON 转换为客户端类型。接收已终止的发送响应，不假设 202 必然仍在运行。
- [x] 新建 `entry/src/main/ets/chat/transport/ResponseValidation.ets`
  集中校验不可信 JSON 的字段、枚举、安全整数、时间、正式消息、引用定位和任务快照；供 HTTP 与 SSE 共用，不在组件内解析协议。
- [x] 新建 `entry/src/main/ets/chat/transport/ApiError.ets`
  统一传输失败、协议错误及 HTTP 拒绝；保留安全 error.code/message 和已约定的结构化冲突详情。请求未接受与结果未知不能合并成同一“重新发送”操作。
- [x] 新建 `entry/src/main/ets/chat/bootstrap/ChatConfig.ets`
  配置真实 base URL、请求超时和模拟/真实模式；开发设备可访问的地址由运行配置提供，不把 localhost 假定为开发电脑，不包含模型密钥。
- [x] 修改 `entry/src/main/ets/chat/bootstrap/ChatDependencies.ets`
  注入真实 ChatApi 或 FakeChatService，页面无需切换调用方式；启动时显式选模式，不因网络故障静默回退到假结果。
- [x] 修改 `entry/src/main/module.json5`
  增加 SDK 所需网络权限，保持现有 phone 入口和 Ability 配置。
- [x] 新建 `entry/src/test/chat/transport/ChatApi.test.ets`
  检查空归属历史消息、HTTP 拒绝、响应非法、超时/断线、任务失败但 HTTP 成功及已终止发送响应。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 ChatApi 检查。
- [x] 修改 `docs/ui-development.md`
  记录 SDK 编译、实际服务端地址配置方法和设备网络接入；真实接口尚不可用时明确记录门槛，不将替身结果写作真实连通。

补充实施文件：
- [x] 修改 `entry/src/main/ets/pages/Index.ets`
  根据显式运行模式显示“模拟预览”或“在线服务”，不将真实通信模式等同于 Agent 已验收。
- [x] 新建 `entry/src/test/chat/transport/ProtocolTransport.ets`
  提供可控 HTTP/SSE 协议替身及字节编码样例，支持重复、迟到、断流和缺口检查。
- [x] 新建 `scripts/testing/chat-protocol-server.mjs`
  提供仅监听本机的 normal/eof/failed 固定协议场景，用于设备 RCP 通信复核；不实现 Agent 或业务服务。

### UI-NET-02：接收 SSE 并安全合并任务事件

任务职能：正确解析分块事件，避免连接结束、重复回调或旧快照造成错误状态。

前置依赖：
- UI-NET-01：封装 RCP 普通请求与响应校验。
- 服务端能力门槛：SSE 事件接口。

修改范围：
- UI 工程流式传输与首版事件归一化，不透传 Runtime 内部工具或模型增量。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/streaming/SseDecoder.ets`
  实现 UTF-8 增量解码、SSE 帧缓冲、CRLF/LF、多行 data 和注释心跳；一次 RCP 回调不视为完整 JSON。设置有界缓冲，异常帧进入核对，不用 EOF 伪造完成。
- [x] 新建 `entry/src/main/ets/chat/streaming/ChatEvents.ets`
  校验和映射四种首版事件，未知事件忽略；已知事件非法字段报告协议错误。保留 taskId、requestId、taskRevision 和完整正式消息，不解析后续 reply_* 正文。
- [x] 新建 `entry/src/main/ets/chat/streaming/TaskSubscription.ets`
  通过 RCP 管理订阅和释放，使用订阅代次隔离迟到回调；连接内事件 ID 去重，发现缺口从新快照核对，不使用 Last-Event-ID 假装持久回放。
- [x] 修改 `entry/src/main/ets/chat/transport/ChatApi.ets`
  接入订阅实现；释放观察只关闭本地连接。初始终态快照即完成观察，不等待额外 task_finished。
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  按任务版本合并状态，较低版本不回退；正式消息按 ID 独立幂等合并，防止并发 HTTP 快照/事件丢消息。不同任务 revision 不比较大小；断流仅进入核对，不解除未知任务的发送限制。
- [x] 新建 `entry/src/test/chat/transport/SseDecoder.test.ets`
  覆盖中文分字节、帧跨块、多帧同块、心跳、非法 JSON、有界缓冲及未带终态的 EOF。
- [x] 新建 `entry/src/test/chat/state/TaskEvents.test.ets`
  覆盖重复/迟到事件、较旧快照、直接终态快照和保存成果后失败。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 SseDecoder 和 TaskEvents 检查。

实施记录：UI-NET-01/02 的客户端文件工作已完成，API 20 构建通过，51 项 Hypium 测试通过，Lint 0 错误/原有 6 条组件拆分建议。已有 API 20 模拟器通过 RCP 实测读取聊天、发送接受、中文/emoji 分块保存消息和终态；EOF 场景保留成果并进入 checking。以上设备通信对端为明确标注的协议替身。详见 [M3 验收记录](../../acceptance/ui-milestone-3-acceptance.md)。

剩余阶段门槛：
- [x] Agent 层已交付真实聊天读取/接受/查询和 SSE 接口及启动方式，M4 在 API 20 模拟器完成真实服务连通复核。
  通过正式 Agent API、业务服务和 SQLite 运行，模型为脚本模型；没有修改服务端源码或新增需业务层直接协商的问题。

## Milestone 4：完成停止、重试、恢复和真实闭环

阶段成果：用户能停止任务、在结果未知时安全核对、对允许重试的任务继续处理；重新进入后恢复真实聊天与任务状态。以真实 SQLite 服务端完成关键异常联调。

### UI-CTRL-01：停止生成并等待服务端确认

任务职能：提供准确的停止行为，保留已保存成果，避免提前允许下一次发送。

前置依赖：
- UI-NET-02：接收 SSE 并安全合并任务事件。
- 服务端能力门槛：停止接口及收尾后的外部终态。

修改范围：
- UI 工程的停止状态、请求控制及交互提示。

文件与工作清单：
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  为停止操作分配独立 requestId，进入 stopping；202 不解除限制，等待终态快照或查询确认。停止响应丢失时按停止请求查询原任务，重发使用原 ID；终态与停止响应交错时不回退到 stopping。
- [x] 修改 `entry/src/main/ets/chat/components/Composer.ets`
  正在停止时阻止重复点击，保留草稿编辑；发送响应尚未知、拿不到 taskId 时展示核对状态，取得任务身份后才能请求停止，不虚构已停止。
- [x] 修改 `entry/src/main/ets/chat/components/RequestStatus.ets`
  显示停止中、待核对及真实终态；正常完成胜过取消请求时显示完成，已保存消息不撤销。
- [x] 修改 `entry/src/main/ets/chat/demo/FakeChatService.ets`
  增加停止接受后延迟终止、正常完成竞争和停止请求响应丢失场景。
- [x] 新建 `entry/src/test/chat/recovery/StopFlow.test.ets`
  覆盖停止 202、终态先于响应、重复停止、无 taskId 核对和停止不删除成果。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 StopFlow 检查。

### UI-CTRL-02：区分网络重发与业务失败重试

任务职能：在不重复接受用户消息或重新处理旧意图的前提下，提供安全重试入口。

前置依赖：
- UI-NET-02：接收 SSE 并安全合并任务事件。
- 服务端能力门槛：请求查询、重试接口和第 6 节资格规则。

修改范围：
- UI 工程的请求关联与重试交互，重试动作选择仍归服务端。

文件与工作清单：
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  网络结果未知时先查原 requestId；确认不存在才用原 ID/原体重发，查询不可用则保持待核对。任务失败后重试使用新 requestId 和原 taskId，不重新发送 text、不复制用户气泡。
- [x] 修改 `entry/src/main/ets/chat/state/ChatState.ets`
  重试入口只来自真实 TaskSnapshot.canRetry。新操作接受后隐藏旧入口并核对 latestTask；停止、读取和网络重放不改变最近任务身份。冲突后刷新，不从当前题或消息 origin 推断资格。
- [x] 修改 `entry/src/main/ets/chat/components/RequestStatus.ets`
  区分未接受发送、接受状态未知及已失败任务的提示；断线与任务失败的按钮均显示“重试”，不使用“核对状态”作为按钮文案。点击行为按当前状态分别执行原任务查询恢复或业务重试，不能因文案一致而复用错误请求路径。服务端拒绝旧任务重试时说明当前可用状态，不静默重路由。
- [x] 修改 `entry/src/main/ets/chat/demo/FakeChatService.ets`
  增加已接受响应丢失、旧任务失效、唯一重试后继、评价已存后继续/展示和同 ID 原体冲突场景。
- [x] 新建 `entry/src/test/chat/recovery/RetryFlow.test.ets`
  覆盖网络重发 ID 保留、业务重试新 ID、重复重试、同版本幂等、资格变更 revision 和后续交互使旧重试失效；断线状态点击“重试”先查询原任务，不新增用户消息或直接执行业务重试。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 RetryFlow 检查。

### UI-REC-01：恢复历史、未确认请求与活跃任务

任务职能：断线、后台切换或应用重开后，依据服务端事实恢复聊天和可操作状态。

前置依赖：
- UI-CTRL-01：停止生成并等待服务端确认。
- UI-CTRL-02：区分网络重发与业务失败重试。
- 服务端能力门槛：一致聊天快照、历史分页、持久请求索引和重启核对。

修改范围：
- UI 工程的生命周期、历史分页及最小未确认操作存储；不在客户端持久化另一份正式聊天数据库。

文件与工作清单：
- [x] 新建 `entry/src/main/ets/chat/recovery/PendingRequestStore.ets`
  使用设备本地存储保存尚未确认的 send/retry/stop 操作 ID、原请求体和目标；先记录再发起写请求，明确失败则清理，已接受则用服务端记录接管。仅用于响应丢失及应用重开后的核对，不当作正式业务结果。
- [x] 修改 `entry/src/main/ets/chat/state/ChatViewModel.ets`
  恢复时先核对未确认操作并加载 GET /chat，合并正式消息、activeTask 和 latestTask；有活跃任务恢复观察，有失败终态显示合规重试入口。保留 server_restarted 原因及保存成果，不自动重试业务。更早消息按 cursor 翻页并去重，空页和失败可以继续阅读已加载内容。
- [x] 修改 `entry/src/main/ets/chat/components/MessageList.ets`
  接通加载更早消息，在头部插入历史时保持可见消息位置；新消息、恢复刷新和翻页不强制拉回底部。
- [x] 修改 `entry/src/main/ets/pages/Index.ets`
  将页面观察生命周期接入 ViewModel，避免重复订阅；视图销毁不等于停止服务端任务。
- [x] 修改 `entry/src/main/ets/entryability/EntryAbility.ets`
  前后台切换和资源销毁通知依赖组装层；后台可释放观察连接，回前台重新核对。使用 SDK 实际生命周期方法，防止重新创建多份 ViewModel 导致重复请求。
- [x] 修改 `entry/src/main/ets/chat/bootstrap/ChatDependencies.ets`
  注入设备存储和统一页面生命周期所有权，关闭时释放订阅与 RCP 资源；不因释放网络会话调用业务 stop。
- [x] 新建 `entry/src/test/chat/recovery/RecoveryFlow.test.ets`
  覆盖发送前记录失败、响应丢失后重开、后台迟到回调、活跃任务恢复、服务端重启、历史分页和 legacy 消息。
- [x] 修改 `entry/src/test/List.test.ets`
  注册 RecoveryFlow 检查。

### UI-INT-01：完成真实服务端联调并整理运行入口

任务职能：证明首版聊天页在真实设备/模拟器与持久服务端之间完成学习、异常处理和恢复。

前置依赖：
- UI-SOURCE-01：提供消息级来源查看。
- UI-REC-01：恢复历史、未确认请求与活跃任务。
- Agent 层交付全部服务端能力门槛，包含真实业务聊天持久化及 HTTP/SSE 适配；不能用 Agent M4 或业务 M6 单独完成替代整个门槛。

修改范围：
- UI 工程联调问题修正、设备流程检查及运行说明；服务端不符合契约的问题提交给 Agent 层，不用客户端假结果规避。

文件与工作清单：
- [x] 新建 `entry/src/ohosTest/ets/test/ChatFlow.test.ets`
  通过现有设备检查框架覆盖首版页面操作，并区分可重复协议替身检查和真实服务联调；核心场景包括开始学习、澄清、追问不提交原题、回答评价、消息来源、停止和恢复。真实模型输出不使用固定正文断言。
- [x] 修改 `entry/src/ohosTest/ets/test/List.test.ets`
  注册 ChatFlow，保留已有 Ability 检查，避免默认自动测试依赖付费模型或不可用网络；真实场景通过明确联调配置运行。
- [x] 修改 `entry/src/main/ets/chat/bootstrap/ChatConfig.ets`
  整理实际开发联调配置，确保真实模式失败可见、模拟模式有明确标识；不把机器私有地址或密钥作为通用默认值。
- [x] 修改 `docs/ui-development.md`
  写明 DevEco/SDK 实际版本、构建与安装步骤、模拟/真实切换、服务端启动依据和故障核对。记录 Markdown 兼容性及设备键盘、滚动、来源弹层的实际检查结果。
- [x] 新建 **规划库** `docs/acceptance/ui-milestone-4-acceptance.md`
  记录真实 SQLite 下接受后断线、评价后失败、主题切换后旧任务重试被拒绝、停止竞争、应用重开及服务端重启的结果。列出实际 UI/服务端版本和未完成事项，不把测试替身称为真实联调；发现问题后在其所属 Task 的明确文件范围内修正并复查。

补充实施文件与结果：
- [x] 新建 `entry/src/main/ets/chat/recovery/DevicePendingRequestStore.ets`，隔离设备 Preferences 与可替换日志接口。
- [x] 新建 `entry/src/test/chat/recovery/RecoverySupport.ets`，提供确定性请求 ID，避免 Hypium UUID 替身影响竞争检查。
- [x] 新建 `scripts/testing/real-chat-server.mjs`，加载真实后端构建并仅通过本地测试开关注入连接/模型故障，不伪造协议结果。
- [x] 新建 `docs/ui-milestone-4-acceptance.md`，在 UI 仓库保存可提交的验收记录；规划库 docs 按当前 Git 忽略规则仅本地同步。

完成记录：API 20 应用/设备测试 HAP 构建通过，本地 71 项测试、真实服务设备 3 项测试通过，Code Linter 0 错误/原有 6 条建议。真实服务使用正式 Agent/业务/SQLite 和脚本模型，不宣称真实模型质量。详见 [M4 验收](../../acceptance/ui-milestone-4-acceptance.md)。

## 执行顺序与完成标记

建议按 M1 → M2 → M3 → M4 推进，以每个 Milestone 的可运行结果作为阶段验收目标：

- M1：在设备或模拟器中运行模拟聊天页，建立客户端契约、聊天状态和原生页面骨架。
- M2：用模拟服务完成首版消息交互，覆盖完整 Markdown、代码块、消息来源和发送状态闭环。
- M3：通过 RCP 接入 HTTP 与 SSE，完成真实服务通信与任务事件归并。
- M4：完成停止、重试、恢复和真实闭环，验证持久化服务下的异常处理与应用重开。

每个 Task 的直接依赖是开始条件，同一 Milestone 内按依赖安排执行。M1、M2 可使用模拟服务推进；M3、M4 的真实接入与验收还需满足对应任务列出的服务端能力门槛。

任务共 12 项。先交付可运行阶段，再推进下一阶段；仅编写文档、创建空文件或接上模拟事件不代表对应真实能力完成。Task 内明确要求的工作未完成时保留未勾选，记录具体服务端门槛。

UI 后续若增加逐字生成或行内引用，应另列新任务及依赖，保持现有 ID 稳定。当前首版不为这两项预留空组件或增加无用框架。
