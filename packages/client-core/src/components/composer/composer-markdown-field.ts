import { type EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { scanComposerMarkdown } from "./composer-markdown";

/** Pause live Markdown rebuilds while an IME composition is in flight. */
export const setMarkdownComposing = StateEffect.define<boolean>();

const markerMark = Decoration.mark({ class: "musepi-cm-md-marker" });
const boldMark = Decoration.mark({ class: "musepi-cm-md-bold" });
const italicMark = Decoration.mark({ class: "musepi-cm-md-italic" });
const strikeMark = Decoration.mark({ class: "musepi-cm-md-strike" });
const codeMark = Decoration.mark({ class: "musepi-cm-md-code" });

function lineClass(state: EditorState, pos: number, className: string): Range<Decoration> | null {
	if (pos < 0 || pos > state.doc.length) return null;
	const line = state.doc.lineAt(pos);
	return Decoration.line({ class: className }).range(line.from);
}

/** Paint Markdown ranges without changing the document the send path reads. */
export function buildMarkdownDecorations(state: EditorState): DecorationSet {
	const text = state.doc.toString();
	const scan = scanComposerMarkdown(text);
	const ranges: Range<Decoration>[] = [];

	for (const fence of scan.fences) {
		let pos = fence.from;
		while (pos <= fence.to && pos <= state.doc.length) {
			const line = state.doc.lineAt(Math.min(pos, state.doc.length));
			const start = line.from === fence.from;
			const end = line.to === fence.to || (fence.closeTo === null && line.to === state.doc.length);
			const classes = ["musepi-cm-md-fence"];
			if (start) classes.push("musepi-cm-md-fence-start");
			if (end) classes.push("musepi-cm-md-fence-end");
			if (line.from === fence.openFrom || (fence.closeFrom !== null && line.from === fence.closeFrom)) {
				classes.push("musepi-cm-md-fence-mark");
			}
			ranges.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
			if (line.to >= fence.to || line.to >= state.doc.length) break;
			pos = line.to + 1;
		}
	}

	for (const heading of scan.headings) {
		const className =
			heading.level === 1 ? "musepi-cm-md-h1" : heading.level === 2 ? "musepi-cm-md-h2" : "musepi-cm-md-h3";
		const line = lineClass(state, heading.from, className);
		if (line) ranges.push(line);
		if (heading.markerTo > heading.markerFrom) {
			ranges.push(markerMark.range(heading.markerFrom, Math.min(heading.markerTo, state.doc.length)));
		}
	}

	for (const mark of scan.marks) {
		if (mark.to > state.doc.length || mark.from >= mark.to) continue;
		const deco =
			mark.kind === "inlineCode"
				? codeMark
				: mark.kind === "bold"
					? boldMark
					: mark.kind === "italic"
						? italicMark
						: strikeMark;
		ranges.push(deco.range(mark.from, mark.to));
		if (mark.marker > 0 && mark.from + mark.marker < mark.to - mark.marker) {
			ranges.push(markerMark.range(mark.from, mark.from + mark.marker));
			ranges.push(markerMark.range(mark.to - mark.marker, mark.to));
		}
	}

	return Decoration.set(ranges, true);
}

const composingField = StateField.define<boolean>({
	create: () => false,
	update(value, transaction) {
		for (const effect of transaction.effects) {
			if (effect.is(setMarkdownComposing)) return effect.value;
		}
		return value;
	},
});

const markdownDecorations = StateField.define<DecorationSet>({
	create: state => buildMarkdownDecorations(state),
	update(decorations, transaction) {
		const composing = transaction.state.field(composingField);
		const ended = transaction.effects.some(effect => effect.is(setMarkdownComposing) && effect.value === false);
		if (ended) return buildMarkdownDecorations(transaction.state);
		// Mapping, not rebuilding, keeps the IME candidate window and caret
		// attached to the same text nodes while composition is open.
		if (composing && transaction.docChanged) return decorations.map(transaction.changes);
		if (transaction.docChanged) return buildMarkdownDecorations(transaction.state);
		return decorations;
	},
	provide: field => EditorView.decorations.from(field),
});

/** CodeMirror extension that live-paints Markdown in the composer. */
export function markdownLiveExtension(): Extension {
	return [composingField, markdownDecorations];
}
