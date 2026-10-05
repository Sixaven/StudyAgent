# 调试功能接入教程

状态：框架实现后使用的接入教程，示例尚未实现；公共约定同步于 2026-10-05，基线 DBG-2。
配套设计见 [调试框架与首版功能设计](debug-design.md)。

本教程用于调试框架实现后新增功能。首版后端调试接口已经实现；前端组件由独立工程接入。下文新增“知识库概况”的代码仍是接入示意，不是可以直接运行的完整实现。HarmonyOS 组件写法最终以本机 API 20 SDK 的编译与设备检查为准。

## 0. 公共接口约定

[接口契约](debug-api-contract.md)定义前后端一致的 JSON 形状。

首版公共协议为 `debugProtocolVersion='1.0'` 与聊天 `protocolVersion='0.4'`，
成功 `{ data: T }`；固定字段无值返回 null、数组为空返回 []，不省略必填字段。
具体状态和错误动作以接口契约为准。新增功能先确定其契约；本教程的“知识库概况”
不属于首版交付范围。

后端实际 DTO 和端口分别放在 `application/debug/contracts/`、`ports/`，查询在
`services/`；前端公共组件与具体 `features/` 分开。
新增持久业务数据需要清理时，由所属业务模块扩展重置能力，不把
业务表删除 SQL 放进调试公共框架。

首版固定包含 `environment`、`execution`、`learning-context`、`reset-learning` 四个入口。前三项使用箭头进入全屏详情，重置使用底部操作按钮。本教程以额外增加只读的“知识库概况”为例；它不计入首版交付范围。

## 1. 先确定功能的职责

“知识库概况”回答三个问题：当前有多少份可查询资料、有多少个当前版本切块、最新资料的原始发布日期是什么时候。

约定如下：

- 统计已经完整发布、当前默认版本可查询的资料和切块；历史版本不重复计入。
- 最新资料发布日期取当前版本 `publishedAt` 的最大非空值；无资料或全部日期未知时返回 `null`。
- `publishedAt` 是来源标注的发布日期，不是写入知识库的时间。当前模型没有知识库发布时刻字段，不能从采集时间推断该时刻。
- 页面进入时读取，点击“刷新”时重新读取，提供“复制概况”。
- 不触发采集、重新切块、重建索引或模型调用。
- 读取失败显示错误和刷新入口；成功读取到零份资料才显示空状态。

如果用户需要检查历史版本、采集状态或索引修复，先分别明确其含义，再增加对应功能，避免把维护动作藏在概况查询里。

## 2. 找到接入位置

后端接入点如下；部分目录已有本地结构初始化，但这些查询与端点尚未实现：

| 位置                                   | 本例改动                             |
| -------------------------------------- | ------------------------------------ |
| `src/application/debug/contracts/`     | 概况 DTO                             |
| `src/application/debug/ports/`         | 只读统计端口                         |
| `src/application/debug/services/`      | 概况查询服务                         |
| `src/infrastructure/http/debug/`       | 增加概况 GET 路由与响应映射          |
| `src/infrastructure/sqlite/knowledge/` | 实现只读统计能力，复用现有连接所有权 |
| `src/bootstrap/debug/`                 | 组装统计实现，注入 Debug 查询服务    |

可先阅读已有的 [聊天应用端口](../../src/application/chat/ports.ts)、[查询服务](../../src/application/chat/services/queries.ts)、[API 组装](../../src/bootstrap/chat/api.ts) 和 [HTTP 入口](../../src/infrastructure/http/chat/server.ts)，理解依赖方向与错误处理方式。新增调试实现不需要调用整个业务管理入口。

HarmonyOS 工程位于 `D:/Harmony/Project/StudyAgent`。以下均为该工程根目录下的相对路径：

| 位置                                           | 本例改动                                  |
| ---------------------------------------------- | ----------------------------------------- |
| `entry/src/main/ets/debug/contracts/`          | 概况 DTO、DebugService 方法和固定列表定义 |
| `entry/src/main/ets/debug/transport/`          | DebugApi 方法及原始响应校验               |
| `entry/src/main/ets/debug/features/knowledge/` | 概况状态、ViewModel 和详情组件            |
| `entry/src/main/ets/debug/bootstrap/`          | 依赖组装                                  |
| `entry/src/main/ets/debug/components/`         | 在显式详情分发中增加概况组件              |

上述 `debug/` 是计划新增目录。只在出现明确职责时增加文件或子目录，不按固定文件数量建立空层级。

## 3. 定义数据契约

