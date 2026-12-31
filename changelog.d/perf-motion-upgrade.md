---
category: 改进
---

- **[桌面端] 看板拖拽改走合成器动画**：看板卡片与拖拽预览用 transform 定位，会话列表行跳过屏外布局，减少拖拽与滚动时的整页重绘（视图切换模糊过渡保持不变，待后续确认）。
  - EN: Desktop board drags use compositor animation: board cards and the drag ghost move with transform, and session rows skip offscreen layout so drags and scrolling repaint less of the page (view-switch blur transitions remain unchanged pending confirmation).
- **[引擎] 守护进程与终端热路径减少拷贝和同步阻塞**：WebSocket 帧解码改为可增长缓冲并按 4 字节去掩码，文件预览/列目录改为异步读取，TUI 状态栏的 git HEAD 解析按引用戳缓存，PTY 输出合并后再回调。
  - EN: Engine daemon and terminal hot paths copy less and block less: WebSocket frame decoding uses a growable buffer and 4-byte unmasking, file preview and directory listing read asynchronously, TUI status-line git HEAD resolution caches by ref stamps, and PTY output is coalesced before the callback.
