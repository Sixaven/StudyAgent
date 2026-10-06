# 模型输入 Token 预算开发任务

2026-10-06。状态：M1/M2/M3 已完成；可选构建缓存经测量不实施，在线模型验收未执行。

依据：[模型输入 Token 预算技术方案](../../design/token-budget-design.md)。
格式遵循 [Task 编写约定](../task-format.md)。

默认工程为后端 `D:\VsCode\Project\StudyAgent`；标记 **UI 工程** 的路径相对
`D:\Harmony\Project\StudyAgent`。本文件记录实施状态；具体证据见验收记录。

## 实施约定与前置门槛

- 保持总预算 16384、输出预留 4096、协议余量 1024；替换计量口径，不同时扩大窗口。
- 业务事实、引用校验、完整证据选择、事务、聊天幂等和停止恢复规则继续复用。
- 具体分词库、固定版本、官方资源 revision/hash、模型别名映射和模板计量模式，在
  AG-TOK-01 中根据实际验证确定。优先验证 `@huggingface/transformers`；不提前声称兼容。
- 如果只能支持近似模板，AG-TOK-01 必须记录具体编码及开销规则；无法可靠计入工具调用时，
  后续接入不得开始。需要改变方案目标时先修订设计，不静默换成其他模型的 tokenizer。
- 生产计量错误不得回退字节算法；旧的字节预算记录和显式 injected 测试计量仍可识别。
- 同步计量能力由初始化好的 tokenizer 提供；异步初始化的调用链由 bootstrap 向外调整。
- 下文资源路径属于部署资产，不放入 `var/`。必要配置、固定资源与参考样例应随交付可获得，
  不依赖本机私有缓存；确认许可及仓库体积后确定直接提交资源或显式准备资源的交付方式。
- `docs/` 默认被 Git 忽略。任务及验收记录按本地文档管理，新增 README 链接前确认目标已跟踪。
- 当前工作区的 `scripts/acceptance/learning/materials.ts` 已有修改；后续相关 Task 须保留并核对
  这些修改，不覆盖既有工作。

## Milestone 1：本地 Tokenizer 能稳定计量完整模型输入

阶段成果：Node.js 22 / Windows 从固定本地资源加载 tokenizer，固定参考样例证明模型和模板
匹配；共用预算支持 token 单位和完整输入计量，现有生产入口尚不切换。

### AG-TOK-01：验证并交付本地 Tokenizer 适配

任务职能：确定可用分词库、模型映射与请求模板，交付离线可重复的同步输入计量能力。

前置依赖：
- 无；以现有模型配置和技术方案为基础。

修改范围：
- Agent 计量契约、模型基础设施、分词资源与固定样例；暂不启用生产预算切换。

文件与工作清单：
- [x] 新建 `src/agent/context/counting/contracts.ts`
  声明 InputTokenCounter、计量身份和 ModelVisibleInput，复用现有消息及工具表示；区分
  countText 与 countInput，明确输入模式/模板选项。不导入具体分词库或模型 SDK。
- [x] 新建 `src/infrastructure/models/tokenizer/profile.ts`
  定义当前 DeepSeek 文本模型支持范围、别名映射和模板计量策略；核对实际服务映射，处理
  system、生成前缀、工具定义、tool calls 和结果。不对整个 HTTP JSON 分词冒充真实 prompt。
- [x] 新建 `src/infrastructure/models/tokenizer/resources.ts`
  从显式本地路径读取资源，校验 manifest、hash、版本和模型匹配；禁止隐式下载，输出安全错误。
- [x] 新建 `src/infrastructure/models/tokenizer/counter.ts`
  适配经过验证的 Node 分词库，初始化后提供同步计量。控制标记按官方规则编码，实例可复用；
  不加载模型权重，不在每次计量启动外部进程。
- [x] 新建 `assets/tokenizers/deepseek/manifest.json`、`assets/tokenizers/deepseek/tokenizer.json`
  和 `assets/tokenizers/deepseek/tokenizer_config.json`
  交付或通过明确准备流程生成固定资源，manifest 记录实际来源 revision、许可、文件哈希和
  template/profile 版本。目录可包含模板配置，但不填虚构的 hash 或未经验证的模型映射。
- [x] 新建 `scripts/operations/tokenizer/prepare.ts`
  提供显式资源准备及校验入口，固定可信官方来源和版本，不接受模型传入地址；本地文件完整时
  仅校验。准备失败不留下可被正常服务误用的半份资源，不把下载混入服务启动。
