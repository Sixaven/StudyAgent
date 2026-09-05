# Milestone 5 验收记录

日期：2026-09-05。BIZ-INT-01 已完成。

阶段目标：真实来源发布 → Evidence 检索 → 学习步骤绑定 → 评价及原子结算 → 资料版本更新 → 重启后回顾旧引用。

## 实现结果

- 三个业务模块提供公开出口，区分学习/查询能力与采集/发布管理能力。
- openBusinessSystem 共用数据库连接并组装学习、知识、采集能力；支持时钟、标识、检索事件与 HTTP 等注入，不要求调用方协调事务。
- ReferenceService 按明确资料版本与切块校验引用内容、来源元数据及原文区间。伪造引用拒绝且不保存步骤；最多 5 条引用。
- ContextService 提供按用户、会话和分页范围读取历史引用快照，不通过当前版本重新组装。
- 异步关闭取消并等待进行中的采集最终记录完成，再关闭连接；重复关闭安全，新采集被拒绝。
- 新增组合演示、本地和真实验收入口及业务层使用说明。

## 验证结果

| 验证 | 结果 |
|---|---|
| npm test | TypeScript 构建及全部 35 项测试通过，包含新增 3 项业务层集成测试 |
| npm run business:demo | 本地固定资料、引用校验、学习结算、版本切换和重启回顾通过 |
| npm run business:acceptance | 真实官方 Release 采集并完成学习引用闭环，通过 |

最终真实验收输出：

- mode：real-release-with-local-version-simulation。
- 来源：[OpenAI Agents Python v0.22.0](https://github.com/openai/openai-agents-python/releases/tag/v0.22.0)。
- sessionId：c77bd725-ac7e-4a84-b45f-58455c8b1d31。
- 原版本：doc_ad484c9df5137052918a322b170bad444d191354dabf1b4e5904ae73348e1bad。
- 新版本：doc_68518cf745095c4d771791491352b452bc345c1f9afaf9b0dde159f4e33095c3。
- 掌握度从 0 到 1，生成下一次复习；重放完成请求得到原结果。
- 新版只在隔离数据库中模拟，追加内容明确标注 Local simulation；没有修改上游，也不声称这是官方实际更新。
- 修改文本、切块 ID 或原文区间的引用被拒绝；其他用户不能读取该会话引用。
- 关闭重开后原步骤引用逐字段一致，原文仍可按旧版本读取，当前全文检索不返回旧版本。

本次真实演示保留目录：`C:\Users\K\AppData\Local\Temp\studyagent-business-demo-DGbo4w`。这些临时运行资料不进入 Git。

## 边界与限制

- 学习题目与评价使用结构化演示输入，没有实现 Agent 或 UI。
- 集成入口验证引用确实属于已发布资料；当前任务是否检索过该引用由后续 Agent 工具层校验。
- 旧 openBusiness 独立学习入口保留结构校验，完整来源校验使用 openBusinessSystem。
- 真实网络验收只覆盖指定 Release 来源，其他来源的网络限制沿用 Milestone 4 记录。
- SQLite 的实验性提示仍存在；没有更换技术栈。

使用方式见 [业务层使用说明](../business-layer-usage.md)。
