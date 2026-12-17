# 业务层使用说明

完整目录说明见 [项目导航](../../README.md)。源码按职责分层，脚本位于 `scripts/demo/`、`scripts/operations/` 和 `scripts/acceptance/`，npm 命令名称保持不变。

从项目根目录运行。当前运行基线为 Node 22.17+（22.x）与 TypeScript，SQLite 使用 Node 内置驱动；仍会出现实验性提示。

## 本地入口

```sh
npm ci
npm test
npm run business:demo
npm run business:acceptance
```

`business:demo` 使用明确标注的本地固定资料，无网络依赖。`business:acceptance` 读取真实 OpenAI Agents Python 官方 Release，通过采集、发布、检索、保存引用、评价、结算、版本切换和重启历史读取完成阶段验收。两者每次创建独立临时目录，输出 database 路径，保留结果供检查，不修改正常用户数据库。

两个入口中的新版正文均为**本地模拟更新**，并非官方新发布内容；学习评价也由固定结构化输入提供，不调用模型。不依赖上游恰好发生更新才能验证旧引用稳定性。真实模式需要最近 30 天内存在可发布条目，网络失败会明确失败，不降级冒充真实验收成功。

## 集成入口与边界

```ts
import { openBusinessSystem } from './src/bootstrap/business.js';

const app = openBusinessSystem();
try {
  const evidence = app.knowledge.query.query({
    requestId: 'request-1', query: 'agent', intent: 'learning',
  });
  // app.learning exposes topics/sessions/steps/reviews/completion/context.
  // A trusted request handler supplies userId, sessionId and operationId.
} finally {
  await app.close();
}
```

| 入口 | 调用方与职责 |
|---|---|
| `learning` | 学习动作服务；管理主题、会话、步骤、复习、结算及范围限定的上下文读取 |
| `knowledge.query` | 上层检索入口，返回 Evidence 或明确的无证据/不可用状态 |
| `management.publish` | 仅采集或管理脚本发布完整资料；不能注册为模型工具 |
| `management.history` | 管理侧按不可变版本读取原文和切块，不返回原始文件路径 |
| `ingestion.run` | 管理侧采集，支持 sourceId、itemKey、retryFailed、dueOnly、signal |
| `close` | 可重复调用的异步关闭；取消并等待已开始的采集完成最终记录，再关闭共享数据库 |

入口共用一个 SQLite 连接，支持 `:memory:`；事务由服务内部协调。关闭前上层应停止接收新的用户动作；关闭开始后拒绝新采集。提供 config、sources、clock、ids、events、http、sleeper 注入。学习层的 `createLearningServices` 可注入学习存储、主题存储和 ReferenceValidator；这是底层组装接口，不是用户请求接口。

原有 `openBusiness` 是兼容的独立学习入口，只校验引用结构；需要真实来源校验时使用 `openBusinessSystem`。独立 `createKnowledge` 和 `createIngestion` 仍可使用，各自关闭自有连接；内部注入数据库时由外层统一拥有关闭权。

公开类型从 `business/learning/index.ts`、`business/knowledge/index.ts`、`business/ingestion/index.ts` 获取，不把 SQLite 表、事务和驱动类型暴露给 Agent。调用方必须依据可信用户动作决定工具集，不把整个 app 对象直接交给模型。

## 引用保存与历史

`learning.steps.append` 接收完整 Evidence，最多 5 条。统一入口验证版本存在、切块属于该版本，且原文、标题、链接、日期、来源类型、区间和章节路径与发布记录一致；不一致返回 invalid_input，步骤与操作记录回滚。

Evidence 按快照保存。`context.getReferences(userId, sessionId, {offset, limit})` 按学习步骤分页，返回每步引用及 scope/stateVersion；offset 非负、limit 为 1–100，校验会话归属。`getSteps` 可回顾完整教学内容。当前版本变化不会改写这些记录，历史读取不重新执行检索。

