# Agent Milestone 3 验收记录

日期：2026-09-06。

状态：M3 四项 Task 的代码及离线检查完成；真实模型端到端验收待配置凭据，不能视为已通过。M4 持久化业务集成仍未实施。

## 实现

- AG-MODEL-01：单一 Chat Completions / SSE 适配器；参数聚合、取消、超时和协议失败处理；统一 config/agent-model.json，支持兼容协议的模型切换。
- AG-LEARN-01：动作准备、单会话忙保护、无需模型的恢复/中断、答案预查询、内存业务替身与明确演示资料。
- AG-TOOL-02：检索、有限历史、步骤保存、评价和完成会话；可信参数注入、引用映射、写入重放及快照刷新。
- AG-LEARN-02：教学提示、交付条件检查、step_saved 事件和终端交互；评价已存但生成失败时保留事实。

目录与初始清单的小调整：模型组装放在 src/bootstrap/agent/learning-agent.ts，保持 create-agent.ts 的通用循环工厂职责；新增模型配置/流解析文件、工具参数辅助文件和 learning-fake.ts，未创建重复业务模型或新框架。无需新增依赖，package-lock.json 保持不变。

## 检查

- npm run typecheck：通过。
- npm test：73 项通过（包含 M3 新增 17 项）。
- npm run format:check：通过。
- node dist/scripts/demo/agent/learning-demo.js --auto：通过；生成题目、保存原始答案与预设评价、保存总结并完成内存会话。
- 流式 HTTP 响应替身 → 真实适配器 → Runtime → 学习工具：通过。
- 密钥检查只查询配置指定变量是否存在，结果为未配置；没有打印密钥或发起付费调用。

检查覆盖分字节 UTF-8/SSE、同轮多工具参数拼接、断流/非法 JSON、配置切换及协议字段、HTTP 错误脱敏、取消传播、伪造引用、越权参数、未保存的假完成、无证据、重复答案与保存、同会话中断、评价保存后的模型失败。内存替身不能代替 SQLite 事务和重启恢复验收。

## 真实模型验收剩余条件

在启动环境设置 config/agent-model.json 中 apiKeyEnv 指定的密钥后：

```sh
npm run build
node dist/scripts/demo/agent/learning-demo.js --real
```

输入 start Agent 20，回答实际生成的问题，观察检索/保存/评价工具和引用；必要时继续直到总结完成。记录实际模型名称和结果后才能将 M3 真实模型验收标记通过。无密钥是运行环境前置条件，不使用模拟结果代替该验收。

本次提交只含代码、配置模板、测试与文档，不含密钥、运行数据库或编译产物。
