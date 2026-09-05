# Project instructions

## 项目架构

StudyAgent 是面向 AI 工程、Agent 与 AI Coding 学习的单用户 Demo。当前已实现业务后端，使用 Node.js 22.x、TypeScript 和 SQLite 全文检索，通过命令行脚本运行；Agent Runtime 与 UI 仍按独立任务规划推进，不要把规划视为已实现能力。

### 源码分层

- `src/business/`：业务对象、规则、用例与能力接口。
  - `learning/`：学习会话、完整步骤、结构化评价、掌握度、复习任务及上下文读取。
  - `knowledge/`：资料版本、规范化、切块、证据检索、发布和引用校验。
  - `ingestion/`：白名单来源、增量发现、采集流水线、质量校验和有限重试。
  - `shared/`：时钟、标识、UTC 时间及业务错误等最小共用契约。
- `src/infrastructure/`：业务接口的具体技术实现。
  - `sqlite/connection/`：数据库连接、事务与迁移执行；`sqlite/schema/` 保存有序迁移定义。
  - `sqlite/learning/`、`sqlite/knowledge/`、`sqlite/ingestion/`：分别实现学习存储、资料与全文检索、采集记录存储。
  - `sources/`：HTTP、RSS/Atom、GitHub Release 与正文解析。
  - `raw-files/`：原始响应归档；`scheduling/`：单体定时采集。
- `src/bootstrap/`：读取配置、创建具体实现、注入业务服务并管理关闭顺序。

业务模块内部按职责分组：`domain/` 定义对象与状态，`policies/` 定义确定性规则，`services/` 编排业务操作，`ports/` 定义存储或外部能力接口。知识模块另有 `processing/`（规范化、切块）与 `retrieval/`（查询规则、别名、证据组装）。学习服务细分 `services/session/` 与 `services/settlement/`；模块根目录的 `index.ts` 作为公开出口。

### 依赖与一致性边界

- 业务服务依赖领域类型和 ports 契约；infrastructure 实现这些契约，bootstrap 负责组装。业务模块不直接依赖 SQLite 驱动、SQL、数据库路径或模型 SDK。
- 主集成入口是 `src/bootstrap/business.ts` 中的 `openBusinessSystem()`，提供 learning、knowledge.query、management.publish/history、ingestion.run 和 close。
- 学习状态服务接收完整步骤和结构化评价，按确定性规则结算；模型不直接决定或写入长期掌握度。
- 会话完成、掌握度、复习安排及相关历史同事务提交；重复提交和重复完成保留幂等语义。事务中不等待网络或模型。
- 采集通过 KnowledgePublishPort 发布，查询通过 KnowledgeQueryPort 返回 Evidence；后续 Agent 只能获得受控能力，不能获得整个管理入口。
- 资料版本、切块与全文索引完整发布后才切换默认版本；历史学习引用绑定原版本快照，不随当前版本变化改绑。
- 查询的 found、no_evidence 与 unavailable 含义不同；存储或索引故障不能当作无匹配结果。
- 正常集成入口由外层统一拥有数据库关闭权；停止接收请求后取消并等待采集结束，再释放连接。

### 配置、脚本与文档

- `config/sources.json` 保存来源白名单；`fixtures/knowledge/` 保存固定资料和查询样例。
- `scripts/demo/` 是学习、知识与整体业务演示；`scripts/operations/` 是数据库初始化和采集命令；`scripts/acceptance/` 是真实采集验收入口。
- `tests/foundation/` 检查基础设施和类型契约，`tests/business/` 检查各模块，`tests/integration/` 检查跨模块闭环，`tests/support/` 保存检查辅助代码。
- `docs/tasks/business/` 保存业务任务与决策，`docs/tasks/agent/` 保存 Agent 规划，`docs/acceptance/` 保存阶段验收记录，`docs/reference/` 保存原始设计参考。
- `var/` 是运行数据目录，`dist/` 是编译产物，`node_modules/` 是依赖目录；均不属于手工维护的源码。
- 目录导航见 `README.md`，运行方式见 `docs/business-layer-usage.md`。执行任务前读取对应任务和决策文件，以 Milestone 为阶段验收目标、Task 为具体执行单元。

常用命令：`npm run typecheck` 检查类型，`npm test` 构建并执行自动化检查，`npm run business:demo` 运行离线业务闭环。`npm run business:acceptance` 和采集命令涉及真实网络，不作为纯目录或格式调整的默认检查。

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
- 一个目录超过 4 个文件时先检查职责是否混杂；同类验收记录、根目录工具配置等可以保留合理例外。
- 不为凑数量创建没有独立职责的空目录或多余层级。
- 调整路径时同步更新导入、命令、测试和文档；不要手工修改 node_modules、dist 或运行数据库。

## 格式化

- 使用项目的 `.prettierrc.json`：2 空格缩进、单引号、100 字符目标行宽。
- 使用 `npm run format` 格式化源码、脚本与测试，使用 `npm run format:check` 检查。
- 自动格式化之外，仍需遵循完整控制块、明确命名、逻辑分段和避免嵌套三元表达式的约定。
