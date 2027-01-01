/**
 * Deterministic build-time CSS splitter for the desktop cold-boot stylesheet.
 *
 * Splits `dist/<main>.css` into:
 *   - core (`dist/<main>.css`): tokens, resets, @keyframes/@property/@font-face,
 *     global rules, and every rule whose selectors can match the cold desktop
 *     shell (rail, sidebar, header, chat, transcript, composer, right rail,
 *     overlays, menus, tooltips, dialogs, liquid-glass, seasonal layers).
 *   - deferred (`dist/lazy/deferred.css`): rules whose selectors belong
 *     strictly to lazy surfaces (settings pages, mobile/connect shells, board,
 *     task center, workspace/file/git/PR/review/notes/artifacts panels, bot
 *     management, memory, secrets, hooks, usage, media, voice settings, etc.).
 *
 * Source stylesheets (`gui.css`, etc.) stay untouched, so Vite dev and
 * `gui-probe.ts` continue to render the full cascade directly.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Parse top-level CSS blocks cleanly (strings, comments, nested braces). */
export function parseTopLevelCssBlocks(css: string): string[] {
	const blocks: string[] = [];
	let depth = 0;
	let start = 0;
	let quote = 0;
	let inComment = false;
	for (let i = 0; i < css.length; i += 1) {
		const ch = css.charCodeAt(i);
		const next = i + 1 < css.length ? css.charCodeAt(i + 1) : 0;
		if (inComment) {
			if (ch === 42 /* * */ && next === 47 /* / */) {
				inComment = false;
				i += 1;
			}
			continue;
		}
		if (quote) {
			if (ch === 92 /* \ */) i += 1;
			else if (ch === quote) quote = 0;
			continue;
		}
		if (ch === 47 /* / */ && next === 42 /* * */) {
			inComment = true;
			i += 1;
			continue;
		}
		if (ch === 34 /* " */ || ch === 39 /* ' */) {
			quote = ch;
			continue;
		}
		if (ch === 123 /* { */) {
			depth += 1;
		} else if (ch === 125 /* } */) {
			depth -= 1;
			if (depth === 0) {
				blocks.push(css.slice(start, i + 1));
				start = i + 1;
			}
		}
	}
	return blocks;
}

