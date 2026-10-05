# F08/F09 UI 流式实施记录

2026-10-05。UI 工程：`D:/Harmony/Project/StudyAgent`。对应 [任务清单](./ui-streaming-tasks.md) 的 2 个 Milestone、4 个 Task，均已交付并检查。

## 交付结果

F08 保持预览和正式消息分离，按任务身份、持久版本和流版本归并累计全文；支持多预览排序、旧快照补正式成果、丢弃防复活、终态流版本归零，以及提交关联在任务边界释放。正式保存始终按 messageId 去重，关联仅来自 committedDraftId。

F09 使用独立 ReplyPreviewItem，不构造假的 ChatMessage。PreviewRefresh 每约 100 ms 交付最新展示文本，新增、保存、丢弃、冻结及终态立即刷新。ReplyPresentationState 按 taskId/draftId 保存预览代码状态，明确提交后转移到正式 messageId，重复事件不再次转移。

设备检查发现，稳定 key 下替换普通对象会留下旧正文；现改为保留 V2 可观察的预览、Markdown 块和行内片段身份，更新其字段。MarkdownParser 原有流式前缀降级可满足要求，增加检查后复用，没有扩大语法范围。历史分页在布局结束后按实际可见消息补偿位移，组件销毁或返回最新后不执行迟到补偿。

## 实际检查

| 检查 | 结果与范围 |
| --- | --- |
| 实际 UI 工程 Hypium | 118 项，0 失败、0 错误；包含新增预览检查和既有协议、停止、恢复检查 |
| API 20 构建 | 实际工程 default 主 HAP、ohosTest HAP 均通过 |
| CodeLinter | 按工程 code-linter.json5 扫描主源码，报告为空；日志确认 0 错误、0 警告、0 建议 |
| API 20 设备检查 | 已有 Mate 70 Pro / HarmonyOS 6.0.0.48 模拟器，5 项通过，0 失败、0 错误 |

设备检查在源码一致的隔离副本中明确启用 fake 配置和 `-s previewMock true`。3 项 PreviewView 覆盖保存前的多预览、累计正文、正式替换与代码展开转移、丢弃和替换稿、正式来源入口，以及上滑阅读、分页前后锚点、实际键盘 RESIZE、返回最新后继续跟随。另保留原 Ability 和 ChatFlow 两项。没有启动真实 API、SQLite 或模型，本次结果不作为 F14 联合验收。

实际工程的 ChatConfig.ets 保持原有 real 配置，SHA256 与合并前一致。设备验收后已安装实际工程配置的主包和测试包，未启动在线应用。ohosTest 辅助函数仍有 SDK 的可抛异常提示；执行异常交由 Hypium 报告，本轮没有运行失败。

结果保存在 UI 工程 `.test/ui-streaming/`：`hypium-result.txt`、`preview-device.log`、两个 `assembleHap-*.log`、`code-linter.json` 和 `merged-hashes.json`。该目录为本地检查产物。

## 并行改动的处理

同一工程此前已包含另一会话的一版预览气泡与代码状态管理，本轮先在隔离副本完成差异核对和设备检查，再按哈希确认真实文件没有继续变化后合并。

- 保留 F06 已有公共类型、事件校验、SSE 解析和传输实现，没有修改这些文件。
- 完整保留 ViewModel 的 stoppingTaskId 停止锁、load 恢复锁、holdStop 状态保持、停止中冻结，以及 processing 事件门禁；没有增加停止、重试或恢复编排。
- 保留同 key 更新需要的 Repeat，并补上可观察展示对象；将原先的预览 ChatMessage 和长期 draft 展示身份改为独立预览及一次性显式转移。
- 保留 FakeReplies 的明确 ReplyPreview 返回类型、两份 streaming 检查中新加的持久版本和停止冻结断言。原生 SDK 单测 UUID 替身会返回固定值，因此两份既有检查改用 RecoverySupport.createModel 注入唯一测试编号，未放宽断言。
- README、业务层、Agent 层及现有 real 配置均保留。本轮没有新增需要业务层或 Agent 层协商的公开契约问题。

合并前 17 个已有文件的原始副本仍保存在本机临时目录 `studyagent-ui-f08-f09-bb91fde00a464553beb9a715d84d039e/merge-backup/`；本轮共合并 17 个已有文件和 8 个新文件。

## 本机资源工具环境

SDK 的 restool 直接启动仍会遇到 image transcoder DLL 加载失败。此次使用同一 API 20 的原始 restool，在临时目录放置其已有 DLL 依赖，并仅在检查进程中重定向该工具的启动位置；未修改 SDK、系统设置或工程构建配置。这解决了资源编译阻断，后续 ArkTS、Hypium 和设备检查都实际执行。

本次临时检查入口：

`C:/Users/K/AppData/Local/Temp/studyagent-ui-f08-f09-bb91fde00a464553beb9a715d84d039e/run-hvigor.ps1`

示例：

```powershell
& 'C:/Users/K/AppData/Local/Temp/studyagent-ui-f08-f09-bb91fde00a464553beb9a715d84d039e/run-hvigor.ps1' -ProjectRoot 'D:/Harmony/Project/StudyAgent' -BuildTask test
```

临时目录被清理后需要重新建立这一工具副本，或修复本机 SDK 的 DLL 加载环境。工程原有 Hvigor 命令和 API 20 目标保持不变。
