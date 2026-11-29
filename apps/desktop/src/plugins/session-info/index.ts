/**
 * 六字段能力缝声明（docs/capability-seams.md 的 Cordis 行待补）：
 * - 名称+ns：`musepi-session-info` 桌面 Cordis 插件；两个组件分别占住
 *   `chat.session-info.plugins` 与 `chat.session-info.agents`。
 * - 输入：宿主经 `SlotComponentProps.sessionInfo` 传入的只读投影——插件
 *   运行态与子代理进度都由卡片读好。
 * - 输出：会话信息卡的两个分区，各自独立启停、独立检视。
 * - 生命周期：随信息卡挂载/卸载；分区不轮询，刷新由卡片重渲染带下来。
 * - 启停：停用包即两个分区一起消失；只停一个组件时另一个照常，卡片对缺失
 *   的那个分区回退内置同构实现。
 * - 冲突：独占这两个分区；不接管卡片其他分区。
 * - 检视入口：本目录与 `test/session-info-agents.test.tsx`、
 *   `test/session-info-plugins.test.tsx`。
 */
export const name = "musepi-session-info";
export const inject = [] as const;
export const provide = [] as const;

/**
 * The package entry contributes nothing itself: each section is its own
 * component fiber (`musepi.components`), so a person can turn one section off
 * and keep the other. The entry exists because discovery requires one.
 */
export function apply(): void {}
