# Token 预算实施清单

按原里程碑汇总已交付任务。验证范围见[验收记录](../acceptance/token-budget.md)。

## 阶段 1：本地 Tokenizer 能稳定计量完整模型输入

- [x] AG-TOK-01：验证并交付本地 Tokenizer 适配
- [x] AG-TOK-02：建立统一 Token 预算和报告

## 阶段 2：全部生成入口使用 Token 预算并在发送前统一保护

- [x] AG-TOK-03：接入配置、初始化和统一依赖组装
- [x] AG-TOK-04：对齐三类调用和最终 HTTP 请求计量

## 阶段 3：调试展示兼容新旧单位并完成运行验收

- [x] AG-TOK-05：扩展后端调试预算契约
- [x] AG-TOK-06：控制重复计量成本并核对完整证据选择
- [x] AG-TOK-07：完成整体回归和运行说明

AG-TOK-06 已完成测量。按结果取消可选的 cache.ts，未创建完整请求缓存。UI-TOK-01 见[前端记录](https://github.com/Sixaven/StudyAgentHarmony/blob/main/docs/tasks/token-budget.md)。
