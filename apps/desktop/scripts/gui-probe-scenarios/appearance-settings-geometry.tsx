/**
 * Settings chrome geometry (user report): the settings content card was a
 * single 8px inset with its own shadow/border recipe — 8px closer to every
 * edge than the global floating cards — and the nav column had no card at
 * all, running edge-to-edge to the window bottom. The appearance hero
 * stacked three more wrongs: an outer window card around the session card,
 * the left rail keeping its main-shell top clearance (header + gutter) so
 * the three hero cards read at three top edges and two heights, and the
 * 420px fixed session height against the stretched rails.
 *
 * This scene mounts the REAL SettingsNav + hero composition at a desktop
 * window size and measures the cards against the window edges the way the
 * global L1 cards sit: top = header + one gutter, bottom = two gutters,
 * left/right = one gutter to the window (content) / panel (nav), and the
 * three hero cards sharing one top and bottom edge.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import { SettingsNav } from "../../src/plugins/settings-shell/SettingsNav";

const noop = () => {};
const shell = (
	<div
		data-probe-window
		style={
			{
				width: 1440,
				height: 900,
				position: "relative",
				display: "flex",
				background: "var(--bg)",
			} as CSSProperties
		}
	>
		<div id="gui-settings-nav-slot" className="gui-settings-nav-slot" style={{ width: 256 }}>
			<SettingsNav
				extTabs={[]}
				activeSection="appearance"
				onSelect={noop}
				onBack={noop}
				query=""
				onQueryChange={noop}
			/>
		</div>
		<div className="gui-chat-col" style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
			{/* Resident shared header (the one topbar) — 48px band above the surface. */}
			<header className="gui-header flex h-12 flex-shrink-0" aria-hidden />
			<div className="gui-view-enter">
				<div className="gui-settings-view">
					<div style={{ display: "flex", minHeight: 0, flex: 1 }}>
						<div className="gui-settings-main">
							<div className="gui-settings-surface">
								<div className="gui-settings-content">
									<AppearanceSettingsPage rpc={null} />
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>
);

const scenarios = {
	"appearance-settings-geometry": {
		capture: ".gui-settings-surface",
		async render(root: HTMLElement) {
			await mount(shell, root);
			await sleep(150);
		},
		async measure(body: ParentNode) {
			const rect = (sel: string) => body.querySelector(sel)?.getBoundingClientRect() ?? null;
			const windowBox = body.querySelector<HTMLElement>("[data-probe-window]")?.getBoundingClientRect();
			const surface = rect(".gui-settings-surface");
			const navCol = rect(".gui-settings-nav-col");
			const heroWindow = rect(".gui-appearance-hero-window");
			const heroSession = rect(".gui-appearance-hero .gui-effect-preview--session");
			const heroLeft = rect(".gui-appearance-hero .gui-rail");
			const heroRight = rect(".gui-appearance-hero .gui-right-rail");
			const surfaceEl = body.querySelector<HTMLElement>(".gui-settings-surface");
			const surfaceStyle = surfaceEl ? getComputedStyle(surfaceEl) : null;
			const heroWindowEl = body.querySelector<HTMLElement>(".gui-appearance-hero-window");
			const heroWindowStyle = heroWindowEl ? getComputedStyle(heroWindowEl) : null;
			return {
				elements: {
					surface: readElement(surfaceEl),
					navCol: readElement(body.querySelector(".gui-settings-nav-col")),
					heroWindow: readElement(body.querySelector(".gui-appearance-hero-window")),
				},
				windowHeight: Math.round(windowBox?.height ?? -1),
				surfaceTop: windowBox && surface ? Math.round(surface.top - windowBox.top) : -1,
				surfaceBottomGap: windowBox && surface ? Math.round(windowBox.bottom - surface.bottom) : -1,
				surfaceLeftGap: windowBox && surface ? Math.round(surface.left - windowBox.left) : -1,
				surfaceRightGap: windowBox && surface ? Math.round(windowBox.right - surface.right) : -1,
				navTop: windowBox && navCol ? Math.round(navCol.top - windowBox.top) : -1,
				navBottomGap: windowBox && navCol ? Math.round(windowBox.bottom - navCol.bottom) : -1,
				navLeftGap: windowBox && navCol ? Math.round(navCol.left - windowBox.left) : -1,
				heroWindowExists: heroWindow !== null,
				heroWindowBorder: heroWindowStyle?.borderTopWidth ?? "",
				heroWindowShadow: heroWindowStyle?.boxShadow ?? "",
				heroTopsAligned:
					heroSession && heroLeft && heroRight
						? Math.abs(heroSession.top - heroLeft.top) <= 1 && Math.abs(heroSession.top - heroRight.top) <= 1
						: false,
				heroBottomsAligned:
					heroSession && heroLeft && heroRight
						? Math.abs(heroSession.bottom - heroLeft.bottom) <= 1 &&
							Math.abs(heroSession.bottom - heroRight.bottom) <= 1
						: false,
				surfaceBorder: surfaceStyle?.borderTopWidth ?? "",
				surfaceShadow: surfaceStyle?.boxShadow ?? "",
			};
		},
		expect: {
			// Global L1 card geometry: top edge one gutter below the 48px
			// header band (56), content card two gutters from the window
			// bottom (16) and one gutter from the window right edge (8);
			// the nav card mirrors it on the left (8) with the same bottom.
			surfaceTop: 56,
			surfaceBottomGap: 16,
			surfaceRightGap: 8,
			navTop: 56,
			navBottomGap: 16,
			navLeftGap: 8,
			// The hero wrapper stays (it carries `inert` and the flex row) but
			// paints no card of its own: no border, no shadow — the three
			// cards inside are the L1 cards, sharing top and bottom edges.
			heroWindowExists: true,
			heroWindowBorder: "0px",
			heroWindowShadow: "none",
			heroTopsAligned: true,
			heroBottomsAligned: true,
			surfaceBorder: "1px",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
