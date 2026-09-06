# 聊天 API 使用说明

2026-09-06：M5 已实现真实 SQLite 读取与查询。发送、SSE、停止、重试和启动恢复核对尚未实现，不能将本阶段视为完整聊天服务。协议字段依据 [UI/API v0.3](tasks/ui/ui-api-contract-draft.md)。

## 启动与关闭

使用项目要求的 Node.js 22.17+（22.x）：

```powershell
npm run chat:serve
npm run chat:serve -- --host 127.0.0.1 --port 3001 --user alice --dir var/chat-api-alice
```

默认地址 `http://127.0.0.1:3000`，用户 `local-user`，独立数据库 `var/chat-api/studyagent.sqlite`，原始文件目录 `var/chat-api/raw`。`--dir` 显式选择包含 `studyagent.sqlite` 的数据目录；启动日志打印实际数据库与用户。不要把空的默认库误当作旧演示数据丢失；读取旧库需要选择其目录和原 userId。

入口复用业务组装、迁移和连接关闭流程。首次读取会建立该用户的聊天容器，业务组装可能执行已有历史消息补齐。M5 不调用模型，不需要模型凭据，也不提供脚本假回复。Ctrl+C 先停止 HTTP 接收并等待请求关闭，再关闭业务系统。

默认仅允许本机连接。设备联调时显式使用 `--host 0.0.0.0`，设备 base URL 填电脑局域网 IP 和端口；该单用户 Demo 没有身份认证，应只在可信测试网络使用。M5 尚未执行 HarmonyOS 设备联调。

## 已开放接口

所有路径前缀为 `/api/v1`，成功外壳 `{ "data": ... }`，错误外壳 `{ "error": { "code": "...", "message": "..." } }`。

| GET 路径 | data |
|---|---|
| `/chat` | `{ chatId, messages, olderCursor, activeTask, latestTask }`；最新 50 条 |
| `/chat/messages?before={cursor}&limit=50` | `{ messages, olderCursor }`；limit 为 1–100 |
| `/chat/requests/{requestId}` | `{ requestId, kind, task }` |
| `/tasks/{taskId}` | TaskSnapshot 本身 |

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/v1/chat
```

空库返回空消息、空游标和空任务；未知请求/任务返回 404。已知读取路径上的非 GET 返回 405，其余未开放路径返回 404；错误不会包含 SQL 或底层异常。未知、重复查询参数及无效游标返回 400。不接受客户端指定用户。

分页游标绑定 chatId 与稳定 sequence，页内升序排列，取到 `olderCursor=null` 结束。任务成果按原 taskId 的业务 ArtifactLink 读取，保留原消息归属；历史 legacy/local 消息允许 requestId/taskId 为空。引用使用保存时的 Evidence 快照，消息内 citationId 按引用顺序为 c1、c2 等，不生成正文行内引用。previews 固定为空，draftId 固定为 null。

读取不会增加任务 revision。状态、原因、错误或 canRetry 改变时存储递增版本，纯内部 runtimeTaskId/解析目标更新不递增。消息投影与外部任务的后续写入须由 M6 在同一协调流程处理，并同步维护公开快照版本；本阶段无 HTTP 写入口。canRetry 读取已保存值，不代表 M5 已开放重试。

如果发现遗留 running/stopping 记录，CLI 提示“恢复核对未实现，初始化未完成”，原状态仅供诊断，不代表本进程正在执行。M7 完成恢复核对后才可开放相应写入口。

## 验证与代码入口

`npm run typecheck`、`npm run format:check`、`npm test`；新测试位于 `tests/integration/chat-api/reading.test.ts`，使用临时数据库和回环 HTTP，不操作日常数据或调用模型。

- 应用类型与查询：`src/application/chat/`。
- HTTP DTO 与路由：`src/infrastructure/http/chat/`。
- 请求、任务和指针：`src/infrastructure/sqlite/chat-api/` 与迁移 005。
- 服务组装：`src/bootstrap/chat/api.ts`；命令入口：`scripts/operations/chat-server.ts`。

进度见 [任务清单](tasks/agent/chat-api-tasks.md)，证据见 [M5 验收](acceptance/chat-api-milestone-5-acceptance.md)。
