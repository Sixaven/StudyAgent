# UI Milestone 1 实施与验收记录

2026-09-06。UI 工程：`D:/Harmony/Project/StudyAgent`。已初始化独立 Git 仓库，分支 `codex/ui-milestone-1`，提交 `3b16ede`（`feat(ui): initialize HarmonyOS chat milestone 1`），提交后工作区干净。

## 实施结果

- UI-CORE-01：正式消息、来源、任务快照、四种事件及 ChatService 契约；固定样例、可控模拟服务、集中依赖组装；开发文档已保存。协议细节已获 Agent 确认，UI 错误详情、转换与样例已同步，该清单项已勾选。
- UI-STATE-01：V2 可观察状态、草稿、待确认项、正式消息归并、初次加载及失败重试。按 messageId 去重、sequence 排序，保留原始归属；未核对活跃任务前禁止发送。
- UI-VIEW-01：原生持续聊天页、用户气泡、明暗主题、列表和输入框、状态提示。已按模拟器结果修复键盘默认 OFFSET 导致标题移出屏幕的问题，采用 RESIZE。

M1 的可运行模拟页面已验收；协议补齐后 M1 清单全部完成。发送闭环属于 M2，点击发送暂只提示模拟预览范围并保留草稿；未伪造发送、停止或任务重试成功。没有修改业务层或 Agent 源码，也没有新增需要业务层协商的问题。

## 检查证据

| 检查 | 结果 |
|---|---|
| DevEco CLI build / run | ArkTS 编译、资源编译及 HAP 打包通过；安装、启动成功 |
| DevEco CLI check lint | 0 错误，4 条自定义组件拆分性能建议；保留任务要求的组件职责，未关闭规则 |
| Studio 自带 Hvigor test | 9 项通过，0 失败，0 错误；其中 8 项新状态测试、1 项模板测试 |
| API 20 模拟器 | Mate 70 Pro，HarmonyOS 6.0.0.48；消息、草稿、按钮状态、历史分页、滚动、回到最新及键盘布局已检查 |
| Git | 首次提交已完成；本机配置、依赖、构建、测试和截图产物均被忽略 |

测试覆盖跨页重叠、同正文不同 ID、legacy 空归属、待确认用户消息替换、加载失败重试、活跃任务禁止发送、旧 revision 忽略、失败保留已保存内容、草稿保留及销毁后丢弃加载结果。

设备通过 `devecocli ui layout/text/click/swipe/screenshot` 核验。输入草稿后发送按钮启用；点击模拟发送仍保留草稿；加载早期消息后原用户消息未重复，空归属 legacy 消息可读；键盘展开时标题保持可见，列表可滚动，回到最新按钮可用。

本地证据：

- `D:/Harmony/Project/StudyAgent/entry/.test/default/intermediates/test/coverage_data/test_result.txt`
- `D:/Harmony/Project/StudyAgent/entry/.test/default/outputs/test/reports/index.html`
- `D:/Harmony/Project/StudyAgent/.test/m1-initial.png`
- `D:/Harmony/Project/StudyAgent/.test/m1-keyboard-resize.png`
- 命令与开发说明：`D:/Harmony/Project/StudyAgent/docs/ui-development.md`

## 工具限制与后续

- 用户已确认不需要跨 SDK 兼容性扫描，该项不属于后续待办或验收门槛。本次验证范围为当前 API 20 的构建、lint、测试和模拟器运行。
- CLI emulator list 要求 Studio 6.1.0；使用当前 Studio 自带 Emulator 启动已有 API 20 实例，没有升级 SDK 或新下载镜像。
- 工程尚无签名配置；unsigned HAP 在本次模拟器安装成功，未验收真机签名与发布。
- 尚未接入真实 HTTP/SSE；这不影响 M1 已确认协议的实现验收，真实接口联调留在后续阶段。
- Agent 已确认 processing/searching/saving 为完整公共枚举、停止由 status 表达、可选 error.details.existingTaskId 及各操作 data 结构；无 Agent 待确认项，无业务层改动要求。
- M2–M4 尚未实施；已确认的四项契约结论不重新开放讨论。

## 协议补齐复验

UI 提交 537da10：ServiceError 与错误转换保留后继任务 ID，使用说明和 409 样例已更新。DevEco CLI 构建通过，Lint 0 错误、原有 4 条组件建议；Hypium 共 11 项通过、0 失败、0 错误，包括新增的详情保留与缺省详情回归检查。此次未改页面，不重复设备交互验收。
