# Milestone 2 验收记录

日期：2026-09-05。目标：使用本地结构化输入完成主题、会话、步骤、评价、结算与复习闭环，数据库重开后仍可恢复已保存事实。

结果：阶段验收通过。类型检查成功，当前完整回归 22/22 通过（其中本次新增学习用例 13 项，另含已有基础与知识用例）。本地 learning:demo 和另一个进程的 inspect 均执行成功。

本次实际演示：恢复状态 awaiting_answer；掌握度 0 → 1；结算时间 2026-09-05T13:51:08.404Z，复习时间 2026-09-07T13:51:08.404Z；状态版本 7；duplicateCompletionUnchanged=true。新进程读取结果一致。

## 实现范围

- BIZ-LS-02：结构化评价校验、最高正确考查等级聚合、单次最多升一级、失败不降级及固定复习间隔；无评价沿用现有安排的特殊规则。
- BIZ-DB-02：SQLite 学习表、主题与别名、统一事务存储、状态版本、操作重放、轻量变更及复习历史。
- BIZ-LS-03：规范主题解析、受控创建和会话创建；不存在或歧义主题返回明确错误，已有复习会话按规则复用。
- BIZ-LS-04：完整步骤与引用快照、答案及评价提交、精确答案重放/冲突、中断/失败/恢复与已完成终态。
- BIZ-LS-05：原子结算、复习启动、跳过、完成、替代与历史；重复和并发完成不重复结算。
- BIZ-LS-06：最小上下文、有范围限制的历史、用户待复习列表、依赖组装及隔离的本地演示。

现有 models.ts 的评价和结算字段已满足本阶段，直接复用；EvaluationSummary/ReviewDecision 分别由评价与规则文件定义。新增 service-support.ts 汇集输入校验、操作重放和状态更新，避免各服务重复实现。保留共享工作区中其他任务的知识模块改动。

## 执行方式

在项目根目录运行：

```sh
npm run typecheck
npm test
npm run learning:demo
npm run learning:demo -- inspect
npm run learning:demo -- inspect <上次输出的sessionId>
```

演示固定使用 `var/demo/learning.sqlite` 和 demo-user，不使用普通 STUDY_DATABASE_PATH。每次运行新增会话并保留历史；脚本会关闭再打开数据库、恢复原问题、提交固定答案与评价、执行两次结算，输出 restoredStatus=awaiting_answer 和 duplicateCompletionUnchanged=true。新进程的 inspect 读取持久化结果。无需网络或模型密钥。

## 验收覆盖

- 正确和部分正确混合时可升级且次日巩固；等级上限、低级证据不降级、2/5/10/21 天及 UTC 间隔。
- 首次无评价次日复习；非首次无评价保留原任务；无评价复习结束沿用已过期到期时间；没有安排时补一条。
- 同操作 ID 同输入重放、不同输入冲突；同题原始答案不同则冲突；已保存评价不被后续请求覆盖。
- 等待回答时拒绝结算；中断/失败不更新掌握度；恢复等待原问题；已完成会话只读。
- 复习重复启动复用会话；跳过不补任务并中断已开始会话；以后恢复并结算不改写取消历史；主动学习替代旧任务。
- 在结算最后写入处注入 SQLite 失败，确认会话、掌握度、复习任务、历史、状态版本及操作记录整体回滚，解除故障后可重试。
- 独立工作线程通过两个 SQLite 连接同时完成同一会话，得到相同结算结果，只有一次掌握度变更和一条待复习任务。
- 专属临时磁盘数据库关闭重开，原问题、引用快照、精确答案和幂等结果仍可读取。
- 用户归属隔离、分页上限、外键/唯一约束、乐观版本更新及关闭后 unavailable。

## 调用边界

`openBusiness()` 提供 topics/sessions/steps/reviews/completion/context 及 close。`createLearningServices()` 可注入学习存储、主题存储、时钟和标识生成器；调用方不协调数据库事务。用户与 operationId 由可信调用方绑定。

步骤序号从 0 连续递增，context 的 nextSequence 提供下一序号。考查等级在追加步骤时固定；提交只接受原答案和结构化评价。调用模型前使用 context.getSubmission 检查是否已保存；本阶段不实现 Agent 侧并发模型调用互斥。

context.getSession 返回当前步骤、会话、掌握度、复习摘要、完成结果、事实范围和 stateVersion。步骤历史按 offset/limit 读取；getHistory 按指定集合和 afterId 独立分页，ID 升序，不冒充时间排序。getProfile 提供各集合的有界档案摘要，pendingReviews 列出用户待复习任务。每页最大 100。

结构化学习记录以 JSON 保存嵌套内容，SQLite generated columns 提取关联键、状态与索引列，保证索引与 JSON 一致；外键、唯一索引及状态约束在数据库落实。引用保存完整 Evidence 快照，其实际检索来源校验由后续知识/Agent 集成落实。

内置 SQLite 的 ExperimentalWarning 沿用已接受的 Demo 环境限制。同步事务不包含网络或模型请求。本阶段不生成课程、不接 UI、也不执行资料采集。
