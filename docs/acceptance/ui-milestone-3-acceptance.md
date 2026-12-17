# UI Milestone 3 实施与验收记录

2026-09-06。UI 工程：`D:/Harmony/Project/StudyAgent`；分支 `codex/ui-milestone-3`，实现提交 `84428f1`（`feat(ui): implement milestone 3 HTTP and SSE adapters`），提交后 UI 工作区干净。范围为 UI-NET-01、UI-NET-02 的客户端实现；真实 Agent API 连通门槛尚未关闭，M4 未执行。

## 实现结果

- HTTP：RcpTransport 按 API 20 SDK 使用独立 Session、超时、取消和释放；ChatApi 覆盖聊天读取、分页、发送、请求/任务查询及停止/重试的协议方法。页面停止/重试交互仍留在 M4。
- 响应校验：ResponseValidation 共用于 HTTP/SSE，校验 envelope、ID、枚举、安全整数、时间、正式消息和引用定位。保留 legacy/local 空归属及结构化冲突详情；任务 failed 和 HTTP 请求失败分开，202 允许已终止快照。非法写响应保持接受未知，不隐式重发 POST。
- SSE：增量 UTF-8、BOM、CRLF/LF/CR、多行 data、心跳和有界缓冲；仅映射四种首版事件。连接内 ID 去重、缺口重建一次新快照订阅、代次隔离迟到回调；重连保留任务身份和最高已观察版本。未知事件忽略，已知事件非法进入核对，EOF 不表示完成。
- 状态：正式消息独立幂等合并；保存事件携带的更高 taskRevision 阻止旧快照回退。不同任务不比较 revision；断流保留成果和草稿、维持发送限制。
- 配置：ChatConfig 显式选择 fake/real；默认 fake、空地址，不提交临时联调地址或密钥。增加 INTERNET 权限，页面显示通信模式，不会因故障回退到模拟结果。

新增 ResponseValidation、ProtocolTransport 测试辅助及本地协议服务器属于本阶段实际需要，已同步文件工作清单。未修改 Agent 或业务源码。

## 检查证据

| 检查 | 结果 |
|---|---|
| API 20 ArkTS build | 编译、资源处理与 HAP 打包通过 |
| Code Linter | 0 错误，保留原有 6 条组件拆分建议 |
| Hvigor / Hypium | 51 项通过，0 失败/错误；原有 26 项 + M3 25 项 |
| 真实 RCP + 协议替身 | API 20 模拟器读取聊天、发送接受、SSE 完整中文/emoji 回复及终态通过 |
| 保存后 EOF | 完整回复仍可读；页面显示“正在确认上次处理结果…”和断线说明，不按 EOF 解锁发送 |
| 真实 Agent HTTP/API | 未执行：规划库源码和启动脚本尚未提供契约中的公开聊天 HTTP/SSE 入口 |

自动化检查覆盖拒绝详情、非法 JSON/envelope/字段/身份、任务失败但 HTTP 成功、终态接受响应、未知 POST 不自动重试、游标编码、UTF-8 分字节与非法编码、跨块与同块多帧、缓冲上界、未知事件、直接终态快照、重复事件、缺口与旧连接回调、重连后旧终态、保存后失败及断流状态。

设备为已有 Mate 70 Pro / HarmonyOS 6.0.0.48（API 20）。检查对端是 UI 工程的 `scripts/testing/chat-protocol-server.mjs`，明确标注为协议替身，没有模型、Agent、业务规则或 SQLite。它仅监听主机 127.0.0.1:8787；通过 hdc 显式反向端口转发后，临时 real 配置使用 `http://127.0.0.1:8787/api/v1`，不将设备 localhost 默认解释为开发电脑。

运行 normal 场景后，服务端记录 GET /chat、POST /chat/messages 和 GET /tasks/{id}/events；页面显示完整“中文与 emoji 😀 已完整保存。”并恢复发送入口。eof 场景在保存事件后直接结束连接，页面保留内容并进入 checking。截图在 UI 工程 Git 忽略目录 `.test/m3-rcp-completed.png`、`.test/m3-rcp-eof.png`；Hypium 结果在 `entry/.test/default/intermediates/test/coverage_data/test_result.txt`。

设备检查结束恢复默认模拟配置。运行命令、固定协议场景、超时与缓冲上界见 UI 工程 `docs/ui-development.md` 的 M3 章节。未执行跨 SDK 兼容性扫描；未声称覆盖真机、真实 Agent 或持久化异常闭环。

## 剩余门槛与对接方

需要 Agent 层交付契约 v0.3 的真实聊天读取/接受/查询、SSE 初始快照/消息保存/公开终态接口及启动方式，再复核真实连通。现有 Agent M4 的持久学习集成不能替代这一接口交付。

本次没有新增需要 UI 与业务层直接协商的问题。停止收尾、请求核对重发、失败重试、前后台生命周期与持久恢复，以及真实 SQLite 完整联调，继续按 M4 执行，不以本次协议替身通过代替。
