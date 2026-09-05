# Milestone 1 验收记录

日期：2026-09-05。目标：工程可构建，学习/知识领域契约可供后续模块实现，SQLite 可初始化并管理迁移。

## 已实现

- BIZ-CORE-01：NodeNext/ESM 工程、严格类型配置、运行配置、UTC/时钟/标识/业务错误契约及忽略规则。
- BIZ-LS-01：规范主题、会话、判别联合步骤、掌握度、复习与历史模型；统一学习事务边界、主题边界及重放/状态版本契约。
- BIZ-KN-01：资料版本、切块、引用定位、Evidence；查询/发布隔离，found/no_evidence/unavailable 结果。
- BIZ-DB-01：node:sqlite 封装、外键与 FTS5 检查、5 秒锁等待、同步事务、关闭、排序迁移、校验和及迁移历史检查。

## 执行方式

在项目根目录执行：

```sh
npm ci
npm run typecheck
npm test
npm run db:init
```

默认数据库为 `var/studyagent.sqlite`。可用 `STUDY_DATABASE_PATH`、`STUDY_RAW_FILES_PATH`、`STUDY_SQLITE_BUSY_TIMEOUT_MS` 配置；相对路径以启动工作目录解析。原始文件目录本阶段只解析配置，归档实现属于后续任务。

## 验收覆盖

- 编译通过，并通过负向类型样例约束：已完成题目必须有答案和评价，found 必须有证据，查询端口不提供发布，学习事务不接收异步回调。
- 使用真实 SQLite 验证 FTS 查询、外键约束、提交/回滚、拒绝嵌套事务及异步返回、关闭后拒绝操作。
- 临时磁盘数据库关闭再打开后，迁移不重复执行；拒绝重复编号、已应用定义变化、历史缺失；失败批次同时回滚 DDL 和迁移记录，修复后可重试。
- 实际初始化入口可以连续执行，数据库保持可用，不重复迁移。

测试使用专属临时目录并在结束时清理，不修改用户数据库。迁移 SQL 仅来自可信项目源码；迁移定义不得包含 BEGIN/COMMIT/ROLLBACK 等事务控制语句。迁移批次由框架整体提交，事务回调必须保持同步。

## 阶段边界

当前只创建迁移元数据表 `schema_migrations`；业务表和具体领域存储实现留给 Milestone 2–4。学习规则、Agent、API 和采集没有在本阶段实现。

运行环境 Node v22.17.0，Node 类型声明固定为 22.20.1；TypeScript 保留项目原有版本范围。内置 SQLite 在该 Node 上发出 ExperimentalWarning，为已接受的 Demo 限制。当前目录没有 Git 仓库，本次不创建提交。