function stripJsComments(code: string): string {
	return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function isLazyOnlySourceFile(rel: string): boolean {
	return (
		rel.includes("/plugins/ui-settings-") ||
		rel.includes("/plugins/settings-") ||
		rel.includes("/plugins/ui-hooks/") ||
		rel.includes("/plugins/ui-secrets/") ||
		rel.includes("/plugins/ui-collab-devices/") ||
		rel.includes("/plugins/ui-deepseek-import/") ||
		rel.includes("/plugins/ui-agent-preset/") ||
		rel.includes("/plugins/ui-account-notifications/") ||
		rel.includes("/plugins/ui-extensions-plugins/") ||
		rel.includes("/plugins/connectors-settings/") ||
		rel.includes("/plugins/ui-theme-settings/") ||
		rel.includes("/plugins/board-page/") ||
		rel.includes("/plugins/scheduled-tasks/") ||
		rel.includes("/plugins/scheduled-panel/") ||
		rel.includes("/plugins/ui-companion/") ||
		rel.includes("/plugins/memory/") ||
		rel.includes("/plugins/file-workspace/") ||
		rel.includes("/plugins/panel-git/") ||
		rel.includes("/plugins/panel-review/") ||
		rel.includes("/plugins/panel-notes/") ||
		rel.includes("/plugins/panel-artifacts/") ||
		rel.includes("/plugins/panel-jobs/") ||
		rel.includes("/plugins/panel-trajectory/") ||
		rel.includes("/plugins/pr-board/") ||
		rel.includes("/plugins/capability-center/") ||
		rel.includes("/plugins/capability-panel/") ||
		rel.includes("/plugins/index-library/") ||
		rel.includes("/plugins/session-manager/") ||
		rel.includes("/plugins/bot-lane/") ||
		rel.includes("/plugins/browser-ui/") ||
		rel.includes("/packages/client/ui-plugin-market/") ||
		rel.includes("/packages/client/ui-settings-form/") ||
		// Only lazy-opened modals inside ui-connection belong in deferred.css;
		// cold-boot surfaces (ConnectionGate, ConnectionManager, InstanceButton)
		// must stay in core CSS so startup failures and disconnects never render unstyled.
		rel.includes("/packages/client/ui-connection/src/client/ImChannelsManager.tsx") ||
		rel.includes("/packages/client/ui-connection/src/client/InstanceManagerDialog.tsx") ||
		rel.includes("/packages/client/ui-connection/src/client/RemoteAccessDialog.tsx") ||
		rel.includes("/packages/client/ui-connection/src/client/ConnectDialog.tsx") ||
		rel.includes("/packages/client/ui-connection/src/client/PairConfirmDialog.tsx") ||
		rel.includes("/packages/client/ui-connection/src/client/SignalPortalOrb.tsx") ||
		rel.includes("/packages/client/ui-composer/src/composer/Onboarding") ||
		rel.includes("/packages/client/ui-composer/src/composer/PersonalizeSetup") ||
		rel.includes("/packages/client/ui-composer/src/composer/provider-setup-shared") ||
		rel.includes("/packages/client-core/src/app.tsx") ||
		rel.includes("/packages/client-core/src/components/shell/Connect") ||
		rel.includes("/packages/client-core/src/components/shell/QrScanner") ||
		rel.includes("/packages/client-core/src/components/shell/SavedComputers") ||
		rel.includes("/packages/client-core/src/components/shell/BotManage") ||
		rel.includes("/packages/client-core/src/components/shell/BotActivity") ||
		rel.includes("/packages/client-core/src/lib/pointer-light-bus.ts") ||
		rel.includes("Mobile") ||
		rel.includes("/mobile.tsx") ||
		rel.includes("DevicesSheet") ||
		rel.includes("SessionsSheet") ||
		rel.includes("WelcomeHint") ||
		rel.includes("AdaptiveModalSheet") ||
		rel.includes("pin-main.tsx") ||
		rel.includes("pet-main.tsx") ||
		rel.includes("bubbles-main.tsx") ||
		rel.includes("companion-bubbles.tsx") ||
		rel.includes("tray-menu-main.tsx") ||
		rel.includes("dictation-main.tsx")
	);
}

/** Collect exact class tokens referenced by non-lazy desktop source files. */
export function collectCoreClassTokens(repoRoot: string): { exact: Set<string>; prefixes: string[] } {
	const exact = new Set<string>([
		// Global state / root classes toggled dynamically by runtime JS.
		"gui-motion-off",
		"gui-resizing",
		"gui-window-resizing",
		"gui-glass-adaptive",
		"gui-theme-transitioning",
		"gui-dark",
		"gui-light",
		"gui-shell",
		"gui-main",
		"gui-code-lines",
		"gui-vt-clip-to-anchor",
		"open",
		"active",
		"is-open",
		"is-active",
		"is-done",
		"is-selected",
		"is-hover",
		"is-focus",
		"is-disabled",
		"is-empty",
		"is-loading",
		"is-error",
		"disabled",
		"selected",
		"hidden",
	]);
	const prefixSet = new Set<string>([
		// Always keep core dynamically-constructed families safe.
		"gui-liquid-glass",
		"gui-edge-blur",
		"gui-blur-char",
		"gui-text-morph",
		"gui-select-",
		"gui-pbtn",
		"gui-checkbox",
		"gui-disclosure",
		"gui-collapse",
		"gui-menu",
		"gui-picker",
		"gui-seg",
		"gui-search",
		"gui-status",
		"gui-split-grip",
		"gui-pane-",
		"gui-rail",
		"gui-right-rail",
		"gui-header",
		"gui-chat-",
		"gui-transcript",
		"gui-composer",
		"gui-session-info",
		"gui-agent-island",
		"gui-turn-",
		"gui-welcome",
		"gui-theme-wallpaper",
		"gui-composer-snow",
		"gui-corner-frost",
		"gui-hover-card",
		"gui-dialog",
		"gui-drop-anchor",
		"gui-drag-shield",
		"gui-find",
		"gui-tooltip",
		"gui-side-",
		"gui-workbench-",
		"gui-workspace-keeper",
		"tr-",
		"tv-",
		"gui-pet-",
		"gui-pixel-pet",
	]);

	const scanRoots = [
		path.join(repoRoot, "apps/desktop/src"),
		path.join(repoRoot, "packages/client"),
		path.join(repoRoot, "packages/client-core/src"),
	];

	const walk = (dir: string): void => {
		if (!fs.existsSync(dir)) return;
		for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
			if (ent.name === "node_modules" || ent.name === "dist" || ent.name === ".git" || ent.name === "test") continue;
			const full = path.join(dir, ent.name);
			if (ent.isDirectory()) {
				walk(full);
				continue;
			}
			if (!/\.(tsx?|jsx?)$/.test(ent.name)) continue;
			const rel = full.replace(/\\/g, "/");
			if (isLazyOnlySourceFile(rel)) continue;
			const text = stripJsComments(fs.readFileSync(full, "utf8"));
			// Only keep specific multi-segment dynamic prefixes (>= 6 chars, at least 1 hyphen)
			// from JSX/className literals — skip generic tokens so they never defeat the split.
			for (const match of text.matchAll(/([a-zA-Z][a-zA-Z0-9]*-[a-zA-Z0-9-]{2,}-)\$\{/g)) {
				if (match[1].length >= 6) prefixSet.add(match[1]);
			}
			// Keep literal class names (skip CSS files & plain words in objects/strings that blow up core).
			for (const match of text.matchAll(/[a-zA-Z_][a-zA-Z0-9_-]*/g)) {
				exact.add(match[0]);
			}
		}
	};
	for (const root of scanRoots) walk(root);

	return { exact, prefixes: [...prefixSet] };
}

function selectorClasses(sel: string): string[] {
	const out: string[] = [];
	for (const m of sel.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)) {
		out.push(m[1]);
	}
	return out;
}

