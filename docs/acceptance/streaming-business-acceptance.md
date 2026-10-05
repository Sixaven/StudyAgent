# 流式回复 F07：业务层验收记录

日期：2026-10-04。结论：BIZ-STREAM-01、BIZ-STREAM-02 已完成，F07 的业务保存与成果定位检查通过。

任务范围见 [业务层清单](../tasks/streaming/streaming-response-business-tasks.md)，正式保存约定见 [F07 业务保存说明](../learning/streaming-business-persistence.md)。本次仅实施 BIZ-STREAM-01、BIZ-STREAM-02。

## 实际交付

- 使用文档补充三个完整写入入口的提交边界和正式消息定位方式，明确原操作指纹、评价复用与临时 draftId 的边界。
- 新增 `tests/streaming/business-persistence.test.ts`，共 7 项真实文件 SQLite 检查：同文消息的关系定位、三个写入口最后成果关联写入失败的共同回滚、三个写入口返回后观察失败的读取及重启恢复。
- 复用现有业务写入、成果关系、同步 SQLite 事务和操作日志。

## 2026-10-04 实施检查结果

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 最终通过 |
| `npm run build` | 通过 |
| 独立业务检查编译 | 通过，使用与项目一致的严格类型选项 |
| `node --test`：新增 F07、既有聊天持久化、学习业务三个文件 | 33 项全部通过：新增 7 项、聊天持久化 10 项、学习业务 16 项 |
| 新增检查文件的 Prettier 检查 | 通过 |
| `npm run format:check` | 本次执行未通过，告警均来自并行修改的 Agent 文件；本次新增文件无告警 |

完整业务检查快照涵盖 14 类数据：会话、步骤、学习版本、掌握度、复习、掌握度历史、复习历史、完成结果、学习操作记录、聊天计数器、消息及来源绑定、学习消息关系、成果关系、消息操作记录。最后关联故障前的检查点确认消息及适用的学习状态已变化；异常返回后与此前完整快照一致。此前接受的用户原文、关系和 origin 均保留。

独立回复、步骤、题目和评价使用相同正文时，正式消息仍由精确操作作用域和关系确定；评价反馈未误选原题。解除故障后原输入成功提交，并可重放和重开文件库而不新增成果。提交后调用方观察抛错，消息身份、正文和初始归属保持一致。既有聊天检查同时确认原答案冲突、一次正式反馈、真实引用校验及原版本隔离。

### 检查执行说明

首次全项目类型检查遇到并行 Agent 改动尚未完成，因此先把三个检查文件及动态 worker 入口独立编译到新建 `.f07-check-<随机标识>` 目录，再运行对应 JavaScript，得到上述 33 项结果。动态入口为 `tests/support/complete-worker.ts`；首次独立编译遗漏该 worker，补入后并发结算检查通过。后续全项目类型检查和构建也已通过。

默认沙箱阻止 Node 测试子进程，以及覆盖部分已有 dist 文件；所需测试和项目构建在自动权限审查允许后执行成功。临时编译目录在检查后清理，内容仅为可重新生成的产物。

通常复现入口如下；与本次独立编译后的检查使用同一组源码和选项：

```sh
npm run typecheck
npm run build
node --test dist/tests/streaming/business-persistence.test.js dist/tests/integration/chat-persistence.test.js dist/tests/business/learning.test.js
node node_modules/prettier/bin/prettier.cjs --check tests/streaming/business-persistence.test.ts
```

本次全项目格式告警位于 `src/agent/chat/routing/router.ts`、`src/agent/chat/runner.ts`、`src/agent/chat/tools.ts`、`src/agent/streaming/tool-text-reader.ts`、`src/agent/streaming/write-association.ts`、`src/agent/tools/learning-tools.ts` 和 `tests/agent/streaming/projection.test.ts`。这些并行工作文件未由本次修改或格式化，告警不记为本次文件通过全项目格式检查。

## 2026-10-05 全量复查

按用户要求继续检查当前工作区，实际执行结果如下：

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run format:check` | 通过，全项目无格式告警；上一轮告警已消失 |
| `npm test`（含项目构建） | 通过，346 项全部成功，0 失败、0 跳过 |
| F07 检查在全量入口中的执行 | 7 项全部通过，确认被 npm test 实际执行 |

F07 的正式消息身份、原操作重放、文件库重开、三条保存路径最后关联回滚和提交后观察异常均再次通过。既有聊天持久化、学习结算与历史引用隔离也由本次全量入口执行。

公开业务接口与 F07 使用说明仍一致，未发现需要新增修复或契约扩展的问题。本轮未修改生产代码、检查用例、格式配置或其他层实现；只补充本记录和任务清单的复查结果。全量检查包含其他层的现有用例，其通过属于工作区回归结果，不计作本会话实施了跨层功能。

## 范围与运行环境

检查仅使用独立临时 SQLite 文件和固定输入，不修改正常 var 数据、不调用模型或外部网络。数据库故障注入只作用于检查自身的临时数据库；观察抛错发生在业务调用同步成功返回之后。

本次业务阶段的验收结论仅针对 F07。流式片段生成、预览缓存、SSE、停止、客户端展示及跨层联合验收由各自负责层交付；本记录中的全量回归结果不代表本会话完成了这些功能。现有并行工作区中的其他层改动不计入本次交付。

本次无需修改业务生产代码、数据库结构或返回契约。任务清单、本记录和检查用例已纳入 Git；原本补充在被忽略的业务使用说明中的 F07 约定另存为 `docs/learning/streaming-business-persistence.md` 并纳入版本控制。旧使用说明保持不动，未新增 README 公共导航。
