---
category: 改进
---

- **聊天文件胶囊显示类型图标，Shell 命令支持语法高亮与路径跳转**：对话正文、`file://` 链接和用户附件胶囊按文件后缀显示彩色类型标记（如 `TS` / `TSX` / `JS` / `M↓` / `{}` / `PY` / `RS` / `CSS` / `$_`），同时保留纯文件名复制与无障碍语义；`bash` 工具卡片与 `!cmd` 命令卡片新增轻量语法高亮（命令、参数、操作符、字符串、环境变量、变量、注释）并支持点击命令中的文件路径直接跳转预览。
  - EN: File-type badges on transcript file chips, plus syntax highlighting and clickable paths in shell commands: prose chips, `file://` links, and attachment chips now show colored extension badges (`TS`, `TSX`, `JS`, `M↓`, `{}`, `PY`, `RS`, `CSS`, `$_`, etc.) while keeping clean `textContent` for copy-paste and screen readers; `bash` tool cards and `!cmd` cards now highlight shell tokens and turn file paths into clickable links that open in the preview panel.
