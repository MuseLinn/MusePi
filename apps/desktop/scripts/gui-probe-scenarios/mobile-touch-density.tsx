/**
 * Every control on the phone's screens, measured against the touch floor.
 *
 * The other mobile scenarios each measure one thing they were written for (the
 * tab bar floats, the settings page does not overflow). None of them answers
 * the question a phone actually asks: can a thumb hit this? A control that is
 * 32px tall passes every layout assertion and still fails in the hand.
 *
 * So this sweeps every interactive element the mounted screen renders and
 * reports the ones under the floor. The floor is 44 here rather than 48: iOS
 * HIG is 44pt and a few deliberate exceptions (a 44px swatch inside a 58px
 * row) are correct at that size, while anything smaller is a desktop control
 * that leaked into the phone shell.
 *
 * Widths 320 / 390 / 430 cover the narrowest phone still in use, the current
 * baseline, and a large phone — the three places a fixed `width: 40px` rule
 * behaves differently from a flex one.
 */
import { MobileSettings } from "@musepi/client-core/src/components/shell/MobileSettings";
import { type MobileTab, MobileTabBar } from "@musepi/client-core/src/components/shell/MobileTabBar";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** The platform floor this sweep enforces, in CSS px. */
const TOUCH_FLOOR = 44;

/**
 * The smallest a control may be PAINTED, whatever its hit area.
 *
 * The sweep used to assert only that the border box clears 44, which conflated
 * two different things: how big the thing looks and how big the thing a thumb
 * lands on is. Material separates them — a 40dp icon button inside a 48dp touch
 * target is the canonical example. This sheet keeps the distinction for any
 * control that still uses an `::after` hit pad, while the W425 header controls
 * paint their 44px target directly (no halo).
 *
 * Both are asserted now, because either one alone is wrong:
 *   - hit area only → a 20px dot with a 44px invisible halo passes, and it
 *     looks like a mistake even though it is tappable;
 *   - paint only     → a control with a painted halo shape can be flagged
 *     although the finger target is the platform size.
 *
 * 34 is the global painted floor here, not a target: the phone header's
 * controls must clear the stricter 44px touch baseline in their own scenario.
 */
const PAINT_FLOOR = 34;

/**
 * The floor for a control inside a pill track.
 *
 * A segmented item is not its own target: the tap lands in a 48px track and the
 * item fills it minus the groove's inset. The outer `.gui-seg` is measured as
 * its own control, so requiring 44 of the inner item would demand a 50px track
 * for no gain — the finger's target is the track. 40 is the honest floor behind
 * that reasoning: below it the item stops being a comfortable slice of a
 * 48px bar.
 */
const SEG_ITEM_FLOOR = 40;

/** True when the probe window is wider than it is tall. */
function isLandscapeWindow(): boolean {
	return window.innerWidth > window.innerHeight;
}

/**
 * The box a finger can actually land on: the border box, enlarged by an
 * `::after` when a control declares one as a hit pad. The W425 header controls
 * declare no pad and measure as their painted 44px box, which still has to
 * clear the floor on its own.
 *
 * Read from the pseudo-element's computed insets rather than assumed, so a
 * control that declares no pad measures as its painted box.
 */
function hitBox(node: HTMLElement): { w: number; h: number } {
	const rect = node.getBoundingClientRect();
	const after = getComputedStyle(node, "::after");
	if (after.content === "none" || after.content === "") return { w: rect.width, h: rect.height };
	const px = (value: string): number => {
		const parsed = Number.parseFloat(value);
		return Number.isFinite(parsed) ? parsed : 0;
	};
	// Only a negative inset grows the box; a positive one insets it, which the
	// border box already covers.
	const growX = Math.max(0, -px(after.left)) + Math.max(0, -px(after.right));
	const growY = Math.max(0, -px(after.top)) + Math.max(0, -px(after.bottom));
	return { w: rect.width + growX, h: rect.height + growY };
}

