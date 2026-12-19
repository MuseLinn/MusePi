import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "../src/styles/pet-window.css"), "utf8");

const petMain = readFileSync(join(import.meta.dir, "../src/pet-main.tsx"), "utf8");
const bubbles = readFileSync(join(import.meta.dir, "../src/companion-bubbles.tsx"), "utf8");

describe("pet quick-bar interaction guards", () => {
	test("Enter-to-submit is IME-guarded in both pet inputs (candidate confirm must not send)", () => {
		// Every other Enter-to-submit surface in the app guards composition
		// (HeroComposer, AskCard, SecretCard...). The pet inputs did not:
		// confirming a pinyin candidate with Enter submitted mid-composition.
		for (const [name, src] of [
			["pet-main", petMain],
			["companion-bubbles", bubbles],
		] as const) {
			expect(src, name).toContain("isComposing");
			expect(src, name).toContain("229");
		}
	});

	test("dragging files over the bar highlights it as a drop target", () => {
		expect(petMain).toContain("onDragEnter");
		expect(petMain).toContain("--drag-over");
		expect(css).toMatch(/\.pet-window__quickbar--drag-over\s*\{[^}]*box-shadow:/);
	});

	test("the add menu animates in (it was the one hard pop in an animated surface)", () => {
		const menu = css.match(/\.pet-window__quickbar-menu\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(menu).toMatch(/animation:\s*pet-quickbar-menu-in/);
		const frames = css.match(/@keyframes pet-quickbar-menu-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		expect(frames).toContain("transform:");
	});

	test("losing window focus releases a held-open bar (no stuck-expanded state)", () => {
		expect(petMain).toContain("const onBlur = (): void => setQuickbarHeld(false);");
	});
});

describe("pet quick-bar composer CSS", () => {
	test("the composing state fades out only the row's own buttons", () => {
		// The field's add and send controls live inside
		// .pet-window__quickbar-composer. A descendant selector on
		// .pet-window__quickbar-btn hid them together with the row, which is
		// why the leading add button never appeared in the open field.
		expect(css).not.toMatch(/\.pet-window__quickbar--composing\s+\.pet-window__quickbar-btn/);
		expect(css).toMatch(/\.pet-window__quickbar--composing\s*>\s*\.pet-window__quickbar-btn/);
	});

	test("the collapsed bar is a visible, clickable sliver; its buttons stay inert", () => {
		// Discoverability fix: the collapsed bar used to be fully invisible
		// (opacity 0), so its existence was only learnable by accident. It now
		// rests as a faded pill whose surface accepts the click that expands
		// it, while the buttons inside stay pointer-inert until expanded —
		// a faded button must never fire.
		const collapsed = css.match(/\.pet-window__quickbar--collapsed\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(collapsed).toMatch(/opacity:\s*0\.45/);
		expect(collapsed).toMatch(/pointer-events:\s*auto/);
		expect(css).toMatch(
			/\.pet-window__quickbar--collapsed[^{]*\.pet-window__quickbar-btn[^{]*\{[^}]*pointer-events:\s*none/,
		);
	});

	test("composer lead/send targets and attachment removal meet the 24px floor", () => {
		const lead =
			css.match(/\.pet-window__quickbar-btn--lead,\s*\.pet-window__quickbar-btn--send\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(lead).toContain("width: 24px");
		expect(lead).toContain("height: 24px");
		const remove = css.match(/\.pet-window__quickbar-attachment-remove\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(remove).toContain("width: 20px");
		expect(remove).toContain("height: 20px");
	});

	test("attachment chips are inline inside the composer field, not a separate row", () => {
		expect(petMain).toContain('className="pet-window__quickbar-field"');
		expect(petMain).toContain('className="pet-window__quickbar-attachment-name"');
		expect(petMain).toContain('className="pet-window__quickbar-attachments"');
		const field = css.match(/\.pet-window__quickbar-field\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(field).toContain("flex-wrap: wrap");
		const list = css.match(/\.pet-window__quickbar-attachments\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(list).toContain("display: contents");
		expect(list).not.toContain("position: absolute");
		const name = css.match(/\.pet-window__quickbar-attachment-name\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(name).toContain("text-overflow: ellipsis");
		expect(name).toContain("white-space: nowrap");
	});

	test("W580 the open morph starts its height spring at the empty composer's measured height so no mid-flight target change damps the overshoot", () => {
		expect(petMain).toContain("const QUICKBAR_EMPTY_COMPOSER_HEIGHT = 36;");
		expect(petMain).toContain("useState(QUICKBAR_EMPTY_COMPOSER_HEIGHT)");
		expect(petMain).toContain("setComposerBoxHeight(QUICKBAR_EMPTY_COMPOSER_HEIGHT);");
		// The old hold-until-onDone variant kept the target frozen for the whole
		// 4s animation cap, so typing during the morph was ignored.
		expect(petMain).not.toContain("composerOpeningRef");
	});

	test("the open field lets popovers escape the pill", () => {
		// The add menu and the attachment error sit above the pill. The
		// collapsed row's shrink-wrap clip cut them off entirely until the
		// composing state opted out of overflow: hidden.
		const block = css.match(/\.pet-window__quickbar--composing\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(block).toMatch(/overflow:\s*visible/);
	});

	test("W580 wrapped or attachment-carrying composer is a rounded rectangle with body-flow chips and bottom controls", () => {
		expect(petMain).toContain("const QUICKBAR_PILL_TEXT_WIDTH = 182;");
		expect(petMain).toContain("measureQuickbarTextWidth(el, text) > QUICKBAR_PILL_TEXT_WIDTH");
		expect(petMain).not.toContain("setComposerWrapped(contentHeight >");
		expect(petMain).toContain("composerOpen && (composerWrapped || attachments.length > 0)");
		expect(petMain).toContain("pet-window__quickbar--composer-rect");
		// Single-line stays a capsule; the rectangle only arrives with content.
		const rect =
			css.match(/\.pet-window__quickbar--composing\.pet-window__quickbar--composer-rect\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(rect).toContain("border-radius: var(--radius-2xl)");
		const grid =
			css.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-composer\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(grid).toContain("display: grid");
		expect(grid).toContain('"body body body"');
		expect(grid).toContain('"lead . send"');
		const chips =
			css.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-attachments\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(chips).toContain("display: flex");
		expect(chips).toContain("flex-wrap: wrap");
		const lead =
			css.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-btn--lead\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(lead).toContain("grid-area: lead");
		expect(lead).toContain("justify-self: start");
		const send =
			css.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-btn--send\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(send).toContain("grid-area: send");
		expect(send).toContain("justify-self: end");
		// W580: the same card layout also serves the classic floating pet (which
		// has no capsule/slot); its sprite tucks away and leaves the hitbox.
		expect(petMain).toContain("pet-window--classic-rect-composer");
		expect(petMain).toContain("? [quickbar]");
		const hide =
			css.match(
				/\.pet-window--classic-rect-composer \.pet-window__pet,\s*\.pet-window--classic-rect-composer \.pet-window__pet-flip,\s*\.pet-window--classic-rect-composer \.pet-window__badge\s*\{([^}]*)\}/,
			)?.[1] ?? "";
		expect(hide).toContain("opacity: 0");
		expect(hide).toContain("pointer-events: none");
	});
});
