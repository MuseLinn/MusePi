#!/usr/bin/env bun
/**
 * Render a GUI component with the REAL stylesheets and report what it measured.
 *
 * Why this exists: verifying a GUI change used to mean hand-writing a throwaway
 * preview, a throwaway puppeteer script and a throwaway probe, then deleting
 * them. That workflow found real defects every time (a card stretched to 272px
 * by an inherited `flex: 1`; a Docker card showing WSL copy; a form that read as
 * two competing pickers), so the *procedure* is worth keeping — but it was
 * rebuilt from scratch each round, and each rebuild re-introduced the same
 * mistakes. They are encoded here instead:
 *
 *  1. **The bundle ships no usable CSS.** `bun build` emits a partial sheet;
 *     concatenating the real files in the app's own import order is what makes
 *     the render faithful. Anything less renders unstyled markup and reports
 *     zero radii, which reads exactly like a CSS bug that does not exist.
 *  2. **The app writes `data-theme` on mount.** Setting it before mounting is
 *     overwritten. It is re-asserted after the scene settles.
 *  3. **Dialogs portal to `document.body`.** Querying the mount container finds
 *     nothing for anything built on `DialogFrame`; the query root is the body.
 *  4. **`html` inherits no colour in a bare page.** Without an explicit
 *     `color: var(--color-text)` headings render white-on-white.
 *  5. **A module script does not run from `file://`.** Chromium refuses it
 *     silently — no page error, no console message, no stage marker — so the
 *     symptom is "the scenario never finished" and the cause is invisible.
 *     Loopback HTTP with an explicit `text/javascript` content type is what
 *     works, and the boot script is a file too: an inline module next to a
 *     1.4MB inline stylesheet is not reliably executed either, so the
 *     concatenated sheets are written to probe.css and linked, same as the boot script.
 *  6. **Reading computed values beats reading the image.** "The card looks
 *     tall" is a guess; `height: 271.625px` beside `flex: 1 1 0%` is the cause.
 *     Every scenario returns measurements, and screenshots are evidence beside
 *     them, never the only output.
 *
 * A scenario also declares what it *expects*, so a run answers "is this still
 * right" rather than "here is a picture". A failed expectation exits non-zero.
 *
 * Usage:
 *   bun apps/desktop/scripts/gui-probe.ts <scenario.tsx> [options]
 *     --theme light,dark     themes to render (default both)
 *     --preset NAME          viewport & pointer preset: phone | foldable | tablet | desktop
 *     --width 900            layout width for the mount container (overrides preset)
 *     --height 1100          viewport height (overrides preset)
 *     --out DIR              where screenshots go (default apps/desktop/.tmp/gui-probe)
 *     --json                 print the measurement bundle as JSON only
 *     --gif                  record steps via CDP screencast and assemble an animated GIF
 *     --mp4                  encode captured screencast frames as H.264 MP4 via ffmpeg
 *     --contact-sheet        stitch 6-8 labeled keyframes into <scenario>-<theme>-sheet.png
 *                            (auto-enabled with --gif or --mp4 unless --no-contact-sheet)
 *     --agent-summary        print a compact JSON manifest of artifacts and assertions at end
 *
 * A scenario module default-exports an object keyed by scenario name; each
 * value is `{ render(root), measure?(body), expect?, capture? }`. See
 * `scripts/gui-probe-scenarios/` for worked examples.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(APP_DIR, "../..");
const STYLES = join(APP_DIR, "src", "styles");
const CORE_STYLES = join(REPO_ROOT, "packages", "client-core", "src", "styles");

type PresetName = "phone" | "foldable" | "tablet" | "desktop";

interface ProbePreset {
	readonly width: number;
	readonly height: number;
	readonly isMobile: boolean;
	readonly hasTouch: boolean;
}

const PRESETS: Record<PresetName, ProbePreset> = {
	phone: { width: 390, height: 844, isMobile: true, hasTouch: true },
	foldable: { width: 940, height: 820, isMobile: true, hasTouch: true },
	tablet: { width: 1024, height: 768, isMobile: true, hasTouch: true },
	desktop: { width: 1280, height: 860, isMobile: false, hasTouch: false },
};

// ── argv ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const VALUE_FLAGS = new Set(["--theme", "--width", "--height", "--dsf", "--out", "--preset"]);
const optionalFlag = (name: string): string | undefined => {
	const index = argv.indexOf(name);
	return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith("--") ? argv[index + 1] : undefined;
};
const flag = (name: string, fallback: string): string => optionalFlag(name) ?? fallback;
const scenarioFile = argv.find((arg, index) => !arg.startsWith("--") && !VALUE_FLAGS.has(argv[index - 1] ?? ""));
if (!scenarioFile) {
	console.error(
		"usage: bun apps/desktop/scripts/gui-probe.ts <scenario.tsx> [--theme light,dark] [--preset phone|foldable|tablet|desktop] [--width 900] [--height 1100] [--dsf 2] [--reduced-motion] [--out DIR] [--json] [--gif] [--mp4] [--contact-sheet|--no-contact-sheet] [--agent-summary]",
	);
	process.exit(2);
}
const presetArg = optionalFlag("--preset");
let presetName: PresetName | undefined;
if (presetArg !== undefined) {
	if (presetArg in PRESETS) {
		presetName = presetArg as PresetName;
	} else {
		console.error(`unknown --preset "${presetArg}"; expected one of: ${Object.keys(PRESETS).join(", ")}`);
		process.exit(2);
	}
}
const activePreset = presetName ? PRESETS[presetName] : undefined;
const themes = flag("--theme", "light,dark").split(",");
const widthArg = optionalFlag("--width");
const heightArg = optionalFlag("--height");
const width = Number(widthArg ?? String(activePreset?.width ?? 900));
// Height matters for the same reason width does: a phone has ~640 usable px in
// landscape and 844 in portrait, and a fixed 1100 hid every short-viewport
// failure (a sheet whose footer sits under the fold, a bar with no room).
const height = Number(heightArg ?? String(activePreset?.height ?? 1100));
// `--dsf`: device scale factor for captures (default 2 keeps text crisp).
// 1 is for scenarios whose subject is a sandboxed srcdoc iframe: headless
// Chromium rasterizes out-of-process iframe content at 1x inside a 2x
// screenshot, which shows the preview at half size in the image only.
const dsfArg = Number(flag("--dsf", "2"));
const deviceScaleFactor = Number.isFinite(dsfArg) && dsfArg > 0 ? dsfArg : 2;
const outDir = resolve(REPO_ROOT, flag("--out", "apps/desktop/.tmp/gui-probe"));
const jsonOnly = argv.includes("--json");
const agentSummary = argv.includes("--agent-summary");
const reducedMotion = argv.includes("--reduced-motion");
/** --gif: after the static capture, re-run the scenario's `steps` under a
 *  CDP screencast and assemble an animated GIF beside the PNG. Assembly
 *  shells out to python3+Pillow when present; without it the raw frames
 *  and stamps stay in the out dir for manual assembly. */
const gifMode = argv.includes("--gif");
/** --mp4: encode the CDP screencast frames as an H.264 MP4 via ffmpeg beside
 *  the PNG/GIF so agents can inspect motion directly with video tooling. */
const mp4Mode = argv.includes("--mp4");
const noContactSheet = argv.includes("--no-contact-sheet");
/** --contact-sheet: stitch 6-8 evenly spaced labeled keyframes into a single
 *  PNG for quick agent review; auto-enabled with --gif or --mp4 unless opted out. */
const contactSheetMode = !noContactSheet && (argv.includes("--contact-sheet") || gifMode || mp4Mode);
const recordMotion = gifMode || mp4Mode || contactSheetMode;

