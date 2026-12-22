/**
 * Dist HTML post-fix: bun emits module scripts, stylesheet links AND (with
 * --splitting) modulepreload links carrying `crossorigin`, which makes
 * Chromium enforce CORS on file-origin subresources (origin "null" can never
 * satisfy it) and the renderer goes blank. Strip the attribute so plain
 * file:// loading works. Every emitted tag form has to be listed here: a
 * pattern that is not covered leaves a crossorigin behind, and the build
 * prints its stripped count so a regression shows up as a zero that used
 * to be non-zero rather than as a silent white screen.
 *
 * HTML entry names are stable (build:bundle no longer hashes them), so no
 * rename is needed.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// VERBOSE=1 prints every touched file; default prints one summary line per
// phase so a dev-loop `desktop` start stays readable.
const VERBOSE = process.env.VERBOSE === "1";

// fileURLToPath, not .pathname: on Windows .pathname yields "/C:/…" which
// readdirSync/copyFileSync cannot resolve.
const dir = fileURLToPath(new URL("../dist/", import.meta.url));
const htmlFiles = readdirSync(dir).filter(f => f.endsWith(".html"));
let stripped = 0;
for (const file of htmlFiles) {
	const content = readFileSync(`${dir}${file}`, "utf8");
	const fixed = content
		.replaceAll('<script type="module" crossorigin src=', '<script type="module" src=')
		.replaceAll('<link rel="stylesheet" crossorigin href=', '<link rel="stylesheet" href=')
		// --splitting emits these for every shared chunk the entry statically
		// imports; without stripping them the preloads fail CORS on file://.
		.replaceAll('<link rel="modulepreload" crossorigin href=', '<link rel="modulepreload" href=');
	if (fixed !== content) {
		writeFileSync(`${dir}${file}`, fixed);
		stripped++;
		if (VERBOSE) console.log(`dist/${file}: stripped crossorigin (file:// CORS fix)`);
	}
}
if (stripped > 0) console.log(`dist: stripped crossorigin in ${stripped} html entr${stripped === 1 ? "y" : "ies"} (file:// CORS fix)`);

// Deduplicate & externalize base64-inlined fonts across dist/*.css:
// Bun inlines every KaTeX font (woff2 + legacy woff + legacy ttf) into every
// window entry's CSS bundle (~1.8 MB per entry). Electron/Chromium natively
// supports woff2, so dropping legacy woff/ttf fallbacks when woff2 is present
// and writing each unique woff2 once under dist/fonts/ cuts >10 MB of dead CSS
// and eliminates multi-megabyte base64 parsing on every window startup.
const cssFiles = readdirSync(dir).filter(f => f.endsWith(".css"));
const fontsDst = `${dir}fonts/`;
const writtenFonts = new Set();
let cssTouched = 0;
let bytesSaved = 0;
for (const file of cssFiles) {
	const fullPath = `${dir}${file}`;
	const orig = readFileSync(fullPath, "utf8");
	if (!orig.includes("data:font/")) continue;
	const next = orig.replace(/@font-face\{[^}]+\}/g, block => {
		if (!block.includes("data:font/woff2;base64,")) return block;
		// Strip redundant legacy woff / truetype fallbacks when woff2 is present.
		let trimmed = block
			.replace(/,url\(data:font\/woff;base64,[A-Za-z0-9+/=]+\)format\("woff"\)/g, "")
			.replace(/,url\(data:font\/ttf;base64,[A-Za-z0-9+/=]+\)format\("truetype"\)/g, "");
		// Externalize each unique woff2 payload to dist/fonts/<hash>.woff2.
		trimmed = trimmed.replace(/url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/g, (_m, b64) => {
			const buf = Buffer.from(b64, "base64");
			const hash = createHash("sha256").update(buf).digest("hex").slice(0, 12);
			const fname = `${hash}.woff2`;
			if (!writtenFonts.has(fname)) {
				mkdirSync(fontsDst, { recursive: true });
				writeFileSync(`${fontsDst}${fname}`, buf);
				writtenFonts.add(fname);
			}
			return `url(./fonts/${fname})`;
		});
		return trimmed;
	});
	if (next !== orig) {
		writeFileSync(fullPath, next);
		cssTouched++;
		bytesSaved += Buffer.byteLength(orig, "utf8") - Buffer.byteLength(next, "utf8");
		if (VERBOSE) console.log(`dist/${file}: externalized woff2 fonts`);
	}
}
if (cssTouched > 0) {
	const savedMB = (bytesSaved / (1024 * 1024)).toFixed(2);
	console.log(`dist: slimmed ${cssTouched} css bundle(s), shared ${writtenFonts.size} woff2 font(s) (-${savedMB} MB CSS)`);
}

// Builtin chiikawa pet spritesheets (public/pets) ship alongside the HTML
// entries so both the app and the pet window can load them by relative path.
const petsSrc = fileURLToPath(new URL("../public/pets/", import.meta.url));
const petsDst = `${dir}pets/`;
mkdirSync(petsDst, { recursive: true });
const petFiles = readdirSync(petsSrc);
for (const file of petFiles) {
	copyFileSync(`${petsSrc}${file}`, `${petsDst}${file}`);
	if (VERBOSE) console.log(`dist/pets/${file}`);
}
console.log(`dist: ${petFiles.length} pet sprite(s) shipped`);

// Univer spreadsheet CSS is loaded lazily by UniverSheetEditor instead of
// statically imported (which caused Bun's CSS splitter to hoist ~122 KB and a
// global `*{scrollbar-color}` reset into the cold-boot entry stylesheet).
const require = createRequire(import.meta.url);
const univerCssSrc = require.resolve("@univerjs/preset-sheets-core/lib/index.css");
if (existsSync(univerCssSrc)) {
	const univerDst = `${dir}univer/`;
	mkdirSync(univerDst, { recursive: true });
	copyFileSync(univerCssSrc, `${univerDst}sheets.css`);
	if (VERBOSE) console.log("dist/univer/sheets.css");
	console.log("dist: univer lazy stylesheet shipped");
}
