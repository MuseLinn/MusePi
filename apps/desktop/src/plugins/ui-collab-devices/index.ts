/**
 * 六字段能力缝声明（docs/capability-seams.md）：
 * - 名称+ns：`musepi-ui-collab-devices` 桌面 Cordis 插件、`remoteAccess.devices` 槽位。
 * - 输入：宿主传入的 rpc；组件轮询 `remote-access.devices` 并经
 *   `remote-access.revokeDevice` 吊销（吊销名单由 daemon 的设备目录持有）。
 * - 输出：远程访问对话框里的已连接设备列表（在线状态、平台与浏览器、
 *   读写权限、吊销动作）。
 * - 生命周期：随远程访问对话框挂载/卸载；3 秒轮询随卸载停止。
 * - 启停：停用/编译失败时槽位消失，共享面板只剩参与者一行
 *   （宿主不保留内建设备列表副本）。
 * - 冲突：独占 `remoteAccess.devices` 槽位；不接管链接生成与共享启停。
 * - 检视入口：本目录。
 */
interface CollabDevicesPluginApi {
	slots: {
		register(component: { slot: string; moduleUrl: string; label: string }): void;
	};
}

export const name = "musepi-ui-collab-devices";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: CollabDevicesPluginApi): void {
	ctx.slots.register({
		slot: "remoteAccess.devices",
		moduleUrl: "./page.tsx",
		label: "已连接设备",
	});
}
