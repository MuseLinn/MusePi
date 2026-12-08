# `@musepi/pi-sandbox`

进程沙箱的契约：档位、策略类型，以及每个执行后端实现的 provider 契约。

## 这个包拥有什么

- `index.ts` —— `SandboxMode`（`read-only` / `workspace-write` / `danger-full-access`）、
  `SandboxPolicy`、抽象类 `SandboxProvider`、`SandboxUnavailableError`，以及消费者用来区分
  「运行器拒绝」与「命令失败」的失败分类辅助。
- `roots.ts` —— 策略的可写根目录在规范化之后到底是什么，另有
  `SandboxInvalidRootError`。从不存在的路径算出来的边界不是边界，所以这里要校验。
- `escalation.ts` —— 「这次被拒了，能再要高一档吗」的词汇：可申请哪些档、请求长什么样。
- `vendor/` —— 五个沙箱包都会用到的少数共享辅助（`HarnessError`、`SessionId`、
  懒加载、受限子进程控制用的两个字面量）。

## 为什么它是一个包

它是其余四个包共同约定之处。后端只依赖它、不依赖同类中的其它包；消费者只依赖它，
并在运行时选择后端。不拆分的话，「这个文件属于哪一层」只能靠读 import 回答。

`SandboxProvider` 是一个 Cordis 服务（`ctx.sandbox`），这与 dsh 的组合方式一致，也与本
宿主组合其它能力的方​​式一致——每宿主一个 provider，按平台选择。

## 验证

只有类型；行为在后端里。`@musepi/pi-sandbox-policy` 测解析规则，
`@musepi/pi-sandbox-local` 测平台参数，`@musepi/pi-sandbox-windows-acl` 在 Windows 上测
真实隔离。
