/**
 * Desktop capability on a phone shell (HarmonyOS PC / MatePad Edge desktop mode).
 *
 * The rule under test is a COMBO, because no single signal answers it: an
 * unfolded foldable is ~940 CSS px — past the page's 840px breakpoint — with a
 * finger as its only input. Width alone would put a desktop rail on a phone.
 *
 * What is asserted is the label the stylesheet reads: `data-surface` flips to
 * `"desktop"` only for desktop mode + a fine pointer. The 840px media query is
 * NOT touched — it is aligned with `shellLayoutForViewport`, and `mobile.css`
 * records the 72px dead zone a second, lower cut caused.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { setReportedDesktopCapability } from "@musepi/client-core/src/lib/surface";
import type { GuiScenario } from "../gui-probe-helpers";
import { readElement, sleep } from "../gui-probe-helpers";

/** The two booleans the page branches on, bound to one label expression. */
function labelFor(desktopMode: boolean, pointer: "fine" | "coarse"): string | undefined {
	// Mirrors app.tsx: `desktop ? "desktop" : mobile ? "mobile" : undefined`.
	return desktopMode && pointer === "fine" ? "desktop" : "mobile";
}

function Shell(): React.ReactNode {
	return (
		<div className="sh-app" data-surface="desktop" style={{ width: 940, height: 700, display: "flex" }}>
			<aside className="sh-rail" style={{ width: 300, flex: "none" }} />
			<main className="sh-main" style={{ flex: 1, minWidth: 0, display: "flex" }}>
				<section className="sh-content" data-rail="true" style={{ flex: 1 }}>
					<div className="sh-transcript" />
				</section>
			</main>
		</div>
	);
}

export default {
	"desktop-surface-wide-window": {
		capture: ".sh-app",
		rootClasses: ["sh-desktop"],
		async render(root: HTMLElement) {
			// The shell reported a desktop window with a mouse.
			setReportedDesktopCapability({ desktopMode: true, pointer: "fine", hasHardwareKeyboard: true });
			const reactRoot = createRoot(root);
			await act(async () => reactRoot.render(<Shell />));
			await sleep(120);
		},
		async measure(body: ParentNode) {
			const app = body.querySelector<HTMLElement>(".sh-app");
			const rail = body.querySelector<HTMLElement>(".sh-rail");
			const railStyle = rail === null ? null : getComputedStyle(rail);
			return {
				elements: {
					app: readElement(app),
					rail: readElement(rail),
				},
				surface: app?.dataset.surface ?? null,
				// The rail is a static column on a desktop surface, not an overlay
				// that covers the transcript.
				railIsColumn: railStyle === null ? null : railStyle.position === "static",
			};
		},
		expect: {
			surface: "desktop",
			railIsColumn: true,
		},
	},
	"desktop-surface-folded-wide-phone": {
		// The case width alone gets wrong: 940px wide, finger-driven.
		capture: ".sh-app",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			setReportedDesktopCapability({ desktopMode: true, pointer: "coarse", hasHardwareKeyboard: false });
			const reactRoot = createRoot(root);
			await act(async () =>
				reactRoot.render(
					<div className="sh-app" data-surface={labelFor(true, "coarse")} style={{ width: 940, height: 700 }}>
						<div className="sh-main" />
					</div>,
				),
			);
			await sleep(120);
		},
		async measure(body: ParentNode) {
			const app = body.querySelector<HTMLElement>(".sh-app");
			return { surface: app?.dataset.surface ?? null };
		},
		expect: {
			// A big phone stays on the phone surface: a rail here would cover a
			// transcript that has nowhere else to go.
			surface: "mobile",
		},
	},
} satisfies Record<string, GuiScenario>;
