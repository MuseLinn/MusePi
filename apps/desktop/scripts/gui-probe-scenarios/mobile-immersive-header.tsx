/**
 * The phone header is the top edge of one surface, not a bar on top of a page.
 *
 * Both shells were asked for the same thing: the title area should be
 * immersive like the HarmonyOS one (MuseSettings.titleBar uses the platform's
 * IMMERSIVE_GRADIENT_BLUR — at rest the bar IS the page, no plate and no
 * line), and the floating controls share one glass language: the island and
 * the right cluster are two capsules on the same 44px baseline, and the icon
 * buttons are flat hit targets inside the right capsule rather than separate
 * discs.
 *
 * What is asserted here is the contract that makes it immersive, because all
 * three failure modes look fine in a screenshot of the header alone:
 *
 *  - a tinted background + bottom hairline = a slab pasted on the page;
 *  - a full-width `backdrop-filter` = the 33ms/frame the 0.8.0 device run
 *    measured, spent on a band instead of on a floating object;
 *  - an icon that paints its own glass or tint = a second style system in the
 *    same row (W425), instead of one shared capsule owning the material.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

/** A fake client: the header only reads fields off the snapshot. The
 *  snapshot carries the full PeerSnapshot shape (Maps included) because
 *  the mobile island reads `activeTools.size` unguarded (#W361). */
function fakeClient(): never {
	const snapshot = {
		phase: "live",
		endedReason: null,
		header: {
			type: "session",
			id: "s-1",
			timestamp: "2026-12-03T00:00:00Z",
			cwd: "/Users/muse/projects/musepi",
			title: "relay reconnect audit",
		},
		entries: [],
		state: {
			isStreaming: false,
			queuedMessageCount: 0,
			sessionName: "relay reconnect audit",
			model: { name: "deepseek-v4.1-flash" },
			thinkingLevel: "medium",
			participants: [],
			cwd: "/Users/muse/projects/musepi",
			contextUsage: { percent: 27 },
		},
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		stream: null,
		streamDone: false,
		activeTools: new Map(),
		working: false,
		compacting: false,
		roundDurations: new Map(),
		readOnly: false,
		workspace: [],
		focusedSessionId: "s-1",
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
	};
	return {
		getSnapshot: () => snapshot,
		subscribe: () => () => {},
		on: () => () => {},
		rpc: async () => [],
	} as never;
}

