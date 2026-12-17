# 后端文档导航

本目录收录业务层、Agent 和服务接口的开发文档。调试方案另附[接口契约](design/debug-api.md)和[扩展教程](design/debug-extension.md)。

下表按主题列出各阶段文档。横线表示该阶段没有独立文档。新增或整理文档时请参阅[维护规范](conventions.md)。

| 主题 | 问题与需求 | 技术方案 | 任务清单 | 验收结果 |
| --- | --- | --- | --- | --- |
| 学习、知识与采集 | — | [方案](design/business.md) | [清单](tasks/business.md) | [结果](acceptance/business.md) |
| Agent 循环与学习工具 | — | [方案](design/agent.md) | [清单](tasks/agent.md) | [结果](acceptance/agent.md) |
| 持续聊天与恢复 | — | [方案](design/chat.md) | [清单](tasks/chat.md) | [结果](acceptance/chat.md) |
| LangChain 双引擎对照 | — | [方案](design/langchain.md) | [清单](tasks/langchain.md) | [结果](acceptance/langchain.md) |
| 上下文治理 | [问题](issues/context.md) | [方案](design/context.md) | [清单](tasks/context.md) | [结果](acceptance/context.md) |
| 路由与教材覆盖 | [问题](issues/routing.md) | [方案](design/routing.md) | [清单](tasks/routing.md) | [结果](acceptance/routing.md) |
| 流式回复 | — | [方案](design/streaming.md) | [清单](tasks/streaming.md) | [结果](acceptance/streaming.md) |
| 调试与重置 | — | [方案](design/debug.md) | [清单](tasks/debug.md) | [结果](acceptance/debug.md) |
| Token 预算 | — | [方案](design/token-budget.md) | [清单](tasks/token-budget.md) | [结果](acceptance/token-budget.md) |
