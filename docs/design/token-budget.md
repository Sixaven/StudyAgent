# 模型输入 Token 预算技术方案

日期：2026-10-06。方案已实施，原有基础描述对应迁移前。可选缓存经测量取消，详见[验收](../acceptance/token-budget.md)。

后端工程：`D:\VsCode\Project\StudyAgent`。
HarmonyOS UI 工程：`D:\Harmony\Project\StudyAgent`。

## 1. 目标与非目标

### 目标

- 每次模型调用前，使用与配置模型匹配的本地 tokenizer 估算输入 token 数，替换生产入口的 UTF-8 字节计量。
- 自然语言路由、学习循环、独立追问，以及 manual/langchain 两种引擎，共用相同计量规则。
- 上下文裁剪、证据选择与最终请求检查使用相同计量器；必要输入超限时，在请求发送前终止。
- 调试页明确显示估算 token、估算器身份和供应商实际 usage，使预算判断可以解释和核对。
- 配置或资源不匹配时，在启动阶段明确失败；正常请求不依赖在线下载 tokenizer。

### 非目标

- 本次不增加多供应商自动识别、动态切换 tokenizer、远程 token 计数服务或运行时热切换。
- 不改变学习评价、掌握度、事务、聊天幂等、停止和恢复规则。
- 不增加模型生成摘要、截断证据正文或恢复半次模型输出。
- 不把本地估算作为实际计费用量，不承诺与供应商 usage 完全一致。
- 不同时扩大上下文窗口；当前总预算、输出预留和协议余量先保持不变。

## 2. 现有基础与改动范围

现有基础：

- `src/agent/context/budget.ts` 已集中提供预算计算和 `TokenEstimator` 注入。默认对模型可见消息与工具的 JSON 计算 UTF-8 字节数，再增加每条消息 64 的开销。
- `src/agent/runtime/context.ts` 已按优先级裁剪上下文；`context/evidence-selection.ts` 已在完整工具结果内选择完整 Evidence。
- `src/agent/chat/routing/` 的路由与追问使用共同预算函数；学习循环通过 `modelBudget` 传递预算。
- `src/infrastructure/models/request-context.ts` 已在最终请求发送前检查预算，并区分本地和供应商超限。
- manual 与 langchain 模型适配均进入上述发送前检查；供应商 usage 已有独立诊断通道。
- 后端与 UI 调试契约目前只接受 `utf8_bytes_with_overhead` / `estimator_units` 和对应旧估算器枚举。

改动范围：

| 部分 | 处理方式与边界 |
| --- | --- |
| Agent 共用预算 | 修改计量契约与报告；继续复用预算公式、历史裁剪和证据选择规则。 |
| 模型基础设施 | 新增本地 tokenizer 适配、资源校验和请求计量；具体分词库不进入业务或 Runtime。 |
| 配置与 bootstrap | 增加 tokenizer 配置，启动时加载并注入同一实例，贯通聊天、学习及相关脚本入口。 |
| 最终请求检查 | 对最终 messages/tools 进行模型相关计量，使用实际输出预留；不能漏掉框架新增的可见内容。 |
| 调试后端与 UI | 扩展预算单位、估算器标识、版本与校验；保留旧记录可读性。 |
| 检查与说明 | 调整依赖字节数的断言，增加真实 tokenizer 固定样例、跨入口一致性及性能检查。 |

无需数据库迁移。调试缓存或历史记录中的旧预算按其原单位展示，不重新解释为 token。
具体文件工作清单在后续 Task 文档中拆分，本方案不修改源码和依赖。

## 3. 功能地图

| 功能 ID | 功能名称 | 预期行为 | 优先级 |
| --- | --- | --- | --- |
| F01 | 本地 Tokenizer 初始化 | 启动时加载与模型匹配的资源，离线可用；资源错误直接失败。 | P0 |
| F02 | 统一 Token 预算控制 | 三种调用阶段、两种引擎按相同规则选择上下文并在发送前检查。 | P0 |
| F03 | 可解释的预算诊断 | 展示 token 估算、余量和实际 usage，兼容旧调试记录。 | P0 |
| F04 | 有界计量成本 | 重复预算检查复用初始化资源，缓存容量有上限，长证据选择可完成。 | P0 |

## 4. 功能设计与决策

### 4.1 F01：本地 Tokenizer 初始化

功能行为：

启用生成能力时，在接受聊天写请求前完成 tokenizer 初始化。只读服务不加载 tokenizer。
生产与集成演示使用同一配置；测试可显式注入固定计量器。资源缺失、哈希不符、模型不受支持或
模板不匹配时报告启动错误，不静默退回字节计量，也不继续向模型发请求。

技术方案：

