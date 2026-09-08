# 基础教材与主题覆盖：M2 开发验收记录

2026-09-09（北京时间）。范围为业务问题清单 Milestone B：BIZ-MATERIAL-01、BIZ-COVERAGE-01、BIZ-LEARNING-VERIFY-01。

## 结论

开发交付完成；离线检查、真实官方资料采集，以及真实资料 + 脚本模型的 HTTP 学习入口和重启恢复通过。真实模型教学验收未完成：当前环境缺少 DEEPSEEK_API_KEY，live 入口明确报错，不自动降级。因此不宣布完整真实教学验收通过。

未修改现有运行库、未调用真实付费模型、未调整 Agent 的轮数限制或学习状态规则。没有修改旧数据库迁移，也未增加新的资料存储系统。

## 检查与证据

- `npm run typecheck`：通过。
- `npm run format:check`：通过。
- `npm test`：188/188 通过（原 181 项 + 新增 7 项），包括主题/教材独立缺失、无匹配、索引不可用、错误教材命中、页面白名单、分页、取消、失败重试、重复采集、更新后的旧引用保留和重启恢复。
- `npm run learning:materials`：默认离线入口；初次受沙箱子进程限制，放行后执行。过程中曾发现测试把“正文无关”误等同于“检索必然无匹配”，已修正为单独检查 no_match 与内容待复核，最终结果以完整回归为准。
- `node dist/scripts/acceptance/learning/materials.js --mode sources`：通过；只采集两个显式基础来源，通过真实本地 HTTP 为 Agent/MCP 分别保存正式问题、引用和用户消息，并关闭后重开读取同一消息 ID、主题和证据。
- `node dist/scripts/acceptance/learning/materials.js --mode live`：未进入采集或模型调用，因缺少模型密钥报错；不计为成功验收。

最后一次 sources 隔离目录：`C:\Users\K\AppData\Local\Temp\study-materials-acceptance-Krk8YL`。该目录保留用于本机复核，不随 Git 提交，也不是项目默认运行库。

采集 runId：`a04a5e88-a2ad-45db-a664-3510889ab748`。两个来源各发布 1 个版本，MCP 首次网络失败后有限重试成功；没有跳过网络故障伪造成功。

| 主题 | 外部 taskId | 结果 |
| --- | --- | --- |
| Agent | 86b03d9e-6e19-4c8f-af9a-46cd6ef64630 | completed；脚本模型 |
| MCP | bac66e6c-4f90-4dee-9e35-7aa86c146c0e | completed；脚本模型 |

## 教材与内容复核范围

来源：[LangChain Agents](https://docs.langchain.com/oss/python/langchain/agents)、[MCP Architecture overview](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture)，抓取配置使用对应 Markdown 页面；不抓整站，未知发布日期保存 null。

初次资料版本（重复下载若上游改动可能不同）：

- Agent：`doc_710db76afa1882e2019425a29130737ef5b8ddd389568fe9b9640b80e4f0265a`。
- MCP：`doc_7f954b0458d867c33960913ee4584b332aed4d0043e9087208017afa03188d19`。

本次助手查看了实际检索证据正文：Agent 引言能支持模型/工具循环与周边执行组织的基础概念；MCP Participants 解释三类参与者及连接关系，Primitives 解释三种能力与发现/调用方式。不把这些片段推广为完整课程覆盖或真实模型回答质量证明。

初始 agent-context 查询偏向代码示例，初始 mcp-primitives 查询偏向协议发现报文，并未充分返回概念定义。因此根据实际结果调整了配置中的诊断选词，保留原业务检索算法；MCP 核心要点改为文档实际涉及的能力发现与调用，不要求外部协议文档证明本项目的学习结算规则。最终四个诊断查询均返回预期教材证据，但报告始终为 needs_content_review，未自动写入“教学通过”。

## 已知边界

- 诊断查询为维护者选定的少量英文术语，不保证任意中文、省略或多轮问题都能覆盖；自然语言查询质量仍需 Agent 层实测。
- 正文保留文档的 Markdown/MDX 和代码示例；没有新增通用 MDX 渲染器。命中来源正确也可能片段不够好，需结合 requiredPoints 阅读正文判断不足。
- 首批两页只覆盖所列基础概念，不覆盖全部 AI 工程；MCP URL 固定文档版本，升级需维护者明确更新。
- 同一页面重新发现会沿用现有入队逻辑；原内容哈希去重和版本发布事务负责 unchanged/new version，不新增消息队列。
- 真实模型验收需配置密钥后运行 live 模式；如发生路由或 round_limit 问题，保留隔离数据并记录，不能通过自动重试掩盖。
