# 业务层使用说明

完整目录说明见 [项目导航](../README.md)。源码按职责分层，脚本位于 `scripts/demo/`、`scripts/operations/` 和 `scripts/acceptance/`，npm 命令名称保持不变。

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

定时采集使用 `npm run ingest -- schedule`，按 Ctrl+C 停止；一次采集、定向重跑、状态查询及来源限制见 [Milestone 4 验收记录](./acceptance/milestone-4-acceptance.md)。HTTP 默认直连；本阶段真实验收只证明被执行的 Release 来源，未宣称 RSS 网络可用性已恢复。

学习操作错误通过 BusinessError.code 区分 invalid_input、not_found、conflict、unavailable 等。检索结果 found/no_evidence/unavailable 保持不同语义，非法查询参数直接拒绝；发布结果为 published/unchanged/invalid_input/unavailable。上层按状态生成提示，不泄漏 SQL 或原始驱动错误，也不将 unavailable 解释为没有资料。
