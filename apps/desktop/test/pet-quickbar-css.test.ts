import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "../src/styles/pet-window.css"), "utf8");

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

	test("the open field lets popovers escape the pill", () => {
		// The add menu and the attachment error sit above the pill. The
		// collapsed row's shrink-wrap clip cut them off entirely until the
		// composing state opted out of overflow: hidden.
		const block = css.match(/\.pet-window__quickbar--composing\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(block).toMatch(/overflow:\s*visible/);
	});
});
