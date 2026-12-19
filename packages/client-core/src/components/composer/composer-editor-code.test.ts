import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { dictationField, dictationWrite, marksField, setDictationRange } from "./composer-editor-code";
import type { EditorMark } from "./composer-editor-types";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

let view: EditorView | null = null;
afterEach(() => {
	view?.destroy();
	view = null;
});

/** Mount a bare editor with the dictation range field installed. */
function mountDictation(doc: string, start: number, end: number): EditorView {
	const parent = document.createElement("div");
	document.body.appendChild(parent);
	view = new EditorView({
		state: EditorState.create({ doc, extensions: [dictationField] }),
		parent,
	});
	view.dispatch({ selection: { anchor: start, head: end } });
	return view;
}

function mount(doc: string, marks: readonly EditorMark[]): EditorView {
	const parent = document.createElement("div");
	document.body.appendChild(parent);
	view = new EditorView({
		state: EditorState.create({ doc, extensions: [marksField({ current: marks })] }),
		parent,
	});
	return view;
}

describe("marksField — reference chips", () => {
	it("renders a path reference as a chip, not as its raw token", () => {
		const doc = "@src/app.ts and the rest";
		const v = mount(doc, [
			{
				from: 0,
				to: "@src/app.ts".length,
				className: "gui-ta-ref",
				revealAs: { label: "app.ts", kind: "file" },
			},
		]);
		const chip = v.dom.querySelector(".gui-ta-ref");
		expect(chip).not.toBeNull();
		expect(chip!.textContent).toBe("app.ts");
		expect(chip!.classList.contains("gui-ta-ref--file")).toBe(true);
		// A reference is not a mention: carrying that class would also apply its
		// ::before glyph box, which the chip draws for itself.
		expect(chip!.classList.contains("gui-ta-hl-mention")).toBe(false);
		// The document itself is untouched: the send path still sees the token.
		expect(v.state.doc.toString()).toBe(doc);
		// The raw characters are not painted as visible text alongside the chip.
		expect(v.dom.textContent).not.toContain("@src/app.ts");
	});

	it("marks a session reference with the session class", () => {
		const raw = "@history://abc123";
		const v = mount(raw, [
			{ from: 0, to: raw.length, className: "gui-ta-ref", revealAs: { label: "abc123", kind: "session" } },
		]);
		expect(v.dom.querySelector(".gui-ta-ref--session")?.textContent).toBe("abc123");
	});

	it("splits the chip into an icon and a label so the baseline comes from the text", () => {
		// An inline-block that hides its overflow takes its bottom edge as the
		// baseline, so a single-box chip drifts off the line (measured 5px). The
		// icon and label are separate boxes; the label carries the baseline.
		const raw = "@src/app.ts";
		const v = mount(raw, [
			{ from: 0, to: raw.length, className: "gui-ta-ref", revealAs: { label: "app.ts", kind: "file" } },
		]);
		const chip = v.dom.querySelector(".gui-ta-ref");
		expect(chip?.querySelector(".gui-ta-ref-icon")).not.toBeNull();
		const label = chip?.querySelector(".gui-ta-ref-label");
		expect(label?.textContent).toBe("app.ts");
	});

	it("leaves a plain mention painted as text", () => {
		// Fallback path: a mark with `mentionName` but no `revealAs` label. The
		// host now resolves mentions to the same chip as references, so this
		// shape only reaches the editor from a caller that built marks by hand.
		const v = mount("@图片1", [
			{
				from: 0,
				to: "@图片1".length,
				className: "gui-ta-hl-mention gui-ta-hl-mention--image",
				mentionName: "图片1",
			},
		]);
		expect(v.dom.querySelector(".gui-ta-ref")).toBeNull();
		// The sigil is hidden, the label painted.
		expect(v.dom.textContent).toContain("图片1");
		expect(v.dom.querySelector(".gui-ta-hl-mention")).not.toBeNull();
	});

	it("draws an attachment mention with the same chip as a path reference", () => {
		// One widget for every reference: image mentions used to be a mark plus a
		// hidden `@`, which is how their metrics drifted from the reference chip.
		const raw = "@图片1";
		const v = mount(raw, [
			{
				from: 0,
				to: raw.length,
				className: "gui-ta-ref",
				mentionName: "图片1",
				revealAs: { label: "图片1", kind: "image" },
			},
		]);
		const chip = v.dom.querySelector(".gui-ta-ref");
		expect(chip?.classList.contains("gui-ta-ref--image")).toBe(true);
		expect(chip?.querySelector(".gui-ta-ref-icon")).not.toBeNull();
		expect(chip?.querySelector(".gui-ta-ref-label")?.textContent).toBe("图片1");
		// The whole token — sigil included — is replaced, so `@` is not painted.
		expect(v.dom.textContent).not.toContain("@");
		expect(v.state.doc.toString()).toBe(raw);
	});

	// The host recomputes `marks` from its own text state, which can be one
	// React commit ahead of the editor's document. A mark whose range outlives
	// the document used to reach `Decoration.replace(...).range(from, to)` and
	// throw "Invalid range for replacement decoration", taking the render tree
	// down mid-keystroke. Every builder now clips to the live document instead.
	it("clips a reference range that runs past the document instead of throwing", () => {
		const doc = "@src/app.ts";
		const v = mount(doc, [
			{ from: 0, to: doc.length + 40, className: "gui-ta-ref", revealAs: { label: "app.ts", kind: "file" } },
		]);
		// Painted, bounded to the real text — not thrown, not zero-length.
		expect(v.dom.querySelector(".gui-ta-ref")?.textContent).toBe("app.ts");
		expect(v.state.doc.toString()).toBe(doc);
	});

	it("skips a zero-length / past-the-end reference range instead of throwing", () => {
		const doc = "abc";
		expect(() =>
			mount(doc, [
				{ from: 3, to: 3, className: "gui-ta-ref", revealAs: { label: "x", kind: "file" } },
				{ from: 10, to: 14, className: "gui-ta-ref", revealAs: { label: "y", kind: "session" } },
			]),
		).not.toThrow();
	});

	it("re-clips after the document shrinks under a stale mark", () => {
		const doc = "@history://01a2401e-f643-7669-9f39-622b5776392c";
		const marks: EditorMark[] = [
			{ from: 0, to: doc.length, className: "gui-ta-ref", revealAs: { label: "T", kind: "session" } },
		];
		const parent = document.createElement("div");
		document.body.appendChild(parent);
		const v = new EditorView({
			state: EditorState.create({ doc, extensions: [marksField({ current: marks })] }),
			parent,
		});
		view = v;
		expect(() => v.dispatch({ changes: { from: 10, to: v.state.doc.length } })).not.toThrow();
		expect(v.state.doc.length).toBe(10);
	});

	it("maps a live chip through a change while the host marks still lag the document", () => {
		const doc = "abc @src/app.ts";
		const v = mount(doc, [{ from: 4, to: 15, className: "gui-ta-ref", revealAs: { label: "app.ts", kind: "file" } }]);
		// The parent has not re-rendered yet: marksRef still describes the old
		// offsets, so the decoration must map with the edit instead of jumping.
		v.dispatch({ changes: { from: 0, to: 0, insert: "XY" } });
		expect(v.dom.querySelector(".cm-line")?.textContent).toBe("XYabc app.ts");
	});
});

describe("dictationField — the dictated range", () => {
	it("paints the dictated range as provisional text without changing the document", () => {
		const v = mountDictation("note:  here", 6, 6);
		v.dispatch({ effects: setDictationRange.of({ from: 6, to: 12 }) });
		expect(v.state.doc.toString()).toBe("note:  here");
		expect(v.dom.querySelector(".musepi-composer-editor__preview")).not.toBeNull();
	});

	it("keeps the range across the dictation's own write and drops it on a user edit", () => {
		const v = mountDictation("a b", 2, 2);
		v.dispatch({ effects: setDictationRange.of({ from: 2, to: 2 }) });
		// Our own edit: the range maps across it and stays decorated.
		v.dispatch({
			changes: { from: 2, to: 2, insert: "spoken" },
			annotations: dictationWrite.of(true),
		});
		expect(v.state.field(dictationField)?.to).toBe(8);
		// A user edit clears it: their words are not a guess any more.
		v.dispatch({ changes: { from: 0, to: 0, insert: "x" } });
		expect(v.state.field(dictationField)).toBeNull();
	});
});