- [x] 新建 `fixtures/agent/tokenizer/reference.json`
  保存官方参考编码产生的输入、token IDs 或计数及来源，覆盖中文、英文、emoji、代码、转义、
  类似特殊标记的用户文本及完整工具调用。不得用待测实现给自己生成期望值。
- [x] 新建 `tests/agent/tokenizer/reference.test.ts`、`tests/agent/tokenizer/resources.test.ts`
  对照固定官方参考样例，覆盖离线加载、损坏资源、模型不匹配、工具内容计入与特殊标记处理。
  只有文本分词成功不能代表工具模板兼容成功。
- [x] 修改 `package.json`、`package-lock.json`
  兼容验证后固定实际分词依赖及准备资源命令，注册 tokenizer 测试目录；保持现有命令覆盖。
- [x] 修改 `docs/design/token-budget-design.md`
  记录实际选型、版本、资源交付方式、模型映射和模板模式，以及参考验证结果和具体限制。

### AG-TOK-02：建立统一 Token 预算和报告

任务职能：使上下文选择和完整请求核算可使用同一个 token 计量器，并保留明确的旧测试兼容路径。

前置依赖：
- AG-TOK-01：验证并交付本地 Tokenizer 适配。

修改范围：
- Agent 共用预算、预算报告和已有上下文检查，不改变业务和生产引擎选择。

文件与工作清单：
- [x] 修改 `src/agent/context/budget.ts`
  ContextOptions 接入 counter，完整 cost/requestCost 使用 countInput；候选和参考分项使用
  countText。token 模式移除每条消息加 64 的旧开销，保留协议安全余量；完整输入是最终判断
  依据。counter 与旧 estimate 同时传入时明确拒绝，不能在上下文与请求阶段选择不同实现。
- [x] 修改 `src/agent/contracts.ts`
  报告增加 tokens、model_tokenizer 和可选计量身份；保留旧枚举及近似/非可加分项说明。
- [x] 修改 `src/agent/context/diagnostics.ts`
  经核对，原实现已贯通 ContextOptions，无需修改；不将 tokenizer 实例、函数或 token IDs 写入观测；计量器异常与
  context_overflow 分开处理，不伪造 usage。
- [x] 修改 `src/agent/runtime/context.ts`、`src/agent/context/evidence-selection.ts`
  经定向测试，原流程已使用共用完整 cost，无需修改；保留必要原题、答案及工具配对；只调整计量接入或
  取消边界所必需代码，不重写证据排序、引用语义或原始 Runtime 记录。
- [x] 修改 `tests/agent/context-budget/accounting.test.ts`、
  `tests/agent/context-budget/evidence-selection.test.ts`
  accounting 原检查复用；新增 tokenizer/budget.test.ts 与 evidence-selection 测试，分开覆盖旧 injected 与新 token 路径；增加等于阈值/超过 1 token、完整证据选择、过大条目
  跳过及全部无法装入场景，避免沿用字节阈值却仍称为 token 检查。

## Milestone 2：全部生成入口使用 Token 预算并在发送前统一保护

阶段成果：manual/langchain 的路由、学习与追问均使用 token 计量；配置资源错误在接受写入前
失败，必要上下文超限时不发模型请求。普通学习业务和聊天恢复行为保持原有语义。

### AG-TOK-03：接入配置、初始化和统一依赖组装

任务职能：生产服务及相关脚本从统一工厂获得预算与计量器，消除散落的字节预算入口。

前置依赖：
- AG-TOK-02：建立统一 Token 预算和报告。

修改范围：
- 模型配置、bootstrap、聊天与学习启动脚本；不在业务层加载 tokenizer。

文件与工作清单：
- [x] 修改 `src/infrastructure/models/model-config.ts`、`config/agent-model.json`
  声明并校验 tokenizer profile/资源目录；当前配置显式启用 token 计量，保持预算数值。
  路径解析规则一致，读取配置时不发网络请求。
- [x] 新建 `src/bootstrap/agent/counting/configured-counter.ts`
  完成 tokenizer 初始化，统一生成 ContextOptions 与计量实例；可复用同 profile 实例，初始化
  失败直接向外报告。测试可显式注入，生产不得自动退回字节计量。
- [x] 修改 `src/bootstrap/agent/engines/factory.ts`、`src/bootstrap/agent/learning-agent.ts`
  复用统一计量组装，selected engine、外部 model/engine 注入路径都取得一致预算；需要异步
  初始化时调整返回和调用链，避免学习入口重新拼装 context 而丢失 counter。
