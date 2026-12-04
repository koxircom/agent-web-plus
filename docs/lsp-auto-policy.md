# LSP 智能启停与错误自学习熔断

Agent Web Plus（v1.29.0 起）内置了面向上下文感知与故障自愈的 **LSP 自适应启停与自学习系统**（`lib/lsp-auto-policy.ts` + `/api/lsp-policy`），避免在文档目录、汇总父目录或缺乏专用语言服务器的动态框架（如 Odoo）中盲目拉起泛用 LSP 导致高内存占用与误报刷屏。

## 触发时机判断规则

| 场景类别 | 判定结果 | 默认模式 | 说明 |
| :--- | :--- | :--- | :--- |
| **Odoo 项目（无 `odoo-ls`）** | `degrade` | `disabled` | 自动关闭 `pyright` / `basedpyright` / `ty`，避免动态 ORM 与 `odoo.addons` 大量误报，同时保留 `ruff` / `ruff-check` |
| **Odoo 项目（已配 `odools.toml` + `odoo-ls`）** | `enable` | `agent_end` | 仅启用 `odoo-ls`，保持泛用 Python LSP 关闭 |
| **文档 / Wiki / 运维配置目录** | `disable` | `disabled` | 包含 `mkdocs.yml`、`.obsidian`、`docker-compose.yml` 等非工程目录自动关闭 |
| **顶层汇总父目录** | `disable` | `disabled` | 根级无源码标识且包含多个独立子项目时跳过根级全量扫描 |
| **只读 / 非编辑会话** | `disable` | `disabled` | 纯阅读工具调用不拉起 LSP 预热 |
| **强类型代码工程**（TS/Go/Rust/标准 Python） | `enable` / `disable` | `agent_end` | 仅当对应语言服务器可执行文件已安装时在 `agent_end` 阶段启用；缺二进制自动跳过 |

## 错误自学习自动关闭机制

当某项目中的某个语言服务器出现以下问题时，策略引擎会将其写入 `<agentDir>/lsp-auto-policy.json` 的 `learnedBlocks`：

- `binary_missing`（`ENOENT` / `EACCES`）：首次失败即自动关闭；
- `crash` / `init_failed` / `timeout` / `no_response`：连续 2 次失败自动关闭；
- `false_positive_noise`：高密度导入解析误报（如连续 2 次噪音占比 >= 70% 且错误 >= 5 条，或单次 >= 12 条且噪音占比 >= 85%）自动学习并停用。

管理员可在 **设置 -> 常规 ->「LSP 智能启停与错误自学习」** 中查看当前项目判定理由、切换「智能判断 / 强制开启 / 强制关闭」，或一键恢复「重新允许」已熔断的服务器。
