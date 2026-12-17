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

## M5

先补关闭测试，首轮失败：关闭后新请求返回 reset_in_progress，预期 unavailable。实现关闭门禁及等待已登记 reset，再释放数据库。
真实子进程在 stopping、transaction、committed 三个确认阶段终止；分别验证没有回执时保留旧数据、未提交删除自动回滚、已提交但丢失响应时按原回执恢复。Windows SIGKILL 的 exitCode 为 null，辅助进程清理曾等待第二次 exit；改用 signalCode 判断后 3/3 通过。
最终边界测试先失败再修复：
- 配置超出 128 KiB 页 / 64 KiB 预览未拒绝：Missing expected exception。
- drain 失败后原 ID 恢复再次被门禁拒绝：reset_in_progress；复用协调器拥有的屏障，空闲确认前仍阻止正常写入。
- 工具取消被标为 failed，预期 cancelled。
- 超大工具详情整条事件被丢弃（0 !== 1）；改为按 UTF-8 截断详情，保留身份和结果。

验证包括当前事实更新后旧快照稳定、全部禁用端点、SSE 收尾、重置后两种引擎再次学习、正常关闭与重置并发。最终命令和结果见末尾验收结果。

## 最终验收结果

2026-10-05，M5 最后一次实现修改后：

- `npm run typecheck`：通过。
- `npm run format:check`：通过。
- 调试环境、执行记录、上下文与重置协调的针对性检查：30/30 通过。
- `npm test`：376/376 通过，无失败、跳过或取消。
- `npm run chat:acceptance`：离线脚本验收 101/101 通过，无失败、跳过或取消。
- `git diff --check`：通过。

验收使用脚本模型、隔离 SQLite、HTTP/SSE 和真实子进程中断；模型请求检查使用受控传输替身，未调用付费模型。未执行 HarmonyOS 设备或真实模型教学质量验收。M1–M5 的实现分别提交，原有资料验收脚本中的用户诊断改动保留在工作区。

## 前端联调回归：可用执行记录的 null 原因

2026-10-06，前端发现 latest 返回 available + no_task 的无效组合。
先为 manual/langchain 的真实脚本 HTTP 场景增加组合断言：无任务必须 unavailable + no_task；完成任务后 latest、指定任务及事件页必须 available + null。
修复前两种执行器均失败，实际 no_task，预期 null（ERR_ASSERTION），其余 7 项通过。
原因是空值合并把缓存中的合法 null 替换成 no_task；改为根据缓存是否存在选择原因，保留未记录与缓存过期语义。
修复后完整调试与重置检查 30/30 通过，构建及本次文件格式检查通过；未执行 UI 设备验收。
