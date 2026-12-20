/**
 * Global interface layout mode (`knowledge` vs `engineering`).
 *
 * `engineering` keeps the full coding/workbench chrome (default for existing
 * installs). `knowledge` presents a calmer surface tuned for research, writing,
 * and everyday tasks while keeping every capability one toggle away.
 */

export type InterfaceLayout = "knowledge" | "engineering";

export const INTERFACE_LAYOUT_KEY = "musepi-gui-interface-layout";
export const INTERFACE_LAYOUT_CHANGED_EVENT = "musepi-interface-layout-changed";

export function normalizeInterfaceLayout(raw: string | null | undefined): InterfaceLayout {
	return raw === "knowledge" ? "knowledge" : "engineering";
}

export function readInterfaceLayout(): InterfaceLayout {
	try {
		return normalizeInterfaceLayout(localStorage.getItem(INTERFACE_LAYOUT_KEY));
	} catch {
		return "engineering";
	}
}

export function applyInterfaceLayoutToDocument(layout: InterfaceLayout = readInterfaceLayout()): void {
	if (typeof document === "undefined") return;
	document.documentElement.dataset.interfaceLayout = layout;
}

export function setInterfaceLayout(layout: InterfaceLayout): void {
	const normalized = normalizeInterfaceLayout(layout);
	try {
		localStorage.setItem(INTERFACE_LAYOUT_KEY, normalized);
	} catch {
		// localStorage unavailable
	}
	applyInterfaceLayoutToDocument(normalized);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(INTERFACE_LAYOUT_CHANGED_EVENT, { detail: { layout: normalized } }));
	}
}