- [x] 修改 `src/bootstrap/agent/create-agent.ts`、`src/bootstrap/chat/api.ts`
  贯通预算依赖，生成能力开放前完成初始化；只读模式不要求 tokenizer。低层测试入口保留
  显式可识别的兼容计量，不能让生产配置悄悄使用默认字节实现。
- [x] 修改 `scripts/operations/chat-server.ts`
  await 初始化并传递统一 context；script/real 模式使用配置计量器，read 模式不加载资源。
  初始化失败时不接受聊天写请求，按既有生命周期关闭已经打开的资源。
- [x] 修改 `scripts/demo/agent/agent-demo.ts`、`scripts/demo/agent/learning-demo.ts`、
  `scripts/demo/agent/agent-learning-demo.ts`、`scripts/support/langchain/comparison.ts`
  复用计量工厂及选定 context，保留演示预算覆盖能力和两种引擎比较，不重复构建遗漏计量器
  的预算对象。适配初始化引起的返回类型变化。
- [x] 修改 `scripts/acceptance/chat-api.ts`、`scripts/acceptance/streaming/real-smoke.ts`、
  `scripts/acceptance/learning/materials.ts`
  真实及离线集成入口复用统一计量，保留显式在线开关、隔离数据和已有工作区修改。
- [x] 修改 `tests/agent/m3/model.test.ts`、`tests/agent/langchain/runtime.test.ts`
  配置及初始化类型变化与现有检查同步，覆盖只读不加载、生成初始化失败和双引擎配置一致。

### AG-TOK-04：对齐三类调用和最终 HTTP 请求计量

任务职能：保证上下文筛选与最终发送检查使用同一 tokenizer/profile，且没有模型调用绕过预算。

前置依赖：
- AG-TOK-03：接入配置、初始化和统一依赖组装。

修改范围：
- 路由、学习、追问调用链及两种模型适配；复用任务终止和保存成果语义。

文件与工作清单：
- [x] 修改 `src/agent/chat/routing/context.ts`、`src/agent/chat/routing/router.ts`
  候选主题、历史和追问证据使用 token 口径，最终按完整输入核算；分项大小不替代完整成本。
- [x] 修改 `src/agent/chat/runner.ts`、`src/agent/learning/learning-task.ts`
  全程传递计量依赖，不在新任务或重试路径丢失 counter；重试继续复用保存成果，计量失败不
  重新评价或重复保存用户消息。
- [x] 修改 `src/agent/runtime/runtime.ts`、`src/agent/engines/langchain/middleware.ts`
  调用 scope 中传递相同 modelBudget；保持现有超限终止，其他计量错误使用明确执行错误。
- [x] 修改 `src/infrastructure/models/request-context.ts`
  从最终请求提取规范化可见输入及模板选项，以同 profile 的 countInput 核算；实际发送输出
  预留更大时扣减余额，无调用 scope 时仍使用初始化的默认 counter。未知可见字段明确处理，
  不能漏算工具或把网络参数当正文。
- [x] 修改 `src/infrastructure/models/chat-model.ts`、
  `src/infrastructure/models/langchain/model.ts`、`src/infrastructure/models/langchain/messages.ts`
  接入统一最终检查及必要规范化映射。保留 LangChain 流完整性、usage 和无隐式重试的保护，
  不启动框架额外 tokenizer 下载。
- [x] 修改 `tests/agent/context-budget/engines.test.ts`、
  `tests/agent/context-budget/projection.test.ts`、`tests/agent/m3/model.test.ts`
  捕获两引擎最终发送内容，覆盖 route/learning/follow_up、工具定义/参数/结果计入，以及
  发送前超限 fetch 为零；同时覆盖 scope 缺失和更大实际输出预留。
- [x] 修改 `tests/integration/chat-api/lifecycle.test.ts`
  用显式计量依赖调整预算故障场景，确认失败仍保留已保存消息/评价，公开任务不泄露计量实例
  或内部预算；不重写无关停止重试检查。


实施备注：初始化为同步 API，无需 await 或扩大异步调用链。路由、学习、Runtime、LangChain middleware 及消息映射原实现已透传 ContextOptions/modelBudget，验证后复用，不为清单进行无效改写。learning-demo/agent-learning-demo 通过 createLearningAgent 获得统一计量。原 langchain/runtime、projection、lifecycle 检查保留；新增 entrypoints 测试捕获双引擎三阶段及工具调用最终请求，并将 agent-persistence 的原字节预期改为 token。

## Milestone 3：调试展示兼容新旧单位并完成运行验收

