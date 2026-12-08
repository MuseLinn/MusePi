# `@musepi/scope`

作用域上下文原语：铸造一个 Cordis 上下文，把它的注册打上不透明身份标记，并在该身份范围内
派发事件。

移植自 dsh 的 `@deepseek-ai/dsh-scope`（MIT）。移植是刻意的——理由见下方「为什么是移植」——
改动只有包名与本树的测试运行器。

## 这个包拥有什么

- `createScope(ctx, key)` —— 开一个 Cordis fiber，并用作用域标记扩展它的上下文。
  **一个 scope 就是一个 fiber**：销毁作用域即销毁 fiber，作用域注册的一切随之消失。
- `scopeOf(ctx)` —— 上下文继承到的最近作用域标记；无标记时为 `undefined`。
- `scopeTarget(subject, key)` —— 不透明的、仅用于路由的接收器：无标记的监听者全局接收，
  带标记的监听者接收匹配 key **或其任一祖先**的事件。事件沿链向上流、永不向下：一个常驻
  组合能观察其下每个 agent，而 agent 看不到兄弟。
- `bindScopeParent` / `scopeParentOf` / `scopeChainOf` —— 父链接，带环路检查。
- `NamedEntries`、`AnonymousEntries`、`ScopedLayers` —— 注册视图与按作用域分层背后的表。

## 为什么是移植，而不是依赖

Cordis 给每个插件一个上下文，但它没有「这个会话的注册」区别于「那个会话的注册」的概念。
dsh 用这个包回答它；任何在一个应用下组合多个会话的宿主都必须回答它。

替代方案——一张按会话 id 手写的 `Map`——正是本宿主原先的做法，而且可证明更弱：map 没有
生命周期，会话结束时不销毁任何东西；也没有父链，子代理无法继承父的注册同时又对兄弟不可见。

**一个 scope 就是一个 fiber，这就是全部设计。** 这正是为什么这里不用另设生命周期这一层：
fiber 的销毁就是作用域的销毁。

## 验证

dsh 自己的测试原样跑通：**21 通过 / 0 失败**。只有 `expectTypeOf`（vitest 导出，`bun:test`
无对应物）改成了编译期断言——把 carrier 赋给它声明的类型，两者一旦分叉就编译失败，保证相同。
