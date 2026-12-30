/**
 * The reconnect banner on a phone must not sit on the header.
 *
 * Measured on the emulator: a `position: fixed` strip 8px below the status bar
 * landed across the session title and the header tools — "Reconnecting…" drew
 * over the word "Session". The base rule is right on the desktop shell, where
 * the header is a thin bar with room above it; on a phone the same rule puts
 * it in the reading path.
 *
 * The ended banner was already docked above the tab bar. This scenario pins the
 * same outcome for the transient one, and it measures rectangles rather than
 * the rule, so a future shorthand change fails here instead of on a device.
 */
import { Banners } from "@musepi/client-core/src/components/shell/Banners";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** A header the banner must not cover. */
function headerMarkup() {
	return (
		<div className="sh-app" data-surface="mobile">
			<header className="sh-header" data-probe="header">
				<button type="button" className="sh-btn sh-btn-icon" aria-label="back">
					←
				</button>
				<span className="sh-title" data-probe="title">
					Session
				</span>
			</header>
		</div>
	);
}

/** Does one rectangle overlap another? */
function overlaps(a: DOMRect, b: DOMRect): boolean {
	return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

const scenarios = {
	"mobile-banner-reconnecting": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(
				<div style={{ position: "relative", height: "780px" }}>
					{headerMarkup()}
					<Banners
						phase="reconnecting"
						endedReason={null}
						blocking={false}
						onRejoin={() => {}}
						onNewLink={() => {}}
					/>
				</div>,
				root,
			);
			// Banners holds the reconnecting strip for its 1500ms recovery grace
			// before mounting it; wait past the grace or this measures an empty box.
			await new Promise(resolve => setTimeout(resolve, 1800));
		},
		async measure(body: ParentNode) {
			const banner = body.querySelector<HTMLElement>(".sh-banner");
			const title = body.querySelector<HTMLElement>("[data-probe='title']");
			const header = body.querySelector<HTMLElement>("[data-probe='header']");
			const b = banner?.getBoundingClientRect();
			const t = title?.getBoundingClientRect();
			const h = header?.getBoundingClientRect();
			return {
				elements: { banner: readElement(banner), title: readElement(title) },
				// The whole point: the strip must be out of the header's box.
				coversTitle: Boolean(b && t && overlaps(b, t)),
				coversHeader: Boolean(b && h && overlaps(b, h)),
				// In thumb reach rather than under the status bar.
				bottomHalf: b ? b.top > window.innerHeight / 2 : false,
				visible: Boolean(b && b.width > 0 && b.height > 0),
				text: banner?.textContent?.trim() ?? "",
			};
		},
		expect: {
			coversTitle: false,
			coversHeader: false,
			visible: true,
			// Phones get the docked position, so the strip sits low on screen.
			bottomHalf: true,
		},
	},
	"mobile-banner-connecting": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(
				<div style={{ position: "relative", height: "780px" }}>
					{headerMarkup()}
					<Banners
						phase="connecting"
						endedReason={null}
						blocking={false}
						onRejoin={() => {}}
						onNewLink={() => {}}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const banner = body.querySelector<HTMLElement>(".sh-banner");
			const header = body.querySelector<HTMLElement>("[data-probe='header']");
			const b = banner?.getBoundingClientRect();
			const h = header?.getBoundingClientRect();
			return {
				elements: { banner: readElement(banner) },
				coversHeader: Boolean(b && h && overlaps(b, h)),
				visible: Boolean(b && b.width > 0 && b.height > 0),
			};
		},
		expect: { coversHeader: false, visible: true },
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
