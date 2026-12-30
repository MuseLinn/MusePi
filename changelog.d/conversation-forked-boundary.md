---
category: 新功能
---

- **会话分叉边界卡片与支线升级工作区选择**：通过整会话分叉、消息分叉或支线提问升级创建的新会话，会在分叉位置持久化一条默认收起、可展开的「会话已分叉」边界卡片，展示来源会话跳转链接与新建 Git worktree 的分支/路径信息（旧分叉会话自动在顶部合成只读来源提示），顶栏同步切换为「分叉自…」跳转按钮；右侧支线提问面板的升级按钮现提供「在当前工作区中继续」与「在新建 Worktree 中继续」，并修复升级后未自动切换至新会话的问题。
  - EN: Conversation Forked boundary card and side-question promotion workspace picker: sessions created via full-session fork, message fork, or side-question promotion now persist a collapsed-by-default collapsible "Conversation Forked" boundary card showing the parent session jump link and optional Git worktree branch/path details (legacy forks synthesize the notice at the top), the header switches to a "Forked from..." jump pill for genuine forks, and the right-panel side-question promote button now offers "Continue in current workspace" vs "Continue in new worktree" while refreshing and opening the promoted session automatically.
