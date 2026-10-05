# Project instructions

## 项目架构

StudyAgent 是面向 AI 工程、Agent 与 AI Coding 学习的单用户 Demo。后端使用 Node.js 22.x、TypeScript 和 SQLite 全文检索，提供业务服务、Agent 执行与 HTTP 适配；HarmonyOS UI 位于独立工程。

### 源码分层

- `src/business/`：业务对象、规则、用例与能力接口。
  - `learning/`：学习会话、完整步骤、结构化评价、掌握度、复习任务及上下文读取。
  - `knowledge/`：资料版本、规范化、切块、证据检索、发布和引用校验。
  - `ingestion/`：白名单来源、增量发现、采集流水线、质量校验和有限重试。
  - `shared/`：时钟、标识、UTC 时间及业务错误等最小共用契约。
- `src/agent/`：模型—工具循环、上下文组织、受控工具和学习动作编排。
  - `runtime/`：手写执行循环、上下文预算与运行限制。
  - `engines/`：统一 AgentEngine 契约及 manual、langchain 两种执行器。
  - `chat/`：自然语言路由、独立追问及重试恢复策略。
- `src/application/chat/`：面向聊天客户端的应用契约与服务编排。
- `src/application/debug/`：调试应用模块，分为 `contracts/`、`ports/` 和 `services/`；负责环境、执行记录、学习上下文查询与重置协调。已接入聊天服务入口。
- `src/infrastructure/`：业务和应用接口的具体技术实现。
  - `sqlite/connection/`：数据库连接、事务与迁移执行；`sqlite/schema/` 保存有序迁移定义。
  - `sqlite/learning/`、`sqlite/knowledge/`、`sqlite/ingestion/`：分别实现学习存储、资料与全文检索、采集记录存储。
  - `sources/`：HTTP、RSS/Atom、GitHub Release 与正文解析。
  - `raw-files/`：原始响应归档；`scheduling/`：单体定时采集。
  - `models/`：手写与 LangChain 模型适配；`http/chat/`：聊天 HTTP/SSE 适配。
  - `sqlite/chat-api/`：持久请求索引和外部任务记录。
  - `debug/`：执行事件适配与有界调试记录存储；`http/debug/`：独立调试 HTTP 适配；`sqlite/debug/`：重置回执等调试协调数据的存储。记录缓存有容量上限，重置回执独立持久化。
- `src/bootstrap/`：读取配置、创建具体实现、注入业务服务并管理关闭顺序。
  - `debug/`：调试配置与依赖组装，注入观察接收器和受控业务能力，已接入 openChatApi，关闭时等待执行和已登记重置。

业务模块内部按职责分组：`domain/` 定义对象与状态，`policies/` 定义确定性规则，`services/` 编排业务操作，`ports/` 定义存储或外部能力接口。知识模块另有 `processing/`（规范化、切块）与 `retrieval/`（查询规则、别名、证据组装）。学习服务细分 `services/session/` 与 `services/settlement/`；模块根目录的 `index.ts` 作为公开出口。

### 依赖与一致性边界

- 业务服务依赖领域类型和 ports 契约；infrastructure 实现这些契约，bootstrap 负责组装。业务模块不直接依赖 SQLite 驱动、SQL、数据库路径或模型 SDK。
- 主集成入口是 `src/bootstrap/business.ts` 中的 `openBusinessSystem()`，提供 learning、knowledge.query、management.publish/history、ingestion.run 和 close。
- 学习状态服务接收完整步骤和结构化评价，按确定性规则结算；模型不直接决定或写入长期掌握度。
- 会话完成、掌握度、复习安排及相关历史同事务提交；重复提交和重复完成保留幂等语义。事务中不等待网络或模型。
- 采集通过 KnowledgePublishPort 发布，查询通过 KnowledgeQueryPort 返回 Evidence；Agent 只能获得受控能力，不能获得整个管理入口。
- 资料版本、切块与全文索引完整发布后才切换默认版本；历史学习引用绑定原版本快照，不随当前版本变化改绑。
- 查询的 found、no_evidence 与 unavailable 含义不同；存储或索引故障不能当作无匹配结果。
- manual 与 langchain 共用业务能力和 UI 契约。LangChain 类型限定在引擎、模型适配及组装处；框架不接管学习事实、业务事务或外部请求/任务记录。
- `config/agent-runtime.json` 在启动时选择引擎，默认 manual；配置错误直接报错，不静默回退或运行中热切换。脚本/真实模型模式与引擎选择分开。
- 聊天接受时用户消息、请求索引与外部任务同事务保存；模型执行在提交后开始。停止等待执行收尾，重试复用原消息与已保存成果，服务重启只核对遗留任务，不自动重放模型调用。
- 正常集成入口由外层统一拥有数据库关闭权；停止接收请求后取消并等待采集结束，再释放连接。
- 调试模块通过窄接口读取业务事实、接收执行观测。业务与 Agent 不导入调试 DTO、记录存储或界面类型；由 bootstrap 注入观察接口，调试适配器完成映射。观测异常或容量限制不能改变业务执行结果。
- 调试重置服务只协调执行收尾、业务清理和回执。学习清理规则留在 business/learning，SQL 留在 sqlite/learning；请求和任务清理由对应应用存储拥有。新增持久业务数据时，由数据所属模块更新重置能力，不能在调试公共框架中累积业务表删除逻辑。