业务层验证“证据来自真实已发布记录”；是否确实来自当前 Agent 任务的某次检索，由后续工具层依据实际返回的 Evidence 集合校验，不能仅凭模型传入 URL 判断。

## 配置、运行和错误

正常数据默认保存在 `var/studyagent.sqlite` 与 `var/raw/`。可配置 `STUDY_DATABASE_PATH`、`STUDY_RAW_FILES_PATH`、`STUDY_SQLITE_BUSY_TIMEOUT_MS`（默认 5000）。来源文件为 `config/sources.json`，管理入口可注入经校验的来源列表；配置更新后重建实例生效。

定时采集使用 `npm run ingest -- schedule`，按 Ctrl+C 停止；一次采集、定向重跑、状态查询及来源限制见 [Milestone 4 验收记录](../acceptance/business.md)。HTTP 默认直连；本阶段真实验收只证明被执行的 Release 来源，未宣称 RSS 网络可用性已恢复。

学习操作错误通过 BusinessError.code 区分 invalid_input、not_found、conflict、unavailable 等。检索结果 found/no_evidence/unavailable 保持不同语义，非法查询参数直接拒绝；发布结果为 published/unchanged/invalid_input/unavailable。上层按状态生成提示，不泄漏 SQL 或原始驱动错误，也不将 unavailable 解释为没有资料。

## 1. 评价与结算（BIZ-LS-02）

- 题目或实践步骤生成时保存 `assessmentLevel`，整数 1–4，之后评价不能改写考查等级。
- 评价保存 `result`（correct / partial / incorrect）与文字反馈。只有当前会话内检查题和实践的合法已提交评价参与计算；字段非法时拒绝提交，不能算作“没有评价”。
- 设结算时当前掌握等级为 L，正确完成的最高考查等级为 H；有正确结果时，新等级为 `max(L, min(L + 1, H))`；无正确结果保持 L，最高为 4。
- 任何有效评价为 partial / incorrect，均在结算时间后 1 天复习，即使本次同时升级。
- 全部有效评价正确时，按结算后的等级 1/2/3/4 分别安排 2/5/10/21 天。
- 无有效评价时掌握度不变。该主题首次完成学习则 1 天后复习；已有已完成学习记录则保留现有待复习到期时间，没有安排时补 1 天后。
- “首次”按此前有无已完成会话判断，不以掌握度是否为 0 判断。所有间隔按 UTC 结算时间加 N×24 小时，不按本地零点计算。
- 无评价的复习会话仍可完成旧任务并建立下一条任务，沿用原到期时间，包括已经过期的时间，原因记录“无有效评价，复习仍待完成”；不伪装成已经巩固成功。
- 掌握度变化时写轻量变更记录；结果、会话终态、复习安排及历史在同一事务提交，重复完成返回原结算结果。

## 2. 重复提交与恢复（BIZ-LS-03/04/06）

- 同一用户、会话、步骤的首次合法答案与评价一并保存。相同答案重提返回已有结果，不覆盖评价；不同答案重提返回 conflict。V1 不提供改答案功能。
- 答案作为原始字符串保存并精确比较，不自动折叠大小写或空格；客户端仅因换行或空格不同也视为不同输入，避免改变代码答案含义。
- 业务层提供按步骤查询已提交结果的能力。Agent 在调用模型评价前检查；最终写入仍执行事务保护，防止并发覆盖。此保护不承诺并发请求绝不会重复消耗模型调用。
- 写操作携带由可信调用方提供的 operationId；同一作用域内相同 ID 和相同输入重放结果，不同输入返回 conflict。答案和会话完成另有业务唯一性保护，不依赖 operationId 才能去重。
- 等待回答时中断或失败，恢复后仍等待原问题；没有待回答步骤时恢复为进行中，从最后完整记录之后继续。
- 已完成会话为终态，仅回顾；新的学习新建会话。恢复请求返回已完成状态，不能再次结算。
- 提供最小学习上下文和限定范围的历史读取；返回事实范围与递增状态版本，相关写入在同一事务推进版本，供 Agent 替换过期快照。

