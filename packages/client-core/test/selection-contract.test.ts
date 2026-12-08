import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * A phone app's chrome is not selectable; a conversation is.
 *
 * A finger held on a phone starts a text selection by default. This app's
 * surfaces are mostly chrome — labels, tab names, headings, button captions,
 * settings rows — so a long press popped selection handles over the control the
 * person was trying to press and the entry stopped behaving like a button.
 *
 * Measured before the fix, from the mobile entry's own cascade: `html` and
 * `body` computed `user-select: auto`, and the hero headline, every entry title,
 * the skip link and the tab bar labels all yielded a real range from
 * `getSelection()`.
 *
 * The exception is CONTENT. A conversation is something people quote, copy and
 * paste, so the transcript must stay selectable — which is exactly the
 * regression this file exists to catch, because the simplest fix (a blanket
 * `user-select: none`) also takes it away.
 */

const MOBILE = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile.css"), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

const css = stripComments(MOBILE);

describe("chrome text is not selectable on a phone", () => {
	test("the document root disables selection", () => {
		// `html, body` — a rule on the body alone leaves the html box selectable
		// in some WebViews, and both are what a long press actually targets.
		const root = /html,\s*\n\s*body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(root).toContain("user-select: none");
		// The vendor prefix is still required by Android WebView.
		expect(root).toContain("-webkit-user-select: none");
	});

	test("the long-press callout is suppressed too", () => {
		// `user-select` alone still lets iOS/Android raise the callout menu.
		const root = /html,\s*\n\s*body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(root).toContain("-webkit-touch-callout: none");
	});

	test("images and glyphs are not draggable", () => {
		// A drag can start a selection even where `user-select: none` applies.
		expect(css).toMatch(/img,\s*\n\s*svg\s*\{[^}]*-webkit-user-drag:\s*none/);
	});
});

describe("content stays copyable", () => {
	test("the transcript opts back in", () => {
		const rule = /\.sh-transcript \.tr-root,\s*\n\.sh-transcript \.tr-root \*[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(rule).toContain("user-select: text");
		expect(rule).toContain("-webkit-user-select: text");
	});

	test("the composer stays editable", () => {
		// CodeMirror's surface must accept selection or the caret cannot move.
		const rule = /\.cm-editor,\s*\n\.cm-editor \*[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(rule).toContain("user-select: text");
	});

	test("an explicit opt-in exists for future content", () => {
		// So a new content surface does not need another blanket exception.
		expect(css).toMatch(/\[data-selectable\]/);
	});

	test("the exception is scoped, not a second document-wide default", () => {
		// A `user-select: text` on `html` would undo the whole contract.
		const rootRule = /html,\s*\n\s*body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(rootRule).not.toContain("user-select: text");
	});
});
