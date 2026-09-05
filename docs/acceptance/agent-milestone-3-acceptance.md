# Agent Milestone 3 验收记录

日期：2026-09-06。

状态：M3 代码、离线检查及真实模型学习交互样本已通过，详见文末真实模型复验记录。M4 持久化业务集成仍未实施。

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

## 真实模型复验（2026-09-06）

模型：deepseek-v4-flash；使用用户配置的密钥，通过 .env.local 加载（Git 忽略）。API 已正常响应，不再返回余额不足。

真实联调发现并修复：
- 非考查步骤误传 assessmentLevel 时，以受控 ToolInputError 返回明确修正提示，并补充 schema 与提示词。任意底层异常仍不透传。
- 模型重复提交评价时，先读已保存答案与评价；相同原始答案返回首次结果，不以新的 feedback 覆盖，也不重复写入。
- 明确提交评价后应自动保存下一步或总结，不只询问是否继续。

最终复验命令：node --env-file=.env.local dist/scripts/demo/agent/learning-demo.js --real --auto。
退出码 0；会话 20ed33df-2ee5-49d7-9ee4-74e4771e90e7。开始动作检索、保存讲解和检查题，返回 completed；作答动作保存真实模型评价 correct 和反馈，再保存后续讲解及下一道检查题，返回 completed。会话最终为 awaiting_answer，表示等待下一题，而非整个会话已结算。重复评价调用返回成功且保留首次评价。

此前诊断轮次也观察到了 summary → complete_session 的真实成功调用，但不能据此声称所有模型运行都会自动结算。真实输出有随机性，早期轮次出现过参数失败、incomplete 和重复到限；这里只记录修复后本次样本通过，不承诺多次运行稳定性。

修复后 npm test：75 项全部通过；新增参数修正提示与重复评价保留原结果的回归检查。固定 Evidence 和内存结算仍是演示替身，真实 RAG/SQLite Agent 集成属于 M4。

## 校验反馈与提示词职责调整（2026-09-06）

按用户确认，将学习工具的可预期错误统一为 status、reason、可选 field 和 hint。覆盖字段类型/取值/长度、额外参数、可信作用域注入、证据引用、等待回答、评价未保存及总结未保存等情况。明确编写的 ToolInputError / ToolError 可以返回指导信息；未知异常不透传原始消息，业务错误兜底明确说明无法公开更细原因，不伪造具体字段或状态。

learningPrompt 仅描述当前动作的教学目标、证据原则和进度表达，不再罗列参数限制和具体工具调用顺序。参数约束归工具 schema/校验器，状态与重复提交归执行/业务逻辑，交付检查仍由 Runtime finalReason 执行。上文复验阶段加入的工具顺序提示已由本调整替代。

本次 npm test：79 项通过；format:check 与离线完整学习演示通过。新增检查覆盖结构化反馈进入下一轮模型输入，以及字段修正、原题等待状态和引用拒绝。本次未再次调用真实付费模型；前述真实复验记录属于调整前的样本，不宣称清理提示词后的在线表现已复验。
