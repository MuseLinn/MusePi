import type { MouseEvent as ReactMouseEvent } from "react";

/** Descendants that own their own click, selection, editing, or chrome behavior.
 *  `.tr-row` is intentionally omitted because it spans the full transcript
 *  width; message bubbles/cards live inside `.tr-body`, so clicking the blank
 *  gutter beside a message still focuses the pane composer. */
const NON_BLANK_SELECTOR = [
	"a",
	"button",
	"input",
	"textarea",
	"select",
	"option",
	"label",
	"summary",
	"video",
	"audio",
	"iframe",
	"canvas",
	"pre",
	"code",
	"[contenteditable]:not([contenteditable='false'])",
	"[role='button']",
	"[role='link']",
	"[role='tab']",
	"[role='menuitem']",
	"[role='option']",
	"[role='checkbox']",
	"[role='radio']",
	"[role='switch']",
	"[role='slider']",
	"[role='textbox']",
	"[data-no-composer-focus]",
	".gui-chat-head",
	".gui-agent-island",
	".gui-session-info-card",
	".gui-composer-shell",
	".gui-composer-frame",
	".gui-pane-right",
	".gui-right-rail",
	".gui-terminal-dock",
	".gui-menu-popup",
	".gui-context-menu",
	".gui-dialog",
	".tr-body",
	".tr-actions",
	".tr-gutter",
].join(",");

/** Focus the composer editor inside `root` when the user clicks a blank region
 *  of the session pane without creating a text selection. */
export function focusPaneComposerOnBlankClick(
	event: ReactMouseEvent<HTMLElement>,
	root: HTMLElement | null,
): boolean {
	if (!root || event.button !== 0 || event.defaultPrevented) return false;
	const target = event.target;
	if (!(target instanceof Element) || !root.contains(target)) return false;
	if (target.closest(NON_BLANK_SELECTOR)) return false;
	const selection = typeof window !== "undefined" ? window.getSelection() : null;
	if (selection && !selection.isCollapsed) return false;
	const editor = root.querySelector<HTMLElement>(".gui-composer-editor");
	if (!editor || editor.hasAttribute("disabled") || editor.getAttribute("aria-disabled") === "true") {
		return false;
	}
	if (document.activeElement !== editor) {
		editor.focus({ preventScroll: true });
	}
	return true;
}
