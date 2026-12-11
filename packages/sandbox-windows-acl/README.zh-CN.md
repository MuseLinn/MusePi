# `@musepi/sandbox-windows-acl`

Windows 沙箱后端：受限 token 加按工作区的 ACL 授权。

## 这个包拥有什么

- `index.ts` —— `AclSandbox`：构造受限 token、每个工作区只置备一次工作区 ACE、为每个会话
  授予一个私有临时目录、启动受限子进程。`init()` 之前什么都不做；`dispose()` 撤销它置备的
  全部授权（工作区与临时目录的 ACE、删除 deny、Low 标签），不留残留。授权带 journal，
  崩溃残留可用 `musepi sandbox doctor` 清理；`grantWrite` 拒绝过浅的根（驱动器下不足三级）。
- `workspace-sid.ts` —— 两个身份：由规范化工作区路径派生的**工作区 SID**（同一工作区的两个
  会话共用一个 ACE），以及按目录区分的**临时 SID**（一个会话无法写入另一个的临时空间）。
- `grant.ts`、`token.ts`、`spawn.ts`、`path-boundary.ts`、`runner.ts` —— 上述各件。
- Win32 ABI 不在这里，在 `@musepi/win32-process`；本包使用那一层而不是重新声明。

## 为什么它是一个包

它是最大的那一档（约 2,000 行），也是唯一无法靠读参数验证的一档：它的正确性是「操作系统
是否拒绝了这次写入」。分出来意味着其余后端能在本包根本加载不了的宿主上编译与运行。

它的执行完整度如实是 **partial**，契约里写明了原因：NTFS 硬链接把一个文件对象别名到多个
路径、读取不受限制、被其它 AppContainer 工具用包 SID 设过 ACL 的目录树对低完整性子进程
不可读。

## 验证

Windows 上的 `test/acl.test.ts`：构造期的拒绝（read-only 拒收 write SID、workspace-write
必须有 SID、不存在的目录被拒）、SID 对同一路径稳定，以及——决定性的一项——**受限子进程无法
在允许目录之外写入**，操作系统拒绝且文件不存在。非 `win32` 跳过而不是 mock。
