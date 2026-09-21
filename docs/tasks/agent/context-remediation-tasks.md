# Agent 上下文治理任务

2026-09-16 建立；2026-09-21 更新。状态：M1/M2/M3 已实施。工程根目录：`D:\VsCode\Project\StudyAgent`。

遵循 [Task 编写约定](../task-format.md)。依据：[问题清单](../../agent-context-issues.md)、[核实与方案](../../agent-context-review.md)。原 `context-budget-fix-tasks.md` 已完成，本清单扩展覆盖范围，不修改原任务状态。所有新建文件为拟定位置，实现前核对当时源码；不为本次计划创建空源码文件。

本次由 Agent 模块完成上下文、模型适配、聊天应用与组装修改。业务仅协助核对事实、事务、引用和恢复边界，无必须先完成的业务接口任务；UI 无必需任务。保持默认预算，不引入模型摘要、第二事实库、子片段引用或外部观测平台。

## Milestone 1：能够定位各阶段超限，并使用一致预算

阶段成果：路由、学习、追问均有安全的关联诊断，配置和估算入口一致，可以定位裁剪前后最大的输入来源。

### AG-CTXFIX-01：贯通上下文诊断与请求关联

任务职能：让现有上下文报告能关联到一次用户请求，并区分发生阶段与本地拒绝原因。

前置依赖：
- 无；基于已有 AG-BUD 修复和聊天执行契约。

修改范围：
- Agent 事件、内部应用 hooks 与 bootstrap 注入；本任务不扩展公开 HTTP/SSE 契约。

文件与工作清单：
- [x] 修改 `src/agent/contracts.ts`
  复用现有预算报告，补足调用阶段、估算单位及拒绝来源等必要类型；分项标明是否近似/重叠，不把字节称为真实 token。
- [x] 新建 `src/agent/context/diagnostics.ts`
  定义最小诊断回调与安全记录结构，关联 requestId、外部 taskId、可空 runtimeTaskId、round 和阶段；不记录正文、密钥或原始响应，不把日志写回模型上下文。
- [x] 修改 `src/agent/chat/runner.ts`、`src/agent/chat/routing/router.ts`、`src/agent/chat/routing/context.ts`
  转接已有 context_built/context_overflow；补路由和追问成功/失败报告，保留尚未建立 runtime 任务的情况。基线数据包含裁剪前后体积与各组成来源。
- [x] 修改 `src/application/chat/services/execution.ts`、`src/bootstrap/chat/api.ts`、`scripts/operations/chat-server.ts`
  通过内部可选 hooks/依赖注入传递关联信息与本地结构化诊断；日志故障不能覆盖业务执行结果，不新增公开事件或持久状态版本变化。
- [x] 修改 `tests/agent/chat/routing.test.ts`、`tests/integration/chat-api/lifecycle.test.ts`
  构造各阶段本地超限，确认可定位请求、来源与占用，且没有误称供应商错误、没有泄露原文。

### AG-CTXFIX-02：统一输入表示、预算配置与估算入口

任务职能：让路由、追问和两种学习引擎基于模型可见内容计算同一预算。

前置依赖：
- AG-CTXFIX-01：贯通上下文诊断与请求关联。

修改范围：
- 共用预算、模型输入表示及配置传递；保持当前默认窗口与输出预留。

文件与工作清单：
- [x] 新建 `src/agent/context/budget.ts`
  定义不依赖模型 SDK 的可见输入计量契约及共用预算计算；计入消息、工具定义、参数和结果，协议开销只计一次；保守字节回退显式标识，保留注入估算器能力。
- [x] 修改 `src/agent/runtime/context.ts`、`src/agent/chat/routing/context.ts`、`src/agent/chat/routing/router.ts`、`src/agent/chat/runner.ts`
  统一使用 total/output/protocol/estimate 配置，删除追问固定扣 1024 的独立口径；内容选择后的完整输入为最终裁决依据，计量排除不发送的内部 observation 元数据。
- [x] 修改 `src/infrastructure/models/chat-model.ts`、`src/infrastructure/models/langchain/messages.ts`
  对齐消息和工具描述的可见表示与计量入口，覆盖转换新增的事实包装、参数 JSON 和工具结果；保持事实来源信息可用于分项诊断，不发送这些内部标记。
- [x] 修改 `src/bootstrap/agent/engines/factory.ts`、`src/infrastructure/models/model-config.ts`、`src/bootstrap/agent/learning-agent.ts`、`scripts/operations/chat-server.ts`、`scripts/demo/agent/agent-demo.ts`
  把一致预算传给各入口，校验无效预留；不为解决超限调高 config 默认值，不引入未确认适配的 tokenizer 或隐式网络下载。
