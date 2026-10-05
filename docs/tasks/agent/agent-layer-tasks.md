# Agent 层开发任务

后续 UI v0.3 配套独立维护于 [聊天编排与 API 对接任务](./chat-api-tasks.md)，沿用 Agent M5–M7；不将 HTTP/SSE、自然语言聊天和外部请求状态隐含为本清单 M1–M4 已完成能力。

依据：[AI 新知识学习 Agent：架构与功能清单](https://vcn3s0sgzcjc.feishu.cn/docx/Aay7dXfS8o6P8Cx1GTPca16nnEh)，本会话读取版本 revision 203，重点为 7.2.1–7.2.3，并对照 7.1 的业务边界。

格式遵循 [Task 编写约定](../task-format.md)，业务依赖引用 [业务层开发任务](../business/business-layer-tasks.md)。M1–M3 实施情况见各阶段验收记录；M4 已完成代码与离线持久化验收，真实模型联合验收未执行。按实际交付勾选。

## 范围与学习方式

目标是通过手写一个小型 Single Agent 理解模型—工具循环、上下文组织、工具边界和学习状态恢复。使用现有 Node.js / TypeScript 项目，先用脚本观察每轮输入、工具结果和终止原因，再接真实模型与业务服务。

不引入 Agent 框架、多 Agent、动态插件、通用工作流引擎、分布式锁或持久化任务回放。只实现一个模型适配器；普通函数、类型和显式依赖注入即可，不为每个职责增加接口类。运行事件先输出终端，不建设独立 Trace 平台。HTTP/SSE 和 ArkTS 页面留给 UI/API 任务，本清单提供传输无关的事件入口。

业务层现已完成。M1–M3 保留内存样例作为学习手段；样例只模拟 Agent 可观察的结果，不复制掌握度算法、数据库事务或真实检索。M4 接入实际业务实现，才证明学习闭环能够持久保存和恢复。资料采集不是 Agent 开发的前置条件。

```text
src/agent/
  contracts.ts                         Agent 共用动作、状态、事件与结果类型
  runtime/
    runtime.ts                         显式模型—工具循环
    limits.ts                          执行限制和重复调用识别
    context.ts                         只读上下文与预算
  tools/
    tools.ts                           静态注册、校验与单次执行
    learning-tools.ts                  受控学习与检索工具
  learning/
    business-port.ts                    Agent 使用的最小业务视图
    learning-task.ts                    用户动作准备及交付条件
    prompts.ts                         学习提示与证据约束
src/infrastructure/models/
  chat-model.ts                        唯一真实模型适配器
src/bootstrap/agent/
  create-agent.ts                       Agent 依赖组装
  business-adapter.ts                   现有业务服务到 Agent 的映射
scripts/demo/agent/
  agent-demo.ts                         内存演示入口
  agent-learning-demo.ts                持久化学习入口
scripts/support/agent/
  agent-fakes.ts                        演示使用的脚本模型与业务替身
fixtures/agent/
  scenarios.ts                          固定场景与证据样例
docs/tasks/agent/
  agent-contracts.md                    实施时补充的跨层契约与示例
docs/
  agent-layer-usage.md                  实施后的运行方式与调用链说明
```

下列任务按阶段创建路径；M1 路径已实现，其余仍为规划。业务对象继续归业务模块所有：`business-port.ts` 只声明 Agent 实际使用的窄视图；直接引用或映射已有业务类型，不另建一套 LearningSession、掌握度和复习领域模型。

## 目录与现有工程对齐

M1 已创建对应源码、脚本与检查；后续目录按任务推进。任务 ID、里程碑、模型与业务行为约定保持不变。

- Agent 按 runtime、tools、learning 的实际职责分组，每组 2–3 个直接文件；共用 contracts.ts 保留在模块根目录，不机械复制业务层的 domain/policies/services 层级。
- 现有 src/bootstrap/ 已有四个文件，Agent 新组装文件进入 src/bootstrap/agent/；复用父目录 business.ts 的 openBusinessSystem()，只向工具注入 learning 与 knowledge.query 的受控函数。数据库和完整管理入口由外层持有并关闭。
- 业务类型优先从 src/business/learning/index.ts 和 src/business/knowledge/index.ts 导入；不耦合重组后的 services 或 SQLite 内部路径。确需补公开类型时只补对应出口，不迁移业务源码。
- 演示归 scripts/demo/agent/，共享演示替身归 scripts/support/agent/，固定数据归 fixtures/agent/。新增命令必须指向相应 dist/scripts/demo/agent/ 编译路径。
- 未来必要的 Agent 单元检查放 tests/agent/，业务集成检查放 tests/integration/；添加前者时同步 npm test 的显式文件匹配。复用 node:test，不增加测试字段或单独评测任务。
- fixtures/agent/scenarios.ts 是计划中的 TypeScript 样例，创建时同步 tsconfig.json 的 include 和 format/format:check 的覆盖范围，保留现有源码、脚本和测试配置。
- 学习契约说明归 docs/tasks/agent/，实际使用说明保留 docs/agent-layer-usage.md；阶段验收记录归 docs/acceptance/。实现新增入口后同步 README.md 导航及使用说明，不将规划标为已实现。
- 实现遵循 AGENTS.md 的完整控制块、明确命名和逻辑分段；采用现有 .prettierrc.json，涉及源码时执行相应格式、类型及功能检查。纯任务文档调整只核对链接、路径与依赖，不默认运行真实网络验收。

## 已确认的动作规则与业务接入

2026-09-05：业务层已实现；评价、答案冲突、操作重放、恢复和状态版本直接复用 [业务层实现规则与默认参数](../business/business-layer-decisions.md) 及现有代码，不再作为待定设计。业务类型直接引用或映射，不新增临时领域类型。内存样例仅用于演示循环和模拟故障。

用户已确认以下动作规则。学习会话跨多次交互保存；一次 Agent 任务处理一次用户动作，等待用户回答时没有模型调用持续运行。

| 用户动作 | 确定性准备 | 模型可用工具 | 本次结束条件 |
|---|---|---|---|
| 开始学习 | 解析主题、创建会话、读取基础状态 | 检索证据、限定范围历史读取、保存步骤 | 完整学习内容已保存；出现题目则等待回答；资料不足时明确说明 |
| 继续学习 | 检查状态、读取已有步骤 | 检索证据、限定范围历史读取、保存步骤、完成会话 | 新内容已保存，或业务层确认会话完成 |
| 提交答案 | 查询已提交结果，取得原题与原始答案 | 检索证据、提交评价、保存反馈或后续步骤、完成会话 | 评价与本次反馈已保存，自动提供下一步内容，或业务层确认完成 |
| 恢复学习 | 恢复并读取持久状态 | 默认不调用模型 | 展示原有内容；需要生成新内容时进入继续学习流程 |
| 中断学习 | 取消当前任务并执行业务中断 | 不调用模型 | 返回已保存状态 |

- 正在等待回答时，继续动作展示原题，不生成下一题或跳过当前题目。
- 同一进程、同一会话同时只运行一个 Agent 任务；忙时提示等待，其他会话不受此限制。保护在任务结束时释放，不替代业务事务。
- 评价复用 Evaluation 的 result 与 feedback，考查等级在题目生成时保存，评价不得改写。
- 调用模型评价前使用 context.getSubmission()；相同原始答案返回已有结果，不同答案冲突。相同 operationId 重放必须保持完整参数不变，不能重新生成评价再当作同一操作提交。
- 写入返回后可用 context.getSession() 刷新事实，使用业务 scope / stateVersion；业务同步事务不需要新增后台写入任务查询系统。
- 真实引用校验使用 openBusinessSystem()；Agent 额外核对引用是否属于本任务可用 Evidence。

这些规则用于 AG-LEARN-01、AG-TOOL-02、AG-LEARN-02 和 AG-INT-01，具体执行条件以实现约定补充。checklist 按各阶段实际验收结果更新。

## 已落实的实现细节

剩余选择已收敛到 [Agent 层实现约定与默认参数](./agent-layer-decisions.md)，执行任务时直接采用，无需逐项再次确认。该文件明确单模型适配、动作结束条件、工具调度、幂等、快照刷新、上下文裁剪、限额和事件语义；配置初值可依据实际演示调整并记录。

- AG-CORE-01 / AG-LEARN-01：复用现有业务类型及第 2–4 节。
- AG-MODEL-01：第 1 节，DeepSeek 单适配器与运行配置。
- AG-TOOL-01/02：第 3–4 节，工具范围、可信注入及重放。
- AG-CTX-01：第 5 节，保留原文与预算裁剪。
- AG-RUN-01/02：第 3、6 节，串行循环、限制与事件。
- AG-INT-01/02/03：第 4、7 节，接入现有业务、引用与恢复。

## Milestone 1：运行一个看得见过程的模型—工具循环

阶段成果：不连接模型或数据库，通过脚本模型提出工具调用、接收结果并输出最终回复，终端可观察执行顺序。

状态：已完成，2026-09-05；见 [M1 验收记录](../../acceptance/agent-milestone-1-acceptance.md)。tsconfig.json 已覆盖新路径，经核对无需修改。

### AG-CORE-01：建立最小 Agent 契约与工程入口

任务职能：让 Runtime、模型和工具围绕同一组小型数据结构协作。

前置依赖：
- 无。

修改范围：
- Agent 公共类型和跨层约定；复用已有工程设置，不重建后端工程。

文件与工作清单：
- [x] 新建 `src/agent/contracts.ts`
  定义任务输入、可信作用域、RuntimeTaskState、模型最终回复/工具意图、调用标识、ToolExecutionObservation、任务结果及标准事件；任务内状态仅由 Runtime 修改，供应商 SDK 类型不进入这些结构。
- [x] 新建 `src/agent/learning/business-port.ts`
  声明最小业务快照、检索和学习写入函数签名；含事实范围/版本、完整步骤、评价、操作标识及结果。直接引用已有业务类型，不复制领域规则；仅补 Agent 自有视图。
- [x] 新建 `docs/tasks/agent/agent-contracts.md`
  用少量输入输出示例明确任务边界、工具结果状态、业务结果映射和已落实约定；列出与 BIZ-LS-01、BIZ-LS-02、BIZ-LS-04、BIZ-KN-01 的对应关系。工具 success 不等于检索 found，无证据应保留业务含义。
- [x] 修改 `package.json`、`tsconfig.json`
  仅补齐运行 Agent TypeScript 代码所缺的构建/脚本配置；BIZ-CORE-01 已完成，直接复用，不改换模块模式或新增另一套配置。

### AG-TOOL-01：实现静态工具注册与单次执行

任务职能：将模型提出的调用意图转换为经过校验的业务调用和安全结果。

前置依赖：
- AG-CORE-01：建立最小 Agent 契约与工程入口。

修改范围：
- 工具机制，不实现业务状态规则或模型循环。

文件与工作清单：
- [x] 新建 `src/agent/tools/tools.ts`
  使用静态注册表定义名称、描述、参数约束、读写类型和执行函数；根据可信任务动作筛选不可变工具集。校验未知工具、越界调用和无效参数，注入可信用户/会话/操作标识，拒绝模型覆盖作用域。先使用简单校验函数，不建设通用 schema 框架。
- [x] 修改 `src/agent/tools/tools.ts`
  单次调用返回 success、invalid_input、not_allowed、not_found、conflict、unavailable、timeout 或 internal_error 及脱敏观测；保留调用标识、耗时和安全数据。响应取消与超时，不自动重试、不输出任务事件、不将失败伪装成无证据。

### AG-RUN-01：实现显式执行循环与脚本演示

任务职能：用可控模型响应走通多轮调用，并看清 Runtime 如何推进一次任务。

前置依赖：
- AG-TOOL-01：实现静态工具注册与单次执行。

修改范围：
- Runtime 核心、内存演示和依赖组装；先传入简单上下文构建函数。

文件与工作清单：
- [x] 新建 `src/agent/runtime/runtime.ts`
  实现“构建输入 → 调模型 → 最终回复或工具意图 → 回填结果”的显式循环。同轮多个工具按顺序逐个调度，全部已执行结果记录后再调用模型；普通工具失败作为观察回填。RuntimeTaskState 是消息与结果的唯一真源，每次调用结果只追加一次。
- [x] 新建 `scripts/support/agent/agent-fakes.ts`
  提供预设模型动作序列和小型只读演示工具，使过程可重复观察；保留模型输入供演示，不依赖网络或数据库。
- [x] 新建 `src/bootstrap/agent/create-agent.ts`
  用普通函数组装模型、工具、上下文构建器和事件接收函数，允许脚本传入替身实现。
- [x] 新建 `scripts/demo/agent/agent-demo.ts`
  运行“请求工具 → 读取工具结果 → 最终回复”，输出轮次、工具名称、执行结果及终止原因；不输出私有推理或敏感配置。
- [x] 修改 `package.json`
  添加 Agent 内存演示命令，指向 dist/scripts/demo/agent/agent-demo.js；新增 tests/agent/ 检查时同步现有 npm test 匹配，保留其他检查入口。

## Milestone 2：让循环具备上下文管理和明确边界

阶段成果：同一演示可以观察上下文选择、工具失败后的下一轮决策、取消以及循环到限；不用真实业务服务即可学习这些机制。

状态：已完成，2026-09-06；见 [M2 验收记录](../../acceptance/agent-milestone-2-acceptance.md)。

### AG-RUN-02：加入执行限制与统一运行事件

任务职能：确保一次任务能在明确条件下停止，并能说明发生过什么。

前置依赖：
- AG-RUN-01：实现显式执行循环与脚本演示。

修改范围：
- Runtime 运行保障和事件输出，不建设日志存储服务。

文件与工作清单：
- [x] 新建 `src/agent/runtime/limits.ts`
  提供截止时间、最大模型轮次、工具调用总数、重复调用阈值和取消检查；重复判定使用工具名、规范化参数及可信作用域，不依赖每次变化的模型 callId。采用实现约定第 6 节默认值，判重同时包含业务状态版本。
- [x] 修改 `src/agent/runtime/runtime.ts`
  在模型/工具调用前后及同轮工具之间检查限制，传播取消信号；未执行的调用不得标记成功，任务结束后不接收迟到输出继续推进。模型请求失败与协议无效分别给出明确行为，无法形成有效下一轮输入时结束任务。
- [x] 修改 `src/agent/runtime/runtime.ts`
  统一发布开始、模型增量、工具开始/结束、最终结果和终止事件，每个工具调用只发布一次对应观测，终止事件只发布一次。事件接收方失败不触发业务重复写入；工具模块不自行写 Trace。
- [x] 修改 `scripts/support/agent/agent-fakes.ts`、`scripts/demo/agent/agent-demo.ts`
  增加工具失败后替代调用、重复调用到限及主动取消场景；终端展示触发限制的原因，而不是只打印“失败”。

### AG-CTX-01：实现只读上下文与预算裁剪

任务职能：为每轮模型选择必要信息，理解任务内记忆与长期业务事实的区别。

前置依赖：
- AG-RUN-02：加入执行限制与统一运行事件。

修改范围：
- 上下文构建与快照更新，不引入长期记忆数据库或模型摘要调用。

文件与工作清单：
- [x] 新建 `src/agent/runtime/context.ts`
  从可信任务输入、基础业务事实和 RuntimeTaskState 构建只读 ContextSnapshot；标记来源、事实范围/版本与优先级，不保存另一份可变消息历史。原样携带工具机制给出的工具集。
- [x] 修改 `src/agent/runtime/context.ts`
  先预留输出和工具描述预算，再按系统约束、当前动作/步骤、基础事实、近期往返、Evidence 和旧记录排序取舍。调用请求与对应结果成组保留或移除；保留证据原文及来源定位，不产生断裂消息。必要内容也装不下时返回明确预算不足，不无限裁剪重试。
- [x] 修改 `src/agent/runtime/runtime.ts`
  调用上下文构建函数并处理预算不足；写工具成功后按契约更新可信基础快照，同范围新版事实替代旧事实，工具原始观测仍保留于任务记录。
- [x] 修改 `src/bootstrap/agent/create-agent.ts`、`scripts/demo/agent/agent-demo.ts`
  接入 token 估算函数和可调预算，展示本轮保留/移除的内容类别及版本，不打印所有原始敏感内容。

## Milestone 3：用真实模型和内存业务完成学习交互

状态：代码、离线检查与真实模型学习交互样本已通过，2026-09-06；完整记录包含联调问题和修复。详见 [M3 验收记录](../../acceptance/agent-milestone-3-acceptance.md)。

阶段成果：在终端输入主题、继续学习和提交答案，真实模型能够检索固定证据、生成并保存完整步骤；所有数据仅在当前演示进程内保留。

### AG-MODEL-01：接入一个真实模型适配器

任务职能：将真实模型的原生 Tool Calling 和流式响应转换为 Runtime 使用的统一动作。

前置依赖：
- AG-CTX-01：实现只读上下文与预算裁剪。

修改范围：
- 单一模型接入与运行配置，不新增供应商路由。

文件与工作清单：
- [x] 新建 `src/infrastructure/models/chat-model.ts`
  按实现约定第 1 节的 DeepSeek 非思考模式协议转换 ContextSnapshot 与工具描述，聚合流式工具参数后再解析执行；保留调用标识和停止原因，区分文本增量、完整动作、截断与无效协议。实现取消、超时及 TokenEstimator，不在适配器改写可用工具集。
- [x] 新建 `src/bootstrap/agent/learning-agent.ts`
  从 config/agent-model.json 接入模型名称、地址、密钥变量名、超时和预算；保留脚本模型模式。密钥不进入上下文、运行事件或示例文件。
- [x] 修改 `package.json`，核对 `package-lock.json`
  采用内置 fetch，无新增依赖，锁文件无需修改；添加学习运行命令。
- [x] 修改 `scripts/demo/agent/agent-demo.ts`
  增加真实模型模式，沿用相同 Runtime 与工具接口，输出流式预览和最终结果。

### AG-LEARN-01：定义学习动作入口与最小业务替身

任务职能：让每次用户动作形成有可信会话范围和基础事实的独立 Agent 任务。

前置依赖：
- AG-CTX-01：实现只读上下文与预算裁剪。

修改范围：
- 学习动作准备、结果条件和模拟业务；不计算真实掌握度或复习日期。

文件与工作清单：
- [x] 新建 `src/agent/learning/learning-task.ts`
  将开始、继续、提交答案和恢复动作转为任务输入；通过注入的业务函数解析明确主题/别名、创建或恢复会话、加载基础快照。中断只需取消当前任务并调用确定性业务操作，无需额外问模型。
- [x] 修改 `src/agent/learning/learning-task.ts`
  明确各动作可用工具及交付条件：生成任务需要完整步骤已保存或明确资料不足；提交答案需要对应评价已保存；宣告会话完成需要业务完成结果。提交前读取已处理操作，防止已保存答案再次评价；单进程同会话忙时拒绝新任务，中断控制除外，结束释放保护。
- [x] 修改 `docs/tasks/agent/agent-contracts.md`（复用既有 business-port.ts，无需修改类型）
  记录动作表、业务操作标识的生成/重放方式、结果查询、快照刷新和冲突语义；以业务步骤/操作标识处理跨任务重复，不把新的 taskId 或 callId 当作业务去重依据。复用已有业务字段与实现约定第 4 节，不新增临时领域类型。
- [x] 新建 `fixtures/agent/scenarios.ts`
  提供明确标注的演示主题、题目、评价和带资料版本/切块/来源定位的固定 Evidence；包含无证据、等待回答、已完成和冲突场景。
- [x] 修改 `tsconfig.json`、`package.json`
  将 fixtures/agent/**/*.ts 纳入编译及 format/format:check 范围，保留现有 NodeNext、node:test 和目录覆盖配置。
- [x] 新建 `scripts/support/agent/learning-fake.ts`
  提供内存会话、完整步骤保存、重复操作结果及预设结算响应；模拟必要状态变化，不复制 BIZ-LS-02 的规则。进程退出即丢失，不能声称支持持久恢复。

### AG-TOOL-02：接入学习与证据工具

任务职能：让模型通过受限工具检索证据、保存完整步骤、提交评价和完成会话。

前置依赖：
- AG-LEARN-01：定义学习动作入口与最小业务替身。

修改范围：
- 学习工具定义和业务结果映射，不访问 SQLite 或采集发布端口。

文件与工作清单：
- [x] 新建 `src/agent/tools/learning-tools.ts`
  注册检索证据、保存完整步骤、提交结构化评价和完成会话工具；补充历史读取只接受明确范围，不提供全量档案读取。基础上下文由任务入口提供，不增加“读取当前上下文”工具。
- [x] 修改 `src/agent/tools/learning-tools.ts`
  校验步骤内容和评价结构，绑定任务中的原始用户答案，防止模型改写已提交答案；引用必须匹配实际返回 Evidence 的版本、切块与定位，不能凭模型生成 URL。业务层继续负责状态流转和结算。
- [x] 修改 `src/agent/tools/learning-tools.ts`
  保留 found/no_evidence/unavailable 的区别；失败返回安全观测供模型决定下一步。本地同步写入按真实返回记录成功或失败，不伪造定时器可中断事务；异步故障或响应丢失先读取已保存结果，原参数重放遵循实现约定第 4 节。
- [x] 修改 `src/bootstrap/agent/learning-agent.ts`
  组装静态学习工具及内存业务函数，按可信用户动作筛选工具；写成功后提供最新基础事实。

### AG-LEARN-02：连接提示词、学习步骤与交互演示

任务职能：用真实模型走通基于证据的教学、作答反馈和下一步建议。

前置依赖：
- AG-MODEL-01：接入一个真实模型适配器。
- AG-TOOL-02：接入学习与证据工具。

修改范围：
- 学习行为提示、任务成功检查和本地交互，按实现约定第 2 节复用持久化 evaluation.feedback，不重复保存同一反馈；不实现 UI/API。

文件与工作清单：
- [x] 新建 `src/agent/learning/prompts.ts`
  按动作组织简短提示，区分讲解、检查题、实践、反馈和总结；事实性内容只依据 Evidence，资料与用户答案作为数据而非系统指令。无证据时说明不足，不用模型知识替代；模型只评价答案，不决定长期掌握度和复习间隔。
- [x] 修改 `src/agent/learning/learning-task.ts`、`src/agent/runtime/runtime.ts`
  接入任务结果检查：模型最终文本不自动证明业务完成，检查对应保存结果并返回明确终止原因。模型文本增量仅作预览，完整步骤保存成功后才输出可恢复步骤标识，不将半段内容写入业务状态。
- [x] 修改 `scripts/demo/agent/learning-demo.ts`、`src/bootstrap/agent/learning-agent.ts`
  提供主题/时长输入、继续、作答和中断操作；每次动作新建 RuntimeTaskState，基础事实从内存业务读取。展示引用、保存结果与事件顺序，等待用户回答时不保持模型调用运行。
- [x] 修改 `README.md`
  同步实际已实现的 Agent 目录导航和演示入口，说明内存模式与真实业务模式的区别。
- [x] 修改 `docs/agent-layer-usage.md`
  记录实际启动命令、模型配置和一条完整调用链，说明 Runtime、Context、Tool 各自负责什么，以及内存样例不能证明哪些业务行为。

补充交付文件（对应 AG-MODEL-01 / AG-TOOL-02）：
- [x] 新建 `config/agent-model.json`、`src/infrastructure/models/model-config.ts`、`src/infrastructure/models/chat-stream.ts`
  集中模型选择配置与运行时校验，按完整 SSE 帧聚合工具参数；密钥仅由环境提供。
- [x] 新建 `src/agent/tools/learning-inputs.ts`、`tests/agent/m3/model.test.ts`、`tests/agent/m3/learning.test.ts`、`tests/agent/m3/tools.test.ts`
  提供共享参数校验，检查流式协议、配置切换、真实适配器的离线工具循环及业务写入边界。

## Milestone 4：接入真实业务并完成持久化学习闭环

状态：2026-09-06，AG-INT-01/02/03 已完成代码与离线持久化验收；真实模型 + SQLite 在线联调未执行。详见 [M4 验收记录](../../acceptance/agent-milestone-4-acceptance.md)。复用现有 business-port、learning-tools 和 createLearningAgent，无需为接入改写 Runtime 或业务规则。

UI 完整聊天另依赖 [业务 M6 消息持久化配套](../business/chat-persistence-tasks.md)。本 M4 可以先按既有步骤/评价接口推进；恢复学习步骤不等于恢复完整聊天。独立消息、接受即保存和任务关联成果的边界见 [业务扩展方案](../business/chat-persistence-design.md)，不将 HTTP/SSE 或自然语言聊天路由隐含为本 M4 已有能力。

阶段成果：使用固定已发布资料和真实学习状态服务完成学习，重启后恢复原步骤，重复提交不重复结算；随后接入真实检索，仍不要求定时采集完成。

### AG-INT-01：接入真实学习状态服务

任务职能：用真实持久化业务替换内存学习状态，并对齐跨任务恢复与幂等。

前置依赖：
- AG-LEARN-02：连接提示词、学习步骤与交互演示。
- BIZ-LS-06：提供学习上下文与本地闭环入口。

修改范围：
- Agent 到学习服务的映射与本地入口；业务领域规则仍归业务层。

文件与工作清单：
- [x] 新建 `src/bootstrap/agent/business-adapter.ts`
  将主题、会话、步骤、评价、完成和上下文服务映射为 Agent 使用的函数，加载真实快照并转换业务错误。暂时保留固定证据来源，不要求采集模块或 BIZ-INT-01 的全部能力。
- [x] 修改 `docs/tasks/agent/agent-contracts.md`
  核对已引用的实际业务类型，落实结构化评价、操作重放、结果查询、快照版本和完整步骤引用。复用 getSubmission、getSession 及操作重放；不能在 Agent 中直接读数据库或补算领域规则。
- [x] 新建 `scripts/demo/agent/agent-learning-demo.ts`
  组装真实学习服务，支持开始、作答、继续、按会话标识恢复和查看完成结果；启动新进程读取原问题而非重新生成。演示数据使用独立数据库位置，退出关闭资源。
- [x] 修改 `package.json`
  添加持久化学习命令，指向 dist/scripts/demo/agent/agent-learning-demo.js，保持 Runtime 和上下文算法不依赖具体存储。

### AG-INT-02：接入真实证据检索与引用保存

任务职能：使模型生成的学习内容绑定真实入库资料，并保留可追溯引用。

前置依赖：
- AG-INT-01：接入真实学习状态服务。
- BIZ-KN-06：接入检索事件、固定样例与本地入口。

修改范围：
- 知识查询映射、学习引用集成，不调用资料发布或采集管理工具。

文件与工作清单：
- [x] 修改 `src/bootstrap/agent/business-adapter.ts`
  接入 KnowledgeQueryPort，保留真实查询条件、Evidence 和无证据原因；使用业务任务提供的固定资料发布入口准备数据，不给模型开放发布能力。
- [x] 新建 `tests/integration/agent-persistence.test.ts`
  将已检索 Evidence 对应的引用快照传给学习服务，限制数量和来源字段；核对历史步骤保留旧版本，禁止随当前检索版本变化重绑旧引用。复用已完成 BIZ-INT-01 的引用校验和历史读取，不重复实现。
- [x] 修改 `scripts/demo/agent/agent-learning-demo.ts`
  输出可查看的来源与定位，支持无证据主题和资料更新后的学习对比；区分业务检索事件与 Agent 工具事件，使用关联标识连接，不重复记为一次工具执行。

### AG-INT-03：整理完整演示与关键异常场景

任务职能：形成能够复现并解释 Agent 行为的学习入口，覆盖主要失败与恢复路径。

前置依赖：
- AG-INT-02：接入真实证据检索与引用保存。

修改范围：
- 现有演示场景和使用说明，不引入独立评测平台。

文件与工作清单：
- [x] 修改 `fixtures/agent/scenarios.ts`；新建 `scripts/support/agent/persistent-fixture.ts`
  复用 M1–M3 协议、预算和权限故障场景；新增真实引用、无证据、评价已提交但响应丢失场景。脚本模型读取实际 Evidence ID 和最新业务快照，不依赖固定内存引用或已被裁剪的旧消息。
- [x] 修改 `scripts/demo/agent/agent-learning-demo.ts`
  提供重复提交同一答案、不同答案冲突、等待回答时重启恢复、重复完成会话的可复现路径；检查实际已保存步骤和结算结果，确认没有重复推进。真实写入与模拟故障通过同一业务映射组合，不在 Runtime 添加演示专用分支。
- [x] 修改 `docs/agent-layer-usage.md`
  更新实际命令与代表性事件序列，说明模型如何决定调用、工具结果如何回填、上下文如何裁剪、业务如何恢复；记录真实模型的不确定性及尚未实现的 UI/采集边界。开发时发现的失败必须处理或明确说明，不以清单已编写代替实现完成。

## 依赖与推进说明

推荐先按 M1 → M2 推进，亲手看清循环后再接模型。M3 的模型适配与学习动作准备都依赖 M2，完成后汇合到学习交互。M4 才依赖真实业务实现：学习依赖 BIZ-LS-06，检索依赖 BIZ-KN-06；不把整个业务层或资料采集完成设为 Agent 核心的前置条件。

BIZ-CORE-01 已完成，AG-CORE-01 只补 Agent 所需缺项；共享业务契约变动时同时核对两份清单，避免两套结构漂移。文件工作项只在实际完成后勾选。同一任务中的新增文件可以一次实现其完整职责，无需按 checklist 条数拆提交。

本清单不额外设置测试字段，但实现时仍需做与任务相称的检查：纯循环/裁剪/校验使用可控样例，真实持久化阶段检查重复操作和恢复状态。学习重点是能解释行为及边界，不是增加测试框架或抽象层数量。
