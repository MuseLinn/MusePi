import { useEffect, useState } from "react";
import {
	MockConversationPreview,
	type MockHeroScene,
} from "../../../../packages/client/ui-conversation/src/client/MockConversationPreview";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BEATS: ReadonlyArray<{ id: MockHeroScene; ms: number }> = [
	{ id: "prompt", ms: 3800 },
	{ id: "working", ms: 4700 },
	{ id: "goal", ms: 4400 },
	{ id: "approval", ms: 5000 },
	{ id: "reply", ms: 3800 },
];

function HeroReelStage() {
	const [idx, setIdx] = useState(0);
	const beat = BEATS[idx] ?? BEATS[0]!;
	useEffect(() => {
		if (idx >= BEATS.length - 1) return;
		const timer = window.setTimeout(() => setIdx(i => Math.min(BEATS.length - 1, i + 1)), beat.ms);
		return () => window.clearTimeout(timer);
	}, [idx, beat.ms]);

	return (
		<div style={{ padding: 16 }}>
			<div className="gui-appearance-hero-window" style={{ width: 680, height: 468, margin: "0 auto" }}>
				<MockConversationPreview showAvatars framed inputStyle="frame" heroScene={beat.id} heroAudioOn={false} />
			</div>
		</div>
	);
}

export default {
	"appearance-hero-video": {
		capture: "viewport",
		async render(root) {
			await mount(<HeroReelStage />, root);
			await sleep(950);
			return undefined;
		},
		steps: [
			{ waitMs: 3800 },
			{ waitMs: 4700 },
			{ waitMs: 4400 },
			{ waitMs: 5000 },
			{ waitMs: 4000 },
		],
		async measure(body) {
			const pointer = body.querySelector<HTMLElement>(".gui-hero-pointer");
			const arrow = body.querySelector<HTMLElement>(".gui-hero-pointer-arrow");
			const label = body.querySelector<HTMLElement>(".gui-hero-pointer-label");
			const identity = body.querySelector<HTMLElement>(".gui-effect-preview-identity");
			const ps = pointer ? getComputedStyle(pointer) : null;
			const is = identity ? getComputedStyle(identity) : null;
			const rect = arrow ? arrow.getBoundingClientRect() : null;
			return {
				pointerMounted: Boolean(pointer),
				pointerPosition: ps?.position ?? "none",
				pointerOpacity: ps?.opacity ?? "none",
				pointerZIndex: ps?.zIndex ?? "none",
				identityPosition: is?.position ?? "none",
				identityZIndex: is?.zIndex ?? "none",
				arrowWidth: rect ? Math.round(rect.width) : 0,
				arrowHeight: rect ? Math.round(rect.height) : 0,
				labelText: label?.textContent?.trim() ?? "",
			};
		},
		expect: {
			pointerMounted: true,
			pointerPosition: "absolute",
			pointerOpacity: "1",
			identityPosition: "absolute",
		},
	},
} satisfies Record<string, GuiScenario>;
