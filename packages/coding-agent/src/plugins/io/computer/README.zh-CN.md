# 电脑操作

允许 Agent 通过截图、输入事件与无障碍树查看并操作宿主机桌面。

## 核心能力

- **桌面交互**：截取屏幕画面、发送键鼠输入以及读取无障碍树信息。
- **注册技能**：`computer-use`（提供桌面操作指南）。

## 配置

- `computer.display`：目标显示器标识。
- `computer.maxWidth`：发送给模型的截图最大宽度。
- `computer.blockPreview`：执行桌面操作时隐藏预览缩略图。
- `computer.blockAnimations`：抑制桌面操作动画。
- `computer.blockSystemInput`：启用后拦截实际系统输入。
