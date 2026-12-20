/**
 * Anti-steal focus guard for the active composer editor.
 * Restores focus only when a non-user-initiated focus drop occurs while the
 * user is actively typing (never fights dialogs, palettes, clicks, or Tab).
 */

const EDITABLE_COMPOSER_SELECTOR = ".musepi-composer-editor .cm-content, textarea.gui-composer-ta";
const INTERACTIVE_ALLOW_SELECTOR =
	".gui-dialog, .gui-palette, .gui-menu-popup, .gui-modal, [role='dialog'], [role='menu'], [role='listbox'], input, textarea, select, [contenteditable='true']";

export function installStrictInputFocusGuard(): () => void {
	if (typeof document === "undefined" || typeof window === "undefined") return () => {};
	let lastComposer: HTMLElement | null = null;
	let userActionAt = 0;

	const markUserAction = (): void => {
		userActionAt = Date.now();
	};
	const onFocusIn = (event: FocusEvent): void => {
		const target = event.target as HTMLElement | null;
		if (target?.matches?.(EDITABLE_COMPOSER_SELECTOR)) {
			lastComposer = target;
		}
	};
	const onFocusOut = (event: FocusEvent): void => {
		const target = event.target as HTMLElement | null;
		const next = event.relatedTarget as HTMLElement | null;
		if (!target || target !== lastComposer) return;
		// Explicit pointer/key interaction or intentional focus handoff wins.
		if (Date.now() - userActionAt < 250) return;
		if (next?.closest?.(INTERACTIVE_ALLOW_SELECTOR)) return;
		if (!target.isConnected || document.hidden) return;
		// Defer one microtask so legitimate unmount/route swaps skip restoration.
		queueMicrotask(() => {
			if (
				lastComposer === target &&
				target.isConnected &&
				!document.hidden &&
				(document.activeElement === document.body || document.activeElement === null) &&
				!document.querySelector(".gui-dialog-backdrop, .gui-palette-backdrop")
			) {
				target.focus({ preventScroll: true });
			}
		});
	};

	window.addEventListener("pointerdown", markUserAction, { capture: true, passive: true });
	window.addEventListener("keydown", markUserAction, { capture: true, passive: true });
	document.addEventListener("focusin", onFocusIn, true);
	document.addEventListener("focusout", onFocusOut, true);
	return () => {
		window.removeEventListener("pointerdown", markUserAction, { capture: true });
		window.removeEventListener("keydown", markUserAction, { capture: true });
		document.removeEventListener("focusin", onFocusIn, true);
		document.removeEventListener("focusout", onFocusOut, true);
	};
}
