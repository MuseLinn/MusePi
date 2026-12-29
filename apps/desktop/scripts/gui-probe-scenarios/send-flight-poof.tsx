import { playPoof } from "@musepi/client-motion";
import { type ReactNode, useEffect, useRef } from "react";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

function SendFlightPoofStage(): ReactNode {
	const composerRef = useRef<HTMLDivElement | null>(null);
	const rowRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const row = rowRef.current;
		if (!row) return;
		const bubble = row.querySelector<HTMLElement>(".tr-md");
		if (bubble) {
			bubble.style.position = "relative";
			bubble.style.zIndex = "1200";
			playPoof(bubble, { mode: "surround", variant: "poof-dense", durationMs: 1200, playbackRate: 0.4, zIndex: 1199 });
		}
	}, []);

	return (
		<div
			className="tr-root send-flight-probe"
			style={{ padding: 36, height: 280, display: "flex", flexDirection: "column", justifyContent: "space-between" }}
		>
			<div ref={rowRef} className="tr-row tr-row--user">
				<div className="tr-body">
					<div className="tr-md">流体弹簧 + 随机白烟噗实机校验</div>
				</div>
			</div>
			<div ref={composerRef} className="gui-composer-shell" style={{ padding: "10px 14px" }}>
				<div className="musepi-composer-editor">输入预览</div>
			</div>
		</div>
	);
}

const scenarios = {
	"send-flight-poof": {
		capture: ".send-flight-probe",
		async render(root: HTMLElement) {
			await mount(<SendFlightPoofStage />, root);
			await sleep(260);
		},
		async measure(body: ParentNode) {
			const bubble = body.querySelector<HTMLElement>(".tr-md");
			const lobes = body.querySelectorAll(".mp-poof-lobe").length;
			const specks = body.querySelectorAll(".mp-poof-speck").length;
			const cs = bubble ? getComputedStyle(bubble) : null;
			return {
				elements: {
					result: {
						hasBubble: Boolean(bubble),
						lobes,
						specks,
						borderRadius: cs?.borderRadius ?? null,
						borderWidth: cs?.borderTopWidth ?? null,
						hasPoofCluster: body.querySelector(".mp-poof-cluster") !== null,
					},
				},
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