- [x] 新建 `tests/agent/context-budget/accounting.test.ts`
  覆盖中文、英文、代码、JSON 工具参数、工具定义、非默认 protocolTokens 和注入 estimator；确认各入口配置有效、内部报告不被计入、边界值一致。

M1 实施记录（2026-09-21）：

- 新增 `context/budget.ts` 与 `context/diagnostics.ts`，路由、学习、追问共用模型可见消息、工具定义和估算口径；保留数字 inputBudget 调用兼容性。系统消息与事实包装也计入每消息开销，不再统计执行耗时、输入/输出摘要或报告自身。
- 诊断经 Runner → ExecutionHooks → 注入 sink；chat:serve 向 stderr 输出 `agent_context` JSON。支持同步及异步 sink，记录异常不改变业务状态；日志与公开 SSE 分离。
- 配置新增可选 `protocolTokens`（默认 1024），启动时校验剩余预算。自定义 estimator 贯通路由候选、历史、完整请求和学习循环；默认仍为保守字节估算，分项明确不可直接相加。
- 清单按实际职责调整：`bootstrap/chat/index.ts` 是业务消息组装入口，本次未改，日志接在 API 与启动脚本；配置传播补充学习启动和演示入口。检查支持增加 `scripts/support/langchain/chat-fixture.ts` 的诊断注入，旧预算测试同步采用模型可见计量。
- 已通过 `npm run typecheck`、`npm run format:check`、`npm test`（250/250，其中新增 12 项）；全部为离线/本地 HTTP 检查，未调用真实供应商。
- M1 不实施正文去重、精简回执和追问证据预算选择；供应商最终发送检查、错误分类及真实 usage 留在 M3。

## Milestone 2：正文和证据按场景进入模型，追问可按预算降级

阶段成果：完整业务数据保持可恢复；模型可见正文和引用不再无条件重复；可容纳的完整证据可以进入追问，装不下时原因准确。

### AG-CTXFIX-03：建立精简写回执与场景事实投影

任务职能：消除工具返回、快照和片段的重复，同时保留出题与评价必需的完整语义。

前置依赖：
- AG-CTXFIX-02：统一输入表示、预算配置与估算入口。

修改范围：
- 模型可见视图、工具适配与两引擎消费逻辑；业务完整数据、工具原始记录及事务不改。

文件与工作清单：
- [x] 新建 `src/agent/context/projection.ts`
  实现路由/学习/评价/追问的场景投影和精简写回执；依据步骤身份与保留消息确定正文唯一位置。按版本/切块集中携带证据正文，保留来源与定位；冲突身份不能静默去重。
- [x] 修改 `src/agent/learning/learning-task.ts`、`src/agent/tools/learning-tools.ts`
  将完整 snapshot 与模型 facts 分开；写成功回执仅暴露后续所需字段，保留失败及幂等语义；按场景确定 required 原题依据，保留完整业务快照用于刷新与恢复。不可把删掉正文后的结果直接冒充完整业务 Step。
- [x] 修改 `src/agent/runtime/context.ts`（两引擎已有共用入口，执行循环无需改写）
  仅投影给模型的副本，保留实际调用参数和全部 callId 结果配对；裁掉完整历史组后重新补齐必需正文。同步核对 step_saved 字段提取、写后刷新、保存后取消及交付早停；两引擎共享规则。
- [x] 修改 `src/agent/chat/routing/context.ts`、`src/agent/chat/routing/router.ts`
  路由只携带状态和有界步骤预览，标记省略，不携带全部证据正文；明确意图不足时走澄清。提交答案场景保持原题与用户原始答案完整，不复用路由预览作为评价事实。
- [x] 新建 `tests/agent/context-budget/projection.test.ts`，修改 `fixtures/agent/langchain/script.ts`
  覆盖长讲解保存后出题、提交长答案、裁掉调用组后从事实恢复正文；对照最终模型输入与未改变的原始状态，检查协议配对和两引擎保存事件。

### AG-CTXFIX-04：统一证据选择并接入独立追问

任务职能：在剩余预算中选择完整证据，区分无匹配、不可用和有证据但装不下。

前置依赖：
- AG-CTXFIX-03：建立精简写回执与场景事实投影。

修改范围：
- 共用选择器、学习回填与追问；不修改业务切块或历史引用绑定。