1. 模型配置增加一个 tokenizer 配置对象，包含稳定 profile ID 和本地资源目录。profile 明确绑定
   受支持的模型名称及别名、分词资源版本、请求模板版本和文本输入模式。
2. 资源使用官方提供的 tokenizer 文件与模板资料，记录来源固定 revision、许可和 SHA-256。
   具体 revision、哈希和分词库版本在接入验证阶段填写实际值，不在方案中编造。
3. 优先评估 `@huggingface/transformers` 的本地 tokenizer 加载与同步编码 API。仅使用分词能力，
   不加载模型权重。实现前须验证 Node.js 22 / Windows、当前 DeepSeek tokenizer 和工具模板。
4. 若完整包的安装成本过高或兼容性不满足，改选能够通过相同固定样例的专用 Node tokenizer
   实现；这一选型必须在大范围接入前完成并记录。不得用字符比例、字节除数或其他模型的编码替代。
5. 资源在准备环境时显式获取，随部署提供。本次不要求服务启动自动联网。资源目录不放进运行
   数据库，不受调试“重置学习数据”操作影响；测试所需资源必须有可重复的准备方式。
6. bootstrap 可以异步加载资源，但完成后暴露同步计量函数，保持现有同步上下文选择器的接口。
   同一进程、同一 profile 只加载一份实例。

选择理由与取舍：

Node 本地分词适合现有 TypeScript 单体，不需要为每次估算启动 Python/Rust 子进程。
采用模型相关 profile，可以明确模型、资源和模板的关系，避免通用 `model` 字符串触发猜测。

当前配置名称为 `deepseek-v4-flash`。模型名称可能是服务端别名，不能仅根据字符串认定 tokenizer
版本；实施时须核对实际服务映射。该匹配结果和 Node 兼容验证属于 F01 的完成门槛。
未通过时先报告具体问题，不把候选库称为已兼容。

### 4.2 F02：统一 Token 预算控制

功能行为：

保持“构建输入 → 估算 → 裁剪 → 再估算 → 转换最终请求 → 再检查 → 发送”的流程。
生产入口全程使用 token 单位。必要上下文不能容纳时继续使用 `context_overflow`；计量器自身失败
属于配置或执行错误，不能伪装成上下文超限。

技术方案：

在 Agent 共用上下文目录声明小型、与 SDK 无关的计量契约；infrastructure 实现，bootstrap 注入：

```typescript
interface InputTokenCounter {
  readonly identity: {
    readonly profile: string;
    readonly tokenizerRevision: string;
    readonly templateRevision: string;
  };
  countText(text: string): number;
  countInput(input: ModelVisibleInput): number;
}
```

`ModelVisibleInput` 表达共同 messages、tools 和影响 prompt 编码的选项；不含 SDK 对象、密钥、
观测耗时或预算报告。具体完整类型在实施时与现有 `ModelMessage` 和模型工具表示合并，避免重复模型。

- `countText` 服务于候选片段筛选和参考分项；不作为整个模型请求的最终预算。
- `countInput` 负责完整输入计量。上下文选择和最终请求检查调用同一 profile 的此函数。
- 优先依据官方请求模板渲染整个模型 prompt，再用 tokenizer 编码取长度。system、消息边界、
  assistant 生成前缀、工具定义、tool calls、tool results 及必要控制标记计入一次。
- tools 不能只依赖一个不支持工具的通用 chat template；必须验证工具名、说明、JSON Schema、
  参数和结果都实际进入计量。最终请求适配须规范化 SDK 产生的可见字段；发现未支持的输入类型明确拒绝。
- HTTP 请求外壳中的网络参数不作为 prompt 正文计量。不能直接分词整份 HTTP JSON 后称为精确输入 token。
- 普通用户文本里的类似特殊标记按官方编码规则处理，必须覆盖固定样例，避免分词库误把用户文本
  当成协议控制标记。

初始预算公式维持：

```text
inputLimit = contextTokens - maxOutputTokens - protocolTokens
           = 16384 - 4096 - 1024 = 11264 tokens
```

完整模板计量后移除旧的 `messages.length * 64` 字节开销。`protocolTokens` 保留为模型服务实现
差异和未可见内部包装的安全余量，不再用于重复计算已计入模板的消息边界。
最终发送预留的输出更大时继续扣减有效输入预算，沿用现有保护。

如果官方完整请求模板在选定 Node 方案中不能可靠复现，可实施“匹配 tokenizer 对可见内容计数 +
明确模板开销”的近似 profile，但必须在接入阶段记录估算规则和限制，并通过工具调用固定样例。
模板开销不能沿用字节单位的 64，也不能声明与供应商输入完全相等；若无法形成可解释规则，暂停接入。