/**
 * Every element a finger can act on, excluding decorative wrappers.
 *
 * `<a>` is included only when it has an href — a bare anchor used as a layout
 * box is not a target. Disabled controls are included: they are still drawn at
 * a size, and a disabled control that is a different size from its enabled
 * siblings makes the row jump when it becomes available.
 */
function interactive(body: ParentNode): HTMLElement[] {
	// `[role='radiogroup']` is here for the segmented track. Its items are
	// buttons and are measured, but the TRACK is the control a finger lands on,
	// and a track shrunk to 30px squeezes every item inside it while each item
	// still clears its own (lower) floor. Without this the sweep reported a
	// clean page for a picker half its intended height — the comment above the
	// segment floor already claimed the track was measured, which it was not.
	const all = [
		...body.querySelectorAll<HTMLElement>(
			"button, [role='button'], [role='tab'], [role='switch'], [role='radiogroup'], a[href], input, select, textarea",
		),
	];
	return all.filter(node => {
		const rect = node.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0;
	});
}

/** The controls under the floor, with enough detail to find them again. */
function tooSmall(body: ParentNode): Array<{ tag: string; cls: string; w: number; h: number; label: string }> {
	return interactive(body)
		.map(node => {
			const rect = node.getBoundingClientRect();
			const hit = hitBox(node);
			return {
				tag: node.tagName.toLowerCase(),
				cls: (node.className ?? "").toString().split(/\s+/).filter(Boolean).slice(0, 2).join("."),
				w: Math.round(rect.width),
				h: Math.round(rect.height),
				hitW: Math.round(hit.w),
				hitH: Math.round(hit.h),
				label: (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 24),
			};
		})
		.filter(entry => {
			const floor = entry.tag === "button" && entry.cls.includes("gui-seg-item") ? SEG_ITEM_FLOOR : TOUCH_FLOOR;
			// Two separate contracts: the finger target, and the painted size.
			const hitTooSmall = entry.hitW < Math.min(floor, TOUCH_FLOOR) || entry.hitH < floor;
			const paintTooSmall = entry.w < Math.min(PAINT_FLOOR, floor) || entry.h < Math.min(PAINT_FLOOR, floor);
			return hitTooSmall || paintTooSmall;
		});
}

