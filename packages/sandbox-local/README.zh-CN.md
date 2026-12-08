# `@musepi/pi-sandbox-local`

本地后端：Linux 的 bwrap 与 Landlock、macOS 的 Seatbelt、Windows 的 ACL 运行器。

## 这个包拥有什么

- `profiles.ts` —— 三个 profile 构造器。各自把策略翻译成其平台运行器接受的 argv 或
  profile 文本，且都是策略的纯函数。
- `index.ts` —— provider：选择平台运行器链（Linux 优先 `bwrap`，回退 Landlock；macOS 只有
  Seatbelt），探测候选一次，报告每次包装的执行完整度以及如何归类运行器失败。
- 平台运行器，链上每项一个，各自实现契约的 `confine()`。

## 为什么它是一个包

它是唯一知道平台机制的一层，而 profile 构造器是值得单独测试的部分：一份格式正确但不授权
任何东西的 profile，看起来像隔离其实什么都没隔离。作为纯函数，它们可以在任何宿主上直接
断言，不需要启动进程。

Linux 依赖系统里有 `bwrap`，这与 dsh 和 OpenMausBot 一致。没有它时，用
`@deepseek-ai/node-addon-system` 的 Landlock 启动器回退；两者都不可用时 provider 失败关闭，
而不是无约束运行。

## 验证

`test/profiles.test.ts`，9 项：每种模式产生不同 argv、`read-only` 不授权任何可写根、
`workspace-write` 点名它的工作区，附加根与工作区并列出现。
