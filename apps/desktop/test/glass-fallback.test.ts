import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The no-backdrop-filter degradation story (absorbed from the reference
 * centre after its Linux AppImage went transparent): engines without
 * backdrop-filter drop the blur declaration at parse time, leaving only
 * translucent tints — glass surfaces must solidify instead. Token-level
 * solidification covers hand-rolled surfaces that paint from the shared
 * glass tokens; the selector block covers the shared pane material
 * (warp layers off, opaque fill, hue re-assert, focus ring).
 *
 * A real no-backdrop engine cannot be emulated in the harness, so this
 * pins the stylesheet contract structurally, like slider-tokens does.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const TOKENS = "packages/client-core/src/styles/tokens.css";
const MATERIAL = "packages/client-core/src/styles/liquid-glass.css";
const OVERLAY_FALLBACK = "packages/client-core/src/styles/overlay-fallback.css";
const BASE = "apps/desktop/src/styles/gui-base.css";
const SHELL = "packages/client-core/src/components/shell/shell.css";

const NOT_SUPPORTED = "@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))";

function blockAfter(css: string, marker: string): string {
	const at = css.indexOf(marker);
	if (at < 0) return "";
	// The block's own closing brace at column 0 after the marker.
	const end = css.indexOf("\n}\n", at);
	return css.slice(at, end < 0 ? undefined : end);
}

describe("dialog cards wear the shared pane material, not hand-rolled blur", () => {
	// The reference centre renders every dock/modal surface through ONE
	// Glass primitive ("there is no CSS copy of the material"). These four
	// card surfaces were hand-rolled backdrop-filter copies; each now
	// mounts the shared `.gui-liquid-glass` material and keeps only its
	// own layout in its rule.
	const jsxSurfaces: Array<[string, string]> = [
		["apps/desktop/src/plugins/board-page/TaskModal.tsx", "gui-task-modal-card gui-liquid-glass"],
		["apps/desktop/src/plugins/board-page/BoardPage.tsx", "gui-board-focus-card gui-liquid-glass"],
		["packages/client/ui-composer/src/composer/OnboardingOverlay.tsx", "gui-onboarding-card gui-liquid-glass"],
		["packages/client/ui-layout/src/client/AnnouncementOverlay.tsx", "gui-onboarding-card gui-liquid-glass"],
		["packages/client/ui-primitives/src/client/FloatingNoticeCard.tsx", "gui-update-toast-pane gui-liquid-glass"],
		["packages/client/ui-layout/src/client/UpdateToast.tsx", "<FloatingNoticeCard"],
		["packages/client-core/src/components/AskCard.tsx", "gui-ask-card gui-liquid-glass"],
		["packages/client-core/src/components/ApprovalCard.tsx", "gui-ask-card gui-liquid-glass"],
		["packages/client-core/src/components/SecretCard.tsx", "gui-ask-card gui-liquid-glass"],
	];

	test("each migrated surface mounts the shared material class", () => {
		for (const [file, needle] of jsxSurfaces) {
			expect(read(file), file).toContain(needle);
		}
	});

	test("their own rules no longer redeclare the material", () => {
		const widgets = read("apps/desktop/src/styles/gui-widgets.css");
		const board = read("apps/desktop/src/styles/gui-board.css");
		const misc = read("apps/desktop/src/styles/gui-misc.css");
		const blocks: Array<[string, string]> = [
			[widgets, ".gui-task-modal-card {"],
			[widgets, ".gui-onboarding-card {"],
			[widgets, ".gui-update-toast-pane {"],
			[board, ".gui-board-focus-card {"],
			[misc, ".gui-ask-card {"],
		];
		for (const [css, selector] of blocks) {
			const at = css.indexOf(selector);
			expect(at, selector).toBeGreaterThanOrEqual(0);
			const block = css.slice(at, css.indexOf("}", at));
			// Declarations, not mentions (the onboarding rule's comment
			// legitimately discusses its old backdrop-filter ancestor).
			expect(block, selector).not.toMatch(/backdrop-filter\s*:/);
			expect(block, selector).not.toContain("background: var(--glass-sheen)");
		}
	});
});

