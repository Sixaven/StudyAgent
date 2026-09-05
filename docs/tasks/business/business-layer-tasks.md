# 业务层开发任务

后续 UI 聊天配套见 [业务 M6：持续聊天持久化](./chat-persistence-tasks.md) 与 [扩展方案](./chat-persistence-design.md)。新增能力独立规划，不改变本清单 M1–M5 的范围及完成记录。

依据：[AI 新知识学习 Agent：架构与功能清单](https://vcn3s0sgzcjc.feishu.cn/docx/Aay7dXfS8o6P8Cx1GTPca16nnEh)，本会话读取版本 revision 202，重点为 7.1.1–7.1.4。

格式遵循 [Task 编写约定](../task-format.md)。各阶段执行状态见对应 Milestone 的状态与验收记录；工作清单按实际实现情况勾选。下面的路径作为实现组织约定。

## 范围与目录约定

目录已按职责重新分层，完整结构见 [项目导航](../../../README.md)。本清单中的具体文件路径已同步；Task ID、完成状态和业务规则保持不变。

使用现有 Node.js / TypeScript 项目承载业务层；V1 使用 SQLite 关系存储与全文检索、应用管理的本地原始资料目录。模块不依赖 HTTP、SSE 或模型 SDK。

```text
src/
  business/
    shared/                  时间、标识和业务错误的最小公共契约
    learning/                domain / policies / ports / services
    knowledge/               domain / processing / retrieval / ports / services
    ingestion/               domain / policies / ports / services
  infrastructure/
    sqlite/                  connection / schema / learning / knowledge / ingestion
    raw-files/               原始资料归档实现
    sources/                 网络获取及具体来源适配器
    scheduling/              单体定时触发
  bootstrap/                 依赖组装
scripts/                     demo / operations / acceptance
tests/                       foundation / business / integration / support
config/sources.json          版本化来源配置
fixtures/knowledge/          固定资料与查询样例
var/                         运行时数据库与原始文件，不入版本控制
```

公共契约归所属业务模块，SQLite 实现归 infrastructure。知识服务负责检索语义和发布协调，存储负责物理索引及原子提交；采集只通过发布服务访问发布能力。原始文件、采集运行记录和来源游标另设窄边界，不塞入学习状态存储。

本次不包含 Agent Runtime、模型适配器、工具注册与调用策略、UI/API、课程生成、资讯摘要与通知发送、向量检索、多用户登录。

## 已落实的实现约定

原先列出的六组细节已整理到 [业务层实现规则与默认参数](./business-layer-decisions.md)。执行对应 task 时同时读取相关章节，采用其中已确认行为与默认值，无需逐项再次请求确认。

- BIZ-LS-02：第 1 节，评价、升级与复习间隔。
- BIZ-LS-03/04/05/06：第 2–3 节，重放、恢复、状态版本与复习生命周期。
- BIZ-KN-02 / BIZ-IN-04：第 4 节，100 字符质量门槛及 2,000 字符切块目标。
- BIZ-KN-05：第 5 节，数量、排序、筛选及日期缺失规则。
- BIZ-IN-01–05：第 6 节，三项首批来源、调度、批次和重试默认值。
- BIZ-CORE-01 / BIZ-DB-01：第 7 节，当前 Node 环境及内置 SQLite 选型。

Demo 范围维持原技术方案；23 个 task 表示拆分粒度，不代表扩大技术范围。固定资料闭环和真实采集是同一 Demo 的阶段成果。来源实际可访问性、依赖兼容性仍属于实现时检查，不等于未决定业务规则。

## Milestone 1：建立可供各业务模块实现的基础边界

阶段成果：项目可以构建，学习与知识模块有明确领域契约，SQLite 可初始化并管理迁移。

状态：已完成，2026-09-05。构建、类型边界、SQLite 事务及迁移验收通过；详见 [Milestone 1 验收记录](../../acceptance/milestone-1-acceptance.md)。

### BIZ-CORE-01：建立业务层工程入口

任务职能：使现有 TypeScript 项目具备业务层代码组织和本地执行基础。

前置依赖：
- 无。

修改范围：
- 工程配置、最小公共契约和运行配置；不引入 Web 框架。

文件与工作清单：
- [x] 修改 `package.json`
  声明实际支持的 Node 版本、模块模式、构建和本地脚本入口；与现有 NodeNext 配置一致。
- [x] 修改 `tsconfig.json`
  配置 Node 类型、源码范围与编译输出目录，保留严格类型检查。
- [x] 新建 `.gitignore`
  排除依赖、构建产物、`var/`、本地密钥配置与临时授权二维码。
- [x] 新建 `src/business/shared/contracts.ts`
  定义可注入时钟、标识生成器、标准 UTC 时间表示和可区分的业务错误；不引入通用框架。
- [x] 新建 `src/bootstrap/config.ts`
  解析数据库位置、原始文件位置及运行参数，向具体实现传递配置；路径不进入业务接口。

### BIZ-LS-01：定义学习领域模型与持久化边界

任务职能：为主题、会话、步骤、掌握度及复习安排建立统一业务契约。

前置依赖：
- BIZ-CORE-01：建立业务层工程入口。

修改范围：
- 学习模块的领域类型与端口声明。

文件与工作清单：
- [x] 新建 `src/business/learning/domain/models.ts`
  定义 Topic、LearningSession、LearningStep、TopicMastery、ReviewTask、掌握度变更和复习历史；预留 userId，一个会话仅关联一个规范主题，保留原始请求与完整步骤。
- [x] 新建 `src/business/learning/ports/learning-store.ts`
  声明统一学习状态读写和事务作用域、状态条件更新、重复请求结果读取等能力；覆盖结算历史和引用快照，避免按对象拆出独立 Repository。
- [x] 新建 `src/business/learning/ports/topic-store.ts`
  定义规范主题、别名与可选父主题的窄读写边界，避免扩大仅负责学习状态记录的事务端口。

### BIZ-KN-01：定义知识模型及查询、发布边界

任务职能：统一可追溯资料版本、切块及证据的跨模块契约。

前置依赖：
- BIZ-CORE-01：建立业务层工程入口。

修改范围：
- 知识模块的领域与端口声明，不实现检索算法。

文件与工作清单：
- [x] 新建 `src/business/knowledge/domain/models.ts`
  定义逻辑资料键、不可变 SourceDocument 版本、KnowledgeChunk 和查询时组装的 Evidence；包含来源、日期、原文定位与版本关系。
- [x] 新建 `src/business/knowledge/ports/ports.ts`
  定义面向上层的 KnowledgeQueryPort、面向采集的 KnowledgePublishPort，以及知识服务内部所需的受控读取和发布存储边界；区分服务契约与存储实现，避免双重承担查询编排。
- [x] 新建 `src/business/knowledge/domain/results.ts`
  定义 found、no_evidence、unavailable 及其原因，规定请求数量、筛选、实际查询词和 Evidence 的输出结构。

### BIZ-DB-01：建立 SQLite 初始化与迁移机制

任务职能：提供所有持久化实现共用的数据库生命周期和事务能力。

前置依赖：
- BIZ-CORE-01：建立业务层工程入口。

修改范围：
- SQLite 驱动接入与迁移基础设施。

文件与工作清单：
- [x] 修改 `package.json`、`package-lock.json`
  使用已验证 Node v22.17.0 的内置 node:sqlite / DatabaseSync，Node 类型与运行主版本对齐；按需更新锁文件，不引入外部 SQLite 驱动。实验性状态和升级检查见实现规则第 7 节。
- [x] 新建 `src/infrastructure/sqlite/connection/database.ts`
  封装连接、外键启用、事务提交/回滚、锁等待和关闭，驱动类型不泄漏到业务层。
- [x] 新建 `src/infrastructure/sqlite/connection/migrations.ts`
  管理有序迁移及迁移版本，重复启动不重复应用迁移；失败不留下已成功迁移的错误标记。

## Milestone 2：打通确定性的学习状态闭环

阶段成果：使用本地结构化输入完成“主题 → 会话 → 步骤与评价 → 完成结算 → 复习”，进程重启后能读取已保存状态。

执行状态：已完成并通过阶段验收（2026-09-05）。详见 [Milestone 2 验收记录](../../acceptance/milestone-2-acceptance.md)。领域模型已具备的字段直接复用，文件完成标记表示能力落实，不要求对已有正确文件制造改动。

### BIZ-LS-02：实现掌握度与复习计算规则

任务职能：将结构化评价转为可解释的掌握度和复习安排。

前置依赖：
- BIZ-LS-01：定义学习领域模型与持久化边界。

修改范围：
- 纯业务规则，不读写数据库或调用模型。

文件与工作清单：
- [x] 新建 `src/business/learning/policies/evaluation.ts`
  校验题目生成时固定的 assessmentLevel（1–4）与 correct/partial/incorrect 评价；仅题目和实践参与，非法评价拒绝提交，正确结果取最高考查等级，文字反馈不参与计算。
- [x] 新建 `src/business/learning/policies/mastery-policy.ts`
  按实现规则第 1 节计算 max(L, min(L + 1, H))，无正确结果不变，等级范围 0–4，并返回决策原因。
- [x] 新建 `src/business/learning/policies/review-policy.ts`
  任一错误/部分正确时 1 天，全部正确按等级 1–4 对应 2/5/10/21 天；首次无评价 1 天，非首次无评价保留现有安排、缺失则补 1 天。按实现规则第 1 节处理复习无评价和过期安排，使用传入 UTC 结算时间。
- [x] 修改 `src/business/learning/domain/models.ts`
  纳入确认的结构化评价与决策结果类型。

### BIZ-DB-02：实现学习数据表与存储适配

任务职能：持久保存学习事实，并通过数据库约束保证唯一性与事务一致性。

前置依赖：
- BIZ-LS-02：实现掌握度与复习计算规则。
- BIZ-DB-01：建立 SQLite 初始化与迁移机制。

修改范围：
- 学习状态和规范主题的 SQLite 实现。

文件与工作清单：
- [x] 新建 `src/infrastructure/sqlite/schema/001-learning.ts`
  创建主题、别名、会话、步骤、掌握度、复习任务及历史表，支持操作重放记录、输入比对和学习状态版本；约束步骤顺序、用户主题掌握度和唯一待复习任务，历史不参与待办唯一约束。
- [x] 新建 `src/infrastructure/sqlite/learning/learning-store.ts`
  实现学习状态端口、事务作用域、条件更新及幂等结果读取；步骤保存完整正文、答案、评价、时间与引用快照。
- [x] 新建 `src/infrastructure/sqlite/learning/topic-store.ts`
  实现规范主题、别名、父主题及关联读取，不使用原始主题文本作为掌握度键。
- [x] 修改 `src/infrastructure/sqlite/connection/migrations.ts`
  注册学习数据迁移。

### BIZ-LS-03：实现规范主题与会话创建

任务职能：将已经解析的规范主题和学习请求保存为新会话。

前置依赖：
- BIZ-DB-02：实现学习数据表与存储适配。

修改范围：
- 主题管理与会话创建，不引入模型主题解析。

文件与工作清单：
- [x] 新建 `src/business/learning/services/topic-service.ts`
  按规范主题或明确别名查找主题，提供受控创建能力；无法明确匹配时返回结果供调用方处理，不擅自合并主题。
- [x] 新建 `src/business/learning/services/session/session-service.ts`
  校验用户作用域、时长、目标和规范主题关联，创建会话，保存原始请求及触发方式；operationId 同输入重放、不同输入冲突；已有未完成复习会话时复用，已完成会话不重新打开。

### BIZ-LS-04：实现步骤提交、中断与恢复

任务职能：使学习会话按合法状态推进，并保留可恢复的完整步骤。

前置依赖：
- BIZ-LS-03：实现规范主题与会话创建。

修改范围：
- 会话状态机与步骤记录，不处理半次模型流式输出。

文件与工作清单：
- [x] 新建 `src/business/learning/domain/session-state.ts`
  定义进行中、等待回答、中断、失败和已完成之间的合法转换；有待回答步骤时恢复原问题并进入等待回答，否则回到进行中；已完成为只读终态。
- [x] 新建 `src/business/learning/services/session/step-service.ts`
  保存完整步骤、考查等级和关联引用快照，校验步骤顺序及当前状态；仅在等待回答时首次保存答案与结构化评价，同一步骤相同原始答案返回原结果，不同答案 conflict，不覆盖首次评价；提供调用模型前查询已提交结果的能力。
- [x] 修改 `src/business/learning/services/session/session-service.ts`
  增加中断、失败标记、恢复与重试；只恢复已持久化业务事实，中断或失败不结算掌握度与复习任务。
- [x] 修改 `src/business/learning/ports/learning-store.ts`、`src/infrastructure/sqlite/learning/learning-store.ts`
  补齐已确认的条件写入及重复提交支持，事务中校验步骤与会话状态。

### BIZ-LS-05：实现会话完成的原子结算

任务职能：一次性提交会话终态、掌握度变化及下一次复习安排。

前置依赖：
- BIZ-LS-04：实现步骤提交、中断与恢复。

修改范围：
- 学习完成用例与跨对象事务。

文件与工作清单：
- [x] 新建 `src/business/learning/services/settlement/completion-service.ts`
  在同一事务中校验可完成状态和无待回答步骤，读取有效评价，调用规则，更新掌握度及变更记录、替换待复习安排并写入完成结果；重复完成返回已有结果，失败整体回滚。
- [x] 新建 `src/business/learning/services/settlement/review-service.ts`
  按实现规则第 3 节管理 pending/completed/cancelled；启动关联会话但保持 pending，重复启动复用；完成旧任务后安排下一次，跳过取消且不自动补任务，主动学习结果替代原安排，保存终止原因及历史。已启动后跳过与无评价结算按规则中的例外处理。
- [x] 修改 `src/business/learning/services/session/session-service.ts`
  接入复习触发创建，校验任务与用户、主题的归属并避免重复启动。
- [x] 修改 `src/business/learning/ports/learning-store.ts`、`src/infrastructure/sqlite/learning/learning-store.ts`
  补齐结算结果和历史的原子存取；并发完成通过条件更新及唯一约束保持单次结算。

### BIZ-LS-06：提供学习上下文与本地闭环入口

任务职能：使调用方无需 Agent 或 UI 即可执行并查看持久化学习闭环。

前置依赖：
- BIZ-LS-05：实现会话完成的原子结算。

修改范围：
- 学习读取接口、依赖组装及本地脚本。

文件与工作清单：
- [x] 新建 `src/business/learning/services/context-service.ts`
  返回当前会话与步骤、主题掌握度和复习摘要，以及事实范围和事务内推进的状态版本；提供已提交结果、有范围限制的历史与档案读取，按用户和主题过滤，避免默认加载所有历史。
- [x] 新建 `src/bootstrap/business.ts`
  组装数据库、时钟、标识及学习服务；提供资源关闭入口，调用方不直接操作数据库。
- [x] 新建 `scripts/demo/learning-demo.ts`
  使用明确的结构化步骤与评价走通学习结算，支持读取已存会话、待复习和中断恢复；示例数据与真实用户数据隔离。
- [x] 修改 `package.json`
  添加学习闭环本地执行命令。

## Milestone 3：发布可追溯资料并提供证据检索

阶段成果：固定资料可原子发布并查询证据；重复发布不增加版本，内容更新保留历史引用，检索失败与无匹配可区分。

状态：已完成，2026-09-05。全量 22 项测试与 knowledge:demo 阶段演示通过，详见 [Milestone 3 验收记录](../../acceptance/milestone-3-acceptance.md)。

实现组织补充：独立组装入口为 `src/bootstrap/knowledge.ts`，通过 `src/bootstrap/business.ts` 导出。原始文件路径复用 M1 已有 `rawFilesPath` 配置，不重复新增。当前固定资料是明确标记的合成验收样例，不作为真实官方学习资料。

### BIZ-KN-02：实现资料规范化与结构化切块

任务职能：把统一资料正文转换成稳定版本输入及可回跳切块。

前置依赖：
- BIZ-KN-01：定义知识模型及查询、发布边界。

修改范围：
- 通用资料处理，采集负责调用，不包含站点抓取逻辑。

文件与工作清单：
- [x] 新建 `src/business/knowledge/processing/normalization.ts`
  统一元数据与正文表示，稳定来源 ID 优先、规范化 URL 回退；保留有语义的 URL 参数，不跨来源合并资料，基于清洗正文产生内容哈希。
- [x] 新建 `src/business/knowledge/processing/chunking.ts`
  以 2,000 字符为目标按章节与完整段落切块，不跨章节，保留章节路径、序号和原文定位；超长段落按句子切分，超长代码块、列表或单句单独完整保留，不固定重叠。字符计数和定位见实现规则第 4 节。

### BIZ-DB-03：实现资料版本、切块与全文索引存储

任务职能：保存完整资料版本并原子切换默认可检索版本。

前置依赖：
- BIZ-KN-02：实现资料规范化与结构化切块。
- BIZ-DB-01：建立 SQLite 初始化与迁移机制。

修改范围：
- 知识数据和全文索引的 SQLite 实现。

文件与工作清单：
- [x] 新建 `src/infrastructure/sqlite/schema/002-knowledge.ts`
  创建资料、切块及全文索引结构；约束逻辑资料键与哈希唯一、版本内切块序号唯一、同一逻辑资料至多一个默认版本，索引覆盖标题、章节路径和正文。
- [x] 新建 `src/infrastructure/sqlite/knowledge/knowledge-store.ts`
  实现版本判定、按版本读取、资料/切块/索引原子发布和默认版本切换；保留旧版本及切块，内容不变只更新抓取观测时间，正文不改写。
- [x] 新建 `src/infrastructure/sqlite/knowledge/knowledge-search.ts`
  封装参数化全文查询、元数据过滤和当前版本限制，为知识服务返回候选及排序所需字段；隔离 SQL/索引语法和底层异常。
- [x] 修改 `src/infrastructure/sqlite/connection/migrations.ts`
  注册知识数据迁移。

### BIZ-KN-03：实现原始资料归档

任务职能：为审计与重新解析保存原始响应，并避免暴露本地路径。

前置依赖：
- BIZ-KN-01：定义知识模型及查询、发布边界。

修改范围：
- 原始文件存储边界及本地实现。

文件与工作清单：
- [x] 新建 `src/business/ingestion/ports/raw-archive.ts`
  声明原始响应写入和按归档标识读取能力，使用不透明标识关联候选和资料版本。
- [x] 新建 `src/infrastructure/raw-files/local-archive.ts`
  在受控目录安全归档原始字节和必要元信息，写入失败明确返回；处理重复归档与未发布文件，避免半文件作为成功结果。
- [x] 修改 `src/bootstrap/config.ts`
  纳入原始文件目录配置；Agent/UI 的证据输出不带该路径。

### BIZ-KN-04：实现知识发布服务

任务职能：通过统一发布入口把合规资料转换成完整可查询版本。

前置依赖：
- BIZ-DB-03：实现资料版本、切块与全文索引存储。

修改范围：
- 知识服务的发布协调，不参与来源发现和网络重试。

文件与工作清单：
- [x] 新建 `src/business/knowledge/services/publish-service.ts`
  实现 KnowledgePublishPort，校验规范化资料和切块完整性，协调版本幂等与存储原子发布；失败保持旧版本可用，不暴露半处理资料。
- [x] 修改 `src/business/knowledge/ports/ports.ts`
  明确发布、新版本、重复跳过及失败的结果，并允许关联不透明原始归档标识。

### BIZ-KN-05：实现查询规范化与证据检索

任务职能：为学习和近期资讯返回数量受限、可追溯的 Evidence。

前置依赖：
- BIZ-KN-04：实现知识发布服务。

修改范围：
- 知识查询语义与结果组装，不生成课程或资讯摘要。

文件与工作清单：
- [x] 新建 `src/business/knowledge/retrieval/term-aliases.ts`
  维护受控中英文术语别名及版本，使中文学习主题可命中英文资料。
- [x] 新建 `src/business/knowledge/retrieval/query-policy.ts`
  按实现规则第 5 节限制查询 500 字符、补充词 3 项各 64 字符、展开后 10 项；学习默认 3 条上限 5，资讯默认 5 篇上限 10；资讯默认最近 30 天，日期未知不参与资讯或时间过滤。
- [x] 新建 `src/business/knowledge/services/query-service.ts`
  实现 KnowledgeQueryPort；学习按 BM25 标题/章节/正文 5:3:1 排序，再按不同资料优先选择，同一资料最多 2 条；资讯以资料去重并按发布日期和来源类型排序，单篇 1–2 条所属证据。候选上限 50，稳定排序和空结果规则见实现规则第 5 节。
- [x] 新建 `src/business/knowledge/retrieval/evidence.ts`
  从资料及切块组装 Evidence，保留版本、原文、日期、URL 和定位，不单独持久化；区别库为空、筛选排除、无匹配和存储/索引不可用。

### BIZ-KN-06：接入检索事件、固定样例与本地入口

任务职能：让知识发布和检索可独立运行，并提供可追溯的检索记录及稳定样例。

前置依赖：
- BIZ-KN-05：实现查询规范化与证据检索。
- BIZ-CORE-01：工程配置与公共契约；知识服务使用独立组装入口，不再把学习服务实现作为硬依赖。

修改范围：
- 知识模块观测、样例与组装，不承担全局 Trace 生命周期。

文件与工作清单：
- [x] 新建 `src/business/knowledge/ports/retrieval-events.ts`
  定义检索事件与接收边界，包含请求 ID、规范化词、策略版本、筛选、候选数量、最终版本/证据、耗时及状态。
- [x] 修改 `src/business/knowledge/services/query-service.ts`
  在查询结束产生业务检索事件，不记录模型私有推理；事件与 Agent 工具执行事件区分，避免重复表示同一工具调用。
- [x] 新建 `fixtures/knowledge/documents.json`、`fixtures/knowledge/queries.json`
  保存固定资料及查询样例，覆盖精确术语、中文别名、章节命中、时间过滤、同源去重、历史版本和无证据情形，作为设计要求的 RAG 评测输入。
- [x] 新建 `scripts/demo/knowledge-demo.ts`
  提供固定资料发布、内容更新与证据查询入口，输出引用定位与结果状态。
- [x] 修改 `src/bootstrap/business.ts`、`package.json`
  组装发布与查询服务，添加本地命令。

## Milestone 4：接通白名单增量采集

状态：已完成。验收见 [Milestone 4 验收记录](../../acceptance/milestone-4-acceptance.md)。

阶段成果：从配置的真实来源发现、获取、归档和发布资料，重复运行保持幂等，失败来源不阻断其他来源。

### BIZ-IN-01：定义来源配置与采集边界

任务职能：使来源范围和采集状态具有明确、可持久化的结构。

前置依赖：
- BIZ-KN-01：定义知识模型及查询、发布边界。
- BIZ-KN-03：实现原始资料归档。

修改范围：
- 采集领域与版本化来源配置。

文件与工作清单：
- [x] 新建 `src/business/ingestion/domain/models.ts`
  定义来源、候选、runId、来源/条目阶段、结果计数与失败信息；稳定 ID、日期及正文获取信息具有统一表示。
- [x] 新建 `src/business/ingestion/domain/source-registry.ts`
  加载并校验来源名称、类型、入口、可信等级、标签、启用状态、频率、范围和增量发现方式；来源不由 Agent 改写。
- [x] 新建 `src/business/ingestion/ports/source-adapter.ts`
  声明列出候选与获取原始响应的适配器契约，明确分页和增量状态；不允许适配器直接切块或写索引。
- [x] 新建 `src/business/ingestion/ports/ingestion-store.ts`
  声明运行、来源、条目状态和增量游标的持久化能力，支持按来源/条目重跑。
- [x] 新建 `config/sources.json`
  按实现规则第 6 节配置 MCP TypeScript SDK、OpenAI Agents Python 官方 Release（每 6 小时）及 Hugging Face 官方博客 RSS（每 24 小时），落实仓库、文章路径和主题范围；实际获取失败记录原因，不自动扩大白名单。

### BIZ-DB-04：持久化采集运行与增量状态

任务职能：保存可恢复追踪的采集过程和安全推进的来源游标。

前置依赖：
- BIZ-IN-01：定义来源配置与采集边界。
- BIZ-DB-01：建立 SQLite 初始化与迁移机制。

修改范围：
- 采集运行记录的 SQLite 实现。

文件与工作清单：
- [x] 新建 `src/infrastructure/sqlite/schema/003-ingestion.ts`
  保存运行、来源、候选阶段、失败原因、重试次数和游标；使用稳定标识关联资料版本及归档记录。
- [x] 新建 `src/infrastructure/sqlite/ingestion/ingestion-store.ts`
  实现运行写入、进度更新、失败条目读取及游标提交；游标推进不能使未处理条目永久遗漏，发布成功但记录中断可通过版本幂等重跑。
- [x] 修改 `src/infrastructure/sqlite/connection/migrations.ts`
  注册采集记录迁移。

### BIZ-IN-02：实现受控网络获取及结构化来源适配

任务职能：通过 RSS/Atom 和 GitHub Release 官方入口获取统一候选与原始响应。

前置依赖：
- BIZ-IN-01：定义来源配置与采集边界。

修改范围：
- 网络客户端和结构化来源适配器。

文件与工作清单：
- [x] 新建 `src/infrastructure/sources/http-client.ts`
  实现来源范围校验、重定向目标校验、超时、响应大小限制及明确网络/限流错误，凭据不写入运行日志。
- [x] 新建 `src/infrastructure/sources/feed-adapter.ts`
  解析 RSS/Atom 候选及稳定 GUID；按配置获取正文，保留发布日期与来源元信息，不把摘要误当完整正文。
- [x] 新建 `src/infrastructure/sources/github-release-adapter.ts`
  从明确仓库的官方 API 获取 Release，处理分页及增量标识，保留 Release ID、版本链接和正文。
- [x] 修改 `package.json`、`package-lock.json`
  按实际需要添加结构化响应解析依赖。

### BIZ-IN-03：实现来源正文解析与受控 HTML 扩展

任务职能：将已批准来源的原始正文转为保留结构和定位的通用资料输入。

前置依赖：
- BIZ-IN-02：实现受控网络获取及结构化来源适配。
- BIZ-KN-02：实现资料规范化与结构化切块。

修改范围：
- 来源特定正文解析与批准的 HTML 更新页，具体站点由来源配置决定。

首批来源采用 RSS/API，独立 HTML 更新页轮询当前不适用，不创建对应适配器；RSS 文章 HTML 正文解析仍包含在本 task 内。保留该扩展边界，后续有适合的已批准来源时再实现。

文件与工作清单：
- [x] 新建 `src/infrastructure/sources/content-parser.ts`
  解析来源提供的 HTML/Markdown 正文，保留标题层级、段落、代码块、列表和回跳定位，清理导航与无关内容；解析失败明确返回。
- [x] 修改 `src/infrastructure/sources/feed-adapter.ts`、`src/infrastructure/sources/github-release-adapter.ts`
  接入统一正文解析结果，并保持适配器只负责来源发现和获取的边界。
- [x] 修改 `package.json`、`package-lock.json`
  按需加入正文解析依赖。

### BIZ-IN-04：编排采集、去重与发布流水线

任务职能：使每个候选完成归档、质量检查、版本判断与知识发布。

前置依赖：
- BIZ-DB-04：持久化采集运行与增量状态。
- BIZ-IN-03：实现来源正文解析与受控 HTML 扩展。
- BIZ-KN-04：实现知识发布服务。

修改范围：
- 确定性采集编排，不生成摘要或通知。

文件与工作清单：
- [x] 新建 `src/business/ingestion/policies/quality-policy.ts`
  校验白名单、正文至少 100 个非空白 Unicode 字符、必要元数据与定位信息；过短条目记 too_short，其他失败附带明确阶段和原因。
- [x] 新建 `src/business/ingestion/services/pipeline.ts`
  组织发现、获取、原始归档、解析、质量检查、规范化、版本去重、切块与发布；复用知识模块规则，通过 KnowledgePublishPort 发布，不访问 SQLite 或索引实现。
- [x] 新建 `src/business/ingestion/services/run-service.ts`
  为运行创建 runId，记录来源和条目状态，汇总发布/跳过/失败数量，按持久化结果推进增量状态；来源或条目失败独立处理。

### BIZ-IN-05：加入调度、有限重试与定向重跑

任务职能：使单体采集工作流按来源频率持续运行并可处理临时失败。

前置依赖：
- BIZ-IN-04：编排采集、去重与发布流水线。

修改范围：
- 单体运行保障，不引入队列或分布式编排。

文件与工作清单：
- [x] 新建 `src/business/ingestion/policies/retry-policy.ts`
  临时网络错误、超时、429 和 5xx 最多额外重试 2 次，默认退避 1/3 秒；429 遵循 Retry-After，超过 60 秒延至下一次允许尝试时间。单请求 15 秒、响应 5 MiB 上限；其余错误按实现规则第 6 节直接记录。
- [x] 修改 `src/business/ingestion/services/run-service.ts`
  接入重试与按来源/条目重跑，重复发布由版本及哈希约束去重；重跑不依赖用户修改数据库。
- [x] 新建 `src/infrastructure/scheduling/ingestion-scheduler.ts`
  按配置频率触发单体流程，避免同进程同来源重叠执行，提供停止与资源释放；不依赖 Agent 调度。
- [x] 新建 `scripts/operations/ingest.ts`
  提供一次采集、定时运行和定向重跑入口，输出运行 ID、统计和失败摘要。
- [x] 修改 `src/bootstrap/business.ts`、`package.json`
  导出采集组装入口并接入本地命令。
- [x] 新建 `src/bootstrap/ingestion.ts`
  独立组装来源注册表、适配器、归档、运行存储和发布端口，加载采集专用环境参数；复用既有存储配置，不扩大公共 AppConfig。
- [x] 新建 `scripts/acceptance/ingestion-acceptance.ts`
  在隔离目录执行真实 Release 采集、定向重放、数据库重开和原文证据回跳，输出阶段结果。

## Milestone 5：连通业务层公开能力与引用闭环

阶段成果：真实来源发布的证据可绑定学习步骤；更新资料后，当前检索使用新版本，既有学习记录仍可展示原版本证据。

状态：已完成，2026-09-05。全部 35 项测试及真实来源组合验收通过，见 [Milestone 5 验收记录](../../acceptance/milestone-5-acceptance.md)。

### BIZ-INT-01：集成业务层入口与历史引用

任务职能：向后续 Agent/API 提供稳定业务入口，并连通采集、检索和学习记录。

前置依赖：
- BIZ-LS-06：提供学习上下文与本地闭环入口。
- BIZ-KN-06：接入检索事件、固定样例与本地入口。
- BIZ-IN-05：加入调度、有限重试与定向重跑。

修改范围：
- 模块公开出口、引用绑定、依赖组装和本地组合入口。

文件与工作清单：
- [x] 新建 `src/business/learning/index.ts`、`src/business/knowledge/index.ts`、`src/business/ingestion/index.ts`
  仅导出调用方需要的服务契约和领域结果；明确查询、发布与采集管理能力的不同调用方，后续工具层只注册允许暴露的能力。
- [x] 修改 `src/business/learning/services/session/step-service.ts`、`src/business/learning/services/context-service.ts`
  接入真实 Evidence 的版本、切块及定位快照；历史展示保留当时引用，不随当前版本切换而改绑；提供范围明确的读取结果。
- [x] 修改 `src/bootstrap/business.ts`
  完成业务层依赖组装、可替换时钟/端口注入和关闭处理；不让调用方承担数据库事务协调。
- [x] 新建 `scripts/demo/business-demo.ts`
  串联已发布资料检索、保存引用步骤、结构化评价与学习结算；支持查看资料更新前后的引用，输入评价由本地样例提供。
- [x] 修改 `package.json`
  添加组合业务入口命令。
- [x] 新建 `docs/business-layer-usage.md`
  记录实际实现后的启动方式、来源配置、公开能力、错误状态、运行数据位置和资源关闭方式，供 Agent/API 接入使用。
- [x] 新建 `src/business/knowledge/services/reference-service.ts`
  通过窄读取边界校验真实不可变版本的引用，避免业务步骤保存伪造证据。
- [x] 修改 `src/bootstrap/ingestion.ts`
  支持外层注入共享连接并明确关闭所有权，独立入口保持兼容。
- [x] 新建 `tests/integration/business-integration.test.ts`、`docs/acceptance/milestone-5-acceptance.md`
  覆盖跨模块引用、重启及关闭生命周期，并记录整体阶段验收结果。

## 依赖与推进说明

建议按 Milestone 顺序执行；每个 Task 的直接依赖是开始条件。M1 中学习契约、知识契约与 SQLite 基础可分别推进；M2 与 M3 在各自依赖完成后也可独立推进。M4 依赖知识发布能力，M5 汇合学习、知识和采集三个方向。

不把学习规则与物理存储拆到无法运行的长期分支：M2 完成即提供本地学习闭环，M3 完成即提供固定资料检索入口。后续实现如发现一个 Task 的文件职责或工作量显著扩大，保留原 ID 的追溯关系再细拆。
