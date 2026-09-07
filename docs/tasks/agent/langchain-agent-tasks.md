# LangChain 对照实现与引擎切换任务

2026-09-07。状态：M1、M2、M3（AG-LC-01 至 AG-LC-08）已完成离线实施与验收；真实供应商调用未验收。工作区根目录为 `D:\VsCode\Project\StudyAgent`，所有工作清单路径相对此根目录。遵循 [Task 格式](../task-format.md)，复用已有业务、聊天 API 与 Agent 行为，不修改 HarmonyOS 工程。

## 目标与实施结论

目标是学会 LangChain API，并通过两种实现理解模型—工具循环。保留 manual，引入由 LangChain createAgent 真正驱动循环的 langchain；用同一组场景观察消息、工具和持久化结果。不能只换模型 SDK 后仍调用手写 runTask，也不复制业务层、聊天 HTTP 或长期记忆。

当前代码：learning/learning-task.ts 调用注入的 engine.run；chat/runner.ts 将路由与追问绑定到 engine.model，并复用同一个引擎的学习入口。bootstrap/chat/api.ts 负责公开服务组装，scripts/operations/chat-server.ts 通过配置工厂选择引擎。

实施边界：

- 新增 `config/agent-runtime.json`，内容初值为 `{ "engine": "manual" }`，只接受 manual/langchain。启动时读取，切换后重启；活跃任务不热切换，不静默故障回退。`config/agent-model.json` 继续负责供应商、模型、超时和预算。
- 引擎提供小型执行函数及统一 Model 调用能力。手写引擎复用原 runTask；框架引擎使用 createAgent、原生工具和 middleware。业务动作准备、原始答案、操作标识、引用校验、任务恢复及最终交付检查共用。
- LangChain 专有状态与类型限制在其实现目录；当前 TaskResult.state 若需保留，就投影为一次任务的观察记录，不强迫框架同时维护另一套可变循环状态。框架状态是框架执行的真源，投影不反向驱动循环。
- 单模型配置、业务持久化和公开 HTTP/SSE 语义保持一致；框架 SDK 自动重试关闭，不配置持久 checkpointer、LangSmith 上传或额外记忆库。框架递归步数不等于模型轮数，轮次/调用限额仍按实际次数计算。
- 比较行为和保存事实，不要求模型回复逐字相同。对照运行使用独立临时数据库，不能用两种引擎对同一个真实任务各写一遍。
- 每个阶段提供可执行例子和一段调用链说明：使用了哪些 API、替代了什么手写逻辑、哪些责任仍由本项目承担。普通函数和少量类型即可，不建设通用插件体系。

