/**
 * 能力缝声明（M2-2.4 纪律）：
 * - 名称+ns：`musepi-collab-devices` 插件、`collabDevices` 服务，消费方经
 *   `ctx.get("collabDevices")`（daemon 经宿主服务注册表解析）。
 * - 输入：collab peer 的 hello 设备声明（CollabHost 绑定/解绑时喂入）。
 * - 输出：设备目录快照（在线/最后在线/读写/吊销）与吊销名单；daemon 的
 *   `remote-access.devices` / `remote-access.revokeDevice` 路由读它。
 * - 生命周期：目录是内存态（daemon 重启遗忘，含吊销）；插件卸载不清空
 *   daemon 回退实例的记录——解析回退到 daemon 自有目录，行为不变。
 * - 启停：关掉本插件后设备列表仍在 daemon 回退目录里工作；独占
 *   `collabDevices` 服务名，不注册工具。
 * - 检视入口：`collab/device-directory.ts` 与
 *   `test/collab/device-revoke.test.ts`。
 */
import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { CollabDeviceDirectory } from "@musepi/pi-coding-agent/collab/device-directory";

export const name = "musepi-collab-devices";

/** The `collabDevices` service a consumer resolves. */
export class CollabDevicesPlugin extends Service {
	static inject = [] as const;
	static provide = ["collabDevices"] as const;

	readonly directory = new CollabDeviceDirectory();

	constructor(ctx: Context) {
		super(ctx, "collabDevices");
	}
}

export default CollabDevicesPlugin;
