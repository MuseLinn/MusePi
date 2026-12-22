import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Two reported UI defects (2026-11-08):
 *
 * 1. The transcript's top fade was an OPAQUE slab of `--gui-card-surface-fade`
 *    while the 对话/地图/信息 head showed the card's glass composite — a hard
 *    color seam, plus 24px of hidden content. Both edges now stack three
 *    masked backdrop layers with growing blur radii (progressive blur), and
 *    the head controls switched from `--color-bg` to the shared glass tokens.
 * 2. The collapsed terminal dock left a 1px hairline at the window bottom.
 *    gui-glass.css re-armed all four L1 borders on a `height: 0` element;
 *    the older fix only zeroed `border-top-width`.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const CHAT = "apps/desktop/src/styles/gui-chat.css";
const GLASS = "apps/desktop/src/styles/gui-glass.css";
const WORKSPACE = "apps/desktop/src/styles/gui-workspace.css";
const TOKENS = "packages/client-core/src/styles/tokens.css";
const CHAT_VIEW = "packages/client/ui-conversation/src/client/ChatView.tsx";
const GUI_CSS = "apps/desktop/src/styles/gui.css";

/** Body of the first rule whose selector text matches exactly. */
function rule(css: string, selector: string): string | null {
	const at = css.indexOf(selector);
	if (at < 0) return null;
	const open = css.indexOf("{", at);
	const close = css.indexOf("}", open);
	return open < 0 || close < 0 ? null : css.slice(open + 1, close);
}

describe("progressive-blur edge bands", () => {
	test("the three radii are globally defined tokens", () => {
		const css = read(TOKENS);
		expect(css).toContain("--gui-blur-progressive-1: 2px;");
		expect(css).toContain("--gui-blur-progressive-2: 6px;");
		expect(css).toContain("--gui-blur-progressive-3: 14px;");
		expect(css).toContain("--gui-card-surface-veil:");
	});

	test("the top edge grades a single blur layer behind an eased band mask; the end band stays inert, painting no surface fill", () => {
		const css = read(CHAT);
		const block = css.slice(css.indexOf("/* ── Immersive stream feather"), css.indexOf("/* ── Focus mode"));
		expect(block, "immersive feather block missing").not.toBe("");
		const layerBody = rule(block, ".gui-chat-fade-layer {");
		expect(layerBody === null, ".gui-chat-fade-layer missing").toBe(false);
		expect(layerBody).toContain("blur(var(--gui-blur-progressive-3))");
		// The mask lives on the band: masking a backdrop-filter element
		// makes Chromium skip the sampling and paint only its tint.
		expect(layerBody).not.toContain("mask-image");
		const top = rule(block, ".gui-chat-fade--top {");
		expect(top === null, "top band missing").toBe(false);
		expect(top).toContain("mask-image: linear-gradient(");
		expect(top).toContain("to bottom");
		// W435: the band is pure progressive blur — no card-surface tint that
		// would paint a second surface over the frameless glass chat column.
		expect(top).not.toContain("background-image");
		expect(top).not.toContain("gui-card-surface-fade");
		// The end band stays mounted as ChatView's `--chat-composer-inset`
		// reader but must not blur the full-width strip outside the floating
		// rounded pill: mask off, layer hidden.
		const end = rule(block, ".gui-chat-fade--end {");
		expect(end === null, "end band missing").toBe(false);
		expect(end).toContain("mask-image: none;");
		expect(end).not.toContain("background-image");
		expect(block).toContain(".gui-chat-fade--end .gui-chat-fade-layer {");
		expect(rule(block, ".gui-chat-fade--end .gui-chat-fade-layer {")).toContain("display: none;");
		// The content itself feathers to transparent through a bounded mask on
		// the scroller, driven by the same scroll-shadow attributes.
		expect(block).toContain('.gui-chat-column .gui-transcript[data-top-scroll="true"]');
		expect(block).toContain('.gui-chat-column .gui-transcript[data-bottom-scroll="true"]');
		expect(block).toContain("transparent 0, #000 36px");
		expect(block).toContain("transparent 0, #000 20px");
	});

	test("both bands render a single blur layer (ChatView adds no inline mask)", () => {
		const tsx = read(CHAT_VIEW);
		expect(tsx.match(/className="gui-chat-fade-layer"/g)?.length).toBe(2);
		expect(tsx).not.toContain("maskImage");
	});

	test("the chat head floats over the transcript without its own surface", () => {
		const chat = read(CHAT);
		const head = rule(chat, ".gui-chat-head {");
		expect(head === null, ".gui-chat-head rule missing").toBe(false);
		// Immersive head: no background of its own, hit-transparent so the row
		// under it stays selectable; the transcript's top fade is the surface.
		expect(head).toContain("background: none;");
		expect(head).toContain("position: absolute;");
		expect(head).toContain("pointer-events: none;");
		expect(head).toContain("padding: 6px 12px 2px;");
		expect(head).not.toContain("var(--color-bg)");
		const toggle = rule(chat, ".gui-chat-info-toggle {");
		expect(toggle).toContain("var(--glass-hover)");
		expect(toggle).toContain("var(--glass-hairline)");
		expect(toggle).not.toContain("var(--color-bg)");
		const mode = rule(read(WORKSPACE), ".gui-surface-mode {");
		expect(mode).toContain("var(--glass-hover)");
		expect(mode).toContain("var(--glass-hairline)");
		expect(mode).not.toContain("var(--color-bg)");
	});

	test("gui-visual-effects.css is the last stylesheet, right after gui-glass.css", () => {
		const css = read(GUI_CSS);
		const imports = [...css.matchAll(/@import\s+"([^"]+)"/g)].map(m => m[1]);
		expect(imports[imports.length - 1]).toBe("./gui-visual-effects.css");
		expect(imports[imports.length - 2]).toBe("./gui-glass.css");
	});
});

describe("collapsed terminal dock paints no hairline", () => {
	test("the last sheet zeroes EVERY border width, fill and shadow", () => {
		const css = read(GLASS);
		const selector = ".gui-terminal-dock:not(.gui-terminal-dock--open)";
		const body = rule(css, selector);
		expect(body === null, "closed-dock override missing from gui-glass.css").toBe(false);
		expect(body).toContain("border-width: 0;");
		expect(body).toContain("background: none;");
		expect(body).toContain("box-shadow: none;");
		// Must come after the L1 shorthand it overrides (this sheet loads last).
		expect(css.indexOf(selector)).toBeGreaterThan(css.indexOf("border: 1px solid var(--glass-hairline)"));
		// The high-contrast L1 list only changes border-color; width 0 wins.
		expect(css).toContain("border-color: var(--glass-hairline-strong)");
	});

	test("gui-chat.css closed state is a second line of defence", () => {
		const css = read(CHAT);
		const body = rule(css, ".gui-terminal-dock:not(.gui-terminal-dock--open)");
		expect(body).toContain("border-width: 0;");
		expect(body).toContain("background: none;");
		expect(body).toContain("box-shadow: none;");
		expect(css).toContain(".gui-terminal-dock:not(.gui-terminal-dock--open) {\n\tmargin: 0;");
	});
});
