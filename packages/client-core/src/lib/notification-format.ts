/**
 * How a notification's inputs are read, wherever they came from.
 *
 * Every value below can arrive from three places — a live toast this build
 * raised, a persisted row an older build wrote, or a payload a producer sent
 * over the wire — so each one is read defensively and normalised once, here,
 * instead of at each of the surfaces that display it.
 */

/**
 * Normalise a timestamp to epoch milliseconds.
 *
 * A producer's epoch can be seconds, milliseconds, microseconds or nanoseconds,
 * and a numeric epoch arriving as a string is `Invalid Date` in V8 when passed
 * straight to `new Date` — which is how a milliseconds value used to render as
 * the year 58527. The unit is therefore detected by magnitude first.
 *
 * Anything before 2020 is refused rather than displayed: it is the signature of
 * a unit that slipped past detection (or of a zeroed clock), and showing
 * "1970" for a note the reader just received is worse than admitting the value
 * is unreadable.
 */
export function parseTimestamp(value: unknown, options: { minTime?: number } = {}): Date | null {
	const minTime = options.minTime ?? Date.UTC(2020, 0, 1);
	if (typeof value === "number" && Number.isFinite(value)) return fromEpoch(value, minTime);
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return null;
		if (/^\d+(\.\d+)?$/.test(trimmed)) return fromEpoch(Number(trimmed), minTime);
		return plausible(new Date(trimmed), minTime);
	}
	return null;
}

/**
 * Epoch → Date, picking the unit by the digit count of the value.
 *
 * Thresholds are on the ORIGINAL value, which is what makes them unambiguous:
 * a seconds epoch is 10 digits, milliseconds 13, microseconds 16, nanoseconds
 * 19. Dividing first and then judging (the previous shape) put a `1e14`
 * microsecond value through the millisecond branch and produced 1973 for a
 * timestamp from last week — the date was then rejected as implausible, so a
 * perfectly good note vanished.
 */
function fromEpoch(value: number, minTime: number): Date | null {
	const magnitude = Math.abs(value);
	let ms: number;
	if (magnitude >= 1e18)
		ms = value / 1e6; // nanoseconds
	else if (magnitude >= 1e15)
		ms = value / 1e3; // microseconds
	else if (magnitude >= 1e12)
		ms = value; // milliseconds
	else ms = value * 1e3; // seconds
	return plausible(new Date(ms), minTime);
}

/** The date when it is plausible, `null` when it is not. */
function plausible(date: Date, minTime: number): Date | null {
	const time = date.getTime();
	if (!Number.isFinite(time) || time < minTime) return null;
	return date;
}

/**
 * Reduce Markdown to the plain text a preview can show.
 *
 * A note's body is authored by whoever raised it — a person, a cron job, another
 * agent — and may carry Markdown. Rendering it raw puts `**` and ```` ``` ````
 * in a one-line card; shipping it to an OS banner puts them in a system
 * notification. So: images keep their alt text, links keep their label, inline
 * and fenced code keep their literal contents, and paragraphs are joined with a
 * visible separator rather than run together.
 *
 * Deliberate deviations from CommonMark, both in service of a preview:
 *  - a newline ends an unclosed inline span, so one stray backtick cannot pair
 *    with another far down the body and freeze everything between as code;
 *  - a block marker is only stripped where it starts a line, so code that
 *    happens to contain `- ` keeps it.
 */
