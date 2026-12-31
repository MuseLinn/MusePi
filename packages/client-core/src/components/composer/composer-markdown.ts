/**
 * Live Markdown spans for the composer document.
 *
 * The editor keeps the raw Markdown string the send path submits. This
 * scanner only names ranges to paint: headings, emphasis, inline code, and
 * fenced blocks. Unclosed markers stay plain so typing never jumps ahead of
 * the characters the user has actually entered.
 */

export type ComposerMarkdownKind = "heading" | "inlineCode" | "bold" | "italic" | "strike" | "fence";

export interface ComposerMarkdownHeading {
	kind: "heading";
	level: 1 | 2 | 3;
	/** Start of the line, including the `#` marker. */
	from: number;
	to: number;
	markerFrom: number;
	markerTo: number;
}

export interface ComposerMarkdownMark {
	kind: "inlineCode" | "bold" | "italic" | "strike";
	from: number;
	to: number;
	/** Length of the opening (and closing) marker. */
	marker: number;
}

export interface ComposerMarkdownFence {
	kind: "fence";
	from: number;
	to: number;
	openFrom: number;
	openTo: number;
	closeFrom: number | null;
	closeTo: number | null;
	lang: string;
}

export interface ComposerMarkdownScan {
	headings: ComposerMarkdownHeading[];
	marks: ComposerMarkdownMark[];
	fences: ComposerMarkdownFence[];
}

interface LineSpan {
	from: number;
	to: number;
	text: string;
}

const FENCE_OPEN = /^( {0,3})(`{3,})([^`]*)$/;
const HEADING = /^( {0,3})(#{1,3}) (.*)$/;

function splitLines(text: string): LineSpan[] {
	const lines: LineSpan[] = [];
	let from = 0;
	for (let i = 0; i <= text.length; i++) {
		if (i === text.length || text.charCodeAt(i) === 10) {
			lines.push({ from, to: i, text: text.slice(from, i) });
			from = i + 1;
		}
	}
	return lines;
}

function escapedAt(text: string, index: number): boolean {
	let slashes = 0;
	for (let i = index - 1; i >= 0 && text.charCodeAt(i) === 92; i--) slashes++;
	return slashes % 2 === 1;
}

function overlaps(from: number, to: number, ranges: readonly { from: number; to: number }[]): boolean {
	for (const range of ranges) {
		if (from < range.to && to > range.from) return true;
	}
	return false;
}

function isAsciiCodeChar(code: number): boolean {
	return (
		(code >= 48 && code <= 57) ||
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		code === 95 ||
		code === 47 ||
		code === 92
	);
}

function isAsciiIdentOrDot(code: number): boolean {
	return (
		(code >= 48 && code <= 57) ||
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		code === 95 ||
		code === 46
	);
}

function findClosing(text: string, start: number, marker: string, allowSpaceInside: boolean): number {
	const n = marker.length;
	for (let i = start; i <= text.length - n; i++) {
		if (escapedAt(text, i)) continue;
		if (text.slice(i, i + n) !== marker) continue;
		if (marker === "*" && text.charCodeAt(i + 1) === 42) continue;
		if (!allowSpaceInside && i > start && text.charCodeAt(i - 1) === 32) continue;
		return i;
	}
	return -1;
}

function scanInline(text: string, offset: number, occupied: { from: number; to: number }[]): ComposerMarkdownMark[] {
	const marks: ComposerMarkdownMark[] = [];
	const localOccupied = occupied.map(range => ({ from: range.from - offset, to: range.to - offset }));

	const take = (kind: ComposerMarkdownMark["kind"], from: number, to: number, marker: number): void => {
		marks.push({ kind, from: offset + from, to: offset + to, marker });
		localOccupied.push({ from, to });
	};

	for (let i = 0; i < text.length; i++) {
		if (escapedAt(text, i) || overlaps(i, i + 1, localOccupied)) continue;
		if (text.charCodeAt(i) !== 96) continue;
		let ticks = 1;
		while (text.charCodeAt(i + ticks) === 96) ticks++;
		const marker = "`".repeat(ticks);
		const close = findClosing(text, i + ticks, marker, true);
		if (close < 0 || close === i + ticks) {
			i += ticks - 1;
			continue;
		}
		take("inlineCode", i, close + ticks, ticks);
		i = close + ticks - 1;
	}

	const scanWrapped = (kind: "bold" | "strike" | "italic", marker: string): void => {
		const n = marker.length;
		for (let i = 0; i <= text.length - n * 2; i++) {
			if (escapedAt(text, i) || overlaps(i, i + n, localOccupied)) continue;
			if (text.slice(i, i + n) !== marker) continue;
			if (kind === "italic") {
				if (text.charCodeAt(i - 1) === 42 || text.charCodeAt(i + 1) === 42) continue;
				const prev = i > 0 ? text.charCodeAt(i - 1) : 0;
				const next = text.charCodeAt(i + 1);
				if (prev === 47 || prev === 92 || (isAsciiCodeChar(prev) && isAsciiIdentOrDot(next))) continue;
			}
			if (text.charCodeAt(i + n) === 32) continue;
			const close = findClosing(text, i + n, marker, false);
			if (close < 0 || close === i + n) continue;
			if (overlaps(i, close + n, localOccupied)) continue;
			if (kind === "italic") {
				if (text.charCodeAt(close + 1) === 42) continue;
				const beforeClose = text.charCodeAt(close - 1);
				const afterClose = close + 1 < text.length ? text.charCodeAt(close + 1) : 0;
				if (
					beforeClose === 47 ||
					beforeClose === 92 ||
					(isAsciiCodeChar(afterClose) && isAsciiIdentOrDot(beforeClose))
				) {
					continue;
				}
			}
			take(kind, i, close + n, n);
			i = close + n - 1;
		}
	};

	scanWrapped("bold", "**");
	scanWrapped("strike", "~~");
	scanWrapped("italic", "*");
	marks.sort((a, b) => a.from - b.from || a.to - b.to);
	return marks;
}

/** Scan a composer draft for the Markdown ranges the live renderer paints. */
export function scanComposerMarkdown(text: string): ComposerMarkdownScan {
	const headings: ComposerMarkdownHeading[] = [];
	const marks: ComposerMarkdownMark[] = [];
	const fences: ComposerMarkdownFence[] = [];
	const lines = splitLines(text);

	let fence: ComposerMarkdownFence | null = null;
	for (const line of lines) {
		const fenceMatch = FENCE_OPEN.exec(line.text);
		if (fence) {
			if (fenceMatch && fenceMatch[2]!.length >= 3 && fenceMatch[3]!.trim() === "") {
				fence.closeFrom = line.from;
				fence.closeTo = line.to;
				fence.to = line.to;
				fences.push(fence);
				fence = null;
			} else {
				fence.to = line.to;
			}
			continue;
		}
		if (fenceMatch) {
			fence = {
				kind: "fence",
				from: line.from,
				to: line.to,
				openFrom: line.from,
				openTo: line.to,
				closeFrom: null,
				closeTo: null,
				lang: fenceMatch[3]!.trim(),
			};
			continue;
		}

		const headingMatch = HEADING.exec(line.text);
		if (headingMatch) {
			const hashes = headingMatch[2]!;
			const indent = headingMatch[1]!.length;
			headings.push({
				kind: "heading",
				level: hashes.length as 1 | 2 | 3,
				from: line.from,
				to: line.to,
				markerFrom: line.from + indent,
				markerTo: line.from + indent + hashes.length + 1,
			});
		}

		marks.push(...scanInline(line.text, line.from, []));
	}

	if (fence) fences.push(fence);
	return { headings, marks, fences };
}