const GLOBAL_WRAPPER_CLASSES = new Set([
	"gui-motion-off",
	"gui-resizing",
	"gui-window-resizing",
	"gui-glass-adaptive",
	"gui-theme-transitioning",
	"gui-dark",
	"gui-light",
	"gui-shell",
	"gui-main",
	"gui-code-lines",
	"gui-vt-clip-to-anchor",
	"open",
	"active",
	"is-open",
	"is-active",
	"is-done",
	"is-selected",
	"is-hover",
	"is-focus",
	"is-disabled",
	"is-empty",
	"is-loading",
	"is-error",
	"disabled",
	"selected",
	"hidden",
]);

function isCoreClass(cls: string, tokens: { exact: Set<string>; prefixes: string[] }): boolean {
	if (tokens.exact.has(cls)) return true;
	for (const p of tokens.prefixes) {
		if (cls.startsWith(p)) return true;
	}
	return false;
}

function isRuleCore(selectorList: string, tokens: { exact: Set<string>; prefixes: string[] }): boolean {
	for (const raw of selectorList.split(",")) {
		const sel = raw.trim();
		if (!sel) continue;
		const classes = selectorClasses(sel).filter(c => !GLOBAL_WRAPPER_CLASSES.has(c));
		// Rules with no component class (`:root`, `body`, `html`, tag resets, etc.) always stay in core.
		if (classes.length === 0) return true;
		// A selector can match the core DOM only if every component class in it exists in core.
		if (classes.every(c => isCoreClass(c, tokens))) return true;
	}
	return false;
}

export interface SplitCssResult {
	coreCss: string;
	deferredCss: string;
	coreRules: number;
	deferredRules: number;
	coreBytes: number;
	deferredBytes: number;
}

/** Split one minified stylesheet into core vs deferred preserving cascade order. */
export function splitDesktopCss(css: string, tokens: { exact: Set<string>; prefixes: string[] }): SplitCssResult {
	const blocks = parseTopLevelCssBlocks(css);
	const coreParts: string[] = [];
	const deferredParts: string[] = [];
	let coreRules = 0;
	let deferredRules = 0;

	for (const block of blocks) {
		if (
			block.startsWith("@keyframes") ||
			block.startsWith("@-webkit-keyframes") ||
			block.startsWith("@property") ||
			block.startsWith("@font-face") ||
			block.startsWith("@layer") ||
			block.startsWith("@charset") ||
			block.startsWith("@import")
		) {
			coreParts.push(block);
			coreRules += 1;
			continue;
		}
		if (block.startsWith("@media") || block.startsWith("@supports") || block.startsWith("@container")) {
			const open = block.indexOf("{");
			if (open < 0) {
				coreParts.push(block);
				coreRules += 1;
				continue;
			}
			const header = block.slice(0, open);
			const innerBlocks = parseTopLevelCssBlocks(block.slice(open + 1, -1));
			const innerCore: string[] = [];
			const innerDeferred: string[] = [];
			for (const ib of innerBlocks) {
				if (ib.startsWith("@keyframes") || ib.startsWith("@-webkit-keyframes")) {
					innerCore.push(ib);
					continue;
				}
				const iOpen = ib.indexOf("{");
				if (iOpen < 0) {
					innerCore.push(ib);
					continue;
				}
				if (isRuleCore(ib.slice(0, iOpen), tokens)) innerCore.push(ib);
				else innerDeferred.push(ib);
			}
			if (innerCore.length > 0) {
				coreParts.push(`${header}{${innerCore.join("")}}`);
				coreRules += innerCore.length;
			}
			if (innerDeferred.length > 0) {
				deferredParts.push(`${header}{${innerDeferred.join("")}}`);
				deferredRules += innerDeferred.length;
			}
			continue;
		}
		const open = block.indexOf("{");
		if (open < 0) {
			coreParts.push(block);
			coreRules += 1;
			continue;
		}
		if (isRuleCore(block.slice(0, open), tokens)) {
			coreParts.push(block);
			coreRules += 1;
		} else {
			deferredParts.push(block);
			deferredRules += 1;
		}
	}

	const coreCss = coreParts.join("");
	const deferredCss = deferredParts.join("");
	return {
		coreCss,
		deferredCss,
		coreRules,
		deferredRules,
		coreBytes: coreCss.length,
		deferredBytes: deferredCss.length,
	};
}