### 配置、脚本与文档

- `config/sources.json` 保存来源白名单；`fixtures/knowledge/` 保存固定资料和查询样例。
- `config/agent-model.json` 保存模型参数及密钥环境变量名，密钥仅从环境读取；`config/agent-runtime.json` 保存执行器选择。
- `scripts/demo/` 是学习、知识与整体业务演示；`scripts/operations/` 是数据库初始化和采集命令；`scripts/acceptance/` 是真实采集验收入口。
- `tests/foundation/` 检查基础设施和类型契约，`tests/business/` 检查各模块，`tests/integration/` 检查跨模块闭环，`tests/support/` 保存检查辅助代码。
- `var/` 是运行数据目录，`dist/` 是编译产物，`node_modules/` 是依赖目录；均不属于手工维护的源码。
- 项目说明、目录导航和运行方式见 `README.md`。修改前核对相关源码、公开契约和检查用例，确保说明与实际行为一致。
- `docs/` 默认被 Git 忽略，部分学习和验收文档已单独跟踪；新增 README 链接前确认目标随仓库提交。HarmonyOS UI 是独立 Git 工程，不包含在本仓库的提交中。
- `docs/debug/debug-design.md` 与 `docs/debug/adding-debug-feature.md` 保存调试设计和扩展教程；后端实现和验证记录见 `docs/tasks/debug/backend-tasks.md` 与 `docs/acceptance/debug-backend-tdd.md`；UI 由独立工程实现。HarmonyOS UI 的调试结构在其独立工程的 `entry/src/main/ets/debug/` 中维护。

常用命令：`npm run typecheck` 检查类型，`npm test` 构建并执行自动化检查，`npm run business:demo` 运行离线业务闭环。`npm run business:acceptance` 和采集命令涉及真实网络，不作为纯目录或格式调整的默认检查。

`npm run chat:serve` 默认启动只读 API；`-- --mode script` 使用脚本模型，`-- --mode real` 使用真实模型。`npm run langchain:basics` 演示框架 API，`npm run langchain:compare` 离线对照两种引擎；`-- --real` 显式调用真实模型。脚本模型检查不代表真实教学质量验收。

## 代码风格

以易读、便于学习和维护为优先，避免为了缩短代码而压缩表达。

- 条件判断、循环和异常处理使用完整代码块，不写单行控制语句。
- 避免嵌套三元表达式；复杂分支使用 if/else。
- 复杂表达式拆成有明确名称的中间变量。
- 按逻辑步骤分段，段落之间留空行；不要给每行代码都加空行。
- 使用含义明确的变量名和函数名，避免不必要的缩写。
- 函数承担清晰的职责，但不把简单逻辑过度拆散。
- 注释解释业务规则和设计原因，避免逐行复述代码。
- 修改已有代码时遵循上述约定，不顺带重写无关模块。

## 目录组织

- 按职责划分目录，通常每个目录保持 3～4 个直接文件；不将子目录数量计入文件数。
- 业务模块按实际职责划分 domain、policies、services、ports 等子目录，不强制每个模块都有相同层级。
- 一个目录超过 4 个文件时先检查职责是否混杂；根目录工具配置等可以保留合理例外。
- 不为凑数量创建没有独立职责的空目录或多余层级。
- 调整路径时同步更新导入、命令、测试和文档；不要手工修改 node_modules、dist 或运行数据库。

## 格式化

- 使用项目的 `.prettierrc.json`：2 空格缩进、单引号、100 字符目标行宽。
- 使用 `npm run format` 格式化源码、脚本与测试，使用 `npm run format:check` 检查。
- 自动格式化之外，仍需遵循完整控制块、明确命名、逻辑分段和避免嵌套三元表达式的约定。
