/**
 * Per-file-type standardized icons (and text-acronym fallback) for transcript
 * file chips and links.
 *
 * Common languages, formats, and tooling resolve to standardized vector icons
 * (`data-file-icon`, rendered via CSS mask in `transcript.css`). Only
 * unrecognized extensions with no standard icon fall back to a short uppercase
 * acronym (`data-file-glyph`). Both render via `::before` so `textContent`
 * stays the pure filename/label for copy-paste, screen readers, and tests.
 */

export interface FileTypeBadge {
	kind: string;
	/** Standardized vector icon id (`data-file-icon`), when one exists. */
	icon?: string;
	/** Short uppercase acronym (`data-file-glyph`), ONLY when no standard icon exists. */
	glyph?: string;
}

const SPECIAL_BASENAME_BADGES: Readonly<Record<string, FileTypeBadge>> = {
	dockerfile: { kind: "docker", icon: "docker" },
	makefile: { kind: "config", icon: "config" },
	".gitignore": { kind: "git", icon: "git" },
	".gitattributes": { kind: "git", icon: "git" },
	".gitmodules": { kind: "git", icon: "git" },
	".env": { kind: "config", icon: "config" },
};

const EXT_BADGES: Readonly<Record<string, FileTypeBadge>> = {
	ts: { kind: "ts", icon: "ts" },
	mts: { kind: "ts", icon: "ts" },
	cts: { kind: "ts", icon: "ts" },
	tsx: { kind: "tsx", icon: "react" },
	jsx: { kind: "jsx", icon: "react" },
	js: { kind: "js", icon: "js" },
	mjs: { kind: "js", icon: "js" },
	cjs: { kind: "js", icon: "js" },
	md: { kind: "md", icon: "md" },
	mdx: { kind: "md", icon: "md" },
	markdown: { kind: "md", icon: "md" },
	json: { kind: "json", icon: "json" },
	jsonc: { kind: "json", icon: "json" },
	json5: { kind: "json", icon: "json" },
	jsonl: { kind: "json", icon: "json" },
	yml: { kind: "yaml", icon: "yaml" },
	yaml: { kind: "yaml", icon: "yaml" },
	toml: { kind: "toml", icon: "toml" },
	css: { kind: "css", icon: "css" },
	less: { kind: "css", icon: "css" },
	scss: { kind: "sass", icon: "sass" },
	sass: { kind: "sass", icon: "sass" },
	html: { kind: "html", icon: "html" },
	htm: { kind: "html", icon: "html" },
	xml: { kind: "xml", icon: "xml" },
	py: { kind: "py", icon: "python" },
	pyi: { kind: "py", icon: "python" },
	rs: { kind: "rust", icon: "rust" },
	go: { kind: "go", icon: "go" },
	sh: { kind: "shell", icon: "shell" },
	bash: { kind: "shell", icon: "shell" },
	zsh: { kind: "shell", icon: "shell" },
	fish: { kind: "shell", icon: "shell" },
	ps1: { kind: "shell", icon: "shell" },
	bat: { kind: "shell", icon: "shell" },
	cmd: { kind: "shell", icon: "shell" },
	dockerfile: { kind: "docker", icon: "docker" },
	c: { kind: "c", icon: "c" },
	h: { kind: "c", icon: "c" },
	cc: { kind: "cpp", icon: "cpp" },
	cpp: { kind: "cpp", icon: "cpp" },
	cxx: { kind: "cpp", icon: "cpp" },
	hpp: { kind: "cpp", icon: "cpp" },
	cs: { kind: "csharp", icon: "csharp" },
	kt: { kind: "kotlin", icon: "kotlin" },
	kts: { kind: "kotlin", icon: "kotlin" },
	swift: { kind: "swift", icon: "swift" },
	rb: { kind: "ruby", icon: "ruby" },
	php: { kind: "php", icon: "php" },
	vue: { kind: "vue", icon: "vue" },
	svelte: { kind: "svelte", icon: "svelte" },
	zig: { kind: "zig", icon: "zig" },
	graphql: { kind: "graphql", icon: "graphql" },
	gql: { kind: "graphql", icon: "graphql" },
	svg: { kind: "svg", icon: "svg" },
	png: { kind: "image", icon: "image" },
	jpg: { kind: "image", icon: "image" },
	jpeg: { kind: "image", icon: "image" },
	webp: { kind: "image", icon: "image" },
	gif: { kind: "image", icon: "image" },
	ico: { kind: "image", icon: "image" },
	bmp: { kind: "image", icon: "image" },
	avif: { kind: "image", icon: "image" },
	sql: { kind: "db", icon: "db" },
	sqlite: { kind: "db", icon: "db" },
	db: { kind: "db", icon: "db" },
	csv: { kind: "table", icon: "table" },
	tsv: { kind: "table", icon: "table" },
	pdf: { kind: "pdf", icon: "pdf" },
	ini: { kind: "config", icon: "config" },
	cfg: { kind: "config", icon: "config" },
	conf: { kind: "config", icon: "config" },
	lock: { kind: "lock", icon: "lock" },
	txt: { kind: "text", icon: "text" },
	log: { kind: "text", icon: "text" },
	rst: { kind: "text", icon: "text" },
};

const FALLBACK_EXT_RE = /^[a-z0-9][a-z0-9_-]{0,11}$/;

function fallbackGlyph(ext: string): string {
	if (ext.includes("_") || ext.includes("-")) {
		const segments = ext.split(/[_-]+/).filter(Boolean);
		const last = segments.at(-1) ?? "";
		if (last.length >= 2 && last.length <= 4) {
			return last.toUpperCase();
		}
	}
	return ext.replace(/[_-]+/g, "").slice(0, 4).toUpperCase();
}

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
	if (base.startsWith("dockerfile.")) return { kind: "docker", icon: "docker" };
	if (base.startsWith(".env.")) return { kind: "config", icon: "config" };
	if (base.endsWith(".d.ts")) return { kind: "ts", icon: "ts" };

	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return null;
	const ext = base.slice(dot + 1);
	const known = EXT_BADGES[ext];
	if (known) return known;
	if (FALLBACK_EXT_RE.test(ext)) {
		const glyph = fallbackGlyph(ext);
		if (glyph) return { kind: "fallback", glyph };
	}
	return null;
}
