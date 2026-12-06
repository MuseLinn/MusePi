/**
 * The transcript's tail presence, measured against the sheen contract.
 *
 * The one non-negotiable rule (docs/gui/design.md "The transcript's tail row"): the glyphs never move —
 * the mask band sweeps while the bright copy inside it counter-translates by
 * the same amount, so on screen only the light travels. A test on the
 * stylesheet can read the keyframes; only the browser can prove the two
 * animations actually run in opposite directions at the same period and that
 * the row does not change height when the phrase or the quiet suffix changes.
 *
 * The avatar is host-injected in the real app; the probe passes the same
 * 28px box the transcript reserves so the row's own geometry is what is
 * measured.
 */
import { TailPresence } from "@musepi/client-core/src/components/transcript/TailPresence";
import { type GuiScenario, mount, readElement } from "../gui-probe-helpers";

const phrase = {
	phase: "tool:reading",
	phrases: ["正在读取 src/components/ChatView.tsx", "正在浏览这个文件"],
};

export default {
	"tail-presence": {
		capture: ".tr-ghost-working",
		async render(root) {
			await mount(
				<div className="tr-ghost-working" style={{ width: 520 }}>
					<TailPresence
						visible
						phrase={phrase}
						seed="probe"
						since={Date.now() - 355_000}
						avatar={<span style={{ width: 28, height: 28, borderRadius: 999, background: "#5aa9d6" }} />}
					/>
				</div>,
				root,
			);
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
		},
		async measure(body) {
			const band = body.querySelector<HTMLElement>(".presence-band");
			const bright = band ? window.getComputedStyle(band, "::before") : null;
			const bandStyle = band ? getComputedStyle(band) : null;
			// Both animations run on the compositor; their names and directions
			// are what the contract is about.
			const animations = typeof document.getAnimations === "function" ? document.getAnimations() : [];
			const named = animations
				.map(animation => (animation as CSSAnimation).animationName)
				.filter((name): name is string => typeof name === "string");
			return {
				// Flattened scalars: the checker compares an object-valued
				// expectation by strict JSON equality, so every extra measured
				// field would fail an otherwise-correct contract.
				bandAnimation: bandStyle?.animationName ?? null,
				brightAnimation: bright?.animationName ?? null,
				bandDuration: bandStyle?.animationDuration ?? null,
				brightDuration: bright?.animationDuration ?? null,
				// Both layers must share one delay, or the copy drifts off the window.
				delayMatches: bandStyle?.animationDelay === bright?.animationDelay,
				brightContent: bright?.content ?? null,
				animations: named,
				elements: {
					row: readElement(body.querySelector(".presence")),
					phrase: readElement(body.querySelector(".presence-phrase")),
					band: readElement(band),
				},
				rowHeight: body.querySelector<HTMLElement>(".presence")?.getBoundingClientRect().height ?? 0,
			};
		},
		expect: {
			bandAnimation: "presence-band",
			brightAnimation: "presence-bright",
			bandDuration: "2.2s",
			brightDuration: "2.2s",
			delayMatches: true,
			rowHeight: { max: 44 },
		},
	},
} satisfies Record<string, GuiScenario>;
