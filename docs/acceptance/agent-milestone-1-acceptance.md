# Agent Milestone 1 验收记录

日期：2026-09-05。AG-CORE-01、AG-TOOL-01、AG-RUN-01 已完成。

交付：统一任务/模型/工具契约、复用现有业务类型的窄端口、静态工具注册与服务端校验、串行模型—工具循环、依赖组装和离线双工具演示。没有修改业务服务或数据库结构。

检查结果：
- npm run typecheck：通过。
- npm test：43 项通过，其中新增 8 项 Agent 检查，原有 35 项业务及基础检查继续通过。
- 编译后 node dist/scripts/demo/agent/agent-demo.js：两个工具按顺序成功，第二轮模型收到全部结果，completed 结束。
- npm run format：执行，已有业务源码保持 unchanged。
- npm run format:check：通过。

检查覆盖串行顺序和恰好一次回填、白名单与参数拒绝、可信作用域注入、错误脱敏、失败后继续下一轮、整批重复调用 ID 拒绝、冻结状态、异步超时与取消、模型错误和基础轮次上限。

tsconfig.json 已包含 src/scripts/tests 的递归匹配，无需修改；package.json 添加 agent:demo 与 tests/agent 匹配，无新增依赖。尚无 fixtures/agent TypeScript 文件，不提前扩展样例编译范围。

边界：模型是本地脚本，知识为明确标注的 local_demo；没有真实模型、RAG、学习写入和流式模型适配。任务总超时、完整事件、重复调用保护和上下文预算属于 M2。异步工具取消是协作取消，不承诺回滚副作用；M1 演示工具只读。

