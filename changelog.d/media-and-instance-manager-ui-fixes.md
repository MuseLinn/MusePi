---
category: 修复
---

- **图像与视频生成设置页卡片与控件修复**：修复 `<Card>` 样式加载顺序导致卡片内边距归零、顶部横幅追光边框与装饰光斑伪元素冲突错位、工具栏添加/收起按钮图标缺失、筛选分段控件文字被截断等问题；同时为 API Key 输入框补充显隐切换、将未配置供应商从默认回退顺序列表中折叠，并收紧 `Button` 图标属性类型以在编译期拦截无效图标名。
  - EN: Fix media provider settings cards and controls: fix `<Card>` padding cascade collisions, separate hero banner decorative orbs from `.gui-edge-glow` pointer-light border pseudo-elements, fix missing add/collapse button icons and `Segmented` filter label truncation, add API key visibility toggles, collapse unconfigured providers in the fallback order by default, and tighten `Button` icon prop types to reject invalid icon names at compile time.
- **实例管理弹窗布局修复与连接体验升级**：修复 WSL 探测状态文本挤压卡片导致单字竖排的布局崩溃，新增「直连地址」传输卡片并改为 2×2 卡片网格，修复 SSH 主机能力探测在解析后无限重触发的问题，缩短本地 WSL 与 Docker 探测超时并支持默认发行版/容器自动选中；非直连方式将高级连接字段收进可折叠区，避免提交按钮被挤出弹窗，并弱化本机实例下页脚的断开按钮视觉警告。
  - EN: Fix instance manager layout and upgrade connection UX: fix WSL status text crushing transport cards into vertical single-character wrapping, add a Direct URL transport card in a balanced 2×2 grid, fix an infinite SSH capability-probe loop, shorten local WSL and Docker probe timeouts with automatic default distro/container selection, move secondary fields behind a progressive disclosure for forwarded transports so submit actions stay in view, and keep the local disconnect footer button visually quiet.
