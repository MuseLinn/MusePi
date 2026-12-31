import {
	Annotation,
	type EditorState,
	type Extension,
	Prec,
	type Range,
	StateEffect,
	StateField,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import type { ComposerSelection, EditorMark } from "./composer-editor-types";

/**
 * One reference rendered as an icon+label chip in place of its raw text.
 *
 * The document keeps the literal token (a path, a `history://` URL) because
 * the send path and the parsers read it; only the PAINT is replaced. The
 * widget is inline-block so it sits on the text baseline instead of opening
 * a line box of its own — that is what keeps a chip from drifting off the
 * line the way a fixed-height flex pill did.
 */
const chipCleanups = new WeakMap<HTMLElement, () => void>();

class ReferenceChipWidget extends WidgetType {
	constructor(
		readonly label: string,
		readonly kind: "image" | "file" | "folder" | "session" | "plugin" | "rule" | "bot" | "resource",
		readonly className: string,
		readonly tint?: string,
		readonly renderIcon?: (container: HTMLElement) => (() => void) | void,
		readonly iconKey?: string,
	) {
		super();
	}

	override eq(other: ReferenceChipWidget): boolean {
		return (
			other.label === this.label &&
			other.kind === this.kind &&
			other.className === this.className &&
			other.tint === this.tint &&
			other.iconKey === this.iconKey
		);
	}

	override toDOM(): HTMLElement {
		const chip = document.createElement("span");
		// `className` already carries the reference class from the caller; only
		// the kind variant is added here, so the two spellings cannot drift.
		chip.className = `${this.className} gui-ta-ref--${this.kind}`;
		if (this.tint) {
			chip.style.setProperty("--gui-ref-tint", this.tint);
		}
		// Icon and label are separate boxes on purpose. The icon must centre on
		// the line while the label keeps the text baseline, and an
		// `overflow:hidden` inline-block that carries BOTH as one box takes its
		// bottom edge as the baseline (CSS 2.1 §10.8.1) — the chip then rides
		// above the text it stands for. See `.gui-ta-ref` in gui-composer.css.
		const icon = document.createElement("span");
		icon.className = this.renderIcon ? "gui-ta-ref-avatar" : "gui-ta-ref-icon";
		icon.setAttribute("aria-hidden", "true");
		if (this.renderIcon) {
			const cleanup = this.renderIcon(icon);
			if (typeof cleanup === "function") chipCleanups.set(chip, cleanup);
		}
		const label = document.createElement("span");
		label.className = "gui-ta-ref-label";
		label.textContent = this.label;
		chip.append(icon, label);
		// The chip stands in for text the user can still edit around; letting it
		// swallow pointer events would make the range feel like an object.
		chip.setAttribute("aria-hidden", "true");
		return chip;
	}

	override destroy(dom: HTMLElement): void {
		const cleanup = chipCleanups.get(dom);
		if (cleanup) {
			chipCleanups.delete(dom);
			cleanup();
		}
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

/** Marks a document write made by dictation. Declared before the field that
 *  reads it: `dictationField` keeps its range only across these writes. */
export const dictationWrite = Annotation.define<true>();
/** Range the dictation owns right now (committed + provisional). */
export const setDictationRange = StateEffect.define<{ from: number; to: number } | null>();

/** Decorates the dictated range: it is real document text (so the composer,
 *  the send path and the draft store all see it), painted muted to read as
 *  still-provisional. Marking a RANGE rather than inserting a widget is what
 *  lets the entrance effect animate only the characters that newly arrived —
 *  a widget rebuilt on every decode replayed the whole phrase.
 *
 *  The range is dropped on any edit that is not the dictation's own write, so
 *  typing inside it turns those words into ordinary draft text. */
export const dictationField = StateField.define<{ from: number; to: number } | null>({
	create: () => null,
	update(range, transaction) {
		let next = range;
		for (const effect of transaction.effects) {
			if (effect.is(setDictationRange)) next = effect.value;
		}
		if (transaction.docChanged && next) {
			// Map the range across our own insertions so a growing phrase keeps
			// its decoration; a user edit clears it (their words are not a guess).
			const ours = transaction.annotation(dictationWrite) === true;
			if (ours) {
				const from = transaction.changes.mapPos(next.from, -1);
				const to = transaction.changes.mapPos(next.to, 1);
				next = { from, to };
			} else {
				next = null;
			}
		}
		return next;
	},
	provide: field =>
		EditorView.decorations.from(field, range => {
			if (!range || range.to <= range.from) return Decoration.none;
			return Decoration.set([
				Decoration.mark({ class: "musepi-composer-editor__preview" }).range(range.from, range.to),
			]);
		}),
});

/** Marks the transaction that writes a changed `value` prop into the editor. */
export const valuePropWrite = Annotation.define<true>();
/** Repaint mention decorations when the staged chip list changes. */
export const refreshMarks = StateEffect.define<null>();

/** Clip a mark to the live document. The host recomputes `marks` from its own
 *  text state, which can be one React commit ahead of the editor's document
 *  (a keystroke lands in CodeMirror before the parent re-renders). A range that
 *  outlives the document makes `Decoration.replace(...).range(from, to)` throw
 *  `Invalid range for replacement decoration`, and that throw takes the whole
 *  render tree down — so every range is bounded here, not only in the host. */
function clipRange(from: number, to: number, docLength: number): { from: number; to: number } | null {
	const start = Math.max(0, Math.min(from, docLength));
	const end = Math.max(0, Math.min(to, docLength));
	return end > start ? { from: start, to: end } : null;
}

/** EditorMarks -> CodeMirror mark decorations. A doc change that does not carry
 *  `refreshMarks` maps the live decorations across the transaction: the host's
 *  `marksRef` tracks its React state, which lags CodeMirror during a keystroke,
 *  so rebuilding from it places ranges against a document they were never
 *  computed for. Hosts rebuild through `refreshMarks` once the recomputed marks
 *  land. */
export function marksField(marksRef: { current: readonly EditorMark[] }): Extension {
	const build = (docLength: number): DecorationSet => {
		const ranges: Range<Decoration>[] = [];
		for (const mark of marksRef.current) {
			const clipped = clipRange(mark.from, mark.to, docLength);
			if (clipped === null) continue;
			const { from, to } = clipped;
			if (mark.revealAs !== undefined) {
				// A reference reads as a chip, not as its raw token. Replace the
				// whole range (never mark it) so the literal path/URL is not also
				// painted underneath the widget.
				ranges.push(
					Decoration.replace({
						widget: new ReferenceChipWidget(
							mark.revealAs.label,
							mark.revealAs.kind,
							mark.className,
							mark.revealAs.tint,
							mark.revealAs.renderIcon,
							mark.revealAs.iconKey,
						),
					}).range(from, to),
				);
				continue;
			}
			if (mark.mentionName !== undefined && to - from > 1) {
				// The `@` is syntax, not content: the pill shows an icon + label.
				// Replace the sigil with nothing while the document keeps it — the
				// send path and the ordinal parser still need `@图片N`.
				ranges.push(Decoration.replace({}).range(from, from + 1));
				ranges.push(Decoration.mark({ class: mark.className }).range(from + 1, to));
				continue;
			}
			ranges.push(Decoration.mark({ class: mark.className }).range(from, to));
		}
		return Decoration.set(ranges, true);
	};
	return StateField.define<DecorationSet>({
		create: state => build(state.doc.length),
		update(decorations, transaction) {
			if (transaction.effects.some(effect => effect.is(refreshMarks))) {
				return build(transaction.state.doc.length);
			}
			if (transaction.docChanged) return decorations.map(transaction.changes);
			return decorations;
		},
		provide: field => EditorView.decorations.from(field),
	});
}

/**
 * Reference chips are atomic: the caret steps over them instead of walking
 * through the raw token the widget hides. Without this the hidden path is
 * still editable one character at a time, which reads as the chip randomly
 * breaking when someone presses ← near it. Like the visual decorations, the
 * atomic ranges map across document changes until `refreshMarks` rebuilds them
 * from the host's recomputed marks.
 */
export function referenceAtomicRanges(marksRef: { current: readonly EditorMark[] }): Extension {
	const build = (docLength: number): DecorationSet => {
		const ranges: Range<Decoration>[] = [];
		for (const mark of marksRef.current) {
			if (mark.revealAs === undefined) continue;
			const clipped = clipRange(mark.from, mark.to, docLength);
			if (clipped === null) continue;
			const widget = new ReferenceChipWidget(
				mark.revealAs.label,
				mark.revealAs.kind,
				mark.className,
				mark.revealAs.tint,
				mark.revealAs.renderIcon,
				mark.revealAs.iconKey,
			);
			ranges.push(Decoration.replace({ widget }).range(clipped.from, clipped.to));
		}
		return Decoration.set(ranges, true);
	};
	const field = StateField.define<DecorationSet>({
		create: state => build(state.doc.length),
		update(decorations, transaction) {
			if (transaction.effects.some(effect => effect.is(refreshMarks))) {
				return build(transaction.state.doc.length);
			}
			if (transaction.docChanged) return decorations.map(transaction.changes);
			return decorations;
		},
	});
	return [field, EditorView.atomicRanges.of(view => view.state.field(field, false) ?? Decoration.none)];
}

/** `Prec.highest` keymap so the composer's policy layer wins over defaults. */
export function interceptKeymap(onKeyDown: (event: KeyboardEvent) => boolean | void): Extension {
	return Prec.highest(
		keymap.of([
			{
				any: (_view: EditorView, event: KeyboardEvent): boolean => {
					const handled = onKeyDown(event);
					return handled === true || event.defaultPrevented;
				},
			},
		]),
	);
}

export function selectionOf(state: EditorState): ComposerSelection {
	return { start: state.selection.main.from, end: state.selection.main.to };
}

/** Map a document offset across an external whole-document replacement by its
 *  unchanged prefix/suffix; an offset inside the changed middle clamps to the
 *  change start. An empty old document maps to the end (a restored prompt
 *  should put the caret after its text). */
export function mapPosition(oldText: string, nextText: string, position: number): number {
	if (oldText.length === 0) return nextText.length;
	let prefix = 0;
	while (prefix < oldText.length && prefix < nextText.length && oldText[prefix] === nextText[prefix]) {
		prefix++;
	}
	let oldEnd = oldText.length;
	let nextEnd = nextText.length;
	while (oldEnd > prefix && nextEnd > prefix && oldText[oldEnd - 1] === nextText[nextEnd - 1]) {
		oldEnd--;
		nextEnd--;
	}
	if (position <= prefix) return position;
	if (position >= oldEnd) return nextEnd + (position - oldEnd);
	return prefix;
}