阶段成果：调试页能读取 token 估算、资源身份和实际 usage，也能查看旧字节记录；完成长输入
计量成本与离线闭环检查，记录实际完成项和剩余在线验证边界。

### AG-TOK-05：扩展后端调试预算契约

任务职能：通过现有调试通道提供新的 token 计量身份和预算，兼容旧记录及未知 usage。

前置依赖：
- AG-TOK-02：建立统一 Token 预算和报告。

修改范围：
- 调试 DTO、观测映射及接口说明；不新增数据库表或普通聊天协议字段。

文件与工作清单：
- [x] 修改 `src/application/debug/contracts/trace.ts`
  扩展 tokens/model_tokenizer 和可选 profile/revision 字段；旧枚举及 null 继续有效。
- [x] 修改 `src/infrastructure/debug/model-preview.ts`
  映射预算身份，保留缺失值和近似说明；不将旧字节记录重算或显示为 token，不记录本机资源
  路径、原文缓存和 token IDs。
- [x] 修改 `tests/integration/debug/context.test.ts`、`tests/integration/debug/trace.test.ts`
  覆盖新旧预算、计量身份、缺少 usage、供应商实际 usage 和拒绝来源；观测失败不影响任务结果。
- [x] 修改 `docs/debug/debug-api-contract.md`
  同步新枚举、可选身份和兼容规则；强调估算与实际用量分开展示、未知不能填零。

### UI-TOK-01：更新调试页单位、解析与复制内容

任务职能：HarmonyOS 调试页可以读取和解释 token 预算，同时保留旧记录可读性。

前置依赖：
- AG-TOK-05：扩展后端调试预算契约。

修改范围：
- **UI 工程**的调试数据、校验和展示；页面不运行 tokenizer，不新增普通聊天业务状态。

文件与工作清单：
- [x] 修改 **UI 工程** `entry/src/main/ets/debug/contracts/DebugExecution.ets`
  对齐新枚举及可选计量身份，保留旧预算单位与 null，不强制旧记录包含新字段。
- [x] 修改 **UI 工程** `entry/src/main/ets/debug/transport/DebugTraceValidation.ets`
  校验新旧预算、身份字段及缺失情况；非法字段明确拒绝，不能把未知枚举强转为 tokens。
- [x] 修改 **UI 工程** `entry/src/main/ets/debug/content/DebugCopy.ets`
  显示和复制估算单位、profile/版本、余量及实际 usage；新记录使用 token 文案，旧记录继续
  显示字节，未知实际用量不从估算补值。现有 ModelCallView 复用该内容输出。
- [x] 修改 **UI 工程** `entry/src/main/ets/debug/demo/DebugFixtures.ets`
  补充新 token、旧字节和缺少 usage 样例，不用零值假装已取得供应商用量。
- [x] 新建 **UI 工程** `entry/src/test/debug/transport/TokenBudget.test.ets`
  覆盖新旧响应解析、缺失 identity、非法单位、未知 usage 和复制文本中的单位/身份保留。
- [x] 修改 **UI 工程** `entry/src/test/List.test.ets`
  注册新增检查，保留现有聊天和调试入口。
- [x] 修改 **UI 工程** `docs/ui-development.md`
  记录 API 20 编译和相关检查实际结果，说明先更新兼容 UI、再启用新后端的发布顺序。

### AG-TOK-06：控制重复计量成本并核对完整证据选择

任务职能：长上下文筛选在有限资源内完成，缓存或取消处理不改变 token 计量与证据选择结果。

前置依赖：
- AG-TOK-04：对齐三类调用和最终 HTTP 请求计量。

修改范围：
- 计量性能、构建范围缓存及选择边界；以实际测量决定是否启用缓存。

文件与工作清单：
- [x] 新建 `scripts/acceptance/tokenizer/performance.ts`
  使用固定长文本和多条证据记录冷热耗时、计量次数和内存；初始化与重复计量分开统计，
  不调用真实模型，不把性能数据写进业务记录。
- [x] 修改 `src/infrastructure/models/tokenizer/counter.ts`
  按测量结果复用资源；确有重复成本时接入构建范围缓存，不无条件增加全局原文缓存。
- [ ] 新建 `src/agent/context/counting/cache.ts`（仅在测量证明需要时实施）
  实现单次构建有界计数缓存，文本/完整输入模式分开，键含 profile 和内容指纹；默认最多
  256 项且累计参与缓存输入 2 MiB，超限停止缓存而非停止正确计数，构建结束释放。若不需要，
  保持此项未勾选并在验收记录写明“经测量无需新增”，不能为勾选清单创建空文件。