describe("no-backdrop-filter fallback", () => {
	test("glass tokens solidify to the opaque card surface", () => {
		const block = blockAfter(read(TOKENS), NOT_SUPPORTED);
		expect(block).not.toBe("");
		for (const token of [
			"--glass-bg-strong",
			"--glass-card-bg",
			"--glass-float-bg",
			"--glass-pane-tint-thin",
			"--glass-pane-tint-ultrathick",
		]) {
			expect(block).toContain(token);
		}
		expect(block).toContain("var(--gui-card-surface)");
	});

	test("the shared pane material solidifies and hides its warp layers", () => {
		const block = blockAfter(read(MATERIAL), NOT_SUPPORTED);
		expect(block).not.toBe("");
		expect(block).toContain(".gui-liquid-glass-warp");
		expect(block).toContain("display: none");
		expect(block).toContain("var(--glass-card-bg)");
		// Hue modifiers re-assert on the solid surface.
		expect(block).toContain(".gui-pane-accent");
		expect(block).toContain(".gui-pane-danger");
		// Focus ring follows the pane edge through the offset token.
		expect(block).toContain("--gui-lg-focus-offset");
	});

	test("reduced-transparency fallback hides the warp and disables the frost layer", () => {
		// The runtime sets [data-lg-filter] on the pane once the displacement
		// map decodes, so `liquid-glass.css`'s
		// `.gui-liquid-glass[data-lg-filter] .gui-liquid-glass-frost` rule
		// outranks a bare `.gui-liquid-glass-frost { backdrop-filter: none }`.
		// Hiding the warp (matching @supports-not) is what actually stops the
		// oversampled backdrop sample in reduced-transparency mode.
		const css = read(OVERLAY_FALLBACK);
		const marker = "@media (prefers-reduced-transparency: reduce)";
		const at = css.lastIndexOf(marker);
		expect(at).toBeGreaterThanOrEqual(0);
		const after = css.slice(at);
		const next = after.indexOf("@supports not", 1);
		const block = next >= 0 ? after.slice(0, next) : after;
		expect(block).toContain(".gui-liquid-glass-warp");
		expect(block).toContain("display: none !important");
		expect(block).toContain(".gui-liquid-glass-frost");
		expect(block).toContain("backdrop-filter: none !important");
	});

	test("the ask-card entrance animates transform only (opacity would void the pane frost)", () => {
		const board = read("apps/desktop/src/styles/gui-board.css");
		const at = board.indexOf("@keyframes gui-ask-pop-in");
		expect(at).toBeGreaterThanOrEqual(0);
		const block = board.slice(at, board.indexOf("\n}", at));
		expect(block).not.toMatch(/^\s*opacity\s*:/m);
	});

	test("a pending approval wears the static warm glow token, not an animated beam", () => {
		// The reference centre swaps the pane shadow for a warm approval glow
		// while pending; an animated beam around the card was our divergent
		// mechanism (and animated paint on the pane's wrapper). The glow is
		// now a shadow-token swap on the approval marker class.
		const card = read("packages/client-core/src/components/ApprovalCard.tsx");
		expect(card).not.toContain("BorderBeam");
		const composerCss = read("apps/desktop/src/styles/gui-composer.css");
		const at = composerCss.indexOf(".gui-approval-card {");
		expect(at).toBeGreaterThanOrEqual(0);
		const block = composerCss.slice(at, composerCss.indexOf("}", at));
		expect(block).toContain("--glass-pane-shadow");
	});

	test("reduced motion collapses durations to 0s, never 0.01ms (manufactured-transition guard)", () => {
		for (const file of [BASE, SHELL]) {
			const css = read(file);
			expect(css).toContain("@media (prefers-reduced-motion: reduce)");
			expect(css).toContain("animation-duration: 0s !important");
			expect(css).toContain("transition-duration: 0s !important");
			// Declaration values only — the rationale comments name the old
			// value to explain why it is gone.
			expect(css).not.toContain("animation-duration: 0.01ms");
			expect(css).not.toContain("transition-duration: 0.01ms");
		}
	});
});