export function stripMarkdown(text: unknown): string {
	if (typeof text !== "string") return "";
	if (!text) return "";
	const PARAGRAPH_SEPARATOR = " · ";

	const parts: string[] = [];
	let start = 0;
	let lineStart = 0;
	let fenceLength = 0;
	let inlineStart = -1;
	let inlineLength = 0;
	let cursor = 0;

	// A closing fence's trailing newline belongs to the wrapper, not the value.
	const fenceContent = (end: number): string =>
		text.slice(start, end > start && text[end - 1] === "\n" ? end - (text[end - 2] === "\r" ? 2 : 1) : end);

	while (cursor < text.length) {
		if (text[cursor] === "\n") {
			lineStart = ++cursor;
			inlineStart = -1;
			continue;
		}
		if (text[cursor] !== "`") {
			cursor++;
			continue;
		}
		const runStart = cursor;
		while (text[cursor] === "`") cursor++;
		const runLength = cursor - runStart;
		const atLinePrefix = runStart - lineStart <= 3 && /^[ \t]*$/.test(text.slice(lineStart, runStart));

		if (fenceLength) {
			if (atLinePrefix && runLength >= fenceLength) {
				while (text[cursor] === " " || text[cursor] === "\t" || text[cursor] === "\r") cursor++;
				if (cursor === text.length || text[cursor] === "\n") {
					parts.push(fenceContent(lineStart));
					start = cursor;
					fenceLength = 0;
				}
			}
		} else if (atLinePrefix && runLength >= 3) {
			parts.push(text.slice(start, lineStart));
			fenceLength = runLength;
			// The whole info string is metadata; skip it to the newline.
			const newline = text.indexOf("\n", cursor);
			cursor = newline < 0 ? text.length : newline + 1;
			start = lineStart = cursor;
			inlineStart = -1;
		} else if (inlineStart < 0) {
			inlineStart = runStart;
			inlineLength = runLength;
		} else if (runLength === inlineLength) {
			parts.push(text.slice(start, inlineStart), text.slice(inlineStart + inlineLength, runStart));
			start = cursor;
			inlineStart = -1;
		}
	}
	parts.push(fenceLength ? fenceContent(text.length) : text.slice(start));

	// Odd indexes are literal code; even ones are prose that gets unwrapped.
	const paragraphs: string[] = [""];
	let pendingSpace = false;
	parts.forEach((part, index) => {
		if (index % 2) {
			if (!part) return;
			if (pendingSpace && paragraphs[paragraphs.length - 1]) paragraphs[paragraphs.length - 1] += " ";
			paragraphs[paragraphs.length - 1] += part;
			pendingSpace = false;
			return;
		}
		part
			.replace(/^[ \t]{0,3}(?:[-+*]|\d+\.|#{1,6}|>)[ \t]+/gm, (marker, offset: number) =>
				offset === 0 && index > 0 ? marker : "",
			)
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
			.replace(/\*\*(?!\s)([^*\n]*?)(?<!\s)\*\*/g, "$1")
			.replace(/(?<!\w)__(?!\s)([^_\n]*?)(?<!\s)__(?!\w)/g, "$1")
			.replace(/(?<!\*)\*(?![\s*])([^*\n]*?)(?<!\s)\*(?!\*)/g, "$1")
			.replace(/(?<![\w_])_(?!\s)([^_\n]*?)(?<!\s)_(?![\w_])/g, "$1")
			.replace(/~~(?!\s)([^~\n]*?)(?<!\s)~~/g, "$1")
			.split(/\r?\n(?:[ \t]*\r?\n)+/)
			.forEach((paragraph, paragraphIndex) => {
				if (paragraphIndex) {
					paragraphs.push("");
					pendingSpace = false;
				}
				const prose = paragraph.replace(/\s+/g, " ");
				const content = prose.trim();
				if (content) {
					if (paragraphs[paragraphs.length - 1] && (pendingSpace || prose.startsWith(" "))) {
						paragraphs[paragraphs.length - 1] += " ";
					}
					paragraphs[paragraphs.length - 1] += content;
					pendingSpace = prose.endsWith(" ");
				} else if (prose) {
					pendingSpace = true;
				}
			});
	});

	return paragraphs.filter(Boolean).join(PARAGRAPH_SEPARATOR);
}

/**
 * Accept a deep link only when it points inside this app.
 *
 * A note's link can come from a producer, and a persisted row is untrusted, so
 * an accepted URL must be a route — never another origin. Rejected: anything
 * with a scheme, a protocol-relative `//host`, a backslash (WHATWG normalises
 * `\` to `/`, so `/\evil.com` would become `//evil.com`), or a control
 * character used to break the string up.
 *
 * Returns the route unchanged when it is safe, `null` otherwise; callers fall
 * back to showing the note without a link rather than guessing.
 */
export function safeInternalUrl(url: unknown): string | null {
	if (typeof url !== "string" || !url) return null;
	if (!url.startsWith("/")) return null;
	if (url.startsWith("//")) return null;
	if (url.includes("\\")) return null;
	// eslint-disable-next-line no-control-regex
	if (/[\t\n\r\u0000-\u001f]/.test(url)) return null;
	return url;
}
