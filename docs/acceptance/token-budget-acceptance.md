# Token 预算实施验收

## M1 — 本地分词与共用预算

2026-10-07。按 TDD 先写计量边界、参考和资源故障检查，首次运行 5 项失败；接入实现后通过。

- 固定依赖 @huggingface/tokenizers 0.2.0，无模型权重、启动下载或子进程计量。
- 固定资源与 MIT 许可随仓库交付，revision/hash 见 manifest。tokenizer:prepare 仅校验本地资源。
- 独立 Rust tokenizers Python 0.22.2 生成 6 组 token IDs 和完整工具轮次计数 122，JS 实现对照成功。
- 模板为 visible-fields-v1-approximate：内容、工具定义、调用参数/ID/结果分别分词，8 token/消息、3 token/生成前缀。保留 1024 协议余量；不声称等于供应商完整私有模板或计费用量。
- 共用预算 token 路径不再加 64 字节/消息；等于阈值接受、超过 1 token 拒绝；显式旧 estimate 路径保留，双计量输入拒绝。
- 原 Runtime、证据选择及诊断透传无需重写。新增 token 完整证据选择检查，保留原文与工具配对。
- typecheck、format:check 通过；首次全量 381/381 通过。补齐独立完整请求与 token 证据测试后再运行结果见下文。
- 当前 M1 不切换生产入口；M2 接入。未运行真实付费模型，未评估教学质量。

补齐后全量测试 382/382 通过。