API 方向依据官方 [JavaScript Agents](https://docs.langchain.com/oss/javascript/langchain/agents) 和 [Custom middleware](https://docs.langchain.com/oss/javascript/langchain/middleware/custom)：createAgent 组织模型与工具循环，tool 定义工具，middleware 在调用边界扩展行为。具体包版本、工具调度和钩子行为在 LC-01 核对安装版本的类型与源码，不能拿文档示例假定完全兼容。以下 ID 使用 AG-LC 前缀。

## 目录安排

```text
src/agent/engines/
  contracts.ts                  引擎边界
  manual.ts                     手写执行适配
  langchain/
    engine.ts                   createAgent 组装与结果转换
    tools.ts                    框架工具到现有注册表的桥接
    middleware.ts               上下文、执行限制与事件
src/infrastructure/models/langchain/
  model.ts                      框架模型对象及配置映射
  messages.ts                   通用消息与框架消息转换
src/bootstrap/agent/engines/
  config.ts                     引擎配置读取
  factory.ts                    选择并创建引擎
scripts/demo/langchain/
  basics.ts                     最小 API 示例
  compare.ts                    相同行为的对照入口
tests/agent/langchain/
  basics.test.ts
  engine.test.ts
  integration.test.ts
tests/support/langchain/
  scripted-model.ts             无网络的框架模型替身
docs/learning/
  langchain-agent.md            随实现补充的对照学习说明
```

不提前创建空目录。现有 runtime 目录保留；新增引擎接口不塞入已经较多文件的 tools 或 bootstrap/agent 根目录。配置、演示和检查入口变化同时更新命令及 README。

## Milestone 1：运行最小例子并建立切换边界

阶段成果：一个只读工具能由 LangChain 调用并回填，能观察框架的完整消息往返；现有手写入口通过小型引擎边界继续运行。

### AG-LC-01：运行 LangChain 最小对照例子

任务职能：理解模型、工具、消息和 createAgent 的基本 API，并确认关键框架行为可用于本项目。

前置依赖：
- 无。

修改范围：
- 框架依赖、独立示例与学习说明，不接生产学习写入。

文件与工作清单：
- [x] 修改 `package.json`、`package-lock.json`
  核对 Node 22、TypeScript/ESM 和依赖 peer 版本后锁定 langchain、所需 core/model integration 与 schema 依赖；只安装实际使用的包。新增示例命令及 tests/agent/langchain/*.test.js 匹配，保留现有检查。
- [x] 新建 `tests/support/langchain/scripted-model.ts`、`tests/agent/langchain/basics.test.ts`
  用框架认可的模型替身表达“工具意图 → 工具结果 → 最终回复”，确认 createAgent 实际推进循环；覆盖同轮多工具返回、普通工具失败、AbortSignal 与禁用自动重试。检查安装版本中 ToolNode/相关执行源码，明确串行保序的可用扩展点；未证明写入顺序前不接写工具。
- [x] 新建 `scripts/demo/langchain/basics.ts`
  展示 model 调用、tool schema、createAgent.invoke 与流式观察的最小例子，只用一个固定只读工具；输出消息角色和调用标识，不输出推理或密钥。默认离线，真实模型模式在 LC-03 接入。
- [x] 新建 `docs/learning/langchain-agent.md`
  解释每个关键 API 和一次真实执行顺序，记录采用的包版本、对应源码入口、并发/失败行为及框架与手写循环的差别；不复制整段框架源码。重点解释“模型提出调用”与“程序执行工具”的区别。

### AG-LC-02：抽取最小引擎边界并保留手写行为

任务职能：使学习编排能注入执行引擎，而不直接绑定 runTask。

前置依赖：
- AG-LC-01：运行 LangChain 最小对照例子。

修改范围：
- 执行边界、手写包装及学习入口，不重写运行算法。

文件与工作清单：
- [x] 新建 `src/agent/engines/contracts.ts`、`src/agent/engines/manual.ts`
  定义引擎名称、单次模型能力和任务执行能力；输入复用可信作用域、工具注册表、上下文策略、限制和回调。接口不含 LangChain 类型；manual 包装现有 runTask，避免让框架执行器依赖手写 ModelAction 才能循环。
- [x] 修改 `src/agent/learning/learning-task.ts`、`src/bootstrap/agent/create-agent.ts`、`src/bootstrap/agent/learning-agent.ts`
  将直接调用 runTask 改为注入执行函数；默认手写、兼容现有脚本模型注入。保留会话准备、互斥、答案预查询、取消收尾和业务成功检查。
- [x] 新建 `tests/agent/langchain/engine.test.ts`
  检查手写包装后输入、保存结果和终止原因不变，验证学习入口确实调用注入引擎，避免配置表面切换但循环仍写死。

## Milestone 2：完成受控 LangChain 引擎

阶段成果：框架承担模型—工具循环，接入现有工具业务及上下文/限额策略，可离线验证完整学习动作。

### AG-LC-03：接入框架模型和消息转换

任务职能：让框架模型与现有模型配置、单次聊天调用及脚本样例协作。

前置依赖：
- AG-LC-02：抽取最小引擎边界并保留手写行为。

修改范围：
- 模型适配，不改变模型配置文件的既有含义。

文件与工作清单：
- [x] 新建 `src/infrastructure/models/langchain/model.ts`
  使用选定的 LangChain Chat Model 集成读取现有 ModelConfig；核对 baseUrl、模型名、thinking、temperature、输出限制、超时和取消参数。关闭 SDK 默认重试，缺失凭据明确失败，不回退到其他模型。对当前配置的兼容性进行实际验证，不宣称兼容所有 Chat Completions 服务。
- [x] 新建 `src/infrastructure/models/langchain/messages.ts`
  双向映射系统/用户/助手/工具消息及 callId，保持多工具关联；为 routeChat/callChatModel 提供统一 Model 适配，而 createAgent 直接使用框架模型。聚合完整工具参数后执行，截断或无效协议不触发写入。
- [x] 修改 `scripts/demo/langchain/basics.ts`、`tests/agent/langchain/model.test.ts`、`docs/learning/langchain-agent.md`
  增加显式真实模型模式、可控响应下的消息往返检查，以及 invoke/stream 的输入输出说明。离线检查不计作真实模型连通通过；真实模式使用运行环境已有配置，不生成或保存密钥。

### AG-LC-04：桥接工具并用框架驱动循环

任务职能：由 createAgent 执行学习工具循环，同时保留可信作用域与业务写入保护。

前置依赖：
- AG-LC-03：接入框架模型和消息转换。

修改范围：
- LangChain 执行器和工具桥接，不复制学习工具业务实现。

文件与工作清单：
- [x] 新建 `src/agent/engines/langchain/tools.ts`
  从现有注册表描述生成框架工具，复用服务端 validate/execute；schema 描述不替代已有校验，未知工具/参数错误也要产生标准安全观察。可信用户、原题答案和 operationId 由程序注入；工具不获得整个业务管理入口。
- [x] 新建 `src/agent/engines/langchain/engine.ts`
  调用 createAgent 负责模型—工具循环，复用提示和最终交付检查，按安装版本支持的扩展点确保同轮工具按模型数组顺序执行、写后刷新状态再执行下一项。不能只设置供应商并行提示或给工具加普通互斥锁就声称保序；必须用受控多调用场景证明。若需覆盖工具调度，只覆盖该边界，不另写外层模型 while 循环。
- [x] 修改 `tests/agent/langchain/runtime.test.ts`
  覆盖串行依赖写入、重复调用、未知工具、无效参数回填、业务冲突和引用校验。确认普通失败可以回填模型继续，框架不会自行重复写入；完成结果仍取自业务事实。

### AG-LC-05：接入上下文、限制和事件映射

任务职能：使框架引擎具有与手写版本一致的预算、停止和可观察边界。

前置依赖：
- AG-LC-04：桥接工具并用框架驱动循环。

修改范围：
- middleware 与标准事件，不新增持久记忆或网络观测平台。

文件与工作清单：
- [x] 新建 `src/agent/engines/langchain/middleware.ts`
  在模型调用前读取最新业务快照并应用现有上下文选择/预算策略，框架消息转换仅生成只读视图；请求与工具结果成组处理。复用限额参数，独立统计模型调用、工具调用及重复阈值，不把框架 recursionLimit 当成模型轮次。
- [x] 修改 `src/agent/engines/langchain/engine.ts`
  接入 middleware、任务级截止时间、AbortSignal 和一次终态映射；保留已完成的同步写入，停止后不继续后续工具。投影必要 TaskResult/AgentEvent，事件只发布一次；框架停止不自动等于学习成功，使用共用 finalReason。不要在任务结束后才补发本应实时提供的进展。
- [x] 修改 `tests/agent/langchain/runtime.test.ts`、`docs/learning/langchain-agent.md`
  覆盖预算不足、工具消息配对、模型超时、轮次与调用限额、取消及已保存结果；说明 middleware 各自在哪个调用边界运行，记录不可消除的框架差异，不以相同文案作为验收标准。

## Milestone 3：配置切换并对照完整聊天行为

阶段成果：启动时配置 manual/langchain，学习脚本和真实聊天 API 都使用选定实现；相同业务场景在隔离数据库上完成对照。

### AG-LC-06：将配置选择接入学习和聊天服务

任务职能：通过单一配置入口切换引擎，覆盖学习循环、聊天路由与追问。

前置依赖：
- AG-LC-05：接入上下文、限制和事件映射。

修改范围：
- 组装、入口注入与运行配置，不改变 UI 协议及业务数据结构。

文件与工作清单：
- [x] 新建 `config/agent-runtime.json`、`src/bootstrap/agent/engines/config.ts`、`src/bootstrap/agent/engines/factory.ts`
  默认 manual，启动时严格校验引擎名。工厂产生匹配的模型与执行器，langchain 配置失败不静默回退；使用显式测试注入支持两种脚本模型。日志只标出引擎和模型名，不输出敏感配置。
- [x] 修改 `src/bootstrap/agent/learning-agent.ts`、`src/agent/chat/runner.ts`、`src/bootstrap/chat/api.ts`
  注入所选引擎并沿用共用学习/聊天编排；routeChat 和 follow_up 的单次调用使用该引擎的 Model 适配。保留 read-only API 模式及测试调用兼容，不让 HTTP 层感知框架类型。检查取消覆盖路由、学习及外部收尾。
- [x] 修改 `scripts/operations/chat-server.ts`、`scripts/demo/agent/learning-demo.ts`、`scripts/demo/agent/agent-learning-demo.ts`
  将实际运行入口接到工厂，区分 read/script/real 与 manual/langchain 两个维度；配置只在启动读取，不做热切换。同一任务只选一次引擎，不能出现聊天使用新模型但学习仍运行手写循环。
- [x] 新建 `tests/agent/langchain/integration.test.ts`
  覆盖非法配置、默认手写、脚本模式和实际入口注入，证明两个引擎均能触达；保持既有 requestId、外部 taskId、消息来源及成果关联语义。

### AG-LC-07：对照验证持久化和 HTTP 行为

任务职能：证明配置切换不会破坏学习保存、聊天恢复与停止重试。

前置依赖：
- AG-LC-06：将配置选择接入学习和聊天服务。

修改范围：
- 对照入口与集成检查，复用既有业务/API 场景，不改业务规则。

文件与工作清单：
- [x] 新建 `scripts/demo/langchain/compare.ts`
  在两套独立临时数据库使用相同资料、动作和可控模型意图运行开始、作答、追问、继续与结束；展示引擎、模型轮次、工具顺序、终止原因及保存结果。默认离线，真实对照显式启用，不能对用户数据库重复执行写任务。
- [x] 修改 `tests/agent/langchain/integration.test.ts`
  用真实 SQLite 和本地 HTTP 覆盖原答案不变、无证据、评价后失败、重复请求、重启核对、停止竞争和历史引用。停止/重试/崩溃场景复用 acceptance.test.ts、lifecycle.test.ts，按两种引擎运行。两种实现比较业务事实与 API 状态，忽略新生成 ID、时长和自由文本差异。框架实际执行必须参与，不能只把 engine 名字写入测试输出。
- [x] 修改 `package.json`
  添加最小示例和对照命令，编译输出路径与新增目录一致；继续使用现有 node:test、typecheck 和 format:check，不新增检查平台。

### AG-LC-08：整理可跟读的 API 与源码对照

任务职能：形成能解释、能修改、能复现的学习材料，避免仅交付另一套黑盒代码。

前置依赖：
- AG-LC-07：对照验证持久化和 HTTP 行为。

修改范围：
- 实际运行说明及学习材料，不增加新功能。

文件与工作清单：
- [x] 修改 `docs/learning/langchain-agent.md`
  用项目实际执行展示 model、tool、createAgent、invoke/stream、middleware 的输入输出，逐项对照手写代码。选一条完整调用链标出框架源码入口和项目扩展点，并给出可自行尝试的练习：增加只读工具、修改预算、触发失败回填。练习附预期现象，不要求用户先读完整框架源码。
- [x] 修改 `README.md`、`docs/agent-layer-usage.md`、`docs/chat-api-usage.md`
  写明配置文件、启动时生效、脚本/真实模式、兼容版本及已检查范围；区分离线通过与真实模型通过，不把框架接入等同于教学质量提高。
- [x] 新建 `docs/acceptance/langchain-agent-acceptance.md`
  记录实际依赖版本、执行命令、两引擎结果和剩余限制；开发中未完成的串行/取消/真实模型检查不能填写通过。

## 推进说明

按三个 Milestone 推进；AG-LC-01 的框架行为验证先于业务写入接入。技术适配若不能满足串行写入或取消规则，先在独立例子中解决并记录，不默默放宽现有业务保证。安装版本选择属于实施核对，不要求用户逐项批准；有凭据才能完成真实模型检查，离线实现可先推进。

每项实际完成后才勾选，目录和抽象仅按实现需要创建；保留学习重点，不追加多 Agent、复杂记忆、自动回退或分布式执行。

## M1 实施记录（2026-09-07）

已锁定 langchain 1.5.10、core 1.2.9、zod 4.5.4；新增离线示例和 8 项测试。使用 afterModel 预建调用依赖链、wrapToolCall 等待前序完成的实验验证保序（含逆序到达）。手写循环通过引擎边界复用，三个入口可注入引擎。

验证：typecheck、format:check、langchain:basics 通过；npm test 127/127 通过。首次对照检查发现耗时不同，调整为只忽略 elapsedMs 后通过。学习说明见 ../../learning/langchain-agent.md。真实模型、生产框架写入及配置切换尚未实施。

## M2 实施记录（2026-09-07）

AG-LC-03/04/05 已实现：新增 @langchain/openai 1.5.11，复用既有配置和受控工具，以 createAgent 驱动循环，中间件负责顺序、事实刷新、上下文和运行限制。测试拆到 model.test.ts、runtime.test.ts；保留 M1 engine.test.ts 的注入检查，并修正其耗时影响预算估计的偶发比较失败。

新增 13 项测试，npm test 140/140；typecheck、format:check 和离线 langchain:basics 均通过。覆盖受控 HTTP SSE、分片聚合、截断拒绝、实时事件、同轮依赖写入、引用校验、重复答案、上下文整组裁剪、限额与取消保留成果。

SDK 流式 invoke 结束后会下载 tokenizer 估算用量，适配子类复用 SDK 流解析并省略该估算，使用已有预算策略；bindTools/withConfig 保留保护。框架工具异常可能被包装，终止原因先记录再中断，避免误报 runtime_error。

真实模式已提供，但当前环境缺少配置指定的模型凭据，未执行真实供应商调用；当前配置只经过受控 HTTP 契约检查，不能据此宣称模型连通或教学效果验收通过。M3 的配置切换和 SQLite/HTTP 两引擎对照尚未实施。

## M3 实施记录（2026-09-07）

AG-LC-06/07/08 已实施。默认 manual，支持启动时 runtime 配置选择；聊天路由/追问与学习循环绑定同一引擎，保留旧 Model 注入及只读 API。新增 fixtures/agent/langchain/script.ts 复用确定性意图，框架实际驱动循环。

辅助文件 scripts/support/langchain/chat-fixture.ts、comparison.ts 共享临时 SQLite/HTTP 场景；tests/support/chat-api.ts 保留兼容出口。已有 acceptance.test.ts、lifecycle.test.ts 参数化为两引擎运行，chat-process.ts 支持在真实 LangChain 任务中强制退出。新增 integration.test.ts 检查配置、CLI、历史引用、原答案、无证据、追问取消及对照。

验证：typecheck、format:check、langchain:basics、langchain:compare 通过，npm test 167/167。实际命令、结果与限制见 ../../acceptance/langchain-agent-acceptance.md；真实模式入口已提供，真实供应商调用未执行。
