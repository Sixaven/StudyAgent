# 持续聊天与恢复验收

2026-09-06。业务 M6 已验证迁移回填、同步事务回滚和成果复用。API M5–M7 从读取、接受消息到停止、重试与重启核对，以下为 v0.3 历史结果。后续见[流式验收](streaming.md)和[重置验收](debug.md)。

| 检查 | 结果 |
| --- | --- |
| npm run typecheck | 通过 |
| npm run format:check | 通过 |
| npm test | 119/119 通过 |
| npm run chat:acceptance | 25/25 通过，脚本模型，真实本地 HTTP/SSE/SQLite |
| 真实模型端到端冒烟 | 未执行；不能据脚本结果判定真实教学质量 |
| HarmonyOS 真机/模拟器连接本服务 | 未执行；UI 任务保持原验收状态 |

测试使用临时数据库；未操作日常数据库或真实采集源。Windows 沙箱限制 Node 创建子进程，测试经允许后在本机运行；未改测试为存储替身来绕过子进程检查。

## 已验证行为

- 读取、分页、接受、原请求查询、任务查询和四种 SSE 事件继续通过。
- 路由准备时 stop 返回 202/stopping，随后 cancelled/user_stop；原停止 requestId 可查询和重放。已完成任务 stop 返回 200，终态与 revision 不变。
- 已保存题目后停止，执行退出后中断学习会话，保留成果；retry 恢复展示相同消息，不重复气泡。
- 评价已存、后续生成失败时，retry 复用原答案与评价，绕过再次路由和再次评价，选择 continue。
- 下一题也已保存时，retry 为 display，不再调用模型，消息保留最初 requestId/taskId。
- 两个新 retry 请求争抢原任务：只创建一个后继，另一个 409/retry_not_allowed，附 existingTaskId。同 retry requestId 重放返回原后继。
- 接受新任务持久撤销旧 canRetry 并递增 revision，旧终态不改变。GET 和 stop 不推进 latestTask。
- 子进程在路由准备、评价提交、题目提交、stopping 未收尾四处强制退出：重新启动按原请求读到 failed/server_restarted、真实成果及可重试状态，不自动调用模型或重写成果。
- 正常 close 可结束忽略 AbortSignal 的模型等待，先提交 server_shutdown 再关闭数据库；重启无需再核对该任务。

## 交付与边界

`npm run chat:serve -- --mode script --dir var/chat-api-script` 启动完整脚本模式服务，默认 127.0.0.1:3000。连接电脑局域网 IP 前显式指定 `--host 0.0.0.0`。stop/retry 正文只接受 requestId，data 直接是 TaskSnapshot。

`npm run chat:acceptance` 运行全部本地 HTTP 协议/故障检查。`--real` 是单独的真实模型回复冒烟，使用临时模拟资料；缺少凭据报告未执行、退出码 2，不进入 npm test。设备是否正确展示和处理所有场景由 UI 实测，未代勾 UI-NET、UI-CTRL、UI-REC 或 UI-INT。

保持单用户、单进程数据库所有权。没有确认路由、目标会话缺失、开始会话尚未保存目标 ID 时 canRetry=false；保留输入，不推测目标。CLI 关闭有 10 秒最后期限，超时强制退出后由下次启动核对，不声称超时路径已正常收尾。测试验证正常关闭和强制退出恢复，没有等待真实故障触发 10 秒兜底。