- [x] 修改 `src/agent/context/budget.ts`、`src/agent/runtime/context.ts`、
  `src/agent/context/evidence-selection.ts`
  仅在需要时接入缓存生命周期；进入计量及候选迭代边界核对取消/截止时间。同步分词不可
  中途取消的限制如实记录，不改变证据配对、必要引用或 Runtime 原始数据。
- [x] 新建 `tests/agent/tokenizer/performance.test.ts`
  覆盖重复计量结果、缓存满后结果和实例复用；使用有意义的次数/容量断言，避免机器相关
  毫秒阈值导致脆弱测试。若不实施缓存，则只覆盖实际采用机制。

### AG-TOK-07：完成整体回归和运行说明

任务职能：证明新计量贯通所有生成入口并保留学习闭环，交付可重复的准备、启动及排错说明。

前置依赖：
- AG-TOK-06：控制重复计量成本并核对完整证据选择。
- UI-TOK-01：更新调试页单位、解析与复制内容。

修改范围：
- 整体回归、集成入口和实施记录；只修复本需求造成的问题。

文件与工作清单：
- [x] 新建 `tests/agent/tokenizer/entrypoints.test.ts`
  覆盖配置加载、统一初始化和实际生成入口的计量身份；生产路径没有遗漏字节回退。
  使用临时配置/隔离数据，不改变正常 var 数据。
- [x] 修改 `tests/agent/m2.test.ts`、`tests/agent/langchain/runtime.test.ts`、
  `tests/agent/context-budget/accounting.test.ts`
  根据实际 API 变化调整原检查，明确模拟计量单位；保留轮次、工具限制和上下文裁剪原行为。
- [x] 修改 `scripts/acceptance/chat-api.ts`
  整理显式真实模型 token/usage 对照输出；无凭据说明未执行，正常离线检查仍不依赖付费模型。
  不从脚本或固定估算声称模型教学质量已通过。
- [x] 新建 `docs/acceptance/token-budget-acceptance.md`
  记录资源与模型匹配、参考样例、全量类型/格式/自动化检查、双引擎及三阶段计量、最终
  请求捕获、性能和 UI API 20 结果。在线检查若执行，单列实际模型、profile、估算、usage
  与差值；列出尚未执行事项，不提前勾选。
- [x] 修改 `README.md`
  写明资源准备、离线启动、tokenizer 配置、预算公式及错误排查；说明本地估算不是计费用量。
  新增文档链接前确认目标随仓库提交。
- [x] 修改 `docs/design/token-budget-design.md`、本任务清单
  同步最终决策和实际工作状态，保留旧阶段历史记录，不把新计量结论回写成旧验收事实。

## 执行顺序与交付说明

- M1：AG-TOK-01 → AG-TOK-02。完成官方参考、模型映射和本地兼容门槛后，才能进入生产接入。
- M2：AG-TOK-03 → AG-TOK-04。保持同一初始化实例和上下文/最终请求计量口径。
- M3：AG-TOK-05 → UI-TOK-01；AG-TOK-04 → AG-TOK-06；两条路径完成后执行 AG-TOK-07。
  这是依赖说明，不要求创建其他任务对话或使用子 Agent。
- 实际启用新后端前先交付可接受新旧单位的 UI。后端代码可先开发，但不能用旧 UI 成功读取
  字节记录代替新 token 调试联调。
- 共 8 项 Task：后端 7 项、UI 1 项。完整测试、必要格式及类型检查在实施时执行；本文拆分
  完成不代表任何功能或检查已通过。

## M3 实施备注

- UI 独立工程提交 a308f09，175 项 Hypium 通过，API 20 主包与测试包构建成功。
- AG-TOK-06 经测量无需新增请求计数缓存，cache.ts 保持未勾选。资源实例复用已在 M2
  实施；分词库内部使用有界短片段 LRU。性能测试放在 tokenizer/performance/reuse.test.ts，
  保持 tokenizer 测试根目录 4 个直接文件。
- budget/runtime/evidence-selection 不需要缓存接入修改。执行器原有计量前后取消/截止时间
  检查继续有效；同步分词和单次候选筛选不可中途让出线程，约 0.5 秒的 30 条证据测量边界
  如实记录，不宣称可即时中断单次同步计量。
- 原 m2、langchain/runtime 和 accounting 用例无需 API 调整，完整回归保留通过；新增
  entrypoints、debug HTTP 和性能/取消检查覆盖 token 路径。真实模型对照输出已提供，未执行
  付费模型验收。勾选表示实现和适用离线验证完成，不表示在线或设备视觉验收完成。
