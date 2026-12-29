import { PairConfirmDialog } from "@musepi/client-ui-connection/src/client/PairConfirmDialog";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

export default {
	"pair-confirm-dialog": {
		async render(root: HTMLElement) {
			const now = Date.now();
			await mount(
				<div
					style={{
						width: "100vw",
						height: "100vh",
						minWidth: 960,
						minHeight: 680,
						background: "var(--color-background, var(--bg))",
					}}
				>
					<PairConfirmDialog
						rpc={null}
						previewRequests={[
							{
								requestId: "probe-req-1",
								deviceName: "HUAWEI Mate 70 Pro",
								platform: "harmonyos",
								peerAddress: "192.168.31.18",
								verifyCode: "482917",
								createdAt: now - 13_000,
								expiresAt: now + 47_000,
							},
							{
								requestId: "probe-req-2",
								deviceName: "Pixel 9",
								platform: "android",
								peerAddress: "192.168.31.29",
								verifyCode: "774208",
								createdAt: now - 2_000,
								expiresAt: now + 58_000,
							},
						]}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>("[data-pair-confirm-dialog='true']");
			const code = body.querySelector<HTMLElement>("[data-pair-confirm-code='true']")?.textContent?.trim() ?? "";
			const box = dialog?.getBoundingClientRect();
			return {
				dialogVisible: dialog !== null,
				verifyCode: code,
				widthOk: (box?.width ?? 0) >= 280 && (box?.width ?? 0) <= 440,
			};
		},
		expect: {
			dialogVisible: true,
			verifyCode: "482 917",
			widthOk: true,
		},
	},
} satisfies Record<string, GuiScenario>;
