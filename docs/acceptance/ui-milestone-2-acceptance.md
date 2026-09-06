# UI Milestone 2 实施与验收记录

2026-09-06。UI 工程：`D:/Harmony/Project/StudyAgent`；分支 `codex/ui-milestone-2`，实现提交 `102c058`（`feat(ui): complete milestone 2 simulated chat interactions`），提交后工作区干净。本次保留执行期间同步的 M1 协议确认提交 `537da10`，没有修改业务层或 Agent 源码。

## 实施结果

- UI-VIEW-02：助手 Markdown 的原生标题、段落、列表、强调、链接及代码块；用户消息保持普通文本。代码保留缩进、使用等宽字体、支持长行横向阅读与超过 8 行展开。组件按正式消息 ID 保持阅读状态。
- UI-SOURCE-01：消息级来源入口、底部弹层、原文地址、来源类型、发布日期与可选证据片段。日期为空显示未知，引用使用消息原快照，不检索或改绑。正文链接与来源链接共用 http/https 检查和系统打开逻辑。
- UI-SEND-01：Unicode 码点校验、原文与 requestId 固定、待确认转正式、可编辑下一条草稿、禁止并发发送；保存事件立即展示完整成果，失败保留成果，终态结束等待。覆盖接受前拒绝、未知结果与迟到响应，不覆盖用户后续编辑。

采用最小原生 Markdown 子集，没有新增包依赖；`entry/oh-package.json5` 与锁文件保持原样。复杂嵌套行内格式、表格、图片及 HTML 不作完整语法解释，保留可读文字；不执行 HTML、脚本或代码。组件选型与支持范围详见 UI 工程 `docs/ui-development.md`。

新增文件按职责拆出 MarkdownParser、InputText、FakeReplies 和内容检查；MessageList 传递来源与链接错误回调，ChatService 回调改为 ArkTS 所需的显式函数属性，未改变双方确认的公共协议。

## 检查证据

| 检查 | 结果 |
|---|---|
| API 20 ArkTS build | 编译、资源处理与 HAP 打包通过 |
| Code Linter | 0 错误、6 条组件拆分建议；保留清单要求的组件边界，未关闭规则 |
| Hvigor / Hypium | 26 项通过、0 失败、0 错误；M1 原有 11 项与 M2 新增 15 项 |
| API 20 模拟器 | 安装、启动、发送、完整 Markdown、代码展开与横向滚动、返回最新、来源弹层、证据展开、键盘布局均已检查 |
| 外部原文 | 系统显示“暂无可用打开方式”，应用显示失败说明；没有声称浏览器成功打开 |

自动化检查覆盖中文/emoji 与 2000 码点边界、空白拒绝、原文保留、双击发送、明确拒绝/接受未知、后续草稿及主动清空、澄清/无证据、讲解后题目、部分成果后失败、重复保存事件、同步终态快照、已终止的发送响应、卸载后迟到响应、断流保持发送限制、Markdown 降级及非 Web 链接拒绝。

本地生成证据（Git 忽略）：

- `D:/Harmony/Project/StudyAgent/entry/.test/default/intermediates/test/coverage_data/test_result.txt`
- `D:/Harmony/Project/StudyAgent/entry/.test/default/outputs/test/reports/index.html`
- `D:/Harmony/Project/StudyAgent/.test/m2-sources.png`
- `D:/Harmony/Project/StudyAgent/.test/m2-code-expanded.png`
- `D:/Harmony/Project/StudyAgent/.test/m2-code-horizontal.png`
- `D:/Harmony/Project/StudyAgent/.test/m2-open-source.png`

## 范围与后续

M2 使用同一 ChatService 的模拟实现，固定场景由开发配置选择，不识别用户意图、不编排业务学习动作。真实 HTTP/SSE 在 M3；停止、网络重发、业务重试和启动/持久恢复在 M4。本次没有新增需要业务层协商的问题。

原文成功打开仍需在装有可用浏览器的设备复核；真机、多窗口与长时间运行不属于本次已验证范围。按用户约定不执行跨 SDK 兼容性扫描。
