/**
 * Fast, execution-free static preflight for `widget` HTML pages.
 *
 * Runs synchronously inside `WidgetTool.execute()` across every host (desktop,
 * CLI, mobile, remote, headless) so provably broken inline JS or unclosed
 * `<script>` / `<style>` tags bounce straight back to the model in the SAME
 * turn instead of shipping a blank card and forcing a second repair turn.
 *
 * Uses `Bun.Transpiler` when available (parse/transform only, never executes
 * user code). Never rejects plain text or harmless non-JS script blocks
 * (`application/json`, `importmap`, external `src=`).
 */

const WIDGET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_ERRORS = 5;
const MAX_ERROR_LEN = 240;

const JS_SCRIPT_TYPES = new Set([
	"",
	"text/javascript",
	"application/javascript",
	"application/ecmascript",
	"text/ecmascript",
	"module",
]);

/** Normalize an optional `widget` artifact slug id. */
export function normalizeWidgetId(raw: unknown): { id?: string; error?: string } {
	if (raw === undefined) return {};
	if (typeof raw !== "string") {
		return { error: "widget (page): id must be a string slug (lowercase letters, digits, hyphens)" };
	}
	const normalized = raw.trim().toLowerCase();
	if (!normalized) return {};
	if (!WIDGET_ID_RE.test(normalized)) {
		return {
			error: "widget (page): id must be 1-64 lowercase ASCII letters, digits, or hyphens starting with a letter or digit",
		};
	}
	return { id: normalized };
}

/** Read a single HTML attribute value from an opening tag's attribute string. */
function readTagAttr(attrs: string, name: string): { present: boolean; value: string } {
	const re = new RegExp(
		`(?:^|\\s)${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+)))?(?=\\s|$)`,
		"i",
	);
	const match = re.exec(attrs);
	if (!match) return { present: false, value: "" };
	return { present: true, value: (match[1] ?? match[2] ?? match[3] ?? "").trim() };
}

/** Check `{` / `}` balance in a CSS body while skipping comments and strings. */
function checkStyleBraces(css: string): string | null {
	let depth = 0;
	let quote: string | null = null;
	for (let i = 0; i < css.length; i += 1) {
		const ch = css[i]!;
		const next = css[i + 1];
		if (quote) {
			if (ch === "\\") {
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = css.indexOf("*/", i + 2);
			if (end === -1) return "unclosed CSS comment (/* without */)";
			i = end + 1;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "{") depth += 1;
		else if (ch === "}") {
			depth -= 1;
			if (depth < 0) return "unexpected closing brace '}' in CSS";
		}
	}
	if (quote) return `unclosed CSS string (${quote})`;
	if (depth > 0) return `${depth} unclosed '{' brace(s) in CSS`;
	return null;
}

/** Format a concise single-line diagnostic from a parser exception. */
function formatSyntaxError(error: unknown): string {
	const raw = error instanceof Error ? error.message : String(error);
	const first = raw.split(/\r?\n/, 1)[0]?.trim() || raw.trim();
	return first.length > MAX_ERROR_LEN ? `${first.slice(0, MAX_ERROR_LEN)}…` : first;
}

/** Strip a classic leading HTML comment opener inside a script body. */
function prepareInlineJs(code: string): string {
	// Classic scripts sometimes start with `<!--` for ancient parsers; avoid
	// flagging that legacy line comment if present at the very start.
	return code.replace(/^\s*<!--[^\n]*/, "");
}

function checkInlineJs(code: string, scriptIndex: number): string | null {
	if (!code.trim()) return null;
	const bun = (
		globalThis as { Bun?: { Transpiler?: new (opts: { loader: "js" }) => { transformSync(s: string): string } } }
	).Bun;
	if (!bun?.Transpiler) return null;
	try {
		const transpiler = new bun.Transpiler({ loader: "js" });
		transpiler.transformSync(prepareInlineJs(code));
		return null;
	} catch (error) {
		return `<script> #${scriptIndex}: JS syntax error — ${formatSyntaxError(error)}`;
	}
}

/** Find a closing tag (`</script>` or `</style>`) case-insensitively starting at `from`. */
function findClosingTag(html: string, tagName: "script" | "style", from: number): number {
	const needle = `</${tagName}`;
	const lower = html.toLowerCase();
	let pos = from;
	while (pos < lower.length) {
		const idx = lower.indexOf(needle, pos);
		if (idx === -1) return -1;
		const after = lower[idx + needle.length];
		if (after === ">" || after === " " || after === "\t" || after === "\r" || after === "\n" || after === "/") {
			return idx;
		}
		pos = idx + needle.length;
	}
	return -1;
}

/**
 * Inspect an HTML document for broken `<script>` / `<style>` structure and JS
 * syntax errors. Returns concrete diagnostic lines (empty array when valid).
 */
export function preflightWidgetHtml(html: string): string[] {
	const errors: string[] = [];
	const lower = html.toLowerCase();
	let pos = 0;
	let scriptIndex = 0;
	let styleIndex = 0;

	while (pos < html.length && errors.length < MAX_ERRORS) {
		const lt = html.indexOf("<", pos);
		if (lt === -1) break;

		// Skip HTML comments (`<!-- ... -->`) in markup context so commented-out
		// tags never cause false positives.
		if (lower.startsWith("<!--", lt)) {
			const commentEnd = html.indexOf("-->", lt + 4);
			if (commentEnd === -1) break;
			pos = commentEnd + 3;
			continue;
		}

		const isScript = lower.startsWith("<script", lt);
		const isStyle = !isScript && lower.startsWith("<style", lt);
		if (!isScript && !isStyle) {
			pos = lt + 1;
			continue;
		}

		const tagName: "script" | "style" = isScript ? "script" : "style";
		const boundary = lower[lt + 1 + tagName.length];
		if (
			boundary !== ">" &&
			boundary !== " " &&
			boundary !== "\t" &&
			boundary !== "\r" &&
			boundary !== "\n" &&
			boundary !== "/"
		) {
			pos = lt + 1;
			continue;
		}

		const gt = html.indexOf(">", lt + 1 + tagName.length);
		if (gt === -1) {
			errors.push(`Unclosed <${tagName}> opening tag`);
			break;
		}

		const attrs = html.slice(lt + 1 + tagName.length, gt);
		const selfClosing = attrs.trimEnd().endsWith("/");
		if (selfClosing) {
			pos = gt + 1;
			continue;
		}

		const closeIdx = findClosingTag(html, tagName, gt + 1);
		if (closeIdx === -1) {
			errors.push(`Unclosed <${tagName}> tag (missing </${tagName}>)`);
			break;
		}
		const closeGt = html.indexOf(">", closeIdx);
		const body = html.slice(gt + 1, closeIdx);
		pos = closeGt === -1 ? html.length : closeGt + 1;

		if (tagName === "script") {
			scriptIndex += 1;
			const srcAttr = readTagAttr(attrs, "src");
			if (srcAttr.present && srcAttr.value.length > 0) continue;
			const typeAttr = readTagAttr(attrs, "type");
			const normalizedType = typeAttr.value.split(";", 1)[0]?.trim().toLowerCase() ?? "";
			if (!JS_SCRIPT_TYPES.has(normalizedType)) continue;
			const jsError = checkInlineJs(body, scriptIndex);
			if (jsError) errors.push(jsError);
		} else {
			styleIndex += 1;
			const cssError = checkStyleBraces(body);
			if (cssError) errors.push(`<style> #${styleIndex}: ${cssError}`);
		}
	}

	return errors;
}
