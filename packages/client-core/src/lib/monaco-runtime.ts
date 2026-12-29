import type * as Monaco from "monaco-editor";
import { createMonacoWorker } from "./monaco-workers";

let monacoPromise: Promise<typeof Monaco> | null = null;
let monacoStylesLoaded = false;

/**
 * Packaged desktop builds strip Monaco's ESM CSS imports out of `index.html`
 * and copy `editor.main.css` beside the workers. Vite dev (`port === "5173"`)
 * keeps the ESM CSS imports inline.
 */
function ensureMonacoStyles(): void {
	if (monacoStylesLoaded || typeof document === "undefined" || typeof window === "undefined") return;
	if (window.location.port === "5173") {
		monacoStylesLoaded = true;
		return;
	}
	let href: string;
	try {
		href = new URL("monaco-workers/editor.main.css", window.location.href).href;
	} catch {
		// Non-hierarchical locations (e.g. about:blank in DOM tests) cannot resolve relative stylesheet URLs.
		return;
	}
	const existing = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).some(
		link => link.getAttribute("href") === "./monaco-workers/editor.main.css" || link.href === href,
	);
	if (!existing) {
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = "./monaco-workers/editor.main.css";
		link.dataset.musepiMonacoCss = "1";
		document.head.appendChild(link);
	}
	monacoStylesLoaded = true;
}

/** Load Monaco once for every editor surface and install the shared workers. */
export function loadMonaco(): Promise<typeof Monaco> {
	if (monacoPromise) return monacoPromise;
	ensureMonacoStyles();
	globalThis.MonacoEnvironment = {
		...globalThis.MonacoEnvironment,
		getWorker: createMonacoWorker,
	};
	monacoPromise = import("monaco-editor").then(monaco => {
		// Completion, navigation, and rename requests use the daemon LSP only.
		// Monaco's built-in TypeScript providers would otherwise duplicate them.
		for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
			defaults.setModeConfiguration({
				...defaults.modeConfiguration,
				completionItems: false,
				definitions: false,
				references: false,
				rename: false,
			});
		}
		return monaco;
	});
	return monacoPromise;
}

/** Follow MusePi's theme attribute without creating separate theme state. */
export function observeMonacoTheme(monaco: typeof Monaco): MutationObserver {
	const root = document.documentElement;
	const applyTheme = (): void => {
		monaco.editor.setTheme(root.dataset.theme === "light" ? "vs" : "vs-dark");
	};
	applyTheme();
	const observer = new MutationObserver(applyTheme);
	observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
	return observer;
}
