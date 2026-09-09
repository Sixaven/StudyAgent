# LangChain Agent M3 验收记录

2026-09-09 问题修复 M3 补充：manual/langchain 现在于成功工具及事实刷新后检查本次教学交付，保存待答题或结算即正常结束，无需模型额外 final；只有讲解/评价/未结算总结仍未交付。新增检查覆盖末轮交付、同批剩余调用、取消、保存与快照错误、HTTP/SSE 终态和成果关联；停止/崩溃检查迁至真实工具提交后。类型、全局格式及完整离线回归 225/225 通过。未调用真实模型。下方 2026-09-07 的调用轮次是历史观测，不能作为修复后固定预期。

日期：2026-09-07。范围：AG-LC-06、AG-LC-07、AG-LC-08。目标是学习两种 Agent 循环的实现与 API，并保持现有业务/API 语义；不评判真实模型教学质量。

## 实施结果

- `config/agent-runtime.json` 默认 manual，严格接受 manual/langchain；工厂为所选执行器创建匹配模型。配置启动时生效，无热切换、无失败回退。
- 聊天路由与追问使用所选引擎的单次 Model 能力；学习使用同一引擎的 run。业务事务、掌握度结算、外部 request/task/消息来源不由框架接管。
- 聊天服务器、内存学习 Demo、SQLite 学习 Demo 接入工厂，支持 `--runtime`；脚本与真实模式独立于引擎选择。只读 API 无需模型。
- `langchain:compare` 为每个引擎创建独立临时数据库与本地 HTTP 服务，结束清理。开始 → 继续展示 → 追问 → 作答并完成 → 继续展示的保存状态一致。
- 离线模型是框架 BaseChatModel 子类，复用固定脚本意图；真实 createAgent、受控工具和 SQLite 均参与。不是只修改测试中的引擎名称。

## 实际运行

| 命令 / 场景 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run format:check` | 通过 |
| `npm test` | **167/167 通过**，无跳过；M2 基线 140 项，本阶段新增 27 项运行检查 |
| `npm run langchain:basics` | 通过，展示 human → ai/tool_calls → tool → ai，以及节点 updates |
| `npm run langchain:compare` | 通过，两引擎业务事实、API 状态与工具顺序一致 |
| 内存 / SQLite CLI，manual 和 langchain | 自动化子进程分别运行 `--auto` / `auto`，均完成；日志确认选中引擎 |
| 路由、学习、追问中的停止 | 通过，迟到结果不写入；已提交成果仍可读取 |
| 评价后失败 → 重试 | 两引擎通过，复用原答案与评价、不重复路由/评价，唯一直接后继及幂等重放保持 |
| 子进程强制退出恢复 | 两引擎均在 router、submit_evaluation、save_step、stopping 四处注入；重启核对保存成果，不自动重放模型 |
| 原文、重复请求、来源关联、历史引用 | 通过；空白/Emoji 原答案不变，发布新版本并只读重启后旧消息引用不变 |
| 无证据 | 两引擎返回 no_evidence，不捏造学习步骤和引用 |
| 真实供应商调用 | **未执行**，不能记作连通性或教学效果通过 |

本轮离线对照实际输出：两个引擎各 16 次模型调用（包括路由/追问）；进入学习引擎两次，分别 3、7 轮，最终完成会话并生成复习安排。轮次是该脚本和预算下的观测值，不是正式 API 保证。历史整组裁剪后脚本可能再次提出检索/评价，工具尝试次数不等于事务保存次数；幂等行为另有检查。

测试运行器及强制退出场景需要创建子进程。首次受限沙箱报 spawn EPERM，获得执行权限后完成上述完整回归；这不计为业务用例失败。

## 版本与边界

实际直接依赖：langchain 1.5.10、@langchain/core 1.2.9、@langchain/openai 1.5.11、zod 4.5.4；Node.js 22.x、TypeScript NodeNext。未新增依赖，package-lock 保持原锁定版本。

脚本模型不会依据工具文本自行推理，不能用固定回答评估模型能力。M2 已有受控 HTTP/SSE 供应商协议测试；本轮没有访问真实供应商。可显式运行 `npm run langchain:compare -- --real`，要求配置指定的环境凭据，可能产生模型费用，仍使用临时数据库；真实输出不做固定文本/轮次一致性断言。

现有 `npm run chat:acceptance` 的接受/生命周期场景已按两引擎运行；其旧 `--real` 冒烟入口仍直接注入手写 Model，要验证 LangChain 真实链路请使用 `langchain:compare -- --real` 或选中 langchain 后运行 `chat:serve -- --mode real`。最小 `agent:demo` 原理脚本保留手写演示定位。

没有新增持久化框架 checkpoint、热切换、多 Agent 或自动引擎回退。单数据库单聊天进程约束不变，HarmonyOS 工程未修改。学习材料见 [LangChain 跟读](../learning/langchain-agent.md)。
