/**
 * The two client-plugin sections from the dsh 0.3.0 absorption, mounted with
 * a fake rpc: the DeepSeek import block (import.deepseek slot) and the
 * connected-devices list (remoteAccess.devices slot). What a screenshot has
 * to settle is that both sections actually render their controls at dialog
 * width — a slot wired to nothing renders an empty seat, which a registry
 * unit test cannot see.
 */
import type { RpcClient } from "@musepi/client-core";
import CollabDevicesSection from "../../src/plugins/ui-collab-devices/page";
import DeepseekChatImportBlock from "../../src/plugins/ui-deepseek-import/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

const DEVICES = [
	{
		id: "phone-12345678",
		name: "Pixel",
		kind: "phone",
		platform: "Android",
		browser: "Chrome",
		claimed: true,
		canWrite: true,
		online: true,
		lastSeenAt: Date.now(),
		revoked: false,
	},
	{
		id: "laptop-87654321",
		name: "Workstation",
		platform: "Windows",
		browser: "Edge",
		claimed: true,
		canWrite: false,
		online: false,
		lastSeenAt: Date.now() - 3_600_000,
		revoked: false,
	},
];

const fakeRpc = {
	request: async (method: string) => {
		if (method === "deepseekChat.limits") {
			return {
				maxSessions: 1000,
				maxUploadBytes: 5368709120,
				maxEntryBytes: 268435456,
				maxTitleBytes: 80,
				accountAvailable: true,
			};
		}
		if (method === "remote-access.devices") return { devices: DEVICES };
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const scenarios = {
	"deepseek-devices-sections": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ display: "flex", flexDirection: "column", gap: 18, padding: 18, width: 640 }}>
					<div className="gui-import">
						<DeepseekChatImportBlock rpc={fakeRpc} />
					</div>
					<CollabDevicesSection rpc={fakeRpc} />
				</div>,
				root,
			);
			// Both sections load async (limits/devices fetches): let them land.
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const deepseek = body.querySelector<HTMLElement>(".gui-import-deepseek");
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-collab-device")];
			return {
				deepseekVisible: deepseek !== null && (readBox(deepseek)?.h ?? 0) > 60,
				deepseekHasImportButton: [...body.querySelectorAll("button")].some(
					b => b.textContent?.includes("deepseekChatImport") || b.className.includes("gui-btn-primary"),
				),
				deviceRows: rows.length,
				onlineDotLit: body.querySelector(".gui-collab-device-dot.is-on") !== null,
				revokeButtons: body.querySelectorAll(".gui-collab-device-revoke").length,
			};
		},
		expect: {
			deepseekVisible: true,
			deepseekHasImportButton: true,
			deviceRows: 2,
			onlineDotLit: true,
			revokeButtons: 2,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
