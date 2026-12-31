---
category: 修复
---

- **连接器登录、断开与发信确认更安全**：设备码登录会写入真实过期时间，断开连接会撤销 OAuth 授权，目录会丢掉更多静态凭据头，连接器状态文件损坏时不再被清空，发信改为写操作审批，Google 邮箱登录会强制同意并要求 refresh token。
  - EN: Connector sign-in, disconnect, and mail send are safer: device-code login stores a real expiry, disconnect revokes the OAuth grant, the catalog drops more static credential headers, a corrupt connector state file is no longer wiped, sending mail now uses write approval, and Google mail sign-in requires consent plus a refresh token.
