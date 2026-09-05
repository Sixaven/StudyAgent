# 业务 M6：持续聊天持久化配套

状态：已完成，验收见 [业务 M6 阶段记录](../../acceptance/business-milestone-6-acceptance.md)。沿用原业务 M1–M5，不修改已完成记录；这是 UI 聊天配套，不是原 Agent M4 的全部前置条件。

依据与约束见 [扩展方案](./chat-persistence-design.md)，格式见 [Task 编写约定](../task-format.md)。下列清单已按实际交付勾选。

## Milestone 6：消息与学习事实可一致保存和恢复

阶段成果：真实单体 SQLite 下，用户消息先保存且失败不丢失；完整步骤与评价的正式回复原子关联；跨主题聊天分页恢复；既有数据可重复迁移；按任务/请求读取已保存成果。提供服务端可加入的接受事务能力，不包含 HTTP/SSE 或自然语言路由实现。

阶段验收覆盖：接受事务任一写入失败全部回滚；评价失败保留已接受消息；步骤/消息注入失败共同回滚；评价成功后模型失败仍能读取反馈；重复操作无重复成果、不同答案仍冲突；追问不改变待答题；跨页与重启顺序稳定；旧库重复迁移不重复消息且旧引用版本不变。业务协作样例不能代替未来真实 API 的接受/停止/重试验收。

### BIZ-CHAT-01：确定消息与成果关联契约

任务职能：定义独立聊天、正式消息和学习成果关系，让后续实现使用同一最小契约。

前置依赖：
- 无；基于现有学习领域类型扩展。

修改范围：
- learning 领域和存储端口，不加入 Runtime、HTTP DTO 或外部任务状态。

文件与工作清单：
- [x] 新建 `src/business/learning/domain/chat.ts`
  定义 Chat、ChatMessage、消息来源、学习关系与成果关联；明确可空初始请求归属、原答案定位和聊天版本。
- [x] 新建 `src/business/learning/ports/chat-store.ts`
  定义消息读写、游标分页、来源唯一查询、消息操作去重及成果关联端口，明确用户/聊天作用域。
- [x] 修改 `src/business/learning/index.ts`
  导出聊天契约，不导出 SQLite 或请求任务表。

### BIZ-CHAT-02：建立消息持久化存储

任务职能：在真实 SQLite 中稳定保存和查询聊天消息、关系及去重记录。

前置依赖：
- BIZ-CHAT-01：确定消息与成果关联契约。

修改范围：
- 新增数据库结构与端口实现；不改旧迁移和学习结算数据。

文件与工作清单：
- [x] 新建 `src/infrastructure/sqlite/schema/004-chat.ts`
  创建扩展方案中的聊天、消息、关系、操作及回填记录表，建立归属约束、来源唯一键及消息顺序索引。
- [x] 修改 `src/infrastructure/sqlite/connection/migrations.ts`
  注册新增迁移，保留既有校验和验证与升级失败语义。
- [x] 新建 `src/infrastructure/sqlite/learning/chat-store.ts`
  实现同步事务内序号分配、原文保存、幂等冲突、关系校验、游标查询和成果读取；所有查询限制用户与聊天。

### BIZ-CHAT-03：提供可组合的同步事务边界

任务职能：使消息、学习操作和将来的请求/任务登记能够参加同一个 SQLite 事务。

前置依赖：
- BIZ-CHAT-02：建立消息持久化存储。

修改范围：
- 学习服务事务入口和基础设施组装；不实现请求索引或任务状态机。

文件与工作清单：
- [x] 新建 `src/business/learning/ports/learning-unit-of-work.ts`
  定义绑定同一事务的 learning/chat 能力与同步回调约束，不泄露数据库连接。
- [x] 新建 `src/infrastructure/sqlite/connection/unit-of-work.ts`
  组装同连接事务参与者，预留由服务端组装其请求/任务参与者的方式；只开启一次事务，异常统一回滚，拒绝异步回调。
- [x] 修改 `src/business/learning/services/service-support.ts`
  提取 executeOperation 的事务内版本；原公共版本保留旧输入指纹、冲突和结果语义，不改变已有操作记录格式。
- [x] 修改 `src/business/learning/services/session/step-service.ts`
  提取 append/submit 的事务内实现供原入口和聊天入口共用，保留所有状态、引用和答案校验；禁止外层事务再调用会开启事务的旧入口。

### BIZ-CHAT-04：实现独立用户消息和助手回复

任务职能：支持评价前保存原始输入，以及无会话澄清、追问等完整回复持久化。

前置依赖：
- BIZ-CHAT-03：提供可组合的同步事务边界。

修改范围：
- learning 聊天写服务；不负责判断文字是否答案或是否切换主题。

文件与工作清单：
- [x] 新建 `src/business/learning/services/chat/message-service.ts`
  实现 getOrCreate、appendUser、appendAssistant 和 linkArtifacts；独立调用或加入接受事务，原文不规范化，重复操作返回原消息，不同输入冲突。独立回复不推进会话，引用沿用现有校验。
