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

## M2 — 生产入口与最终发送保护

2026-10-07。首次入口测试 3/5 失败；补充非法可见字段与计量故障测试先失败，再实现。最终全量 389/389 通过；typecheck、format:check 通过。

- JSON 配置必须声明 tokenizer，路径相对进程工作目录；生产工厂在创建模型/开放写请求前本地初始化。只读服务器不加载模型配置或资源。
- 工厂、学习、服务和验收/演示脚本共用计量组装。基础设施最多复用 4 个资源实例，不缓存完整用户请求。固定同模型/profile 实例两引擎共享。
- manual/langchain 的 route、follow_up 和两轮 learning 最终 HTTP 输入已捕获：tokens 单位、身份和完整可见字段计数一致，定义/调用/参数/结果全部计入。
- 无 scope 仍使用配置 counter；实际发送输出更大时减少输入余额；profile 不匹配、计量失败、未知字段和非法 tools 不回退。超限 fetch 次数为零。
- SQLite 长教学与评价闭环、停止/重试/重启恢复保留通过。测试模型用受支持别名配模拟 fetch，不发外网请求。
- 增加 .gitattributes 保持资源原始字节，避免 Windows checkout 的 CRLF 转换破坏 hash。
- materials.ts 原有工具上限诊断与计数修改保留，但本次提交仅包含统一计量接入。
- 未启动在线服务或调用付费模型；UI 新单位兼容在 M3 交付。
