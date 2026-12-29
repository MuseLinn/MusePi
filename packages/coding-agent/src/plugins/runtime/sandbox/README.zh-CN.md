# 进程沙箱

包装命令的 argv，使其在操作系统级文件影响边界（`bwrap`、Landlock、Seatbelt 或 Windows ACL）内运行。

## 核心能力

- **Cordis 服务**（`sandbox`）：暴露 `sandbox` 服务（`provide: ["sandbox"]`），让消费方在不直接依赖平台后端的情况下限制命令执行或探测沙箱能力。
- **按需选择后端**：在首次调用 `confine()` 时惰性加载平台 runner。

## 配置

可选服务配置包括 `runnerCommand`、`runnerFailureSignatures` 与 `probeTimeoutMs`，用于覆盖默认的平台 runner 链。
