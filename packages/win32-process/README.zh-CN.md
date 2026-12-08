# `@musepi/pi-win32-process`

通过 koffi FFI 的 Win32 进程控制：受限 token、SID 构造，以及受限子进程的启动。

## 这个包拥有什么

- `ffi.ts` / `koffi.ts` —— koffi 绑定与它们的懒加载，非 Windows 宿主永远不会碰 DLL。
- `token.ts` —— 受限 token：带 restricting SID 列表的 `CreateRestrictedToken`，这正是让
  子进程无法在 token 未点名之处写入的机制。
- `acl.ts` —— 按工作区的 ACL 授权（允许在某目录下写入的 ACE）。
- `spawn.ts` / `control-stdio.ts` —— 在该 token 下启动子进程，以及它回传结果用的通道。
- `abi.ts` / `win32-abi.ts` —— 原始 Win32 结构，只声明一次。

## 为什么它是一个包

它是沙箱里唯一通过 FFI 与操作系统对话的部分，且对**策略**没有意见——它接受一个 token 并
启动进程。把它分出来，意味着策略层与 provider 层不含 Win32 细节，而永不运行该后端的宿主
也永不加载这些绑定。

用 `koffi` 而不是编译原生扩展是刻意的：`.node` 需要每个平台每种架构各编一份，正是
`pi-natives` 已经承担的发布难题。FFI 用同一份产物触及同样的 API。

## 验证

`@musepi/pi-sandbox-windows-acl` 的 `test/` 在 Windows 上端到端驱动这一层：受限子进程
尝试往允许目录之外写入，被操作系统拒绝。这些用例在非 `win32` 上跳过而不是 mock——
mock 出来的受限 token 无法证明宿主能否造出真的。