/** Point 1: the stylesheets the renderer links, in the renderer's order. */
function stylesheetText() {
	const gui = readFileSync(join(STYLES, "gui.css"), "utf8").replace(/@import\s+"([^"]+)";/g, (_match, name) => {
		let file: string | null = null;
		if (name.startsWith("@musepi/client-core/")) {
			file = join(REPO_ROOT, "packages", "client-core", name.slice("@musepi/client-core/".length));
		} else if (name.startsWith("@musepi/client-")) {
			const rest = name.slice("@musepi/client-".length);
			const slash = rest.indexOf("/");
			if (slash > 0) {
				file = join(REPO_ROOT, "packages", "client", rest.slice(0, slash), rest.slice(slash + 1));
			}
		} else if (name.startsWith("./")) {
			file = join(STYLES, name);
		}
		if (!file || !existsSync(file)) throw new Error(`gui.css imports a missing or unsupported sheet: ${name}`);
		return readFileSync(file, "utf8");
	});
	// The width tokens are GENERATED by client-core (layout-metrics.ts) and ship
	// as their own sheet; without them every `calc()` over a layout token
	// resolves to an empty operand and a geometry scenario measures nonsense.
	const parts = [
		join(CORE_STYLES, "tokens.css"),
		join(CORE_STYLES, "generated", "layout-tokens.css"),
		join(CORE_STYLES, "generated", "motion-tokens.css"),
		join(CORE_STYLES, "base.css"),
		join(STYLES, "tailwind.out.css"),
	];
	for (const file of parts) {
		if (!existsSync(file)) throw new Error(`missing stylesheet: ${file}`);
	}
	// The transcript sheet is imported by main.tsx outside gui.css, so a scenario
	// that renders transcript components needs it appended explicitly.
	const transcript = join(REPO_ROOT, "packages/client-core/src/components/transcript/transcript.css");
	// The mobile shell's sheets (session directory, composer cards) live in their
	// own sheet too, imported by the shell entry outside gui.css — a scenario
	// that renders one measures unstyled markup without it.
	const shellCss = join(REPO_ROOT, "packages/client-core/src/components/shell/shell.css");
	// The multi-image card stack is its own sheet too, and it is the only place
	// a message's pictures are positioned — without it four images render as a
	// column of full-width cards instead of a 240px stack.
	const imageStackCss = join(REPO_ROOT, "packages/client-core/src/components/transcript/image-card-stack.css");
	// The lightbox sheet is imported by the component file, like the card
	// stack's. Without it a preview scenario measures a bare fixed div: no
	// backdrop, no named-surface rules, and VT pseudo reads fall back to the
	// UA defaults — green setups that prove nothing about the flight.
	const imageLightboxCss = join(REPO_ROOT, "packages/client-core/src/components/image-lightbox.css");
	// The error-boundary sheet likewise rides on the component's own import;
	// without it a crash-face scenario measures bare markup (no card, no
	// buttons) and passes vacuously.
	const errorBoundaryCss = join(REPO_ROOT, "packages/client-core/src/components/common/error-boundary.css");
	// The ui-blocks sheet likewise rides in on Markdown's import; a
	// markdown scenario without it measures unstyled figures (no zoom
	// cursor, no figure layout) and the numbers lie by omission.
	const uiBlocksCss = join(REPO_ROOT, "packages/client-core/src/ui-blocks/ui-blocks.css");
	const dictation = join(STYLES, "dictation.css");
	// The mobile entry's own sheet. `mobile.css` is imported by
	// `packages/client-core/src/mobile.tsx` and by no page entry, so without it a
	// phone scenario renders the DESKTOP shell and measures 32-40px controls the
	// mobile rules do not govern — a green run would prove nothing about the
	// shipped phone surface. Loading it on a desktop scenario is harmless: every
	// rule in it is scoped under a phone width or `[data-surface="mobile"]`.
	const mobileCss = join(REPO_ROOT, "packages/client-core/src/styles/mobile.css");
	// Fold postures are their own sheet, same reasoning: imported by the mobile
	// entry, matched only through `data-harmony-fold`.
	const foldPostureCss = join(REPO_ROOT, "packages/client-core/src/styles/fold-posture.css");
	// The shared UI primitives ship their own sheets, imported by the component
	// files rather than by any page entry — so a scenario that renders a
	// `SearchField` measured a bare `<label>`: no pill, no border, the magnifier
	// sitting above the input. Every sheet under that package is appended.
	const primitiveSheets = readdirSync(join(REPO_ROOT, "packages/client/ui-primitives/src/client"))
		.filter(file => file.endsWith(".css"))
		.map(file => join(REPO_ROOT, "packages/client/ui-primitives/src/client", file)); // Every shared client package ships its sheets INSIDE the components that use
	// them (import "./marketplace-collections.css"). The day a scenario renders
	// one of those components, the bundle carries the component but the page has
	// no stylesheet for it, and the render is bare markup that still "passes"
	// whatever it measured. Gathering every sheet under the shared UI packages
	// removes that whole class of false green.
	const sharedUiSheets = readdirSync(join(REPO_ROOT, "packages/client"))
		.filter(name => name.startsWith("ui-"))
		.flatMap(name =>
			["src/client", "src/composer"].flatMap(sub => {
				const dir = join(REPO_ROOT, "packages/client", name, sub);
				if (!existsSync(dir)) return [];
				return readdirSync(dir)
					.filter(file => file.endsWith(".css"))
					.map(file => join(dir, file));
			}),
		);
	// The pet window is a separate document with its own sheet. A scenario that
	// compares a bubble against a notification card needs it too, and loading it
	// is harmless when nothing renders pet markup — EXCEPT that its `:root` block
	// redefines shared ladder tokens for that other window (`--radius-xl: 20px`).
	// In one concatenated probe page that override lands on the GUI document too,
	// so every `--radius-xl` consumer measures 20px instead of 12 — a bug that
	// does not exist in the app, where the pet page is its own document. Scope
	// its root variables to the pet shell so the GUI's ladder stays intact.
	const petWindow = join(STYLES, "pet-window.css");
	/**
	 * The pet sheet with its `:root` token block re-anchored to the pet shell.
	 * `:root` there legitimately redefines shared ladder tokens (the bubble's
	 * 20px face) for a document that loads no other stylesheet; in the probe's
	 * single concatenated page that would rewrite the GUI's own ladder.
	 */
	const petWindowRules = (): string => {
		if (!existsSync(petWindow)) return "";
		return (
			readFileSync(petWindow, "utf8")
				.replace(/(^|\n):root\s*\{/g, "$1.gui-pet, .pet-bubbles, .pet-window {")
				// The light-scheme block overrides those tokens; in the real pet
				// document it matches the same root element, so in the probe it must
				// out-rank the scoped dark defaults above.
				.replace(
					/(^|\n)\[data-theme="light"\]\s*\{/g,
					'$1html[data-theme="light"] .gui-pet, html[data-theme="light"] .pet-bubbles, html[data-theme="light"] .pet-window {',
				)
		);
	};
	// Sheets imported by an ENTRY file rather than by gui.css. `gui.css` is not
	// the only source of desktop styles: the task center's tabs, calendar and
	// board live in `gui-taskcenter.css`, which `app.tsx` and `main.tsx` import
	// directly. A scenario that rendered the task center without it measured an
	// unstyled tab strip (bare text where the shipped app draws pills) and
	// "passed", which is exactly the failure mode the header of this file warns
	// about. Entries append their own sheets; this list must follow them.
	// `gui.css` itself pulls in `gui-segmented.css`, so its rules DO reach the
	// page through the aggregated entry above — the list below is only for
	// sheets that no entry imports. Adding it here as well would be a
	// duplicate, and the duplicate would hide a real regression in the
	// aggregate import order.
	const entrySheets = [
		join(STYLES, "gui-taskcenter.css"),
		// The tool-render sheet is imported by `ToolView.tsx`, not by any page entry.
		// Without it every `tv-` token is undefined, so `color-mix(in oklch,
		// var(--tv-accent) 16%, transparent)` computes to nothing and a badge renders
		// as bare text with no background — while the scenario still "passes" whatever
		// it measured. A `learn` row probe hit exactly that.
		join(REPO_ROOT, "packages/client-core/src/tool-render/tool-render.css"),
		// The marketplace detail sheet is imported by `MarketplaceDetailDialog.tsx`
		// alone, so a detail scenario without it measured bare markup (header and
		// footer unstyled, meta run together) and still passed its text checks.
		join(STYLES, "gui-marketplace-detail.css"),
		// Extracted from `gui-settings.css` for the slim `pin.html` window entry.
		join(STYLES, "gui-pin.css"),
	];
	const extraPaths = [
		transcript,
		join(REPO_ROOT, "packages/client-core/src/components/transcript/markdown.css"),
		shellCss,
		// Component-local sheet imported by WorkspacePicker.tsx (W458); a bot
		// settings probe otherwise renders the workspace picker unstyled.
		join(REPO_ROOT, "packages/client-core/src/components/bot-manage/WorkspacePicker.css"),
		// Shared app/artifact document renderer (W474): the library preview
		// (AppDocumentView) measures unstyled without its sheet.
		join(REPO_ROOT, "packages/client-core/src/components/app-document-view.css"),
		imageStackCss,
		imageLightboxCss,
		errorBoundaryCss,
		uiBlocksCss,
		...primitiveSheets,
		...sharedUiSheets,
		dictation,
		// Composer editor sheet (CodeMirror smooth caret and editor frame), imported by ComposerEditor.tsx outside gui.css.
		join(CORE_STYLES, "composer-editor.css"),
		mobileCss,
		foldPostureCss,
		// Optional mobile/shell feature sheets imported by their components outside gui.css.
		join(REPO_ROOT, "packages/client-core/src/components/agents/agents.css"),
		join(CORE_STYLES, "pull-to-refresh.css"),
		join(CORE_STYLES, "mobile-split.css"),
		join(CORE_STYLES, "mobile-settings-split.css"),
		join(CORE_STYLES, "mobile-connect-polish.css"),
		join(CORE_STYLES, "mobile-onboarding.css"),
		join(CORE_STYLES, "swipe-reply.css"),
		join(CORE_STYLES, "bot-manage-hub.css"),
		join(CORE_STYLES, "split-drop.css"),
		join(REPO_ROOT, "packages/client-core/src/components/shell/SplitDropOverlay.css"),
		join(STYLES, "gui-acp-switcher.css"),
		...entrySheets,
		// Assembles from the real entry imports, not from `gui.css`: this sheet
		// overrides surface fallbacks for reduced transparency / no backdrop-filter
		// / win32. Omitting it hid the win32 single-toast wrapper fill (W479).
		join(REPO_ROOT, "packages/client-core/src/styles/overlay-fallback.css"),
	].filter(file => existsSync(file));
	// The pet window sheet is CSS CONTENT (its :root tokens are re-anchored to
	// the pet shell), not a path: joining its content to the path list before
	// the existsSync filter silently dropped it on every probe run.
	const extra = [...extraPaths.map(file => readFileSync(file, "utf8")), petWindowRules()].join("\n");
	return [...parts.map(file => readFileSync(file, "utf8")), gui, extra].join("\n");
}

/** A Chromium the host already has. Never downloads one. */
function findChrome() {
	const candidates = [
		process.env.MUSEPI_CHROME,
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
	].filter((file): file is string => typeof file === "string" && file.length > 0);
	const found = candidates.find(file => existsSync(file));
	if (!found) {
		throw new Error(`no Chromium found; set MUSEPI_CHROME.\nlooked in:\n  ${candidates.join("\n  ")}`);
	}
	return found;
}

/**
 * Point 5: a static server over the work directory.
 *
 * `file://` refuses to run module scripts and says nothing about it, so every
 * stage marker stays unset and the run reports "did not finish". Serving from
 * loopback is the standard fix and costs one listener.
 */
function serveWorkDir(dir: string): { url: string; stop: () => void } {
	// Brand assets are linked as `./public/<name>` from components (the lockup
	// mark, the orb mark), and the real files live in client-core's public dir
	// because the web build copies them to the site root. Without this mount
	// every capture of a branded surface shows a broken image, which reviewers
	// then have to mentally skip — and a genuinely broken mark would hide
	// among them.
	const publicRoot = join(REPO_ROOT, "packages", "client-core", "public");
	const server = Bun.serve({
		port: 0,
		fetch(request: Request): Response {
			const pathname = decodeURIComponent(new URL(request.url).pathname);
			const local = join(dir, pathname);
			// Try the work dir first, then the brand assets. A `join` of a
			// rooted pathname always lands inside `dir`, so the containment
			// check alone does not distinguish the two roots.
			const asset = join(publicRoot, pathname.replace(/^\/public\//, ""));
			const file =
				local.startsWith(dir) && existsSync(local)
					? local
					: asset.startsWith(publicRoot) && existsSync(asset)
						? asset
						: null;
			if (file === null) return new Response("not found", { status: 404 });
			// An explicit type matters: without it the browser will not treat the
			// response as a module script, and that failure is silent too.
			const type =
				file.endsWith(".js") || file.endsWith(".mjs")
					? "text/javascript"
					: file.endsWith(".css")
						? "text/css"
						: file.endsWith(".html")
							? "text/html"
							: file.endsWith(".svg")
								? "image/svg+xml"
								: file.endsWith(".png")
									? "image/png"
									: file.endsWith(".jpg") || file.endsWith(".jpeg")
										? "image/jpeg"
										: file.endsWith(".webp")
											? "image/webp"
											: file.endsWith(".woff2")
												? "font/woff2"
												: file.endsWith(".json")
													? "application/json"
													: "application/octet-stream";
			return new Response(readFileSync(file), { headers: { "content-type": `${type}; charset=utf-8` } });
		},
	});
	return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/**
 * Point 5's second half: the boot script is a FILE, not an inline module.
 *
 * Every stage records where it got to so a failure names the stage instead of
 * "timed out" — a top-level throw in a module reports nothing useful.
 */
function bootScript(bundleName: string, scenario: string, theme: string): string {
	// Results travel through the DOM, not through `window`: a module script and
	// `page.evaluate` do not reliably observe the same global object, and a value
	// written to `window` here read back as undefined — which looked exactly like
	// "the script never ran" while the tree was in fact rendered.
	return `const root = document.getElementById("root");
const stage = m => { root.dataset.stage = m; };
const publish = (key, value) => { root.dataset[key + "Json"] = JSON.stringify(value); };
stage("start");
const scenarioName = ${JSON.stringify(scenario)};
// A throw anywhere below used to leave the stage at the last phase that ran, so
// the probe could only report the phase, not the fault. Publishing it keeps the
// failure self-describing.
try {
	stage("import");
	const mod = await import("./bundle/${bundleName}");
	const scenarios = mod.default ?? mod;
	stage(scenarios ? "registered" : "not-registered");
	const entry = (scenarios?.scenarios ?? scenarios)?.[scenarioName];
	if (!entry) throw new Error("unknown scenario: " + scenarioName);
	stage("render");
	// The shell's root classes, before the render: a mobile rule scoped under
	// sh-has-tabbar cannot match otherwise, and the scenario would measure the
	// desktop arrangement while claiming to be a phone.
	for (const cls of entry.rootClasses ?? []) document.documentElement.classList.add(cls);
	if (${reducedMotion ? "true" : "false"}) document.documentElement.classList.add("gui-motion-off");
	await entry.render(root);
	stage("rendered");
	// Point 2: the app owns data-theme and rewrites it on mount. BOTH knobs are
	// re-asserted: tokens.css matches the light palette on EITHER one, and the
	// theme module resolves "system" against the headless browser's own light
	// preference. Setting only [data-theme] left [data-color-scheme=light]
	// behind, so a "dark" run measured the light palette and reported a contrast
	// failure that existed only inside this harness.
	document.documentElement.setAttribute("data-theme", ${JSON.stringify(theme)});
	document.documentElement.setAttribute("data-color-scheme", ${JSON.stringify(theme)});
	document.documentElement.style.colorScheme = ${JSON.stringify(theme)};
	document.documentElement.setAttribute("data-platform", ${JSON.stringify(process.platform)});
	await new Promise(r => setTimeout(r, 250));
	stage("measure");
	publish("result", (await entry.measure?.(document.body)) ?? null);
	publish("expectations", entry.expect ?? null);
	publish("steps", entry.steps ?? null);
	publish("transparent", entry.transparent === true);
	stage("done");
} catch (error) {
	publish("bootError", String(error && error.stack ? error.stack : error));
	stage("error");
}
`;
}

function pageHtml(theme: string, bootName: string, scenario: string): string {
	// The viewport meta is what makes `--width 390` mean 390 CSS pixels. Without
	// it a page emulating a phone lays out at the 980px default and the screen is
	// then scaled down for display: measured at `--width 390`, `innerWidth` was
	// 980, so `(min-width: 840px)` matched and the three connection methods
	// rendered side by side on a phone. Every narrow scenario was measuring a
	// desktop layout shown small.
	return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="./probe.css">
<style>
  /* Point 4: a bare page has no inherited colour. */
  html { color: var(--color-text); }
  /* The probe page is viewport-sized like the real window: fluid stages
   * (height: 100%) fill the capture instead of leaving the canvas showing
   * around a short fixed-size stage. Fixed-size stages are unaffected. */
  html, body, #root { height: 100%; }
  body { margin: 0; padding: 20px; box-sizing: border-box; }

  /* Point 7: the desktop shell is deliberately transparent at html/body so the
   * native window material shows through; gui-base.css then paints the canvas
   * only under a platform attribute, and a window without one renders no
   * backdrop at all. The app always sets it, so the probe must too — otherwise
   * every light-theme capture shows light cards floating on black. */
  body { background: var(--color-bg); }
  #root { max-width: ${width}px; }
</style>
</head><body>
<div id="root" data-scenario="${scenario}"></div>
<script type="module" src="./${bootName}"></script>
</body></html>`;
}

/**
 * Point 3: scenario names come from the source, not from importing it.
 *
 * This script runs in Bun; a scenario imports browser modules that evaluate DOM
 * globals at import time (`HTMLElement` for one). Importing the file here to
 * read its keys would fail on a scenario that is perfectly valid in the page.
 */
function scenarioNames(source: string): string[] {
	// The scenario map is whatever the module exports as default. Finding its
	// *body* is enough to read the keys, and it avoids caring whether the author
	// wrote `export default { … }` or `const scenarios = { … }; export default
	// scenarios` — both end up as "some object literal associated with the
	// default export", and the second is what gives type checking.
	let start = source.search(/export\s+default\s*\{/);
	if (start < 0) {
		// `export default <name>`: locate the declaration of *that* name. The
		// search is anchored at line start so a selector table named elsewhere in
		// the file cannot be mistaken for the scenario map.
		const named = /export\s+default\s+([A-Za-z_$][\w$]*)/.exec(source);
		if (named) {
			const declaration = new RegExp(`^(?:const|let|var)\\s+${named[1]}\\s*=\\s*\\{`, "m");
			start = source.search(declaration);
		}
	}
	if (start < 0) return [];
	const body = source.slice(source.indexOf("{", start) + 1);
	const names: string[] = [];
	let depth = 0;
	let lineStart = 0;
	for (let i = 0; i < body.length; i++) {
		const ch = body[i];
		if (ch === "{") depth += 1;
		else if (ch === "}") {
			if (depth === 0) break;
			depth -= 1;
		} else if (ch === "\n") lineStart = i + 1;
		else if (depth === 0) {
			const quoted =
				/^"([^"]+)"\s*:/.exec(body.slice(i)) ??
				/^'([^']+)'\s*:/.exec(body.slice(i)) ??
				/^([A-Za-z_$][\w$-]*)\s*:/.exec(body.slice(i));
			const indent = /^\s*/.exec(body.slice(lineStart))?.[0].length ?? 0;
			if (quoted && i === lineStart + indent) {
				names.push(quoted[1]);
				i += quoted[1].length;
			}
		}
	}
	return names;
}

/** The `capture` selector a scenario declares, read the same shallow way. */
function captureSelector(source: string, scenario: string): string {
	const escaped = scenario.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const at = source.search(new RegExp(`(?:^|[\\s{,])["']?${escaped}["']?\\s*:\\s*\\{`));
	if (at < 0) return "#root";
	const match = /capture\s*:\s*["']([^"']+)["']/.exec(source.slice(at, at + 400));
	return match ? match[1] : "#root";
}

/** Evaluate a scenario's own expectations against its measurement. */
function checkExpectations(
	expectations: Record<string, Record<string, unknown>> | null,
	measured: ({ elements?: Record<string, Record<string, unknown>> } & Record<string, unknown>) | null,
): string[] {
	if (!expectations || !measured) return [];
	const failures = [];
	for (const [key, spec] of Object.entries(expectations)) {
		// A key names an element to inspect, OR a top-level scalar/list the
		// scenario measured — a pressed button's recorded RPC calls are not an
		// element, and demanding they be dressed up as one made behaviour
		// unassertable. Element wins on a name collision, since that is the older
		// contract and its `.box`/computed-style fields only exist there.
		const element = measured.elements?.[key];
		if (!element) {
			if (!(key in measured)) {
				failures.push(`${key}: not measured`);
				continue;
			}
			// A plain value: compare structurally, since arrays and objects are the
			// point here (a list of calls, the parameters each one carried). A
			// measured number may also be asserted as a bound — a stage height is
			// "at least readable", not one exact pixel that a font change breaks.
			const got = measured[key];
			const isBound =
				typeof spec === "object" && spec !== null && !Array.isArray(spec) && ("max" in spec || "min" in spec);
			if (isBound) {
				if (typeof got !== "number") {
					failures.push(`${key}: not a number (${JSON.stringify(got)})`);
					continue;
				}
				const bound = spec as { max?: number; min?: number };
				if (bound.max !== undefined && got > bound.max) failures.push(`${key}: ${got} exceeds ${bound.max}`);
				if (bound.min !== undefined && got < bound.min) failures.push(`${key}: ${got} below ${bound.min}`);
				continue;
			}
			const ok =
				typeof spec === "object" && spec !== null ? JSON.stringify(got) === JSON.stringify(spec) : got === spec;
			if (!ok) failures.push(`${key}: expected ${JSON.stringify(spec)}, got ${JSON.stringify(got)}`);
			continue;
		}
		const row = element;
		for (const [property, want] of Object.entries(spec)) {
			// `box` addresses the geometry; `box.h` its height. Everything else is
			// a computed style or attribute already flattened onto the row.
			const [field, sub] = property.split(".");
			const box = row.box as Record<string, number> | undefined;
			const got = field === "box" && sub ? box?.[sub] : row[field];
			// `{ max: 120 }` asserts a bound: a layout defect such as "the card
			// stretched to the tallest track" is a range violation, and pinning an
			// exact pixel would fail on every harmless copy change.
			if (want && typeof want === "object" && !Array.isArray(want) && ("max" in want || "min" in want)) {
				if (typeof got !== "number") {
					failures.push(`${key}.${property}: not a number (${JSON.stringify(got)})`);
					continue;
				}
				const bound = want as { max?: number; min?: number };
				if (bound.max !== undefined && got > bound.max)
					failures.push(`${key}.${property}: ${got} exceeds ${bound.max}`);
				if (bound.min !== undefined && got < bound.min)
					failures.push(`${key}.${property}: ${got} below ${bound.min}`);
				continue;
			}
			const ok =
				typeof want === "object" && want !== null ? JSON.stringify(got) === JSON.stringify(want) : got === want;
			if (!ok) failures.push(`${key}.${property}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
		}
	}
	return failures;
}

/**
 * GIF assembly, run through python3+Pillow when the host has it (the probe
 * itself ships no image encoder). Frames are full-viewport PNGs at CSS-pixel
 * size — CDP screencast ignores deviceScaleFactor scaling, so the crop
 * scale is frame_width / viewport_css_width, NEVER a hardcoded ×2 (that
 * exact mistake padded earlier recordings with black). Identical
 * consecutive frames merge, then the timeline thins to ~10fps.
 */
const GIF_ASSEMBLE_PY = `
import glob, hashlib, json, os, sys
from PIL import Image

frames_dir, out_gif = sys.argv[1], sys.argv[2]
with open(os.path.join(frames_dir, "clip.json")) as f:
    meta = json.load(f)
with open(os.path.join(frames_dir, "stamps.json")) as f:
    stamps = json.load(f)
paths = sorted(glob.glob(os.path.join(frames_dir, "f*.png")))
assert paths, "no frames captured"
n = min(len(paths), len(stamps))
paths, stamps = paths[:n], stamps[:n]
scale = Image.open(paths[0]).width / meta["viewportCssWidth"]
box = (int(meta["x"] * scale), int(meta["y"] * scale), int((meta["x"] + meta["width"]) * scale), int((meta["y"] + meta["height"]) * scale))

def crop_resize(path):
    im = Image.open(path).convert("RGB").crop(box)
    w, h = im.size
    return im.resize((880, int(h * 880 / w)), Image.LANCZOS)

merged = []
prev = None
for i, p in enumerate(paths):
    im = crop_resize(p)
    digest = hashlib.md5(im.tobytes()).hexdigest()
    nxt = stamps[i + 1] if i + 1 < len(stamps) else stamps[i] + 400
    dur = max(1, nxt - stamps[i])
    if digest == prev and merged:
        merged[-1] = (merged[-1][0], merged[-1][1] + dur)
    else:
        merged.append((im, dur))
        prev = digest

imgs, durations, acc = [], [], 0
for im, d in merged:
    acc += d
    if imgs and acc < 100:
        continue
    imgs.append(im)
    durations.append(max(60, min(900, acc)))
    acc = 0
if acc > 0 and durations:
    durations[-1] += acc

imgs[0].save(out_gif, save_all=True, append_images=imgs[1:], duration=durations, loop=0, optimize=True)
print(f"gif: {out_gif} ({len(imgs)} frames)")
`;

/**
 * Contact-sheet assembly via python3+Pillow: selects 6-8 evenly spaced keyframes
 * across the captured timeline, crops each frame to the scenario clip, stamps
 * relative timestamps (`0ms`, `240ms`, ...), and tiles them into a single PNG
 * for single-glance review.
 */
const CONTACT_SHEET_PY = `
import glob, json, math, os, sys
from PIL import Image, ImageDraw, ImageFont

frames_dir, out_sheet, scenario, theme = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
with open(os.path.join(frames_dir, "clip.json")) as f:
    meta = json.load(f)
with open(os.path.join(frames_dir, "stamps.json")) as f:
    stamps = json.load(f)
paths = sorted(glob.glob(os.path.join(frames_dir, "f*.png")))
assert paths, "no frames captured"
n = min(len(paths), len(stamps))
paths, stamps = paths[:n], stamps[:n]

target = min(n, 8)
t0 = stamps[0]
t1 = stamps[-1]
span = max(0, t1 - t0)

def pick_indices():
    if target <= 1:
        return [0]
    chosen = []
    if span > 0:
        for k in range(target):
            tk = t0 + (span * k) / (target - 1)
            best = min(range(n), key=lambda idx: abs(stamps[idx] - tk))
            if best not in chosen:
                chosen.append(best)
    if len(chosen) < min(n, 6):
        chosen = []
        for k in range(target):
            idx = round((k * (n - 1)) / (target - 1))
            if idx not in chosen:
                chosen.append(idx)
    return sorted(chosen)

indices = pick_indices()
first = Image.open(paths[0])
scale = first.width / meta["viewportCssWidth"]
x0 = max(0, min(first.width - 1, int(meta["x"] * scale)))
y0 = max(0, min(first.height - 1, int(meta["y"] * scale)))
x1 = max(x0 + 1, min(first.width, int((meta["x"] + meta["width"]) * scale)))
y1 = max(y0 + 1, min(first.height, int((meta["y"] + meta["height"]) * scale)))
box = (x0, y0, x1, y1)

cw, ch = x1 - x0, y1 - y0
cols = 4 if (ch > cw and len(indices) >= 4) else (2 if len(indices) >= 2 else 1)
rows = math.ceil(len(indices) / cols)
max_tile_w = 320 if cols == 4 else 560
tile_w = min(max_tile_w, cw) if cw >= 240 else cw
tile_h = max(1, int(round(ch * tile_w / cw)))

try:
    font_title = ImageFont.load_default(size=15)
    font_label = ImageFont.load_default(size=13)
except TypeError:
    font_title = ImageFont.load_default()
    font_label = ImageFont.load_default()

pad = 12
gap = 12
header_h = 34
label_h = 24
cell_w = tile_w + 2
cell_h = tile_h + label_h + 2
sheet_w = pad * 2 + cols * cell_w + (cols - 1) * gap
sheet_h = header_h + pad * 2 + rows * cell_h + (rows - 1) * gap

canvas = Image.new("RGB", (sheet_w, sheet_h), (20, 22, 27))
draw = ImageDraw.Draw(canvas)
draw.rectangle((0, 0, sheet_w, header_h), fill=(28, 31, 39))
draw.text((pad, 9), f"{scenario} ({theme})  |  {len(indices)} keyframes  |  {span}ms", fill=(235, 238, 245), font=font_title)

for rank, idx in enumerate(indices):
    col = rank % cols
    row = rank // cols
    ox = pad + col * (cell_w + gap)
    oy = header_h + pad + row * (cell_h + gap)
    draw.rectangle((ox, oy, ox + cell_w - 1, oy + cell_h - 1), fill=(32, 36, 46), outline=(58, 64, 79))
    rel_ms = max(0, int(round(stamps[idx] - t0)))
    draw.text((ox + 8, oy + 5), f"{rel_ms}ms", fill=(243, 244, 246), font=font_label)
    frame_tag = f"#{rank + 1}"
    draw.text((ox + cell_w - 28, oy + 5), frame_tag, fill=(156, 163, 175), font=font_label)
    im = Image.open(paths[idx]).convert("RGB").crop(box).resize((tile_w, tile_h), Image.LANCZOS)
    canvas.paste(im, (ox + 1, oy + label_h + 1))

canvas.save(out_sheet, optimize=True)
print(f"sheet: {out_sheet} ({len(indices)} keyframes)")
`;

/** Locate ffmpeg: PATH first, then WinGet links and Gyan.FFmpeg package tree on Windows. */
function findFfmpeg(): string | null {
	const onPath = Bun.which("ffmpeg");
	if (onPath) return onPath;
	const localAppData = process.env.LOCALAPPDATA;
	if (!localAppData) return null;
	const wingetLink = join(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe");
	if (existsSync(wingetLink)) return wingetLink;
	const packagesDir = join(localAppData, "Microsoft", "WinGet", "Packages");
	if (existsSync(packagesDir)) {
		const glob = new Bun.Glob("Gyan.FFmpeg*/**/bin/ffmpeg.exe");
		for (const match of glob.scanSync({ cwd: packagesDir, absolute: true })) {
			if (existsSync(match)) return match;
		}
	}
	return null;
}

/** Encode captured CDP screencast frames into an H.264 MP4 beside the PNG/GIF. */
async function encodeScenarioMp4(args: {
	framesDir: string;
	outMp4: string;
	workDir: string;
	scenario: string;
	theme: string;
}): Promise<string | undefined> {
	const ffmpeg = findFfmpeg();
	if (!ffmpeg) {
		console.error(`--mp4: ffmpeg not found (checked PATH and WinGet); frames kept at ${args.framesDir}`);
		return undefined;
	}
	const framePaths = readdirSync(args.framesDir)
		.filter(file => /^f\d+\.png$/.test(file))
		.sort()
		.map(file => join(args.framesDir, file));
	const clipFile = join(args.framesDir, "clip.json");
	const stampsFile = join(args.framesDir, "stamps.json");
	if (framePaths.length === 0 || !existsSync(clipFile) || !existsSync(stampsFile)) {
		console.error(`--mp4: no captured frames found in ${args.framesDir}`);
		return undefined;
	}
	const meta = JSON.parse(readFileSync(clipFile, "utf8")) as {
		x: number;
		y: number;
		width: number;
		height: number;
		viewportCssWidth: number;
	};
	const stamps = JSON.parse(readFileSync(stampsFile, "utf8")) as number[];
	const count = Math.min(framePaths.length, stamps.length);
	if (count === 0) {
		console.error(`--mp4: no timestamped frames found in ${args.framesDir}`);
		return undefined;
	}
	const firstBytes = readFileSync(framePaths[0]);
	if (firstBytes.length < 24) {
		console.error(`--mp4: invalid PNG frame header at ${framePaths[0]}`);
		return undefined;
	}
	const frameW = firstBytes.readUInt32BE(16);
	const frameH = firstBytes.readUInt32BE(20);
	const scale = frameW / meta.viewportCssWidth;
	const cropX = Math.max(0, Math.min(frameW - 2, Math.floor(meta.x * scale)));
	const cropY = Math.max(0, Math.min(frameH - 2, Math.floor(meta.y * scale)));
	const cropW = Math.max(2, Math.min(frameW - cropX, Math.round(meta.width * scale)));
	const cropH = Math.max(2, Math.min(frameH - cropY, Math.round(meta.height * scale)));

	const escapeConcatPath = (filePath: string): string => filePath.replace(/\\/g, "/").replace(/'/g, "'\\''");
	const concatLines: string[] = [];
	for (let i = 0; i < count; i++) {
		const next = i + 1 < count ? stamps[i + 1] : stamps[i] + 400;
		const durationSec = Math.max(0.008, Math.min(2.0, (next - stamps[i]) / 1000));
		concatLines.push(`file '${escapeConcatPath(framePaths[i])}'`);
		concatLines.push(`duration ${durationSec.toFixed(3)}`);
	}
	concatLines.push(`file '${escapeConcatPath(framePaths[count - 1])}'`);
	const concatPath = join(args.workDir, `concat-${args.scenario}-${args.theme}.txt`);
	await Bun.write(concatPath, `${concatLines.join("\n")}\n`);

	const vf = `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=trunc(iw/2)*2:trunc(ih/2)*2`;
	const proc = Bun.spawnSync([
		ffmpeg,
		"-y",
		"-loglevel",
		"error",
		"-f",
		"concat",
		"-safe",
		"0",
		"-i",
		concatPath,
		"-vf",
		vf,
		"-r",
		"30",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-movflags",
		"+faststart",
		args.outMp4,
	]);
	if (proc.success && existsSync(args.outMp4)) return args.outMp4;
	console.error(
		`--mp4: encoding failed (frames kept at ${args.framesDir}): ${new TextDecoder().decode(proc.stderr).trim()}`,
	);
	return undefined;
}

/**
 * Record one scenario's `steps` under a CDP screencast and assemble requested
 * motion artifacts (--gif, --mp4, --contact-sheet). Frames+stamps stay in
 * `gif-frames-*` so a missing encoder still leaves raw evidence behind.
 * Screencast (not page.screenshot) because each screenshot fires a window
 * resize in this headless Chrome, which collapses floating menus mid-recording.
 */
type ProbePage = Awaited<
	ReturnType<Awaited<ReturnType<typeof import("puppeteer-core")["default"]["launch"]>>["newPage"]>
>;

interface ScenarioStep {
	click?: string;
	hover?: string;
	drag?: string;
	dragDx?: number;
	dragDy?: number;
	movePath?: ReadonlyArray<{ selector: string; fx?: number; fy?: number; waitMs?: number }>;
	type?: string;
	key?: string;
	waitMs?: number;
	scrollY?: number;
}

async function recordScenarioMotion(args: {
	page: ProbePage;
	steps: ScenarioStep[];
	workDir: string;
	outDir: string;
	scenario: string;
	theme: string;
	captureSel: string;
	viewportCssWidth: number;
	height: number;
	gif: boolean;
	mp4: boolean;
	contactSheet: boolean;
}): Promise<{ gif: string | undefined; mp4: string | undefined; sheet: string | undefined; failures: string[] }> {
	const failures: string[] = [];
	const framesDir = join(args.outDir, `gif-frames-${args.scenario}-${args.theme}`);
	try {
		rmSync(framesDir, { recursive: true, force: true });
	} catch {}
	const clip = await args.page.evaluate(captureSel => {
		const fullViewport = {
			x: 0,
			y: 0,
			width: window.innerWidth,
			height: window.innerHeight,
		};
		if (captureSel === "viewport") return fullViewport;
		const clamp = (x: number, y: number, w: number, h: number) => {
			const cx = Math.max(0, Math.min(window.innerWidth - 2, x));
			const cy = Math.max(0, Math.min(window.innerHeight - 2, y));
			return {
				x: cx,
				y: cy,
				width: Math.max(2, Math.min(window.innerWidth - cx, w)),
				height: Math.max(2, Math.min(window.innerHeight - cy, h)),
			};
		};
		if (captureSel !== "#root" && captureSel !== "body" && captureSel !== "html") {
			const target = document.querySelector(captureSel);
			if (target) {
				const r = target.getBoundingClientRect();
				if (r.width >= 64 && r.height >= 64) {
					return clamp(r.x - 8, r.y - 8, r.width + 16, r.height + 16);
				}
			}
		}
		const root = document.getElementById("root");
		if (!root) return fullViewport;
		const r = root.getBoundingClientRect();
		// Fixed-position overlays (e.g. onboarding, modals) portal or detach from
		// flow so #root collapses to a sliver; fall back to the full viewport.
		if (r.width < 64 || r.height < 64) return fullViewport;
		return clamp(r.x - 8, 0, r.width + 16, r.height + 40);
	}, args.captureSel);
	await Bun.write(join(framesDir, "clip.json"), JSON.stringify({ ...clip, viewportCssWidth: args.viewportCssWidth }));
	const client = await args.page.target().createCDPSession();
	const stamps: number[] = [];
	let frameCount = 0;
	const t0 = Date.now();
	client.on("Page.screencastFrame", (event: { data: string; sessionId: number }) => {
		// Synchronous write: an async write still in flight at stop time left
		// stamps claiming frames that never landed (162 files vs 165 stamps).
		const name = `f${String(frameCount).padStart(3, "0")}.png`;
		writeFileSync(join(framesDir, name), Buffer.from(event.data, "base64"));
		stamps.push(Date.now() - t0);
		frameCount += 1;
		void client.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => {});
	});
	await client.send("Page.startScreencast", {
		format: "png",
		quality: 90,
		maxWidth: args.viewportCssWidth * 2,
		maxHeight: args.height * 2,
		everyNthFrame: 2,
	});
	const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
	await sleep(350);
	for (const step of args.steps) {
		if (step.waitMs) await sleep(step.waitMs);
		if (step.scrollY !== undefined) {
			await args.page.evaluate(y => window.scrollTo(0, y), step.scrollY).catch(() => {});
		}
		if (step.hover) {
			const center = await args.page
				.evaluate(sel => {
					const el = document.querySelector(sel);
					if (!el) return null;
					const r = el.getBoundingClientRect();
					return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
				}, step.hover)
				.catch(() => null);
			if (center) await args.page.mouse.move(center.x, center.y);
			else failures.push(`hover target not found: ${step.hover}`);
		}
		if (step.click) {
			await args.page.click(step.click).catch(error => {
				failures.push(`click failed: ${step.click} (${error instanceof Error ? error.message : String(error)})`);
			});
		}
		if (step.drag) {
			const center = await args.page
				.evaluate(sel => {
					const el = document.querySelector(sel);
					if (!el) return null;
					const r = el.getBoundingClientRect();
					return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
				}, step.drag)
				.catch(() => null);
			if (center) {
				const dx = step.dragDx ?? 0;
				const dy = step.dragDy ?? 0;
				await args.page.mouse.move(center.x, center.y);
				await args.page.mouse.down();
				const increments = 12;
				for (let i = 1; i <= increments; i++) {
					await args.page.mouse.move(center.x + (dx * i) / increments, center.y + (dy * i) / increments);
					await sleep(24);
				}
				await args.page.mouse.up();
			} else {
				failures.push(`drag target not found: ${step.drag}`);
			}
		}
		if (step.movePath && step.movePath.length > 0) {
			for (const stop of step.movePath) {
				const pt = await args.page
					.evaluate(
						({ sel, fx, fy }) => {
							const el = document.querySelector(sel);
							if (!el) return null;
							const r = el.getBoundingClientRect();
							return { x: r.x + r.width * fx, y: r.y + r.height * fy };
						},
						{ sel: stop.selector, fx: stop.fx ?? 0.5, fy: stop.fy ?? 0.5 },
					)
					.catch(() => null);
				if (pt) await args.page.mouse.move(pt.x, pt.y, { steps: 6 });
				else failures.push(`movePath target not found: ${stop.selector}`);
				if (stop.waitMs) await sleep(stop.waitMs);
			}
		}
		if (step.type) {
			await args.page.keyboard.type(step.type, { delay: 45 }).catch(error => {
				failures.push(`type failed (${error instanceof Error ? error.message : String(error)})`);
			});
		}
		if (step.key) {
			await args.page.keyboard.press(step.key as Parameters<ProbePage["keyboard"]["press"]>[0]).catch(error => {
				failures.push(`key failed: ${step.key} (${error instanceof Error ? error.message : String(error)})`);
			});
		}
	}
	await sleep(300);
	await client.send("Page.stopScreencast").catch(() => {});
	await sleep(200);
	await Bun.write(join(framesDir, "stamps.json"), JSON.stringify(stamps));

	if (frameCount === 0) {
		console.error(`motion capture produced 0 frames for ${args.scenario}/${args.theme}`);
		return { gif: undefined, mp4: undefined, sheet: undefined, failures };
	}

	let gif: string | undefined;
	let mp4: string | undefined;
	let sheet: string | undefined;
	const python = Bun.which("python3") ?? Bun.which("python");

	if (args.gif) {
		const gifPath = join(args.outDir, `${args.scenario}-${args.theme}.gif`);
		if (!python) {
			console.error(`--gif: no python3/python on PATH; frames kept at ${framesDir}`);
		} else {
			const scriptPath = join(args.workDir, "gif-assemble.py");
			await Bun.write(scriptPath, GIF_ASSEMBLE_PY);
			const proc = Bun.spawnSync([python, scriptPath, framesDir, gifPath]);
			if (proc.success && existsSync(gifPath)) gif = gifPath;
			else {
				console.error(
					`--gif: assembly failed (frames kept at ${framesDir}): ${new TextDecoder().decode(proc.stderr).trim()}`,
				);
			}
		}
	}

	if (args.mp4) {
		const mp4Path = join(args.outDir, `${args.scenario}-${args.theme}.mp4`);
		mp4 = await encodeScenarioMp4({
			framesDir,
			outMp4: mp4Path,
			workDir: args.workDir,
			scenario: args.scenario,
			theme: args.theme,
		});
	}

	if (args.contactSheet) {
		const sheetPath = join(args.outDir, `${args.scenario}-${args.theme}-sheet.png`);
		if (!python) {
			console.error(`--contact-sheet: no python3/python on PATH; frames kept at ${framesDir}`);
		} else {
			const scriptPath = join(args.workDir, "contact-sheet.py");
			await Bun.write(scriptPath, CONTACT_SHEET_PY);
			const proc = Bun.spawnSync([python, scriptPath, framesDir, sheetPath, args.scenario, args.theme]);
			if (proc.success && existsSync(sheetPath)) sheet = sheetPath;
			else {
				console.error(
					`--contact-sheet: assembly failed (frames kept at ${framesDir}): ${new TextDecoder().decode(proc.stderr).trim()}`,
				);
			}
		}
	}

	return { gif, mp4, sheet, failures };
}

/** Bundle the scenario behind a generated entry that re-exports it as default. */
async function bundleScenario(scenarioPath: string, workDir: string): Promise<string> {
	const entryFile = join(workDir, "entry.ts");
	await Bun.write(entryFile, `export { default } from ${JSON.stringify(scenarioPath)};\n`);
	const out = join(workDir, "bundle");
	const result = await Bun.build({
		entrypoints: [entryFile],
		target: "browser",
		format: "esm",
		outdir: out,
		// Scenarios mount through gui-probe-helpers' `act`, which only exists in
		// React's development build. Without an explicit NODE_ENV the browser
		// bundle can resolve to the production React export (Bun 1.5 does), and
		// every scenario fails during mount with "act is not a function".
		define: { "process.env.NODE_ENV": '"development"' },
	});
	if (!result.success) {
		for (const log of result.logs) console.error(String(log));
		throw new Error("scenario bundle failed");
	}
	const entry = result.outputs.find(file => file.path.endsWith(".js"));
	if (!entry) throw new Error("bundle produced no JS entry");
	return basename(entry.path);
}

const scenarioPath = resolve(scenarioFile);
if (!existsSync(scenarioPath)) {
	console.error(`scenario not found: ${scenarioPath}`);
	process.exit(2);
}

const source = readFileSync(scenarioPath, "utf8");
const scenarios = scenarioNames(source);
if (scenarios.length === 0) {
	console.error(`no scenarios found in ${scenarioFile} — default-export an object keyed by scenario name`);
	process.exit(2);
}

// Writes go through Bun.write, which creates parent directories itself: the
// probe must also run in sandboxes that refuse node:fs mkdir/writeSync (the
// harness shell does), where a pre-created workDir can be handed in instead
// of minting a fresh temp directory.
const probeWorkDirOverride = process.env.MUSEPI_GUI_PROBE_WORKDIR;
const workDir =
	probeWorkDirOverride && existsSync(probeWorkDirOverride)
		? probeWorkDirOverride
		: mkdtempSync(join(tmpdir(), "musepi-gui-probe-"));
await Bun.write(join(workDir, "probe.css"), stylesheetText());
await Bun.write(join(outDir, ".probe-keep"), "");
let exitCode = 0;
let server: { url: string; stop: () => void } | undefined;
let browser: Awaited<ReturnType<typeof import("puppeteer-core")["default"]["launch"]>> | undefined;
try {
	const bundleName = await bundleScenario(scenarioPath, workDir);
	server = serveWorkDir(workDir);
	const { default: puppeteer } = await import("puppeteer-core");
	browser = await puppeteer.launch({
		executablePath: findChrome(),
		headless: true,
		args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
	});
	const results = [];
	for (const scenario of scenarios) {
		for (const theme of themes) {
			const bootName = `boot-${scenario}-${theme}.mjs`;
			await Bun.write(join(workDir, bootName), bootScript(bundleName, scenario, theme));
			const pageFile = `page-${scenario}-${theme}.html`;
			await Bun.write(join(workDir, pageFile), pageHtml(theme, bootName, scenario));

			const page = await browser.newPage();
			// Preset pointer/hover emulation: phone, foldable, and tablet enable
			// Chromium touch emulation (which sets hover:none + pointer:coarse);
			// desktop keeps fine pointer + hover. Without --preset, narrow runs
			// (< 600px) keep legacy phone emulation so existing scripts match.
			const isMobile = activePreset ? activePreset.isMobile : width < 600;
			const hasTouch = activePreset ? activePreset.hasTouch : width < 600;
			if (reducedMotion) {
				await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
			}
			await page.setViewport({
				// `+60`: scenarios are cropped to their own element, and the gutter
				// keeps a card's shadow from being clipped. The viewport meta above
				// makes this the CSS width, so 390 becomes 450 here as intended.
				width: width + 60,
				height,
				deviceScaleFactor,
				isMobile,
				hasTouch,
			});
			const errors: string[] = [];
			page.on("pageerror", error => errors.push(String(error)));
			page.on("console", message => {
				// A scenario that throws inside the page otherwise reports only
				// "waiting failed", which says nothing about why.
				// A missing favicon is the browser asking a question this page never
				// answers; it is not a defect in what the scenario renders.
				const text = message.text();
				if (message.type() === "error" && !/favicon|Failed to load resource/.test(text)) {
					errors.push(`console: ${text}`);
				}
			});
			await page.goto(`${server.url}/${pageFile}`, { waitUntil: "load", timeout: 60_000 });
			try {
				await page.waitForFunction(() => document.getElementById("root")?.dataset.stage === "done", {
					timeout: 20_000,
				});
			} catch {
				const staged = await page
					.evaluate(() => document.getElementById("root")?.dataset.stage ?? "unknown")
					.catch(() => "unknown");
				// A scenario that throws used to leave only a stage name behind
				// ("last stage: render"), which named the phase but not the fault.
				const bootError = await page
					.evaluate(() => document.getElementById("root")?.dataset.bootErrorJson ?? "")
					.catch(() => "");
				const raised = bootError ? `\n    scenario threw: ${JSON.parse(bootError)}` : "";
				const detail = ` (last stage: ${staged})${raised}${errors.length > 0 ? `\n    ${errors.join("\n    ")}` : ""}`;
				throw new Error(`scenario "${scenario}" / ${theme} did not finish measuring${detail}`);
			}
			const { measured, expectations } = (await page.evaluate(() => {
				const node = document.getElementById("root");
				const parse = (key: string): unknown => {
					const raw = node?.dataset[`${key}Json`];
					return raw ? JSON.parse(raw) : null;
				};
				return { measured: parse("result"), expectations: parse("expectations") };
			})) as {
				measured: { elements?: Record<string, Record<string, unknown>> } | null;
				expectations: Record<string, Record<string, unknown>> | null;
			};
			const failures = [...checkExpectations(expectations, measured), ...errors];
			const selector = captureSelector(source, scenario);
			// Motion capture (--gif / --mp4 / --contact-sheet): replay the scenario's
			// declared steps under screencast and assemble requested artifacts beside
			// the PNG. Steps run AFTER the measurement above, so expectations still
			// describe the rested state; the PNG below then shows the final state.
			let gif: string | undefined;
			let mp4: string | undefined;
			let sheet: string | undefined;
			if (recordMotion) {
				const steps = (await page.evaluate(() => {
					const raw = document.getElementById("root")?.dataset.stepsJson;
					return raw ? (JSON.parse(raw) as ScenarioStep[] | null) : null;
				})) as ScenarioStep[] | null;
				if (steps && steps.length > 0) {
					const recorded = await recordScenarioMotion({
						page: page as ProbePage,
						steps,
						workDir,
						outDir,
						scenario,
						theme,
						captureSel: selector,
						viewportCssWidth: width + 60,
						height,
						gif: gifMode,
						mp4: mp4Mode,
						contactSheet: contactSheetMode,
					}).catch(error => ({
						gif: undefined,
						mp4: undefined,
						sheet: undefined,
						failures: [`motion recording failed: ${error instanceof Error ? error.message : String(error)}`],
					}));
					gif = recorded.gif;
					mp4 = recorded.mp4;
					sheet = recorded.sheet;
					failures.push(...recorded.failures);
				}
			}
			const shot = join(outDir, `${scenario}-${theme}.png`);
			const transparent = await page.evaluate(
				() => document.getElementById("root")?.dataset.transparentJson === "true",
			);
			// `viewport` captures the page as painted, including position:fixed
			// portals (menus, color pickers). Element screenshots of html/body
			// drop those layers.
			if (selector === "viewport") await page.screenshot({ path: shot, omitBackground: transparent });
			else {
				const target = await page.$(selector);
				if (target) await target.screenshot({ path: shot, omitBackground: transparent });
				else await page.screenshot({ path: shot, omitBackground: transparent });
			}
			if (failures.length > 0) exitCode = 1;
			results.push({ scenario, theme, measured, shot, gif, mp4, sheet, failures });
			await page.close();
		}
	}

	const summaryManifest = {
		scenarioFile: scenarioPath,
		preset: presetName ?? null,
		viewport: { width, height, deviceScaleFactor },
		total: results.length,
		passed: results.filter(row => row.failures.length === 0).length,
		failed: results.filter(row => row.failures.length > 0).length,
		artifacts: results.map(row => ({
			scenario: row.scenario,
			theme: row.theme,
			ok: row.failures.length === 0,
			png: row.shot,
			...(row.mp4 ? { mp4: row.mp4 } : {}),
			...(row.gif ? { gif: row.gif } : {}),
			...(row.sheet ? { sheet: row.sheet } : {}),
			...(row.failures.length > 0 ? { failures: row.failures } : {}),
		})),
		failedAssertions: results.flatMap(row =>
			row.failures.map(message => ({ scenario: row.scenario, theme: row.theme, message })),
		),
	};

	if (jsonOnly && agentSummary) {
		console.log(JSON.stringify(summaryManifest, null, 2));
	} else if (jsonOnly) {
		console.log(JSON.stringify(results, null, 1));
	} else {
		for (const row of results) {
			console.log(
				`\n=== ${row.scenario} / ${row.theme} — ${row.failures.length === 0 ? "ok" : `FAIL (${row.failures.length})`} ===`,
			);
			if (row.measured) console.log(JSON.stringify(row.measured, null, 1));
			for (const failure of row.failures) console.log(`  ✗ ${failure}`);
			console.log(`  ▸ ${row.shot}`);
			if (row.mp4) console.log(`  ▸ ${row.mp4}`);
			if (row.gif) console.log(`  ▸ ${row.gif}`);
			if (row.sheet) console.log(`  ▸ ${row.sheet}`);
		}
		if (agentSummary) {
			console.log("\n=== agent-summary ===");
			console.log(JSON.stringify(summaryManifest, null, 2));
		}
	}
} finally {
	await browser?.close().catch(() => {});
	server?.stop();
	// Nothing here is a deliverable; keep the tree only when asked to debug it.
	if (process.env.MUSEPI_GUI_PROBE_KEEP) console.log(`kept: ${workDir}`);
	// A caller-supplied workDir is reused as-is (sandboxes that cannot mkdir
	// hand in an existing directory); deleting someone else's directory would
	// be worse than leaving probe scratch behind.
	else if (!probeWorkDirOverride) rmSync(workDir, { recursive: true, force: true });
}
process.exit(exitCode);