## 3. 复习生命周期（BIZ-LS-05）

- ReviewTask 状态：pending / completed / cancelled。开始复习只关联会话，任务保持 pending；重复开始返回该会话，中断或失败后继续已有会话。
- 同主题已有进行中、等待回答、中断或失败的复习会话时，新的学习入口返回它；已完成会话不复用。此规则仅约束已有复习会话，不额外引入所有学习会话的全局唯一规则。
- 复习完成：旧任务 completed，保存历史，再按第 1 节创建下一条 pending；同事务提交。
- 跳过：任务 cancelled，原因 user_skipped，掌握度不变，不自动补任务。
- 已启动后跳过复习：关联会话保留，进行中/等待回答会话标记中断；解除其对当前复习入口的占用。以后用户显式继续旧会话并完成时，按普通学习结果安排复习，不把已取消任务改回 completed。
- 主动学习完成：现有 pending 任务 cancelled，原因 superseded，再按新结果建立安排；无有效评价时优先遵循第 1 节的保留安排规则。
- 同一用户同一主题至多一条 pending；历史记录保留原到期时间、实际完成时间（仅完成时填写）、终止原因与关联会话。

## 4. 正文与切块（BIZ-KN-02 / BIZ-IN-04）

- 清洗后正文至少 100 个非空白字符；不足跳过并记录 too_short，包括极短 Release。按 Unicode 码点计数。
- 目标切块长度 2,000 字符，按章节、完整段落组织，不跨章节拼接，不固定重叠。
- 超长普通段落按句子边界拆分；完整代码块、列表或单句超过目标长度则独立保留，不强制截断。
- 保留清洗正文的字符区间、章节路径与序号；存在网页锚点时同时保存。网页无锚点时以原 URL 加内部片段定位追溯，不伪造网页锚点。
- 100 / 2,000 均为配置默认值；原始正文和代码空白不因计数而被删除。

## 5. 检索默认值（BIZ-KN-05）

| 项目 | 默认行为 |
|---|---|
| 学习、问答、实践反馈 | 默认 3 条 Evidence，允许请求 1–5 条；不足不补齐，同一资料最多 2 条 |
| 近期资讯 | 默认 5 篇资料，最大 10 篇；每篇默认 1 条、最多 2 条所属 Evidence |
| 查询描述 | 非空，最多 500 字符 |
| Agent 补充检索词 | 最多 3 项，每项最多 64 字符，服务端校验 |
| 规范化词项 | 受控别名展开后去重，最多 10 项；词项作为字面量，不接受模型提供全文索引表达式 |
| 候选上限 | 默认 50 个候选，再做资料多样性选择 |
| 时间范围 | 学习默认不限；资讯默认最近 30 天；显式起止必须有效且起点不晚于终点，按 [from,to) 过滤 |
| 无发布日期 | 学习可检索并标注未知；有时间过滤或资讯场景排除，不以抓取日期假充发布日期 |

学习排序使用 FTS5 BM25，标题、章节、正文相对权重设为 5:3:1，按分数升序；同分以稳定资料键、切块序号打破平局。先从各不同资料取最佳切块，数量不足再补同资料第二条，避免固定只取同一篇资料。

资讯先按资料去重、发布日期倒序，同日期按配置的来源类型优先级和稳定资料键排序。初始类型顺序为官方 Release、官方文档、官方博客、论文摘要；该优先级用于展示排序，不改写来源可信等级。有主题时先保证主题匹配；无主题时允许列出时间范围内资料。

found 仅含可引用证据；空库、筛选排除、无匹配使用 no_evidence 及明确原因；索引/数据库故障返回 unavailable。无证据时如何向用户说明由上层处理，业务层不生成拒答文本。

## 6. 来源与采集默认值（BIZ-IN-01–05）