const scenarios = {
	"mobile-immersive-header": {
		preset: "phone",
		rootClasses: ["sh-has-tabbar"],
		// Capture the top strip only: the question is whether the header reads as
		// part of the page, and a full-page shot at 390px makes a 40px difference
		// invisible.
		capture: ".sh-header",
		async render(root: HTMLElement) {
			const { HeaderBar } = await import("@musepi/client-core/src/components/shell/HeaderBar");
			const { MobileTabBar } = await import("@musepi/client-core/src/components/shell/MobileTabBar");
			await mount(
				<div className="sh-app" data-surface="mobile" style={{ display: "flex", flexDirection: "column" }}>
					<HeaderBar
						client={fakeClient()}
						railOpen={false}
						onToggleRail={() => {}}
						onLeave={() => {}}
						activePanel={null}
						onSelectPanel={() => {}}
						currentLink="ws://127.0.0.1:7466/r/x#y"
						onSwitchTo={() => {}}
						sessions={null}
						focusedSessionId={null}
						onSelectSession={() => {}}
						onNewSession={() => {}}
					/>
					{/* A page body with a gradient, like the real one: the header has
					 * to let THIS through at its lower edge. */}
					<main
						className="sh-main"
						style={{
							flex: 1,
							minHeight: 0,
							background: "linear-gradient(180deg, #101014 0%, #1b1520 100%)",
						}}
					/>
					<MobileTabBar active="settings" chatAvailable onChange={() => {}} />
				</div>,
				root,
			);
			await sleep(500);
		},
		async measure(body: ParentNode) {
			const header = body.querySelector<HTMLElement>(".sh-header");
			const icons = [...body.querySelectorAll<HTMLElement>(".sh-header .sh-btn-icon")];
			const app = body.querySelector<HTMLElement>(".sh-app");
			const style = header === null ? null : getComputedStyle(header);
			const firstIcon = icons[0] ?? null;
			const iconStyle = firstIcon === null ? null : getComputedStyle(firstIcon);
			const iconBox = firstIcon?.getBoundingClientRect();
			const capsule = body.querySelector<HTMLElement>(".sh-header-capsule");
			const capsuleStyle = capsule === null ? null : getComputedStyle(capsule);
			const island = body.querySelector<HTMLElement>(".gui-agent-island");
			const islandStyle = island === null ? null : getComputedStyle(island);
			const capsuleRadius = capsuleStyle?.borderTopLeftRadius ?? null;
			// The scrim the header paints to keep its title legible over content.
			const scrim = header === null ? null : getComputedStyle(header, "::before");
			const iconHeights = icons.map(icon => Math.round(icon.getBoundingClientRect().height));
			return {
				elements: {
					header: readElement(header),
					firstIcon: readElement(firstIcon),
					app: readElement(app),
				},
				// No plate: a tinted background or a hairline under the header is
				// what makes it read as a separate band.
				headerBackgroundIsClear: (style?.backgroundColor ?? "rgb(0, 0, 0)") === "rgba(0, 0, 0, 0)",
				headerBorderWidth: style?.borderBottomWidth ?? null,
				// The 0.8.0 device constraint: a full-width band must not blur.
				headerBackdrop: style?.backdropFilter ?? null,
				// ...but the title still needs a surface to sit on.
				hasScrim: scrim !== null && (scrim.backgroundImage ?? "none") !== "none",
				// And that surface must be the SAME colour as the page under it.
				// This bug shipped twice: the scrim was painted in `--bg`, but the
				// mobile ground is `--bg` mixed 6% toward black, so the scrim drew a
				// pale band that read as the "分区" the sheet was supposed to remove.
				// A fade only disappears when its colour matches what it fades out of.
				scrimMatchesGround: (() => {
					if (header === null || app === null) return true;
					// Resolve the scrim's first stop by painting it into a probe box.
					const probe = document.createElement("div");
					probe.style.background =
						(scrim?.backgroundImage ?? "").match(/rgb[a]?\([^)]*\)|oklab\([^)]*\)|oklch\([^)]*\)/g)?.[0] ?? "";
					document.body.appendChild(probe);
					const scrimFirst = getComputedStyle(probe).backgroundColor;
					probe.remove();
					const ground = getComputedStyle(app).backgroundColor;
					// Compare channel-wise; a 1-unit rounding difference is invisible.
					const nums = (value: string): number[] => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
					const a = nums(scrimFirst);
					const b = nums(ground);
					if (a.length < 3 || b.length < 3) return true;
					return a.every((v, i) => Math.abs(v - b[i]!) < 3);
				})(),
				// W425: one glass capsule owns the material; icons are flat 44px
				// controls inside it, sharing the capsule's full-pill radius.
				iconCount: icons.length,
				iconsUseSharedCapsule:
					capsule !== null && icons.every(icon => icon.closest(".sh-header-capsule") === capsule),
				iconsCarryNoMaterialClass: icons.every(icon => !icon.classList.contains("gui-liquid-glass")),
				iconSize: iconBox === null ? null : Math.round(iconBox.width),
				iconBackground: iconStyle?.backgroundColor ?? null,
				iconBorderRadius: iconStyle?.borderTopLeftRadius ?? null,
				iconsShareCapsuleRadius:
					capsuleRadius !== null &&
					icons.every(icon => getComputedStyle(icon).borderTopLeftRadius === capsuleRadius),
				capsuleGlassBackground: capsuleStyle?.backgroundColor ?? null,
				capsuleHasBackdrop: (capsuleStyle?.backdropFilter ?? "none") !== "none",
				capsuleHeight: capsule === null ? 0 : Math.round(capsule.getBoundingClientRect().height),
				islandHeight: island === null ? 0 : Math.round(island.getBoundingClientRect().height),
				sameGlassSurface:
					islandStyle !== null &&
					capsuleStyle !== null &&
					islandStyle.backgroundColor === capsuleStyle.backgroundColor &&
					islandStyle.backgroundColor !== "rgba(0, 0, 0, 0)",
				// Every control the same size, and none of them a finger-hostile target.
				iconsUniform: iconHeights.length > 0 && new Set(iconHeights).size === 1,
				// The bottom: the app must reach the screen's bottom edge. A
				// `--sh-tabbar-space` reserve here leaves a strip of bare background
				// under the pill.
				appPaddingBottom: app === null ? null : getComputedStyle(app).paddingBottom,
				// ...but the composer is INTERACTIVE, so the pill must not sit on
				// it. The composer paints to the edge and lifts only its content:
				// measured on device before this, the input box sat at 838–872 and
				// the bar at 821–881 — the bar covered the field.
				composerClearsBar: (() => {
					const composer = body.querySelector<HTMLElement>(".sh-composer");
					const bar = body.querySelector<HTMLElement>(".sh-tabbar");
					if (composer === null || bar === null) return true;
					const pad = Number.parseFloat(getComputedStyle(composer).paddingBottom) || 0;
					return composer.getBoundingClientRect().bottom - pad <= bar.getBoundingClientRect().top + 1;
				})(),
			};
		},
		expect: {
			headerBackgroundIsClear: true,
			headerBorderWidth: "0px",
			headerBackdrop: "none",
			hasScrim: true,
			scrimMatchesGround: true,
			iconsUseSharedCapsule: true,
			iconsCarryNoMaterialClass: true,
			iconSize: { min: 44, max: 44 },
			iconBackground: "rgba(0, 0, 0, 0)",
			iconsShareCapsuleRadius: true,
			capsuleHasBackdrop: true,
			capsuleHeight: 44,
			islandHeight: 44,
			sameGlassSurface: true,
			iconsUniform: true,
			appPaddingBottom: "0px",
			composerClearsBar: true,
		},
	},
	"mobile-immersive-bottom": {
		rootClasses: ["sh-has-tabbar"],
		// The fixture is pinned to the viewport, so capture it explicitly rather
		// than letting the harness shoot a zero-height #root.
		capture: ".sh-app",
		async render(root: HTMLElement) {
			const { MobileTabBar } = await import("@musepi/client-core/src/components/shell/MobileTabBar");
			await mount(
				<div
					className="sh-app"
					data-surface="mobile"
					style={{
						display: "flex",
						flexDirection: "column",
						/* Pinned to the viewport: a `height: 100vh` inside the probe's
						 * padded #root overflowed by the harness's own margin and made the
						 * composer report 20px past the screen, which read as the pill
						 * covering the input. The measurement is about the app's own
						 * geometry, not the fixture's. */
						position: "fixed",
						inset: 0,
					}}
				>
					<header className="sh-header" style={{ flex: "none" }} />
					<main
						className="sh-main"
						style={{ flex: 1, minHeight: 0, background: "linear-gradient(180deg,#101014,#1b1520)" }}
					/>
					{/* A stand-in composer with the real class: the contract is the
					 * class's padding, not the editor inside it. */}
					<div className="sh-composer" style={{ flex: "none" }}>
						<div style={{ height: 60, borderRadius: 16, background: "rgba(255,255,255,0.08)" }} />
					</div>
					<MobileTabBar active="settings" chatAvailable onChange={() => {}} />
				</div>,
				root,
			);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const composer = body.querySelector<HTMLElement>(".sh-composer");
			const bar = body.querySelector<HTMLElement>(".sh-tabbar");
			const app = body.querySelector<HTMLElement>(".sh-app");
			const pad = composer === null ? 0 : Number.parseFloat(getComputedStyle(composer).paddingBottom) || 0;
			const composerBottom = composer?.getBoundingClientRect().bottom ?? 0;
			const barTop = bar?.getBoundingClientRect().top ?? 0;
			return {
				elements: { composer: readElement(composer), bar: readElement(bar), app: readElement(app) },
				appPaddingBottom: app === null ? null : getComputedStyle(app).paddingBottom,
				// Raw numbers, so a failing gap can be diagnosed instead of guessed.
				raw: {
					composerBottom: Math.round(composerBottom),
					composerPad: Math.round(pad),
					barTop: Math.round(barTop),
					viewport: window.innerHeight,
					tabbarSpace: getComputedStyle(document.documentElement).getPropertyValue("--sh-tabbar-space"),
				},
				// The app paints to the screen's bottom edge...
				appReachesEdge:
					app === null ? false : Math.round(app.getBoundingClientRect().bottom) >= window.innerHeight - 1,
				// ...the composer's CONTENT stops above the pill...
				composerContentClearsBar: composerBottom - pad <= barTop + 1,
				// ...and the gap between them is small (not 90px of dead air).
				gapToBar: Math.round(barTop - (composerBottom - pad)),
			};
		},
		expect: {
			appPaddingBottom: "0px",
			appReachesEdge: true,
			composerContentClearsBar: true,
			gapToBar: { min: -4, max: 24 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
