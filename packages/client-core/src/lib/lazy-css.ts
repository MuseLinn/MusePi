/**
 * Shared idempotent loader for build-split lazy stylesheets (e.g.
 * `dist/lazy/deferred.css`, `dist/onboarding/onboarding.css`).
 *
 * Preloading (`<link rel="preload" as="style">`) warms the OS/browser cache
 * without inserting rules into Blink's active CSSOM style matcher until a lazy
 * surface actually opens.
 */
const activeLinks = new Map<string, HTMLLinkElement>();

function resolveHref(relativePath: string): string {
	if (typeof window !== "undefined" && window.location?.href) {
		try {
			return new URL(relativePath.replace(/^\.\//, ""), window.location.href).href;
		} catch {
			// Fall back to the relative path below.
		}
	}
	return relativePath;
}

/** Warm the cache for a lazy stylesheet without adding its rules to CSSOM. */
export function preloadLazyStylesheet(id: string, relativePath: string): void {
	if (typeof document === "undefined" || !document.head) return;
	if (activeLinks.has(id) || document.getElementById(id)) return;
	const preloadId = `${id}-preload`;
	if (document.getElementById(preloadId)) return;
	const link = document.createElement("link");
	link.id = preloadId;
	link.rel = "preload";
	link.as = "style";
	link.href = resolveHref(relativePath);
	document.head.appendChild(link);
}

/** Activate a lazy stylesheet in `<head>` once. Idempotent and safe under SSR/tests. */
export function ensureLazyStylesheet(id: string, relativePath: string): Promise<void> {
	if (typeof document === "undefined" || !document.head) return Promise.resolve();
	const existing = document.getElementById(id) as HTMLLinkElement | null;
	if (existing) {
		activeLinks.set(id, existing);
		return Promise.resolve();
	}
	const preload = document.getElementById(`${id}-preload`);
	const link = document.createElement("link");
	link.id = id;
	link.rel = "stylesheet";
	link.href = resolveHref(relativePath);
	const ready = new Promise<void>(resolve => {
		link.addEventListener("load", () => resolve(), { once: true });
		link.addEventListener("error", () => resolve(), { once: true });
	});
	// Insert right before any plugin <style data-slot-css> tags so base lazy
	// sheets keep their original cascade precedence behind slot overrides.
	const firstSlotStyle = document.head.querySelector("style[data-slot-css], style[data-slot-css-shared]");
	if (firstSlotStyle) document.head.insertBefore(link, firstSlotStyle);
	else document.head.appendChild(link);
	preload?.remove();
	activeLinks.set(id, link);
	return ready;
}

export const DEFERRED_DESKTOP_CSS_ID = "musepi-lazy-deferred-css";
export const DEFERRED_DESKTOP_CSS_PATH = "./lazy/deferred.css";

/** Activate the build-split desktop deferred stylesheet when running from a
 *  packaged desktop build (`file:` or preloaded). Safe no-op in dev/tests. */
export function ensureDeferredDesktopCss(): void {
	if (typeof window === "undefined" || typeof document === "undefined") return;
	if (activeLinks.has(DEFERRED_DESKTOP_CSS_ID)) return;
	if (window.location?.protocol !== "file:" && !document.getElementById(`${DEFERRED_DESKTOP_CSS_ID}-preload`)) {
		return;
	}
	void ensureLazyStylesheet(DEFERRED_DESKTOP_CSS_ID, DEFERRED_DESKTOP_CSS_PATH);
}

/** Whether a slot mount belongs to a lazy surface that needs `deferred.css`. */
export function slotNeedsDeferredCss(slot: string, id?: string): boolean {
	if (slot === "app.sidebar.panel" || slot === "sidebar.panel") {
		return id !== "home";
	}
	if (
		slot.startsWith("settings.") ||
		slot.startsWith("panel.tab.") ||
		slot.startsWith("board.") ||
		slot.startsWith("taskcenter.")
	) {
		return true;
	}
	if (slot === "main" || slot === "app.main") {
		return id !== "conversation" && id !== "chat" && id !== "home";
	}
	return false;
}