先写清 DTO，再实现数据库和页面；字段类型、空值及版本规则沿用
[通用接口规则](debug-api-contract.md#1-通用规则与版本)。后端定义示意：

```ts
export interface KnowledgeOverview {
  documentCount: number;
  chunkCount: number;
  latestSourcePublishedAt: string | null;
  checkedAt: string;
}
```

`documentCount`、`chunkCount` 是非负安全整数；两个时间字段使用 UTC ISO 字符串。`checkedAt` 表示本次统计时间，不是页面渲染时间。

前端声明对应的显式 ArkTS 接口，保持字段名、空值语义与后端一致。manual 和 langchain 使用相同 DTO，这个查询不根据引擎切换实现。

新增契约时要确认：

- 空资料返回成功结果 `{ documentCount: 0, chunkCount: 0, latestSourcePublishedAt: null, ... }`。
- 连接或查询故障返回明确的不可用错误，不能伪装成零。
- 服务端时间、UI 本地时间、模型用量使用不同字段，不能混用。
- 响应只包含概况所需信息，不返回数据库路径、密钥或完整配置文件。

## 4. 增加只读查询与端口实现

在 `src/application/debug/ports/` 增加具名端口，例如：

```ts
export interface KnowledgeOverviewReadPort {
  readCurrentPublishedOverview(): {
    documentCount: number;
    chunkCount: number;
    latestSourcePublishedAt: string | null;
  };
}
```

查询服务依赖这个端口和项目时钟，返回 DTO；数据库统计放在 infrastructure。函数名应明确统计口径，避免把几个不同含义的计数装进通用 `query(action, payload)`。

实现时检查当前资料版本与切块表的实际关系，使用同一个只读快照计算计数和最新资料发布日期。若通过多条 SQL 读取，应保证它们不会观察到不同的发布状态。

数据库连接仍由 bootstrap 统一拥有，概况服务不创建第二个数据库连接、不关闭共享连接，也不在事务中等待 HTTP 或模型。

这类显式只读查询失败应向调用方报告。执行日志 sink 的“尽力记录，失败不影响学习”规则不意味着查询接口需要吞掉存储错误。

## 5. 增加明确的 HTTP 端点

本例规划端点为：

```text
GET /api/v1/debug/knowledge-overview
```

成功响应示意：

```json
{
  "data": {
    "documentCount": 12,
    "chunkCount": 86,
    "latestSourcePublishedAt": "2026-10-04T08:30:00.000Z",
    "checkedAt": "2026-10-04T09:00:00.000Z"
  }
}
```

把路由加入独立的 Debug HTTP 适配器，通过具名查询服务获取结果。服务器入口负责调用这个适配器，路由不直接执行 SQL，也不调用模型。

沿用设计中的成功/错误外壳，调试功能未启用时给出明确结果。读取存储不可用使用约定的 `503 unavailable`；不要返回 `200` 加零计数。

本例是 GET，不需要写入幂等 requestId，不创建外部 Agent 任务，也不增加公共聊天 SSE 事件或独立调试 SSE。

## 6. 实现客户端 API 与原始响应校验

为 DebugService 增加具名方法：

```ts
getKnowledgeOverview(): Promise<KnowledgeOverview>;
```

DebugApi 发起 GET，解包并校验后再返回 DTO。可以复用现有 RCP 请求能力；资源仍由 Ability 组装层统一管理，详情关闭不能调用共享 transport 的 `close()`。

现有参考文件是：

- `D:/Harmony/Project/StudyAgent/entry/src/main/ets/chat/transport/RcpTransport.ets`
- `D:/Harmony/Project/StudyAgent/entry/src/main/ets/chat/transport/ResponseValidation.ets`
- `D:/Harmony/Project/StudyAgent/entry/src/main/ets/chat/transport/ChatApi.ets`

在新的 Debug 响应校验器中检查外壳、两个计数、必填时间和可空时间。JSON 进入时仍是未验证数据，不能直接 `JSON.parse(...) as KnowledgeOverview` 后交给 UI。

现有时间校验函数是文件内私有函数，若需要复用，应明确提取公共校验或在 Debug 校验器中实现具名校验，不能假设它已经可以跨文件导入。

协议错误和网络错误均显示实际读取失败，不自动切换到模拟概况。模拟模式使用单独的 FakeDebugService；它在组装处显式选择，并与同模式的聊天依赖协作。

## 7. 实现功能状态与详情组件

`KnowledgeOverviewViewModel` 只管理本功能的读取状态，例如 `idle/loading/ready/failed`、最近成功数据和错误提示。

页面进入读取一次，手动刷新再读取。每次读取递增 generation；关闭详情、切换功能或重置开始时使旧 generation 失效，迟到响应不能更新已退出的页面。

详情组件接收状态与明确回调：刷新、复制、返回。组件不创建 RCP session、查询服务或模型客户端。

概况页面可以按以下顺序展示：

1. 标题“知识库概况”和返回按钮。
2. 资料数量、切块数量、最新资料的原始发布日期；未知时明确显示“未知”。
3. 本次检查时间和统计口径说明。
4. 刷新与复制按钮；失败时显示错误和重试入口。

如果刷新失败但保留了最近成功结果，要标注“上次读取”，避免用户把旧数据当作本次已确认结果。复制内容应包含检查时间和统计口径。

## 8. 注册列表项并显式分发

扩展固定入口 ID：

```ts
export type DebugEntryId =
  | 'environment'
  | 'execution'
  | 'learning-context'
  | 'knowledge-overview'
  | 'reset-learning';
```

在固定数组中增加一项，示意如下：

```ts
const knowledgeEntry: DebugEntryDefinition = {
  id: 'knowledge-overview',
  title: '知识库概况',
  description: '查看当前可查询资料与切块数量',
  control: 'detail',
};
```

`DebugEntryDefinition` 是框架实现后声明的显式接口；数组只是列表信息，不携带可执行脚本、组件类或任意服务方法名。重置仍保持底部操作项样式。

在详情分发中增加明确分支：

```text
environment       -> EnvironmentDetail
execution         -> ExecutionDetail
learning-context  -> LearningContextDetail
knowledge-overview -> KnowledgeOverviewDetail
reset-learning    -> 打开重置确认框，不进入详情分发
```

实际 ArkUI builder 使用固定 `if/else`，控制器可以使用显式 `switch`。不要根据字符串动态查找组件、反射执行服务方法，或把每个操作封装为通用动作执行器。

## 9. 完成依赖和生命周期组装

在 DebugDependencies 中创建概况 API、ViewModel 和必要的只读端口；由 EntryAbility 初始化和销毁。页面只取已经组装好的依赖。

`Index` 保留聊天根组件，外层 Stack 承载悬浮入口与全屏详情。半屏列表使用 `bindSheet`，高度为 `50%`；来源 sheet 与调试 sheet 互斥。进入概况详情不移除聊天组件，返回详情也不调用 stop。

前端已有生命周期参考：

- `D:/Harmony/Project/StudyAgent/entry/src/main/ets/pages/Index.ets`
- `D:/Harmony/Project/StudyAgent/entry/src/main/ets/chat/bootstrap/ChatDependencies.ets`
- `D:/Harmony/Project/StudyAgent/entry/src/main/ets/entryability/EntryAbility.ets`

后台释放调试观察资源，销毁时使未结束的读取回调失效。概况页关闭只影响概况读取；聊天消息、草稿、SSE 和服务端任务由原有聊天生命周期管理。

## 10. 做针对性检查

实现本例后，检查以下行为：

- 有资料、无资料和历史版本三种情况，计数口径一致。
- 查询不可用不会变成零；缺失字段、负数计数、无效 UTC 时间会被客户端拒绝。
- 页面关闭后迟到响应无效，快速刷新不会让旧结果覆盖新结果。
- 正在运行的聊天任务期间进入/退出概况详情，聊天观察仍正常，关闭详情不会 stop。
- 来源和调试 sheet 不叠开，返回顺序、键盘布局、深色主题和复制内容符合设计。
- real 模式连接失败不回退 fake；fake 模式不会读取真实后端。

后端按实际修改运行 `npm run typecheck` 和相关自动化检查；需要全量回归时运行 `npm test`。HarmonyOS 在自己的独立工程执行 API 20 构建、Hypium 测试和设备交互检查，具体命令参考前端 README。本文没有新增已经可运行的调试命令。

## 11. 后续如何增加开关或写操作

若以后增加“记录调试日志”开关，先确定它由 UI 本地配置还是后端记录策略拥有。列表展示已确认值，操作中禁用重复点击，失败恢复原值并提示；进入设置时读取实际状态。只有真实存在可开关能力时才扩展 `control` 类型和显式分支。

普通写操作需要自己的请求 DTO、业务校验、幂等语义、进行中状态和结果核对规则；UI 先持久保存未确认操作，再发请求。POST 网络失败只表示结果未知，不能无条件创建新 ID 重发。模型或工具执行记录仍是观察数据，不能充当业务成功凭据。

重置有额外的[跨层恢复约束](debug-api-contract.md#9-重置协调与恢复协议)，
不能把这些规则当作所有写操作的统一模板：

- `POST /api/v1/debug/reset-learning` 使用固定 `{ requestId, expectedChatId }` 请求体；成功返回 `200 completed` 持久回执。
- 查询 `/api/v1/debug/reset-learning/requests/{requestId}`：`200` 表示完成，`202` 表示本进程执行中，明确 `404/reset_receipt_not_found` 才允许按原 ID、原请求体重发。`404/debug_disabled` 需要重新开启调试后核对，不能触发重发。
- 回执独立保存，不随被清理的 chat/request/task 记录删除；不使用 chat 外键。
- 聊天 v0.4 的 send/stop/retry 全部携带必填 `expectedChatId`，原 PendingOperation 保存 chatId；缺失字段返回 `400`，前后端同版本交付。
- 独立 reset journal 优先于旧 pending 恢复。后端结果未确认时保留旧 pending；确认完成后清除本地旧状态和 pending、读取新 chat，再删除 journal。本地清理失败只继续本地收尾，不恢复已删除的旧 pending。
- 原 reset 无回执且返回 `409/stale_chat` 时，核对当前聊天确实已切换，再清理本地旧状态并加载当前事实，将旧请求判为被后续重置替代；不能改用新 chatId 清理一次。
- HTTP 等待超时只结束响应，服务端重置 Promise 继续执行；客户端保留原操作并查询 `202/200`。实际协调失败时不留下永久拒绝的正在执行记录。
- 默认保留知识资料、主题、采集数据和配置。概况刷新与普通开关不能复用重置的数据清理语义。

新增功能按已确定的契约接入，并核对对应行为和验收范围；fake 结果不能代替真实集成验收。
