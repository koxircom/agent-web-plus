# Agent Web Plus

**Agent Web Plus** 是包含 **Pi Web Plus** 与 **Codex Web Plus** 两大入口的统一浏览器工作台。两者共享同一个工作台前端与后台服务实例，无需分别安装；左上角切换菜单实际项显示为 **Pi Agent** 与 **Codex**。

当前版本为 **1.51.66**，配套已验证 Pi Agent & Pi Durable **1.10.0**；实际可用安装包以 Releases 为准。主要特性涵盖：

- **黑曜石内嵌画布与极简交互**：深石墨外框包裹圆角黑曜石内嵌画布、胶囊式会话列表、白色单色主点缀、全局去粗焦点框、会话右键多选与 `Shift+Click` 连续多选，以及顶栏纯图标化工具安全审批菜单。
- **多用户隔离与四层 ACL 权限工作台**：邮箱/bcrypt 登录、5 套岗位权限预设、个人生效权限详情、服务端隔离拦截与零 403 前端权限自适应。
- **全链路性能优化**：空闲轮询与重排治理、`/api/auth/providers` 启动预热与指纹化 SWR 缓存、设置页数据预取与 `SessionHistoryPool` 单飞合流。
- **完整工程闭环**：单线程 Git Commit / Push / PR 交付与多文件 Diff 审阅、Artifacts 交互画布（HTML / React / Mermaid / PlantUML）、LSP 智能自学习熔断、代码快照回滚、Swarm 多 Agent 协同、Durable 长任务与飞书 Webhook 通知。

中文完整安装、Codex 配置和改名兼容说明统一维护在 [README.md](README.md)，避免两份配置文档出现差异。