文件与工作清单：
- [x] 修改 `src/agent/context/evidence-selection.ts`
  提取可供工具结果与追问复用的完整候选选择能力；先计必需依据与固定骨架，可选候选按序尝试，过大跳过继续考察较小条目。条数上限应用于选中结果，不提前截断合并候选；保持整个证据和定位。
- [x] 修改 `src/agent/runtime/context.ts`、`src/agent/chat/routing/context.ts`、`src/agent/chat/runner.ts`
  学习与追问使用同一预算能力；整合当前引用和检索结果，消除重复正文；全部可选证据装不下时给出准确预算说明，最小必需输入超限则拒绝。不得将 unavailable 或 evidence_budget_exceeded 伪装 no_evidence。
- [x] 修改 `src/agent/tools/learning-tools.ts`、`src/agent/chat/runner.ts`
  对齐可引用证据注册范围与模型实际获得的集合；追问仅保存实际提供的依据，保留原题绑定规则，不提交原题答案、不推进学习状态。
- [x] 修改 `tests/agent/chat/routing.test.ts`、`tests/integration/agent-evidence-budget.test.ts`
  覆盖前几条过大而后续小条可用、重复当前引用、长历史与长步骤组合、全部装不下及检索故障；确认持久引用与模型可见证据一致、旧版本引用有效。

M2 实施记录（2026-09-21）：

- 两引擎在已有共用 buildContext 入口应用临时投影；原始工具观察、完整业务快照和写后事件保持原状。写回执仅对模型精简，无需修改 runtime/middleware 的 step_saved 提取逻辑。
- 保存讲解的参数仍被保留时，facts 指向该 callId；裁掉完整调用组后，从完整事实恢复正文。评价保留完整原题/答案，同一反馈不在参数与事实中重复回填。
- 当前引用与检索证据按版本/切块去重；正文和定位冲突明确拒绝。评价原题依据 required，其他当前引用允许按预算移除；availableReferenceIds 区分当前可见依据与历史绑定。只有已提供的证据或允许保留的原题依据可以写入引用。
- 路由只提供最多 400 个 Unicode 码点的步骤预览并标明省略；追问恢复完整当前步骤，独立选择完整证据。三条上限作用于选中结果，允许跳过前三条超大证据后继续选取小条目。
- 有匹配但全部证据装不下时保存明确预算说明，outcome 使用现有 needs_clarification；不调用追问回答模型、不伪装 no_evidence。检索 unavailable 仍失败，必需输入超限仍 context_overflow；无需新增 UI 契约。
- 新增 projection.test.ts 集中覆盖双引擎模型输入及原始状态；脚本框架模型补充解析 fragments，忠实呈现实际模型可见输入。SQLite 集成检查确认追问保存的引用与模型所见相同，原会话状态不变。
- 默认窗口未改变，未调用真实供应商；最终发送保护、供应商错误分类及真实 usage 属于 M3。
- 已通过 `npm run typecheck`、`npm run format:check`、`npm test`（259/259，新增 9 项并扩展已有 SQLite 集成检查）。
## Milestone 3：最终模型请求有保护，故障原因与恢复行为可核对

阶段成果：所有实际模型入口都在发送前按最终输入检查；本地和供应商拒绝可区分，完整学习闭环、取消与恢复保持正确。

### AG-CTXFIX-05：增加最终请求检查和供应商诊断

任务职能：兜住适配转换后的预算差异，并保留安全、可解释的供应商失败和真实 usage。

前置依赖：
- AG-CTXFIX-04：统一证据选择并接入独立追问。

修改范围：
- 两种模型适配器与错误传递；使用既有公开错误契约，不新增 UI 开发依赖。

文件与工作清单：
- [x] 新建 `src/infrastructure/models/request-context.ts`
  基于共用预算对最终请求的输入部分检查；提供限量、安全的供应商错误分类和 usage 归一化辅助，不计鉴权/传输元数据，不保存原始错误正文，不把所有 HTTP 400/413 判断成窗口错误。
- [x] 修改 `src/infrastructure/models/chat-model.ts`、`src/infrastructure/models/chat-stream.ts`
  manual 请求序列化后、发送前检查，失败时网络调用次数为零；安全提取供应商错误并记录 provider 来源。按支持情况接收流末 usage-only 数据，没有 usage 明确缺失，不伪造计数或重复累计缓存数。
