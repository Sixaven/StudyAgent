# StudyAgent 调试功能后端任务清单

日期：2026-10-05。依据 DBG-2 方案；后端五个 Milestone 已实现并通过离线自动化与脚本验收；不代表 UI 或真实模型教学质量验收完成。

默认工程根目录：`D:/VsCode/Project/StudyAgent`。下列文件路径均相对该后端工程。
UI 工程为 `D:/Harmony/Project/StudyAgent`，本清单不安排 UI 文件修改。

功能依据：[技术方案功能地图](../../debug/debug-design.md#3-功能地图)。
接口、版本、错误和恢复行为以[接口契约](../../debug/debug-api-contract.md)为准。
Task 格式遵循[Task 编写约定](../task-format.md)。

范围：F01 的后端能力配置与服务接入，以及 F02–F06 的全部后端职责，包括原有聊天、
Agent、模型与业务存储接入。悬浮入口、页面、FakeDebugService、ResetJournal 和设备
状态清理由前端承担；此处不重复拆分。公共行为或字段缺口先提交主对话确认，不自行改协议。

阶段结果为渐进实现，完整首版交付要求全部 Milestone 完成。前端可先使用已确定契约
开发 fake 与响应校验；真实重置联调依赖 M4 和 M5，不能以环境接口通过代替全部能力通过。

## Milestone 1：运行环境查询和聊天 v0.4 接入

阶段结果：后端采用统一调试契约，可查询实际运行环境；正常聊天写入绑定当前 chat，
后续重置不会依赖可选身份校验。覆盖 F01、F02 和 F06 的协议前提。

### AG-DBG-01-01：建立后端公共契约和受控能力接口

任务职能：
为调试服务提供确定的数据类型、错误类型和窄接口，避免后续功能分别定义公共字段。

前置依赖：

- 无。

修改范围：

- 调试应用层契约与能力接口；业务和 Agent 不反向依赖这些 DTO，不创建共享 SDK 或通用动作执行器。

文件与工作清单：

- [x] 新建 `src/application/debug/contracts/environment.ts`
      声明环境、协议版本与能力 DTO，固定调试 1.0、聊天 0.4 的字段和 read/script/real 空值规则。
- [x] 新建 `src/application/debug/contracts/trace.ts`
      声明任务摘要、事件、工具、证据、分页、调用索引和预览 DTO；必填字段、枚举和 null 语义与接口契约一致。
- [x] 新建 `src/application/debug/contracts/learning.ts`
      声明当前学习摘要，区分 chatId、scope、stateVersion 与调用时事实；不直接把完整领域对象作为 HTTP 响应。
- [x] 新建 `src/application/debug/contracts/reset.ts`
      声明重置输入、running/completed 回执及安全错误类型；身份字段和进程内 phase 明确区分。
- [x] 新建 `src/application/debug/ports/queries.ts`
      定义环境、持久任务、当前学习快照的受控读取接口，明确不存在与不可用的差异。
- [x] 新建 `src/application/debug/ports/trace-store.ts`
      定义任务作用域内的事件/模型调用写入、读取、分页和按旧 chat 清理能力，保留截断与淘汰信息。
- [x] 新建 `src/application/debug/ports/reset.ts`
      定义执行屏障、回执读取和同步清理提交接口；不暴露 SQL、数据库连接或整个业务管理系统。

### AG-DBG-01-02：升级聊天写协议并同步后端调用方

任务职能：
让 send/stop/retry 都携带并校验 expectedChatId，保留原有接受、幂等和成果复用语义。

前置依赖：

- AG-DBG-01-01：建立后端公共契约和受控能力接口。

修改范围：

- 原聊天输入与持久请求指纹、后端宿主和已有检查；不修改消息/SSE/累计回复预览格式，不接入 UI pending。

文件与工作清单：

- [x] 修改 `src/application/chat/services/acceptance.ts`
      send 严格接收 requestId、expectedChatId、text；先校验当前 chat 身份，再处理同 chat 的幂等和 busy，缺失/旧身份分别明确拒绝。
- [x] 修改 `src/application/chat/services/lifecycle.ts`
      stop/retry 严格接收 requestId、expectedChatId；指纹保留原身份，不能把旧聊天的任务控制请求绑定新 chat。
- [x] 修改 `src/application/chat/contracts.ts`
      固定内部写输入的 chat 身份及必要类型，不改变已有正式任务状态和对外成果语义。
- [x] 修改 `scripts/support/langchain/chat-fixture.ts`
      公共 post helper 读取并保留发送时 chatId；网络重放仍使用原 ID、原身份和原正文，不能临时改绑。
- [x] 修改 `scripts/acceptance/chat-api.ts`
      HTTP 宿主使用 v0.4 正文，保留原有遗留任务核对与停止/重试行为。
- [x] 修改 `scripts/acceptance/learning/materials.ts`
      仅升级现有 ChatAcceptance/控制调用的身份输入，保留本地已有改动和教学验收逻辑。
- [x] 修改 `tests/integration/chat-api/acceptance.test.ts`
      同步正常发送和重放样例，并覆盖缺少 expectedChatId、旧身份及同 ID 不同输入；不能通过放宽校验保留旧样例。
- [x] 修改 `tests/integration/chat-api/lifecycle.test.ts`
      升级停止与重试样例，保持先前资格、后继任务和幂等规则。
- [x] 复用 `tests/integration/chat-api/reading.test.ts`
      现有写事实来自存储夹具，没有旧版 HTTP 发送正文；保留原 GET 契约并纳入回归，无需改写夹具。
- [x] 修改 `tests/streaming/execution.test.ts`
      升级直接调用接受/控制服务的输入，确保累计预览和保存关联语义不受改动影响。
- [x] 修改 `tests/agent/chat/routing.test.ts`
      升级未经过公共 helper 的直接发送和 retry 请求，保留原路由与澄清检查。
- [x] 修改 `tests/agent/langchain/integration.test.ts`
      升级直接 stop 请求，避免公共 helper 已更新但 LangChain 集成宿主仍发送旧协议。

### AG-DBG-01-03：提供实际环境查询与独立调试 HTTP 入口

任务职能：
让开发者读取真实启动值和调试能力，关闭调试时获得明确 debug_disabled。

前置依赖：

- AG-DBG-01-02：升级聊天写协议并同步后端调用方。

修改范围：

- F01/F02 的配置、环境查询、独立路由和启动组装；不探测付费模型，不提供运行时配置修改。

文件与工作清单：

- [x] 新建 `config/debug.json`
      保存已确定的 enabled 与五项容量默认值，不增加新的业务或模型配置入口。
- [x] 新建 `src/bootstrap/debug/config.ts`
      在启动时读取并校验布尔值、正整数和容量关系；不静默回退错误配置。
- [x] 新建 `src/application/debug/services/environment.ts`
      投影实际服务模式、执行器、模型、能力、协议版本和启动实例标识，read 模式不伪造执行器。
- [x] 新建 `src/infrastructure/http/debug/routes.ts`
      提供独立调试命名空间路由，先实现 environment；关闭调试统一拒绝，预留具名服务注入而非任意 action 分发。
- [x] 新建 `src/infrastructure/http/debug/validation.ts`
      校验方法、查询重复项、路径参数和 JSON 输入；固定 later endpoints 的安全参数规则，不接受客户端 userId 或数据库路径。
- [x] 新建 `src/infrastructure/http/debug/dto.ts`
      按明确 DTO 输出成功/错误外壳，屏蔽底层错误与私密字段；不复写一套业务状态推导。
- [x] 修改 `src/infrastructure/http/chat/server.ts`
      在聊天路由白名单判断前交给调试适配器，复用现有 HTTP server；read 模式也能挂载独立调试服务。
- [x] 新建 `src/bootstrap/debug/create-debug.ts`
      组装环境服务、运行实例标识和调试依赖；记录存储、查询与重置能力由后续任务逐步加入。
- [x] 修改 `src/bootstrap/chat/api.ts`
      接收实际启动模式与调试配置，注入独立路由依赖，统一拥有数据库与服务生命周期。
- [x] 修改 `scripts/operations/chat-server.ts`
      将实际 mode、engine、model 和调试配置传入组装，启动信息升级为 v0.4；read 的显示不能使用脚本模型占位值。
- [x] 新建 `tests/integration/debug/environment.test.ts`
      使用隔离服务覆盖三种启动模式、禁用配置和只读检查，不触发模型调用。
- [x] 修改 `package.json`
      将 `tests/integration/debug/` 的直接测试文件纳入 npm test，避免新增目录检查未被实际执行。

## Milestone 2：可查询的任务执行时间线

阶段结果：两种引擎的外部任务能够记录和查询路由、工具、模型边界与保存过程，日志失败
不影响业务，重启或超限有明确缺失信息。覆盖 F03，并为 F05 提供关联与存储基础。

### AG-DBG-02-01：建立隔离且有界的调试记录存储

任务职能：
按用户、chat 和外部 task 保存有限事件，提供正确的分页、淘汰和缺口信息。

前置依赖：

- AG-DBG-01-03：提供实际环境查询与独立调试 HTTP 入口。

修改范围：

- 调试基础设施及记录组装，不新增日志 SQLite 表，不从缓存推断正式任务成功。

文件与工作清单：

- [x] 新建 `src/infrastructure/debug/memory-trace-store.ts`
      实现事件递增 ID、模型调用记录、UTF-8 容量统计和有限任务保留；整条页响应计入上限，超大记录截断，不截断标识或枚举。
- [x] 新建 `src/infrastructure/debug/event-projection.ts`
      将受控观测转换为具名事件与工具详情，保留校验、失败、取消和证据元数据；禁止直接序列化 Error 或 Runtime 全状态。
- [x] 修改 `src/bootstrap/debug/create-debug.ts`
      按启动配置创建唯一记录存储，禁用时不建立采集链，不另创建数据库连接。
- [x] 新建 `tests/integration/debug/trace.test.ts`
      覆盖页字节上限、增量缺口、调用索引淘汰、无记录与重启实例变化，并确认缓存作用域隔离。

### AG-DBG-02-02：接入外部任务与两种引擎的执行观测

任务职能：
让一次聊天执行的路由、模型、工具和应用收尾准确关联到同一外部任务。

前置依赖：

- AG-DBG-02-01：建立隔离且有界的调试记录存储。

修改范围：

- F03 的应用执行与 Agent 观察边界；不改模型调用次数、业务结算、进展映射或正式任务终止策略。

文件与工作清单：

- [x] 新建 `src/agent/observability/contracts.ts`
      定义与调试 DTO 无依赖的执行观测和可信作用域类型，覆盖外部 task/runtime/round/call 关联。
- [x] 新建 `src/agent/observability/scope.ts`
      提供观察作用域与安全发布，隔离同步抛错和异步拒绝；迟到回调绑定原任务，不能使用全局当前任务变量。
- [x] 修改 `src/application/chat/services/execution.ts`
      接受事务提交后创建调试作用域，记录已确认路由、消息保存和应用收尾后的终态；保持原终端 diagnostic 接收器。
- [x] 复用 `src/agent/chat/runner.ts`
      保留现有公共 progress 和诊断映射；标准工具观测在两个引擎统一发出，外部任务作用域由 ChatExecution 注入，避免重复转发。
- [x] 修改 `src/agent/chat/routing/router.ts`
      为路由及 callChatModel 起止提供调用身份，失败和取消仍结束观测，无 Runtime 的调用也可关联。
- [x] 修改 `src/agent/runtime/runtime.ts`
      在 manual 模型与工具边界补齐标准观测，不把观察回调交给模型或变成受控工具。
- [x] 修改 `src/agent/engines/langchain/middleware.ts`
      将 LangChain 模型/工具边界映射为同一观测，防止中间件与公共发送边界重复计数。
- [x] 修改 `src/agent/context/diagnostics.ts`
      将预算和 usage 绑定对应调用，继续保留原接收器和失败隔离；不依赖 application/debug。
- [x] 修改 `src/bootstrap/chat/api.ts`
      注入观察适配器和作用域，关闭调试时正常聊天不依赖记录设施。
- [x] 修改 `tests/integration/debug/trace.test.ts`
      覆盖两种引擎及 route/learning/follow_up、观测异常、取消和无 Runtime 路径，核对正式成果与模型调用次数未改变。

### AG-DBG-02-03：提供任务摘要与事件分页查询

任务职能：
让 UI 查询最新或指定任务的正式结果与缓存记录，并正确区分无任务和日志不可用。

前置依赖：

- AG-DBG-02-02：接入外部任务与两种引擎的执行观测。

修改范围：

- F03 查询与 HTTP 接入，不新增调试 SSE，不把日志游标作为永久回放位置。

文件与工作清单：

- [x] 新建 `src/application/debug/services/trace.ts`
      组合持久任务摘要、调用索引和记录可用信息；查询限定当前用户当前 chat，未知任务返回 not_found。
- [x] 修改 `src/infrastructure/http/debug/routes.ts`
      挂载 latest、指定任务和 events 三个 GET，latest 优先匹配；available 空页与 unavailable 空页的状态准确。
- [x] 修改 `src/infrastructure/http/debug/validation.ts`
      实现 after 非负安全整数、limit 默认 50/上限 100 和重复/未知参数拒绝。
- [x] 修改 `src/bootstrap/debug/create-debug.ts`
      将已有聊天任务查询转换为窄读取接口，不能让 HTTP 层直接查询 SQL。
- [x] 修改 `tests/integration/debug/trace.test.ts`
      覆盖 latest 无任务、指定已失败任务、跨用户/旧 chat、分页缺口和持久摘要在缓存缺失时仍可读。

## Milestone 3：当前学习事实与模型调用快照

阶段结果：UI 能分别读取当前学习状态和指定模型调用的脱敏输入、预算、证据及 usage，
二者的身份、版本和缺失语义明确。覆盖 F04、F05。

### AG-DBG-03-01：提供一致的当前学习状态查询

任务职能：
从当前聊天 pointer 读取业务事实，返回受限摘要而非重新计算或拼造学习状态。

前置依赖：

- AG-DBG-01-03：提供实际环境查询与独立调试 HTTP 入口。

修改范围：

- F04 的业务读取与调试投影，不改结算规则，不返回全量历史或任意用户数据。

文件与工作清单：

- [x] 修改 `src/business/learning/services/context-service.ts`
      将现有会话读取复用为可加入已有同步事务的能力，原 getSession 行为保持；不导入调试 DTO。
- [x] 新建 `src/application/debug/services/learning-context.ts`
      组合当前 scope、stateVersion、session、步骤、评价存在性、mastery 和 pendingReview，按契约截断摘要并保留空值。
- [x] 修改 `src/bootstrap/chat/api.ts`
      在同一读取边界内解析 pointer、调用 ContextService 和主题读取，避免版本与会话混合；存储故障不投影为空会话。
- [x] 修改 `src/bootstrap/debug/create-debug.ts`
      注入具名学习事实读取能力，不给予调试服务完整业务管理入口。
- [x] 修改 `src/infrastructure/http/debug/routes.ts`
      挂载 learning-context GET，无当前会话为 200/null，故障为明确不可用。
- [x] 新建 `tests/integration/debug/context.test.ts`
      覆盖未学习、待回答、评价后和完成后事实，检查版本一致、摘要截断及真实读取故障。

### AG-DBG-03-02：捕获最终模型输入及调用诊断

任务职能：
在实际调用边界捕获脱敏输入快照，覆盖 manual、langchain、脚本、路由和追问。

前置依赖：

- AG-DBG-02-02：接入外部任务与两种引擎的执行观测。

修改范围：

- F05 的请求捕获、脱敏和记录，不改实际发送内容，不持久化私密推理、请求头或凭据。

文件与工作清单：

- [x] 新建 `src/infrastructure/debug/model-preview.ts`
      对允许请求字段和 script ContextSnapshot 做投影、脱敏和 UTF-8 截断，originalBytes 统计脱敏后截断前长度。
- [x] 修改 `src/agent/observability/contracts.ts`
      增加最终输入、提交状态和诊断观察类型，保持无调试 DTO/供应商类型依赖。
- [x] 修改 `src/agent/context/diagnostics.ts`
      关联真实调用预算、usage、拒绝来源及提交状态，没有数据保持未知，不从估算伪造 token。
- [x] 修改 `src/infrastructure/models/chat-model.ts`
      在 manual 最终请求构造和实际发送边界发出观测，预算拒绝仍可保留 submitted=false 的允许预览。
- [x] 修改 `src/infrastructure/models/langchain/model.ts`
      在自定义 fetch 实际 JSON body 边界捕获 LangChain 最终请求，保持 SDK 的调用、流式和错误处理语义。
- [x] 修改 `src/infrastructure/models/request-context.ts`
      使最终预算检查和供应商 usage 通过同一调用身份发布；供应商未返回的分项保持 null，不推算缺失 totalTokens。
- [x] 修改 `src/agent/chat/routing/router.ts`
      在脚本调用前观察实际传入上下文，路由/追问与引擎模型调用采用相同身份规则。
- [x] 修改 `src/agent/runtime/runtime.ts`
      捕获 manual 脚本模型的实际输入，source 为 script_context，不以重新构造的网络请求代替。
- [x] 修改 `src/agent/engines/langchain/middleware.ts`
      保留 LangChain 调用作用域，使脚本适配器的实际输入捕获绑定同一 task/call；不能用框架转换前的上下文冒充脚本最终输入。
- [x] 修改 `fixtures/agent/langchain/script.ts`
      在 LearningScriptModel 重建并交给 script 的实际 ContextSnapshot 边界发出 script_context 观测；覆盖框架工具描述和消息转换后的真实输入，不导入调试应用 DTO。
- [x] 修改 `src/infrastructure/debug/event-projection.ts`
      将新观测投影到对应调用记录，关联预算、证据和事实版本；未构造输入保留 preview=null。
- [x] 修改 `tests/integration/debug/context.test.ts`
      覆盖实际发送与最终裁剪一致、脚本输入、本地/供应商拒绝、脱敏、截断和缺少 usage，不再次调用模型恢复预览。

### AG-DBG-03-03：提供指定调用详情与稳定索引

任务职能：
让 UI 按 taskId+callId 查询调用时快照，当前学习事实变化不改写已有记录。

前置依赖：

- AG-DBG-02-03：提供任务摘要与事件分页查询。
- AG-DBG-03-02：捕获最终模型输入及调用诊断。

修改范围：

- F05 的索引、查询和 HTTP 接入；不增加全历史请求下载，不把调用快照当作正式学习事实。

文件与工作清单：

- [x] 修改 `src/application/debug/services/trace.ts`
      增加具名模型调用读取，taskId 内关联 callId，记录不存在与任务不存在分别返回规定错误。
- [x] 修改 `src/infrastructure/debug/memory-trace-store.ts`
      完成调用索引、预算、usage 和快照的联合容量管理，索引不能留下声称可读却已淘汰的详情。
- [x] 修改 `src/infrastructure/http/debug/routes.ts`
      挂载 model-calls GET，返回明确 checkedAt、serverInstanceId 和原任务身份。
- [x] 修改 `tests/integration/debug/context.test.ts`
      覆盖不同任务同 callId 隔离、当前事实变化后旧快照稳定、模型调用失败但详情可读，以及已淘汰预览的 trace_unavailable。

## Milestone 4：后端重置事务与可核对回执

阶段结果：重置先等待旧执行收尾，再同事务清理旧用户事实、创建新聊天并保存完成回执；
网络响应丢失可查询，旧请求无法污染新聊天。覆盖 F06 后端核心。

### BIZ-DBG-04-01：提供数据所属模块的受控清理能力

任务职能：
由学习和聊天事实所属模块清理本用户旧数据，保持知识、主题及其他用户不变。

前置依赖：

- AG-DBG-01-01：建立后端公共契约和受控能力接口。

修改范围：

- learning 的维护能力及对应 SQLite 实现；不让业务依赖 SQLite，不向 Agent 注册重置工具。

文件与工作清单：

- [x] 修改 `src/business/learning/ports/learning-unit-of-work.ts`
      在现有受控事务边界声明用户学习/聊天清理能力，不增加零散数据库端口，不允许参与者逃逸事务后写入。
- [x] 新建 `src/business/learning/services/reset-service.ts`
      编排本用户学习事实和聊天事实清理，保留首次使用语义；通过受控事务能力操作，不列 SQL 或数据库表名。
- [x] 新建 `src/infrastructure/sqlite/learning/maintenance/learning-reset.ts`
      清理学习记录、操作幂等、版本、完成、掌握度和复习数据，所有删除限定 user_id。
- [x] 新建 `src/infrastructure/sqlite/learning/maintenance/chat-reset.ts`
      清理聊天事实和消息/成果关联，保留全局 chat_backfills，防止旧投影重建旧消息。
- [x] 修改 `src/infrastructure/sqlite/connection/unit-of-work.ts`
      注入事务受控维护参与者，保留原事务回调和 guard 语义；重置事务延迟外键检查，提交前校验，不关闭 foreign_keys。
- [x] 修改 `src/bootstrap/chat/index.ts`
      组装业务清理服务及新聊天建立的事务能力，仍由外层拥有连接，模型只获得原有受控学习工具。
- [x] 修改 `src/business/learning/index.ts`
      导出必要维护类型/业务服务，不把 SQLite 或调试应用 DTO 纳入业务公开出口。
- [x] 新建 `tests/integration/debug/reset/storage.test.ts`
      用隔离真实 SQLite 覆盖学习/聊天清理、循环外键、其他用户和保留范围，不以空库删除替代已有事实检查。

### AG-DBG-04-02：建立回执存储和同事务重置提交

任务职能：
把外部请求/任务清理、新聊天建立和持久完成回执与业务清理合为一次原子提交。

前置依赖：

- BIZ-DBG-04-01：提供数据所属模块的受控清理能力。

修改范围：

- 请求/任务所属存储、重置回执与共享事务组装；不在 debug 存储集中编写业务表删除规则。

文件与工作清单：

- [x] 新建 `src/infrastructure/sqlite/schema/006-debug-reset.ts`
      创建独立 debug_reset_receipts，以 user_id+request_id 为键，无 chats/tasks 外键，不保存学习正文，不自动过期。
- [x] 修改 `src/infrastructure/sqlite/connection/migrations.ts`
      追加有序迁移，不改已应用迁移正文和 checksum；实施时若 006 已被其他功能使用，先明确改名及登记一致性。
- [x] 新建 `src/infrastructure/sqlite/debug/reset-receipt-store.ts`
      实现用户级回执读取、指纹冲突及稳定结果保存，可在旧 chat 删除后读取，也参与外层同事务提交。
- [x] 修改 `src/application/chat/ports.ts`
      在外部任务存储契约增加受控用户清理能力，保持该数据归属应用模块。
- [x] 修改 `src/infrastructure/sqlite/chat-api/task-store.ts`
      清理本用户 requests、pointers、tasks，处理 parent 自引用，不删除重置回执。
- [x] 新建 `src/bootstrap/debug/reset-unit.ts`
      通过已有共享连接事务组合业务维护、应用记录清理、旧 chat 再校验、新 chat 和回执，保持同步回调与错误回滚。
- [x] 修改 `src/bootstrap/chat/index.ts`
      暴露必要的受控事务组合点，复用原新聊天初始化规则，不把连接或任意 SQL 能力交给调试服务。
- [x] 修改 `tests/integration/debug/reset/storage.test.ts`
      覆盖全部 17 表、空新 chat、回执跨下一次重置保留、重复请求，以及中途异常时事实和回执一起回滚。
- [x] 修改 `package.json`
      将 `tests/integration/debug/reset/` 的直接测试文件纳入 npm test。

### AG-DBG-04-03：建立可恢复的写屏障和执行收尾能力

任务职能：
重置期间阻止新聊天写请求，取消并等待旧任务完整结束，清理后能够继续接收新聊天。

前置依赖：

- AG-DBG-01-02：升级聊天写协议并同步后端调用方。

修改范围：

- F06 的用户级执行门禁和现有聊天生命周期；不复用永久 close，不阻止旧任务必要收尾或普通只读请求。

文件与工作清单：

- [x] 新建 `src/application/chat/services/write-gate.ts`
      定义正常、重置和关闭的受控门禁，重置返回 reset_in_progress，不能用一个 closing 标志混淆临时屏障与永久关闭。
- [x] 修改 `src/application/chat/services/execution.ts`
      提供暂停接受、取消并等待 active.done 的能力，覆盖 saved、业务中断、终态与 finally；未确定空闲时不提前解除屏障。
- [x] 修改 `src/application/chat/services/acceptance.ts`
      将门禁接入接受路径，遵守当前身份、幂等、屏障和 busy 的已确定顺序，屏障期间不创建新消息或任务。
- [x] 修改 `src/application/chat/services/lifecycle.ts`
      stop/retry 接入同一门禁；正常重启核对不自动重放模型，read 无执行器也能参与重置屏障。
- [x] 修改 `src/bootstrap/chat/api.ts`
      统一组装门禁，提供给调试协调能力和原聊天服务，不建立第二套互不知情的状态。
- [x] 新建 `tests/integration/debug/reset/coordinator.test.ts`
      覆盖路由、模型、工具保存和 finally 等待中的取消，证明旧执行未结束不能清理且后续新 chat 可写。

### AG-DBG-04-04：完成幂等重置服务及 POST/GET 核对接口

任务职能：
执行一次可恢复重置，响应丢失后仍能查询原回执，并正确处理并发和未知结果。

前置依赖：

- AG-DBG-04-02：建立回执存储和同事务重置提交。
- AG-DBG-04-03：建立可恢复的写屏障和执行收尾能力。
- AG-DBG-02-03：提供任务摘要与事件分页查询。

修改范围：

- F06 后端协调和 HTTP；不实现 UI journal、本地清理或自动创建新 requestId 的重发策略。

文件与工作清单：

- [x] 新建 `src/application/debug/services/reset.ts`
      先查原完成回执，再校验身份与建立用户屏障；同 ID 同体共享 Promise，不同体/不同请求冲突分开处理；协调失败清理登记但空闲前保留屏障。
- [x] 修改 `src/infrastructure/http/debug/routes.ts`
      实现 reset-learning POST 与 request GET；POST 提交后 200，GET 200/202/明确 404；15 秒只结束 HTTP 等待，断线不取消后台操作。
- [x] 修改 `src/infrastructure/http/debug/validation.ts`
      重置严格校验 UUID、expectedChatId 和额外字段，区分 debug_disabled 与 reset_receipt_not_found。
- [x] 修改 `src/bootstrap/debug/create-debug.ts`
      注入门禁、收尾、重置事务和回执读取，read 模式跳过执行取消但仍执行同步清理。
- [x] 修改 `src/bootstrap/chat/api.ts`
      接入重置协调器，提交后清旧 chat 缓存及任务流；清理观测缓存失败不能否定已提交回执。
- [x] 修改 `src/infrastructure/http/chat/events.ts`
      提供按旧 chat/task 释放订阅能力，不把重置伪造为普通 task_finished。
- [x] 修改 `src/application/chat/streaming/reply-streams.ts`
      清理旧任务累计预览，迟到流片段不得为已删除任务重新建立状态。
- [x] 修改 `tests/integration/debug/reset/coordinator.test.ts`
      覆盖同 ID 重放、改体、并发、stale_chat、禁用查询、HTTP 超时仍执行、实际失败后可继续核对，以及完成后无旧回写。

## Milestone 5：关闭、重启与后端集成闭环

阶段结果：后端所有调试接口与聊天 v0.4 在隔离运行环境形成闭环，响应丢失、进程中断和
关闭行为符合协议，可供前端真实联调；不宣称 UI 或真实教学质量已经验收。

### AG-DBG-05-01：统一重置操作和正常服务关闭顺序

任务职能：
关闭服务时等待已启动重置和聊天收尾，数据库不会在后台清理仍运行时被释放。

前置依赖：

- AG-DBG-04-04：完成幂等重置服务及 POST/GET 核对接口。

修改范围：

- 生命周期与后台操作登记；不改变外层统一数据库关闭权，也不阻止资料采集原有关闭流程。

文件与工作清单：

- [x] 修改 `src/application/debug/services/reset.ts`
      提供停止接受新重置及等待登记操作的能力，登记 Promise 独立于 response，终止异常不留下永久运行条目。
- [x] 修改 `src/bootstrap/chat/api.ts`
      先停止接受，再取消/等待聊天和重置，释放预览与订阅后关闭 HTTP，最后调用业务系统 close。
- [x] 修改 `scripts/operations/chat-server.ts`
      信号关闭沿用统一入口，强制退出时保留可核对的持久事实，启动不自动重放模型或清理请求。
- [x] 修改 `tests/integration/debug/reset/coordinator.test.ts`
      覆盖关闭与重置并发、无执行器关闭、事务失败后的门禁状态以及连接不被提前释放。

### AG-DBG-05-02：提供隔离恢复场景与后端接口闭环

任务职能：
用真实 HTTP/SSE 和临时 SQLite 证明重置恢复与新聊天再学习，并为前端提供可重复的服务场景。

前置依赖：

- AG-DBG-03-01：提供一致的当前学习状态查询。
- AG-DBG-03-03：提供指定调用详情与稳定索引。
- AG-DBG-05-01：统一重置操作和正常服务关闭顺序。

修改范围：

- 后端隔离宿主与集成闭环；不修改真实运行数据库，不用 fake 代替持久恢复，也不替前端完成设备验收。

文件与工作清单：

- [x] 新建 `tests/support/debug-process.ts`
      提供隔离进程和明确阶段信号，可在等待收尾、事务中、提交后响应前中断服务；不依赖不稳定固定 sleep 推断阶段。
- [x] 新建 `tests/integration/debug/reset/recovery.test.ts`
      分别验证三处崩溃的原子性与原 ID 恢复；第二次重置后重放第一回执不能删除新学习，旧 send/stop/retry 一律拒绝。
- [x] 修改 `tests/integration/debug/environment.test.ts`
      核对最终八个调试端点、版本和禁用行为，read/script/real 的实际信息不会混淆。
- [x] 修改 `tests/integration/debug/trace.test.ts`
      以两种引擎真实 HTTP 路径核对观测与正式消息，缓存缺失不影响 GET 正式事实，关闭日志不改变执行结果。
- [x] 修改 `tests/integration/debug/context.test.ts`
      完成学习后查询事实及调用快照，重置后 scope/learning 为 null，旧 task/model-call 不可读，新聊天可重新产生记录。
- [x] 修改 `scripts/acceptance/chat-api.ts`
      在独立临时运行目录增加环境、任务/上下文、重置回执和重置后再次学习的脚本模型闭环，保留现有真实模型入口的显式调用方式。

后端交付供前端依赖：环境和版本由 M1 提供，任务/事件由 M2 提供，当前事实与调用详情
由 M3 提供，重置与旧 chat 隔离由 M4/M5 提供。前端的设备 journal、迟到 UI 回调和状态
替换属于前端清单；联合场景对照技术方案第 5 节，不在此安排重复 UI task。
