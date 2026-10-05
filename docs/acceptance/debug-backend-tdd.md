# 调试后端 TDD 记录

## M1

先写 environment.test.ts，再构建并运行新测试。首轮 2 个失败：
- 环境查询预期 200，实际 404（ERR_ASSERTION）。
- 无 expectedChatId 发送预期 400，实际 202（ERR_ASSERTION）。

实现身份校验、环境配置和路由，同步调用方。原有完整自动化检查 348/348 通过。
增加 read/real/langchain/关闭配置及无效容量检查后再次运行本阶段检查。
沙箱首次构建出现 TS5033（覆盖 dist 权限），测试启动出现 spawn EPERM；经授权范围内升级执行后取得上述真实行为失败。

## M2

首轮 trace.test.ts：3/3 失败，latest 预期 200 实际 404；事件页没有 data。
实现中立观察作用域、有界缓存、事件投影与查询。新增隔离、容量和重启测试。
全量回归发现 LangChain usage 记录 0 !== 1：流迭代作用域复制丢失 requestBudget。修复为复用同一次调用作用域，不产生额外调用记录。
针对性 19/19 通过；格式化后完整检查 355/355 通过。

## M3

先编写 context.test.ts；首轮 manual/langchain 两项都在 learning-context GET 失败：404 !== 200。
实现同事务当前事实查询与允许字段模型输入投影。验证最终 SDK 请求和脚本重建输入，而非事后重拼。
补充本地预算拒绝（请求次数不增加、submitted=false）、部分 usage（未知为 null）、脱敏、UTF-8、评价完成与真实存储故障。
故障测试首次使用不存在的 goal 列；纠正为已有 data JSON 字段后 6/6 通过。全量离线检查 361/361 通过。

## M4

先写 storage/coordinator 测试。修正资料表名称后，首轮确认 reset POST 404 !== 200，debug_reset_receipts 缺失；协调测试确认重置在执行收尾前返回了 404。
实现所属模块维护能力、006 迁移、共享事务、写屏障、drain、幂等回执和 HTTP 等待。
真实 SQLite 验证 17 表范围、其他用户学习事实、知识保留、外键检查、维护能力不能逃逸事务及失败回滚。协调检查覆盖同 Promise、冲突、断线、超时、缓存故障和只读服务。
存储断言纠正 SQLite 行的 null 原型差异后 5/5 通过。完整检查遇到原有 5ms 超时用例未收到 early delta；无接收器时恢复原作用域直通，减少观测开销。最终完整离线检查 366/366 通过。
