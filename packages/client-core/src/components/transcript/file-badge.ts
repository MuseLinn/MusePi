/**
 * Per-file-type colored inline badges for transcript file chips and links.
 *
 * Rendered via CSS `::before { content: attr(data-file-glyph); }` so the chip's
 * DOM `textContent` stays the pure filename/label for copy-paste, accessibility,
 * and existing tests.
 */

export interface FileTypeBadge {
	kind: string;
	glyph: string;
}

const SPECIAL_BASENAME_BADGES: Readonly<Record<string, FileTypeBadge>> = {
	dockerfile: { kind: "shell", glyph: "DKR" },
	makefile: { kind: "shell", glyph: "MK" },
	".gitignore": { kind: "config", glyph: "CFG" },
	".gitattributes": { kind: "config", glyph: "CFG" },
	".env": { kind: "config", glyph: "CFG" },
};

const EXT_BADGES: Readonly<Record<string, FileTypeBadge>> = {
	ts: { kind: "ts", glyph: "TS" },
	mts: { kind: "ts", glyph: "TS" },
	cts: { kind: "ts", glyph: "TS" },
	tsx: { kind: "tsx", glyph: "TSX" },
	js: { kind: "js", glyph: "JS" },
	mjs: { kind: "js", glyph: "JS" },
	cjs: { kind: "js", glyph: "JS" },
	jsx: { kind: "jsx", glyph: "JSX" },
	md: { kind: "md", glyph: "M↓" },
	mdx: { kind: "md", glyph: "M↓" },
	markdown: { kind: "md", glyph: "M↓" },
	json: { kind: "json", glyph: "{}" },
	jsonc: { kind: "json", glyph: "{}" },
	json5: { kind: "json", glyph: "{}" },
	jsonl: { kind: "json", glyph: "{}" },
	yml: { kind: "config", glyph: "YML" },
	yaml: { kind: "config", glyph: "YML" },
	toml: { kind: "config", glyph: "TML" },
	ini: { kind: "config", glyph: "CFG" },
	cfg: { kind: "config", glyph: "CFG" },
	conf: { kind: "config", glyph: "CFG" },
	lock: { kind: "config", glyph: "CFG" },
	css: { kind: "style", glyph: "CSS" },
	scss: { kind: "style", glyph: "CSS" },
	sass: { kind: "style", glyph: "CSS" },
	less: { kind: "style", glyph: "CSS" },
	html: { kind: "markup", glyph: "<>" },
	htm: { kind: "markup", glyph: "<>" },
	xml: { kind: "markup", glyph: "XML" },
	svg: { kind: "image", glyph: "SVG" },
	png: { kind: "image", glyph: "IMG" },
	jpg: { kind: "image", glyph: "IMG" },
	jpeg: { kind: "image", glyph: "IMG" },
	webp: { kind: "image", glyph: "IMG" },
	gif: { kind: "image", glyph: "IMG" },
	ico: { kind: "image", glyph: "IMG" },
	bmp: { kind: "image", glyph: "IMG" },
	avif: { kind: "image", glyph: "IMG" },
	py: { kind: "py", glyph: "PY" },
	pyi: { kind: "py", glyph: "PY" },
	rs: { kind: "rust", glyph: "RS" },
	go: { kind: "go", glyph: "GO" },
	sh: { kind: "shell", glyph: "$_" },
	bash: { kind: "shell", glyph: "$_" },
	zsh: { kind: "shell", glyph: "$_" },
	fish: { kind: "shell", glyph: "$_" },
	ps1: { kind: "shell", glyph: "$_" },
	bat: { kind: "shell", glyph: "$_" },
	cmd: { kind: "shell", glyph: "$_" },
	c: { kind: "c", glyph: "C" },
	h: { kind: "c", glyph: "C" },
	cc: { kind: "c", glyph: "C++" },
	cpp: { kind: "c", glyph: "C++" },
	cxx: { kind: "c", glyph: "C++" },
	hpp: { kind: "c", glyph: "C++" },
	cs: { kind: "c", glyph: "C#" },
	java: { kind: "jvm", glyph: "JV" },
	kt: { kind: "jvm", glyph: "KT" },
	kts: { kind: "jvm", glyph: "KT" },
	swift: { kind: "jvm", glyph: "SW" },
	sql: { kind: "data", glyph: "SQL" },
	graphql: { kind: "data", glyph: "GQL" },
	gql: { kind: "data", glyph: "GQL" },
	csv: { kind: "data", glyph: "CSV" },
	tsv: { kind: "data", glyph: "CSV" },
	pdf: { kind: "doc", glyph: "PDF" },
};

function stripLocationSuffix(rawPath: string): string {
	const hashIdx = rawPath.indexOf("#");
	const noHash = hashIdx >= 0 ? rawPath.slice(0, hashIdx) : rawPath;
	return noHash.replace(/:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/, "");
}

function lowerBasename(filePath: string): string {
	const sepIdx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	return (sepIdx >= 0 ? filePath.slice(sepIdx + 1) : filePath).toLowerCase();
}

export function fileTypeBadge(filePath: string, isDir = false): FileTypeBadge | null {
	if (isDir) return null;
	const clean = stripLocationSuffix(filePath.trim());
	if (!clean || clean.endsWith("/") || clean.endsWith("\\")) return null;
	const base = lowerBasename(clean);
	if (!base) return null;

	const special = SPECIAL_BASENAME_BADGES[base];
	if (special) return special;
	if (base.startsWith(".env.")) return { kind: "config", glyph: "CFG" };
	if (base.endsWith(".d.ts")) return { kind: "ts", glyph: "TS" };

	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return null;
	const ext = base.slice(dot + 1);
	return EXT_BADGES[ext] ?? null;
}