现有 `estimate(value)` 的测试注入可作为兼容适配保留；生产入口不得只注入一个对任意 JSON
分词的函数。优先使用显式 counter，与旧的 injected 计量区分；同时提供两个入口时应明确拒绝，
避免裁剪与发送前检查选择不同实现。

上下文仍按既有优先级裁剪，并按完整输入成本选择完整 Evidence。候选内容 token 数不可简单
相加替代最终检查，因为模板和分词边界可能产生差异。保留原始 Runtime 记录、必要问题/答案、
引用定位和业务事实；被省略的可选证据继续用现有 `evidence_budget_exceeded` 说明。

所有入口从同一 bootstrap 工厂取得 counter 和预算，避免学习入口、聊天 CLI、验收脚本各自
重复拼装。最终模型适配在没有调用 scope 时，也必须使用初始化好的默认 counter。
manual 和 langchain 共用这条路径，不使用框架额外的自动 tokenizer 下载或隐式模型重试。

选择理由与取舍：

现有任意值估算器容易接入，但缺少模型模板信息。增加文本和完整输入两种计量职责，能兼顾
候选选择与真实请求核算，同时保持 Runtime 对分词库无感知。官方模板计量更接近供应商输入，
但服务端仍可能有不同包装，因此保留安全余量和供应商超限识别。

### 4.3 F03：可解释的预算诊断

功能行为：

调试页能区分旧字节估算、新 token 估算和供应商实际 usage；未知值仍显示未知。
本地裁剪、发送前拒绝和供应商拒绝保留各自来源。生产普通聊天协议不新增 tokenizer 字段。

技术方案：

- `ContextBudgetReport` 和 DebugBudget 增加 `estimateUnit: 'tokens'`、
  `estimatorKind: 'model_tokenizer'`，保留旧枚举和 injected 测试枚举。
- 增加可选 tokenizer identity，包含 profile、tokenizer revision 和 template revision；
  不展示本机绝对资源路径，不记录原文缓存或 token IDs。
- `estimatedInput` 为完整输入计量值；`reservedOutput`、`reservedProtocol` 以 token 表示。
  分项仍为参考值，并保持 `componentsAreAdditive: false`；近似模板 profile 明确标记近似。
- 后端观察适配、DTO 和 UI JSON 校验同步扩展。UI 展示“估算输入 tokens”和“实际输入 tokens”，
  不将二者混为一个数值；复制调试记录时带上计量身份和单位。
- 兼容缺少新字段的旧记录。发布时先部署兼容新旧单位的 UI，再启用 token 计量后端，避免旧 UI
  严格枚举校验拒绝新响应。
- usage 有值时可计算估算与实际差值；无 usage 时不推导实际用量，也不据此自动放宽预算。

选择理由与取舍：

新单位需要明确的契约扩展，不能将 token 填进旧字节字段来减少 UI 改动。沿用现有预算和 usage
通道，避免新增另一套调试日志和持久化系统。

### 4.4 F04：有界计量成本

功能行为：

一次模型调用的预算筛选可以重复计数，但不会重复加载 tokenizer，也不会产生网络请求。
结束或取消后释放本次计量缓存，不长期保存用户答案或资料原文。

技术方案：

默认只复用进程级只读 tokenizer，不立即增加全局文本缓存。先测量完整证据选择和长文本的
计量次数、耗时和内存。如果存在明显重复成本，增加本次模型输入构建范围内的有界缓存：

- 缓存键由 profile、计量模式和内容指纹组成；只保存计数，不长期保存原文或 token ID 数组。
- 文本分项与完整输入缓存分开；完整输入必须按整个规范化输入标识，不能把片段计数拼成总量。
- 单次构建最多 256 项、累计参与缓存的序列化输入不超过 2 MiB；超限仅停止缓存，不改变计量结果。
  该初值在性能检查后可收敛，并在实施记录中注明。
- 在进入计量前及候选选择迭代边界检查取消和截止时间；同步分词本身不能被中途取消。
  若最大合法输入单次计量阻塞过长，再评估异步隔离，不能预先将整套选择器改成 worker 架构。

选择理由与取舍：

先测量再增加短生命周期缓存，保持 Demo 可读性。缓存不决定业务结果；容量耗尽仍能正确计算。

## 5. 风险与验收条件

### 风险

- 模型别名与 tokenizer/template 版本不一致：显式 profile 映射，记录资源哈希，使用官方编码样例验证。
- Node 分词库不完整支持当前资源或工具模板：先完成独立兼容验证，再推进跨入口接入。
- 服务端真实计数与本地不同：保留 1024 token 余量、usage 对照和供应商超限处理；不自动重试。
- 换计量后可容纳更多资料，影响输出或调用次数：用固定任务覆盖两种引擎，不只检查最终数值变小。
- 前端严格枚举导致调试页失败：同步契约并按兼容顺序发布，覆盖新旧记录。
- token 计数的重复计算阻塞事件循环：记录筛选耗时、计量次数和峰值内存，必要时使用有界缓存。