首批选择两个官方仓库 Release 与一个官方博客 RSS，不扩展全网发现。以下是要写入配置的范围，不是已经启动采集的声明。

| 来源 | 发现入口 | 范围 | 频率 |
|---|---|---|---|
| MCP TypeScript SDK | `https://api.github.com/repos/modelcontextprotocol/typescript-sdk/releases` | 仅该仓库公开且非草稿、非预发布 Release 正文，不下载附件 | 每 6 小时 |
| OpenAI Agents Python | `https://api.github.com/repos/openai/openai-agents-python/releases` | 仅该仓库公开且非草稿、非预发布 Release 正文，不下载附件 | 每 6 小时 |
| Hugging Face 官方博客 | `https://huggingface.co/blog/feed.xml` | 仅 feed 返回的官方 `/blog/` 文章；排除社区作者路径，以 agent、tool calling、MCP、inference、RAG、AI coding 及配置别名匹配标题/摘要 | 每 24 小时 |

仓库身份已核对：[MCP 官方仓库](https://github.com/modelcontextprotocol/typescript-sdk)、[Agents SDK 官方仓库](https://github.com/openai/openai-agents-python)。Release 请求依据 [GitHub 官方接口文档](https://docs.github.com/en/rest/releases/releases?apiVersion=latest)。RSS 地址由 [Hugging Face 官方博客仓库维护者说明](https://github.com/huggingface/blog/issues/42)确认；本次浏览器未能直接解析该 XML，实际接入时需完成可访问性和正文解析检查，失败明确记录，不自动替换为其他来源。

- 初次取最近 30 天范围，每来源每运行最多 50 个候选；来源提供分页时保存后续游标，达到批次上限不标记已扫完。
- 后续重新检查最近 30 天窗口内的条目及哈希，捕获已发布条目的内容更新；窗口外资料不承诺自动发现更新，允许按条目重跑。先持久化发现候选再推进发现游标，失败条目独立保留。
- 条目质量过滤后的跳过结果也计入统计。不同来源相似内容不合并资料版本。
- 单请求超时 15 秒，原始响应最大 5 MiB；最多额外重试 2 次，默认等待 1 秒、3 秒。429 按 Retry-After，若超过 60 秒则记录下次可尝试时间并结束该来源本轮处理，避免提前重试。
- 仅临时网络错误、超时、429 和 5xx 重试；认证、配置、解析和质量错误直接记录，其他来源继续。
- 单进程串行处理；定时器每 60 秒检查到期来源，同来源重叠运行跳过当前触发，运行状态存库；应用关闭时不承诺后台采集。
- 首批没有需要独立 HTML 更新列表轮询的来源，因此 BIZ-IN-03 的 HTML 更新页适配器标为“不适用”，不创建空实现；RSS 文章正文的 HTML 解析仍需实现。

## 7. Node 与 SQLite（BIZ-CORE-01 / BIZ-DB-01）

当前机器实际 Node 为 v22.17.0；本次已在内存数据库中成功创建 FTS5 虚拟表并执行 BEGIN/ROLLBACK。Demo 采用内置 `node:sqlite` 的 DatabaseSync，驱动封装在 infrastructure；编译后执行 JavaScript，不依赖 Node 直接运行 TypeScript。

该环境会输出 SQLite 实验性特性警告，官方 [Node SQLite 文档](https://nodejs.org/download/release/latest-jod/docs/api/sqlite.html)也标明相关版本状态。此处选择接受该 Demo 限制并保留替换边界，不声称成熟度等同稳定驱动。不自动升级机器 Node；工程记录已验证版本，实际更新 Node 后重做驱动兼容检查。Node 类型声明与选定运行主版本对齐，避免使用现有较新类型中运行时不存在的 API。

事务内只做本地数据库操作，不等待模型或网络；单体小数据量使用同步驱动，全文索引和版本切换在同一事务中提交。数据库锁等待默认 5 秒。构建用 NodeNext / ESM，持久化 UTC，配置与 schema 迁移沿用既有任务。
