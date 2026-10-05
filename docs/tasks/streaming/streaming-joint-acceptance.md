# 流式回复联合验收记录

2026-10-05。本会话负责跨层任务的实现、联调和收尾；UI 文件路径不表示转交其他会话。

## 检查边界

- 后端自动化回归：346/346，通过类型与格式检查。
- 已有 UI Hypium：118/118；已有 fake 展示设备检查：5/5。本次核对原日志。
- 本次新增 StreamingReal 设备检查使用实际 UI、RcpTransport、HTTP/SSE、双引擎模型适配与隔离 SQLite。供应商由受控慢脚本模拟，在完整 ModelAction 返回及业务保存之前发送原始片段，并在部分正文阶段保留约 6 秒暂停窗口供原生 UI 查询等待布局稳定。
- 真实供应商冒烟使用项目 .env.local 中的凭证和 deepseek-v4-flash；两种引擎分别检查学习正文与独立追问，实际调用供应商。资料是明确标注的本地模拟资料，这些检查不代表真实资料采集或教学质量验收。
- 本次增加的是验收脚本和测试入口，没有修改产品的学习规则、数据库 schema 或模型配置。

## 真实模型冒烟

| 引擎 | 场景 | 预览事件 | 精确保存关联 | 首片延迟 | 总耗时 |
| --- | --- | --- | --- | --- | --- |
| manual | 学习正文 | 31 | 2 | 3356 ms | 7880 ms |
| manual | 独立追问 | 4 | 1 | 1276 ms | 1885 ms |
| langchain | 学习正文 | 17 | 1 | 3227 ms | 7027 ms |
| langchain | 独立追问 | 1 | 1 | 1069 ms | 1255 ms |

4 项均完成。首次预览为部分正文，先于对应的 message_saved 到达，committedDraftId 与正式 messageId 对应；终态预览为空。这里的延迟只记录本次调用，不是性能承诺。

## 设备检查

API 20 / Mate 70 Pro / HarmonyOS 6.0.0.48 模拟器：两种引擎均通过，0 失败、0 错误。

| 引擎 | 最终设备结果 | 本次总耗时 |
| --- | --- | --- |
| manual | 2/2 | 81736 ms |
| langchain | 2/2 | 82442 ms |

StreamingReal 的两个综合检查覆盖：

1. 保存前部分正文、真实组件展示与累计更新；断开 RCP 观察后服务端继续执行，重新加载从快照恢复；反馈保存后供应商失败、重试复用原用户消息与反馈；停止收尾和重新读取不残留预览。
2. 强制终止本次创建的临时后端并使用相同 SQLite 重启；设备核对 server_restarted，清除未保存内容，不自动重放生成；再关闭并重新启动真实 EntryAbility，从服务端恢复相同消息身份，预览保持为空。

## 复跑入口

后端先执行 npm run build。慢服务及设备验收均使用独立临时目录，不连接开发中的业务数据库。

```powershell
# 真实供应商冒烟，密钥不写入命令参数和检查日志
node --env-file=.env.local dist/scripts/acceptance/streaming/real-smoke.js

# 主包、ohosTest 包已按当前源码构建后，分别执行设备闭环
& scripts/acceptance/streaming/device.ps1 -Engine manual
& scripts/acceptance/streaming/device.ps1 -Engine langchain

# 单独启动慢模型后端
node dist/scripts/acceptance/streaming/server.js --dir C:/Temp/study-stream-check --engine manual --fail-summary
```

设备入口明确传 streamingReal / streamingRestart 开关，不纳入默认离线 Hypium。UI 配置需要 real 模式和模拟器可访问的 http://127.0.0.1:3000/api/v1；hdc 反向转发由验收编排建立。后端关闭自己的临时服务，保留独立数据库和 device.log 作为本地检查产物。UI 构建沿用 ui-streaming-implementation.md 记录的临时 restool 环境，未改全局 SDK。

本地日志归档在 var/streaming-acceptance/，属于忽略的运行产物。源入口在 scripts/acceptance/streaming/ 和独立 UI 工程 entry/src/ohosTest/ets/test/StreamingReal.test.ets。



## 完成状态与归档

F14 联合验收完成，本会话负责的跨层任务清单已同步勾选。最终日志：real-smoke.log、device-manual.log、device-langchain.log、backend-regression.log、ui-test-build.log。

设备数据库与详细输出目录：

- manual：C:/Users/K/AppData/Local/Temp/studyagent-stream-device-manual-e9d141e6c67d40dc9003218caff07776
- langchain：C:/Users/K/AppData/Local/Temp/studyagent-stream-device-langchain-fbd8f4077f4d4faeb524b0d0409fabaf

本次排除的早期设备检查失败包括 Ability 初始化时序、默认 5 秒测试超时、把默认时长说明误算成教学正文，以及原生 UI 查询等到生成结束后再查找已消失的预览。这些问题通过修正验收时序、断言和供应商暂停窗口解决；没有为让测试通过改写产品业务或放宽正式成果断言。

最终测试包按当前实际 UI 工程构建，ChatConfig.ets 的 SHA256 保持 3DC2963D7B2F8482827F8073F1902464B6951F4A34333AF1DFA4B9B5414ADC1F，real 模式与地址未改。临时后端均已关闭，验收专用端口转发清理；保留测试源码和隔离数据库作为可复跑证据。
