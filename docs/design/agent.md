# 跟着一次工具调用读懂 Agent

在仓库根目录运行以下命令。首次运行前按[快速开始](../../README.md)安装依赖。示例默认使用脚本模型，无需密钥。

| 命令 | 观察什么 |
| --- | --- |
| `npm run agent:demo` | 模型提出工具调用，程序执行并把结果交回模型 |
| `npm run agent:learning -- --auto` | 内存中走完讲解、出题、作答和评价 |
| `npm run agent:persistent -- auto` | 固定资料经真实 SQLite 检索、引用和结算，检查重复答案与冲突 |

## 第一次运行看什么

打开[演示入口](../../scripts/demo/agent/agent-demo.ts)，对照日志跟读三个步骤。

1. [执行循环](../../src/agent/runtime/runtime.ts)组装模型能看到的消息和工具。观察输入预算以及哪些历史被保留。
2. 模型返回工具名和参数。[工具注册表](../../src/agent/tools/tools.ts)按当前动作检查权限和参数，从可信上下文取得用户、会话等身份。工具结果通过调用 ID 与请求配对，供下一轮使用。
3. 查看终止原因。普通演示返回 `completed` 只说明循环完成。学习任务还要检查保存结果，例如待答题已经落库，就可以结束本轮，无须再问模型一次。

再运行 `npm run agent:demo -- --scenario repeat`，观察重复调用怎样触发 `repeated_call`。换成 `cancel` 看取消，换成 `budget` 看长历史如何被裁剪。

## 验证重启后能否恢复

以下命令分次启动进程。把占位符换成上一步输出的标识，同一组练习使用同一目录。

```sh
npm run agent:persistent -- init
npm run agent:persistent -- start Agent
npm run agent:persistent -- resume SESSION_ID
npm run agent:persistent -- answer SESSION_ID STEP_ID "我的答案"
npm run agent:persistent -- show SESSION_ID
```

默认数据在 `var/agent-m4-demo/`，可为每条命令追加相同的 `--dir`。重复提交原答案应复用结果，换成不同答案应报告冲突。用 `update 2` 发布模拟新版本，再用 `show` 核对旧引用是否仍指向原文。

最小演示固定使用手写循环。学习和持久化示例支持[双引擎对照](langchain.md)。接入真实模型前先看[配置与资料准备](chat.md)，脚本评价仅用于验证流程。[历史验收](../acceptance/agent.md)