- [x] 修改 `src/infrastructure/models/langchain/model.ts`、`src/agent/engines/langchain/middleware.ts`
  覆盖框架直接学习调用与 asProjectModel 路由/追问调用，选择可拦截最终发送内容的模型适配边界；用实际捕获请求确认没有绕过路径。保留已识别预算错误类型，读取可用 usage，不增加隐式重试或 tokenizer 网络下载。
- [x] 修改 `src/agent/chat/routing/router.ts`、`src/agent/runtime/runtime.ts`、`src/application/chat/services/execution.ts`
  防止 context_overflow 被通用 catch 覆盖为 model_error；安全提示区分必需状态过大与用户输入过大，内部保留 local/provider；继续按持久任务状态和服务端规则计算 canRetry。
- [x] 修改 `tests/agent/m3/model.test.ts`（集中覆盖两种真实适配路径）
  用伪 HTTP/模型响应覆盖最终消息膨胀、本地拒绝零请求、供应商明确窗口错误、普通 400、非 JSON 错误、usage 缺失和 usage-only 尾包；核对日志无正文与密钥。

### AG-CTXFIX-06：完成双引擎闭环检查与学习说明

任务职能：确认压缩模型输入后仍能正确教学、保存、取消和恢复，并留下可复查的治理结果。

前置依赖：
- AG-CTXFIX-05：增加最终请求检查和供应商诊断。

修改范围：
- 现有检查用例和上下文专项说明；不默认发起真实模型付费调用。

文件与工作清单：
- [x] 修改 `tests/integration/agent-persistence.test.ts`（原有 engines、projection 和 evidence 集成用例继续回归）
  两引擎跑相同长讲解→出题→提交答案闭环；捕获每次模型可见请求，对照原正文、答案、评价、引用不变。覆盖历史组裁剪后必需正文恢复、最小上下文超限且模型未调用。
- [x] 修改 `tests/integration/chat-api/lifecycle.test.ts`（原有 acceptance 用例继续回归）
  覆盖 route/learning/follow_up 失败、保存后取消、重试复用成果、重启不自动重放；检查请求诊断可关联、公开状态与 canRetry 未受日志影响，不重复写入成果。
- [x] 修改 `docs/agent-context-review.md`、`docs/tasks/agent/context-remediation-tasks.md`
  实施后记录实际输入前后体积、估算方法和离线覆盖结果，逐项勾选真正完成工作；执行类型检查及相关自动化检查。若另行执行真实模型验收，单列模型/配置/usage 与失败原因，不用离线估算冒充真实 token 或教学质量结论。


M3 实施记录（2026-09-21）：

- 新建 `infrastructure/models/request-context.ts`。manual 在序列化后检查；LangChain 在 SDK fetch 边界检查实际 messages/tools，覆盖原生工具循环和 asProjectModel 聊天调用。实际发送的输出预留更大时进一步收紧输入额度，超限网络请求数为零。
- `context/budget.ts` 复用 requestCost；`context/diagnostics.ts` 使用 AsyncLocalStorage 传递一次调用的预算和观察器，避免往消息或 SDK 私有状态塞回调。补充修改 `agent/contracts.ts`、`learning/learning-task.ts`、Runner，贯通 model_request 事件与配置。诊断不进入公开 SSE 或持久学习事实。
- 错误体最多保留 8 KiB，只识别明确窗口错误 code/type；普通 400、413、非 JSON 和超长错误保留普通模型错误。LangChain SDK 包装后的 cause 仍能恢复窗口错误分类；不新增隐式重试。未知供应商文案不会被猜测为窗口超限。
- 两适配器请求流末 usage；接收 usage-only 尾包，记录 input/output/total。无可用计数记为 null，缓存数不重复计入。离线伪响应仅验证解析，未调用真实模型。
- 新增 14 项检查：6 项模型适配检查、6 项原生模型路径的 API 阶段检查、2 项 SQLite 教学闭环。保留已有旧版本引用、历史组裁剪恢复、保存后取消、重试复用成果、重启不重放等检查。
- 固定长文本闭环实际捕获发送前输入：manual 为 3710 / 5218 / 8724 / 7748 / 8866；langchain 为 3710 / 5216 / 8720 / 7748 / 8864，均低于 11264。单位为 UTF-8 字节估算加消息余量，不是实际 token。解释正文在下一轮发送时一份，评价时原题/答案各一份；原文、反馈与引用仍完整保存。本次没有旧版本真实发送基线，不声称下降百分比。
- 已通过 `npm run typecheck`、`npm run format:check`、`npm test`（273/273）；不将脚本或伪 HTTP 检查等同于真实教学质量验收。