const scenarios = {
	// The settings tab: the densest screen on a phone, and the one a person
	// lands on right after a failed pairing.
	"mobile-touch-settings": {
		rootClasses: ["sh-has-tabbar"],
		// No `capture`: the settings page is taller than the viewport, and an
		// element capture of #root clips the rows this scenario is about.
		async render(root: HTMLElement) {
			await mount(<MobileSettings />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const small = tooSmall(body);
			return {
				elements: { screen: readElement(body.querySelector(".sh-mobile-settings")) },
				controls: interactive(body).length,
				tooSmall: small.length,
				// Named, not just counted: a count of 3 says nothing about which
				// three rules to fix, and this list is what the next change reads.
				offenders: small,
				floorOk: small.length === 0,
			};
		},
		expect: {
			// The contract. A number here would let a regression hide behind an
			// unchanged count, so the assertion is "none".
			floorOk: true,
		},
	},
	// The tab bar beside the content it floats over: the two must share a
	// floor, or the bar reads as a different system of controls.
	"mobile-touch-tabbar": {
		capture: ".sh-tabbar",
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(
				<div style={{ height: "640px", display: "grid", alignContent: "end" }}>
					<MobileTabBar active={"connect" as MobileTab} chatAvailable onChange={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const small = tooSmall(body);
			return {
				elements: { bar: readElement(body.querySelector(".sh-tabbar")) },
				controls: interactive(body).length,
				tooSmall: small.length,
				offenders: small,
				floorOk: small.length === 0,
			};
		},
		expect: { floorOk: true },
	},
	// The session header: the strip every session opens on.
	//
	// This was a real blind spot. The touch sweep mounted the settings page and
	// the tab bar, so the header's own controls were never measured — and the
	// header is where a phone's back and menu buttons live. Reverting those to
	// their old 40px left every scenario green, which is what this scenario
	// exists to prevent.
	"mobile-touch-header": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(
				<header className="sh-header">
					<button type="button" className="sh-btn sh-btn-icon" aria-label="back">
						←
					</button>
					<span className="sh-title">Session</span>
					<span className="sh-header-right">
						<button type="button" className="sh-btn sh-btn-icon" aria-label="sessions">
							▦
						</button>
						<button type="button" className="sh-btn sh-btn-icon" aria-label="new">
							✎
						</button>
						<button type="button" className="sh-btn sh-btn-icon" aria-label="pane">
							◫
						</button>
					</span>
				</header>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const small = tooSmall(body);
			const buttons = [...body.querySelectorAll<HTMLElement>(".sh-header .sh-btn-icon")];
			const sizes = buttons.map(node => {
				const rect = node.getBoundingClientRect();
				const hit = hitBox(node);
				return {
					w: Math.round(rect.width),
					h: Math.round(rect.height),
					hitW: Math.round(hit.w),
					hitH: Math.round(hit.h),
				};
			});
			return {
				elements: { first: readElement(buttons[0] ?? null) },
				controls: interactive(body).length,
				// A header with no tools would pass "nothing is too small", so the
				// count is part of the assertion.
				headerButtons: buttons.length,
				sizes,
				// The two halves of the contract, each measured on its own: the header
				// controls paint at the 44px baseline and their finger target is the
				// same box (W425 removed the invisible `::after` halo). Asserting both
				// catches a control that only looks big or only has an invisible pad.
				paintedOk: sizes.every(size => size.w >= PAINT_FLOOR && size.h >= PAINT_FLOOR),
				hitOk: sizes.every(size => size.hitW >= TOUCH_FLOOR && size.hitH >= TOUCH_FLOOR),
				tooSmall: small.length,
				offenders: small,
				floorOk: small.length === 0,
			};
		},
		expect: {
			headerButtons: { min: 4 },
			paintedOk: true,
			hitOk: true,
			floorOk: true,
		},
	},
	// Landscape: the same settings page on a short, wide window.
	//
	// Portrait and landscape fail in opposite directions, so one scenario cannot
	// cover both. Here the question is whether the width is used at all — a
	// single 480px column inside a 900px viewport leaves two thirds of the
	// screen empty while the person scrolls.
	"mobile-touch-settings-landscape": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(
				<div className="sh-tab-page">
					<MobileSettings />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const small = tooSmall(body);
			const page = body.querySelector<HTMLElement>(".sh-tab-page");
			const settings = body.querySelector<HTMLElement>(".sh-mobile-settings");
			const pageBox = page?.getBoundingClientRect();
			const settingsBox = settings?.getBoundingClientRect();
			return {
				elements: { page: readElement(page), settings: readElement(settings) },
				controls: interactive(body).length,
				tooSmall: small.length,
				offenders: small,
				floorOk: small.length === 0,
				// Share of the window the settings actually occupy. Portrait
				// measures ~73%; landscape before the fix measured 36%.
				widthShare: pageBox && window.innerWidth > 0 ? Math.round((pageBox.width / window.innerWidth) * 100) : 0,
				// Two columns means the sections sit side by side; measured by the
				// settings block being wider than a single column ever was.
				settingsWidth: settingsBox ? Math.round(settingsBox.width) : 0,
			};
		},
		// Asserted only when the window really is a landscape one. Running this
		// scenario at 390x780 would ask a portrait screen to satisfy a landscape
		// contract, and a red result there would say nothing about the shipped
		// orientation — it would just be the wrong question.
		expect: {
			floorOk: true,
			...(isLandscapeWindow()
				? {
						// The width is the point: a third of the screen is the defect.
						widthShare: { min: 60 },
						settingsWidth: { min: 480 },
					}
				: {}),
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