- [x] 修改 `src/business/learning/index.ts`
  导出消息服务的最小业务接口；事务组装能力仅供可信应用代码使用。

### BIZ-CHAT-05：原子保存学习成果和正式消息

任务职能：确保步骤、答案和评价均有一致的正式消息关系，评价不生成重复反馈步骤。

前置依赖：
- BIZ-CHAT-04：实现独立用户消息和助手回复。

修改范围：
- 学习写服务及聊天投影；不重做结算、幂等或引用规则。

文件与工作清单：
- [x] 新建 `src/business/learning/services/chat/learning-message-service.ts`
  实现 appendStep、submitEvaluation；从已接受消息读取原始答案，复用事务内学习操作，将正式消息、学习关系和任务成果关系一起提交。来源唯一键避免重放重复气泡，反馈以实际保存的 evaluation.feedback 为准。
- [x] 修改 `src/business/learning/services/session/step-service.ts`
  将旧 append/submit 外观接入共享原子投影，返回类型和业务指纹不变；缺少接受消息的本地旧入口在同次提交生成答案消息。共享内部写函数避免服务互相调用或递归；旧入口不宣称评价前持久化。
- [x] 修改 `src/business/learning/index.ts`
  导出聊天学习写接口，保持原有调用方兼容。

### BIZ-CHAT-06：恢复完整历史并兼容已有数据

任务职能：让新旧数据都能以稳定消息历史读取，并能定位外部操作的已保存成果。

前置依赖：
- BIZ-CHAT-05：原子保存学习成果和正式消息。

修改范围：
- 历史查询和停写期间的幂等数据回填；不伪造旧 HTTP 请求或恢复不存在的消息。

文件与工作清单：
- [x] 新建 `src/business/learning/services/chat/history-service.ts`
  实现 getMessages、getArtifacts；页内升序、稳定 before 边界、版本一致，返回创建及复用成果；不根据最新步骤猜测任务产物或重试资格。
- [x] 新建 `src/infrastructure/sqlite/learning/chat-backfill.ts`
  按方案投影旧请求、步骤、答案和评价；用来源键及回填标记防重复，保留旧 Evidence 和内容，明确重建顺序与 legacy 来源，不变更原学习事实。
- [x] 修改 `docs/business-layer-usage.md`
  说明备份、升级前停写、回填失败恢复、历史数据缺口，以及 requestId 可空的 DTO 对接要求。

### BIZ-CHAT-07：组装业务入口并交付事务协作样例

任务职能：以真实 SQLite 验收业务 M6，并向 Agent/API 提供可直接对接的受控入口。

前置依赖：
- BIZ-CHAT-06：恢复完整历史并兼容已有数据。

修改范围：
- bootstrap、业务演示及对接说明；不将数据库或管理端口暴露给模型，不实现 HTTP/SSE。

文件与工作清单：
- [x] 新建 `src/bootstrap/chat/index.ts`
  组装消息、历史和聊天学习服务，提供可信应用事务协作入口；不添加另一连接或另一套关闭所有权。
- [x] 修改 `src/bootstrap/business.ts`
  升级并完成回填后暴露 learning.chat / chatLearning，覆盖现有业务打开入口，保留原服务兼容和统一关闭顺序。
- [x] 新建 `scripts/demo/chat/persistence-demo.ts`
  演示无会话输入、追问、正式反馈、重启恢复、重复请求及写后失败；旧库迁移由配套集成检查覆盖；用真实 SQLite 临时请求/任务参与者检查跨表接受回滚，明确它不是已实现的 API 服务。
- [x] 修改 `package.json`、`docs/business-layer-usage.md`
  增加独立演示命令和调用示例，说明先接受后评价、业务成果查询、服务端参与事务及启动核对责任。
- [x] 新建 `docs/acceptance/business-milestone-6-acceptance.md`
  仅在实际执行后记录阶段检查结果、命令和剩余接口限制；未执行不得标记通过。

补充交付：

- [x] 新建 `scripts/support/chat/acceptance-fixture.ts`
  提供与业务共事务的演示请求/任务参与者，不作为真实 API 服务。
- [x] 新建 `tests/integration/chat-persistence.test.ts`
  以真实 SQLite 检查消息、事务故障、重试关系、跨主题分页、旧库迁移和引用版本隔离。

## 并行推进与联调门槛

原 Agent M4 可继续 AG-INT-01 → AG-INT-02 → AG-INT-03，不以整个 M6 阻塞真实学习接入。BIZ-CHAT-01 确定接口后，Agent 聊天适配和 API 请求/任务设计可同步推进；共同文件的实际修改需协调。

完整 UI 联调依赖本 M6、Agent 的自然语言路由/独立回复/成果收集，以及 API 的真实接受协调器、持久请求任务记录和停止/重启核对。后两项属于后续各层清单，不隐含为本业务 Milestone 已完成能力。接受即保存必须用真实 API 与消息共事务验收，不能以样例替代。
