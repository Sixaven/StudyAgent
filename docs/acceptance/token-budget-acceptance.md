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

## M3 — 调试/UI 兼容与整体交付

2026-10-07。后端身份映射测试先出现旧字段 undefined 的 RED；实现安全、独立复制的身份
投影后通过。UI 先复现新单位拒绝和文案失败，再实现解析和展示。

- 后端全量 393/393 通过，typecheck、format:check 通过；M3 定向 19/19 通过。
- HTTP 调试读取携带 token 单位与分词身份；旧身份缺失投影为 null；本机路径不外传。
  供应商 stub 实际 usage 与本地估算分开，未知分项保持 null。观测故障不改变任务结果。
- UI 175/175 Hypium 通过（新增 5 项），API 20 default 主包与 ohosTest 测试包构建成功。
  新 token、旧字节、缺失/null identity、非法枚举和未知 usage 均有检查；复制含单位、余量
  和版本。ModelCallView 复用原预算内容。UI 提交 a308f09。
- UI 使用原有临时 restool 进程重定向解决本机 DLL 搜索问题，未修改 SDK/系统配置。
  尚未进行本轮设备视觉检查；既有真实 API 联调记录不改写为本轮 token 验收事实。
- tokenizer:prepare 成功，langchain:compare 离线业务事实、API 状态与工具顺序一致。
- 性能（本机单次样本）：47,000 字节 / 15,011 token，初始化 255 ms、冷计量 39 ms、
  热计量均值 22 ms；30 条证据筛选 496 ms、51 次完整计量、6 次文本计量，选入 16 条。
  未强制 GC 的堆增量约 108 MiB，含资源对象和临时分配，不作为稳定驻留内存结论。
- 经测量无需新增构建请求缓存。应用最多复用 4 个资源实例；库自身 BPE LRU 最多 10,000
  个短片段，仅缓存长度小于 256 的片段。没有新增全局完整用户原文/请求缓存。
- 原执行器在上下文构建前后检查取消和截止时间；新增测试确认计量中发生取消后模型调用为零。
  同步分词及一次筛选不可中途暂停或让出线程，不能保证单条巨型文本即时取消。
- 交付核对发现 Git 文本转换后的 sidecar hash 与本地不同，统一 sidecar 为 LF 并更新
  manifest，验证暂存 Git blob 的每个受校验文件 hash 与 manifest 一致。修复后 tokenizer
  检查 14/14 通过。官方 tokenizer.json 的 revision/内容/hash 未改变。
- 显式在线 chat:acceptance --real 可输出模型、阶段、估算身份、usage 和实际减估算的差值；
  本轮未调用付费模型，不能声称已验证与供应商真实私有模板/计费用量完全相同。

全部八项开发 Task 已交付，可选 cache.ts 明确不实施。保留用户 materials.ts 和 UI ChatConfig
的既有修改未提交；没有修改日常运行数据库、密钥或在线服务。发布先更新兼容 UI，再启动新后端。
