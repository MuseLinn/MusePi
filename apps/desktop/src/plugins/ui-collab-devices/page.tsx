/**
 * 已连接设备列表（`remoteAccess.devices` 槽位贡献）：轮询 daemon 的设备
 * 目录并提供按设备吊销。目录本身归 `musepi-collab-devices` host 插件持有
 * （内存态，daemon 重启遗忘）；本组件只读它、吊销它。
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { formatWhen } from "@musepi/client-core/src/lib/format";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { Button } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

interface SlotProps {
	rpc?: RpcClient | null;
}

interface RemoteAccessDevice {
	id: string;
	name: string;
	kind?: string;
	platform?: string;
	browser?: string;
	claimed: boolean;
	canWrite: boolean;
	online: boolean;
	lastSeenAt: number;
	revoked: boolean;
}

export default function CollabDevicesSection({ rpc }: SlotProps): ReactNode {
	const [devices, setDevices] = useState<RemoteAccessDevice[]>([]);
	const { confirm } = useConfirm();

	const refresh = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<{ devices?: RemoteAccessDevice[] }>("remote-access.devices", {});
			setDevices(res?.devices ?? []);
		} catch {
			setDevices([]);
		}
	}, [rpc]);

	useEffect(() => {
		void refresh();
		const timer = window.setInterval(() => {
			if (!document.hidden) void refresh();
		}, 3000);
		return () => window.clearInterval(timer);
	}, [refresh]);

	const revokeDevice = async (device: RemoteAccessDevice): Promise<void> => {
		if (!rpc) return;
		const ok = await confirm(t("settings.revokeDeviceConfirm", { name: device.name }), t("settings.revokeDevice"), {
			destructive: true,
		});
		if (!ok) return;
		await rpc.request<{ ok: boolean }>("remote-access.revokeDevice", { deviceId: device.id }).catch(() => {});
		await refresh();
	};

	if (devices.length === 0) return null;

	return (
		<div className="gui-collab-devices">
			<div className="gui-collab-devices-title">{t("settings.remoteDevices")}</div>
			{devices.map(device => (
				<div key={device.id} className="gui-collab-device">
					<span className={`gui-collab-device-dot${device.online ? " is-on" : ""}`} aria-hidden="true" />
					<span className="gui-collab-device-main">
						<span className="gui-collab-device-name">{device.name}</span>
						<span className="gui-collab-device-meta">
							{[device.platform, device.browser].filter(Boolean).join(" · ")}
							{device.online
								? ` · ${t("settings.deviceOnline")}`
								: ` · ${t("settings.deviceLastSeen", { time: formatWhen(device.lastSeenAt) })}`}
							{!device.canWrite ? ` · ${t("general.readOnly")}` : ""}
						</span>
					</span>
					{device.revoked ? (
						<span className="gui-collab-device-revoked">{t("settings.deviceRevoked")}</span>
					) : (
						<Button
							variant="ghost"
							size="sm"
							className="gui-collab-device-revoke"
							onClick={() => void revokeDevice(device)}
						>
							{t("settings.revokeDevice")}
						</Button>
					)}
				</div>
			))}
		</div>
	);
}
