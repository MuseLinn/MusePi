/**
 * 自动审批裁决（approval review）。
 *
 * 这是"用 review 档位代替 yolo"的那一层：模型先看，看得清就不打扰人；
 * 看不清、没把握、证据不足、超时——都开人工卡片，并且告诉人为什么。
 *
 * 模块拆开是因为它们各自有独立的失败模式与测试：
 * - `shell-scan`：确定性硬地板（不经模型）。
 * - `matrix`：风险矩阵与回复解析（纯函数，模型只能收窄）。
 * - `redact`：送模型前的脱敏与已注册密钥扫描。
 * - `review`：一次受约束的裁决调用。
 * - `ledger`：落盘审计。
 */

export * from "./ledger";
export * from "./matrix";
export * from "./redact";
export * from "./review";
export * from "./shell-scan";
export * from "./types";
