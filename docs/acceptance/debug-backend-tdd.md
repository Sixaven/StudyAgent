# 调试后端 TDD 记录

## M1

先写 environment.test.ts，再构建并运行新测试。首轮 2 个失败：
- 环境查询预期 200，实际 404（ERR_ASSERTION）。
- 无 expectedChatId 发送预期 400，实际 202（ERR_ASSERTION）。

实现身份校验、环境配置和路由，同步调用方。原有完整自动化检查 348/348 通过。
增加 read/real/langchain/关闭配置及无效容量检查后再次运行本阶段检查。
沙箱首次构建出现 TS5033（覆盖 dist 权限），测试启动出现 spawn EPERM；经授权范围内升级执行后取得上述真实行为失败。
