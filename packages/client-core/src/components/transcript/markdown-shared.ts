import type { IconNode } from "lucide";

/** Markdown link targets that are local file paths (`[x](/a/b.ts)`,
 *  `[x](./rel.md)`, `[x](~/note.md)`, `file://…`) rather than web URLs. */
export function isLocalFilePath(href: string): boolean {
	if (/^(https?:|mailto:|data:|blob:|javascript:)/i.test(href)) return false;
	if (href.startsWith("file://")) return true;
	if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return false; // any other scheme
	if (href.startsWith("/") || href.startsWith("~/")) return true;
	if (/^\.{1,2}\//.test(href)) return true;
	// Scheme-less relative: a slash or a code/plain-text extension.
	return (
		href.includes("/") || /\.(ts|tsx|js|jsx|json|md|toml|ya?ml|css|html?|py|rs|go|c|h|cpp|sh|txt|log)$/i.test(href)
	);
}

/**
 * Split a fenced `carousel` block's raw body into individual slide Markdown
 * strings using `<!-- slide -->` delimiters. Delimiters appearing inside nested
 * fenced code blocks are ignored so slides containing code examples stay intact.
 */
export function splitCarouselSlides(source: string): string[] {
	const lines = source.split(/\r?\n/);
	const slides: string[] = [];
	let current: string[] = [];
	let openFenceChar: "`" | "~" | null = null;
	let openFenceLen = 0;

	const pushCurrent = (): void => {
		const joined = current.join("\n").trim();
		if (joined.length > 0) slides.push(joined);
		current = [];
	};

	for (const line of lines) {
		const trimmed = line.trim();
		if (openFenceChar === null) {
			const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
			if (openMatch) {
				const run = openMatch[1] ?? "";
				openFenceChar = run[0] === "~" ? "~" : "`";
				openFenceLen = run.length;
				current.push(line);
				continue;
			}
			if (/^<!--\s*slide\s*-->$/i.test(trimmed)) {
				pushCurrent();
				continue;
			}
			if (/<!--\s*slide\s*-->/i.test(line)) {
				const parts = line.split(/<!--\s*slide\s*-->/i);
				for (let i = 0; i < parts.length; i++) {
					if (i > 0) pushCurrent();
					const part = parts[i];
					if (part !== undefined && part.trim().length > 0) current.push(part);
				}
				continue;
			}
			current.push(line);
		} else {
			current.push(line);
			const closeRe = new RegExp(`^ {0,3}${openFenceChar}{${openFenceLen},}\\s*$`);
			if (closeRe.test(line)) {
				openFenceChar = null;
				openFenceLen = 0;
			}
		}
	}
	pushCurrent();
	return slides;
}

/**
 * If a slide consists purely of a single Markdown image `![alt](src)` (with optional
 * title) and has non-empty alt text, return that alt text so the carousel can render
 * an automatic italic caption below the framed image without duplicating explicit captions.
 */
export function extractSingleImageAlt(slideMarkdown: string): string | null {
	const trimmed = slideMarkdown.trim();
	const match = /^!\[([^\]\n]+)\]\((?:<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)$/.exec(trimmed);
	const alt = match?.[1]?.trim();
	return alt && alt.length > 0 ? alt : null;
}

export type GithubAlertKind = "note" | "tip" | "important" | "warning" | "caution";

const ALERT_LABELS: Record<GithubAlertKind, { en: string; zh: string }> = {
	note: { en: "Note", zh: "备注" },
	tip: { en: "Tip", zh: "提示" },
	important: { en: "Important", zh: "重要" },
	warning: { en: "Warning", zh: "警告" },
	caution: { en: "Caution", zh: "注意" },
};

export function githubAlertLabel(kind: GithubAlertKind, locale: string): string {
	const entry = ALERT_LABELS[kind];
	return locale.toLowerCase().startsWith("zh") ? entry.zh : entry.en;
}

function escapeAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Serialize a Lucide `IconNode` into a compact inline SVG string for SSR/HTML renderers. */
export function renderLucideIconSvg(icon: IconNode, size = 15): string {
	const body = icon
		.map(([tag, attrs]) => {
			const pairs = Object.entries(attrs)
				.filter(([, v]) => v !== undefined && v !== null)
				.map(([k, v]) => `${k}="${escapeAttr(String(v))}"`)
				.join(" ");
			return `<${tag} ${pairs} />`;
		})
		.join("");
	return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
