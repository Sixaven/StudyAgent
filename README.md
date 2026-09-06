# StudyAgent

AI 新知识学习 Agent 的业务后端。当前实现学习状态、证据检索、可信来源采集和 SQLite 存储，通过本地脚本运行；Agent M1–M3 已提供模型循环、执行限制、上下文预算、单模型流式适配和内存学习交互；真实模型学习交互已完成样本复验，持久业务接入与 UI 任务独立推进。

## 开始使用

使用 Node 22.17+（22.x）。

```sh
npm ci
npm test
npm run business:demo
```

固定资料演示不需要网络；真实采集使用 `npm run ingest`。详细参数见 [业务层使用说明](docs/business-layer-usage.md)。

## 目录导航

```text
src/
  bootstrap/                    创建服务、注入依赖、管理资源生命周期
  business/
    learning/
      domain/                   学习对象、会话状态转换
      policies/                 评价聚合、掌握度和复习规则
      ports/                    学习状态与主题存储接口
      services/
        session/                会话与步骤操作
        settlement/             结算与复习管理
        context-service.ts      范围限定的上下文读取
        topic-service.ts        规范主题管理
        service-support.ts      服务共用的校验和幂等执行
      index.ts                  学习模块公开出口
    knowledge/
      domain/                   资料、切块、证据及结果类型
      processing/               正文规范化和切块
      retrieval/                查询规则、别名及证据组装
      services/                 查询、发布及历史引用校验
      ports/                    存储、查询、发布及检索事件契约
      index.ts                  知识模块公开出口
    ingestion/
      domain/                   来源、候选、运行状态和来源注册
      policies/                 质量检查与有限重试
      ports/                    来源适配、运行存储及原始归档接口
      services/                 单条资料流水线和整次运行编排
      index.ts                  采集模块公开出口
    shared/                     时钟、标识、业务错误等基础契约
  infrastructure/
    sqlite/
      connection/               数据库连接、事务及迁移执行
      schema/                   按版本排列的数据库结构
      learning/                 学习与主题 SQL 实现
      knowledge/                资料存储与全文检索实现
      ingestion/                采集运行存储实现
    models/                     模型配置读取与 Chat Completions 流式适配
    sources/                    HTTP、Feed、Release 和正文解析
    raw-files/                  原始响应文件归档
    scheduling/                 单体定时采集
scripts/
  demo/                         学习、知识、组合业务演示
  operations/                   数据库初始化与采集命令
  acceptance/                   真实采集验收入口
tests/
  foundation/                   配置、事务、迁移及类型契约
  business/                     学习、知识和采集模块检查
  integration/                  跨模块业务闭环检查
  support/                      并发检查用 worker
docs/
  tasks/
    business/                   业务任务及实现决策
    agent/                      Agent 规划及实现决策
    task-format.md              共用任务格式
  acceptance/                   五个业务 Milestone 的验收记录
config/                         来源白名单和 agent-model.json 模型配置
fixtures/                       固定资料与查询样例
var/                            本地运行数据，不入版本控制
dist/                           编译生成目录，不手工编辑
```

每个源码目录通常不超过 4 个直接文件；根目录工具配置、同类验收记录属于合理例外。`sources/` 和 `bootstrap/` 各有 4 个相关文件，保持这一层即可。

## 阅读和开发

从 `scripts/demo/learning-demo.ts` 看调用方式，再看 `src/bootstrap/business.ts` 的组装，最后进入相应业务服务。业务服务依赖 ports 声明的能力，具体 SQL 和网络实现由 bootstrap 注入。

根目录的 `AGENTS.md` 定义开发约定。执行 `npm run format` 整理格式，`npm run format:check` 检查格式。目录变更已同步到 [业务 Task 清单](docs/tasks/business/business-layer-tasks.md)和 [Agent Task 清单](docs/tasks/agent/agent-layer-tasks.md)。任务 ID 和业务约定保持不变。

## Agent M1–M2 学习入口

运行 npm run agent:demo，观察工具调用、结果回填与下一轮回复。M2 增加失败降级、重复到限、主动取消和预算裁剪演示；默认脚本模式不访问真实模型或数据库；--real 可连接配置的模型。详见 [Agent 使用说明](docs/agent-layer-usage.md) 和 [M2 验收记录](docs/acceptance/agent-milestone-2-acceptance.md)。

代码入口为 scripts/demo/agent/agent-demo.ts；核心位于 src/agent/contracts.ts、src/agent/runtime/runtime.ts 和 src/agent/tools/tools.ts，组装位于 src/bootstrap/agent/create-agent.ts。检查位于 tests/agent/，演示辅助代码位于 scripts/support/agent/。

参见 [Agent 使用说明](docs/agent-layer-usage.md) 和 [M1 验收记录](docs/acceptance/agent-milestone-1-acceptance.md)。上下文预算与运行边界已在 M2 实现；M3 已接入真实模型适配与内存学习写入；持久化业务集成仍属 M4。

## Agent M3 学习交互与模型配置

运行 `npm run agent:learning` 进入脚本模型的内存学习交互，或构建后运行 `node dist/scripts/demo/agent/learning-demo.js --auto` 查看完整离线流程。真实模型模式追加 `--real`，需要配置对应环境变量中的 API 密钥。

模型名、服务地址、密钥环境变量名、输出预算和超时集中在 [config/agent-model.json](config/agent-model.json)。切换相同 Chat Completions 协议的模型只修改这个文件；不将密钥写入 JSON。模型适配、学习工具和动作入口分别在 src/infrastructure/models、src/agent/tools 和 src/agent/learning，组装在 src/bootstrap/agent/learning-agent.ts。

当前 M3 只使用内存业务和固定示例 Evidence；不代表持久化学习或真实 RAG 已接入 Agent。完整命令和限制见 [Agent 使用说明](docs/agent-layer-usage.md)，实施与真实 API 复验结果见 [M3 验收记录](docs/acceptance/agent-milestone-3-acceptance.md)。

## 聊天 API M5

已提供真实 SQLite 的聊天、历史分页、请求及任务读取；运行 `npm run chat:serve`，默认仅监听 `127.0.0.1:3000`，使用独立目录 `var/chat-api`。发送与 SSE 等后续能力尚未开放。

新增 `src/application/chat/`（应用查询）、`src/infrastructure/http/chat/`（HTTP 协议）、`src/infrastructure/sqlite/chat-api/`（请求任务存储）和 `src/bootstrap/chat/api.ts`（组装）。详见 [使用说明](docs/chat-api-usage.md)、[任务清单](docs/tasks/agent/chat-api-tasks.md)和 [M5 验收](docs/acceptance/chat-api-milestone-5-acceptance.md)。