### 验收条件

- F01：Node.js 22 / Windows 能从固定本地资源启动；断网启动不触发下载；缺失、损坏和不匹配资源
  在生成服务开放前失败。明确记录实际库版本、资源 revision/hash、模型映射和许可。
- F01：中文、英文、emoji、代码、JSON 转义和特殊标记样例与匹配官方 tokenizer 的结果一致。
  使用固定输入与官方参考 token IDs/count，不用新的实现给自己生成预期值。
- F02：覆盖纯路由、独立追问及学习中的工具调用/结果。两种引擎捕获最终发送请求，确认工具说明、
  参数、结果和最新事实被计入；相同规范化输入计量一致，合理协议差异有说明。
- F02：在预算恰好等于上限时允许调用，超过 1 token 时裁剪或终止；必要输入超限时 fetch 调用次数
  为零；存在可装入证据时保持完整引用，全部过大时保留原有预算说明。
- F02：启动入口及相关脚本没有遗漏的生产字节计量；最终请求使用更大的输出预留时仍正确拦截。
- F02：本地计量异常与超限分别报告；已保存成果和学习状态不受失败影响。
- F03：后端和 UI 能读新 token 记录与旧字节记录；缺少 usage 保持未知；本地和供应商拒绝可区分。
- F04：使用现有固定长文本及多条证据场景记录冷热计量耗时、次数和内存；缓存达到容量上限后结果
  不变，取消和关闭仍可收尾。性能是否可接受依据实际测量记录，不提前声称通过。
- 运行类型、格式及相关自动化检查，随后执行全量 `npm test`；涉及 UI 的契约变更执行 API 20 编译
  与相关解析检查。真实模型 usage 对照作为显式在线检查单列，不以脚本模型结果代替。

参考资料：

- [DeepSeek 官方 tokenizer 与请求编码说明](https://github.com/deepseek-ai/deepseek-recipe/blob/main/docs/tokenizer.zh.md)
- [Hugging Face Transformers.js tokenizer API](https://huggingface.co/docs/transformers.js/api/tokenizers)
- [DeepSeek Token 与实际用量说明](https://api-docs.deepseek.com/quick_start/token_usage/)
- [本项目 Design 编写约定](../conventions.md)
- [现有上下文修复任务及实施记录](../tasks/context.md)

实施选型（M1，2026-10-06）：采用官方轻量 `@huggingface/tokenizers@0.2.0`，同步加载本地资源，
无需改变 bootstrap 为异步。DeepSeek 官方 recipe 固定 revision 为
`8cadfede7063c896b944e7bae05daa3549ae97ea`，使用 v41 资源；当前 Flash 别名依据官方迁移说明映射。
资源 SHA-256 为 `81f64d1248a68ce3663e07ab3ee48b851e5df0e32d27cb98e4c9a268151e8d99`，MIT 许可随资源提交。
官方 Rust tokenizers 的 Python binding 0.22.2 独立生成六组参考 token IDs；运行时不需要 Python。
约 6.4 MB 的资源随仓库提交，prepare 仅离线核验，不执行下载。
完整输入使用 visible-fields-v1-approximate：可见内容与工具字段使用匹配分词器计数，另预留
每条消息 8 tokens 和生成前缀 3 tokens。这是明确的近似开销，不是官方完整对话模板；保留
1024 token 协议余量和近似报告，不宣称与实际计费用量相等。
现有 runtime、证据选择和 diagnostic scope 已能承载 ContextOptions，M1 直接复用。


### 最终实施与验证（2026-10-07）

全部生成入口已复用 configuredContext 与模型适配器的相同计量资源；JSON 配置要求显式
profile/directory，目录相对启动工作目录。资源加载保持同步，调用链无需人为改为 async。
基础设施最多复用 4 个实例，无 scope 的最终请求仍使用配置 counter；同身份的显式 scope
counter 故障向外报告，不以默认实例掩盖。新增调试 identity 可缺失/null，UI 兼容旧单位。

实际性能测量后不新增构建请求缓存；复用原完整证据选择及执行器构建前后终止检查。
单次同步分词/选择不能中途暂停，限制与测量数据见验收记录。文本 sidecar 使用固定 LF，
.gitattributes 防止 checkout 转换，校验 Git blob 及本地资源与 manifest 的一致性。

后端 393 项回归、UI 175 项 Hypium、API 20 主/测试包、双引擎离线闭环均通过。
真实供应商计量对照和本轮设备视觉检查未执行；本地 approximate 模板继续保留 1024
协议余量，供应商 usage 独立展示。开发状态与交付证据见任务清单和验收记录。
