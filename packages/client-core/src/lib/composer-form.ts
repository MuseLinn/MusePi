/**
 * Composer dual-form probe (frame default / capsule pill preference).
 *
 * Both composer editors (textarea and CodeMirror) measure their own content
 * height during autosize and publish it on their own DOM node. The surrounding
 * `ComposerFrame` reads only the probe inside its own shell, so two mounted
 * composers never read each other's measurements and a CodeMirror editor gets
 * the same form decision as a plain textarea.
 *
 * The threshold is padding + 1.5 lines of that editor's own metrics, so the
 * welcome, session and compact type scales each classify "one line" correctly.
 */
export type ComposerForm = "frame" | "pill";

/** Dataset keys (camelCase → `data-composer-form`, …). */
export const COMPOSER_FORM_KEY = "composerForm";
export const COMPOSER_CONTENT_HEIGHT_KEY = "composerContentHeight";
export const COMPOSER_FORM_THRESHOLD_KEY = "composerFormThreshold";

/** Session editor metrics used when a caller or a CSS-less test cannot
 *  provide computed values. */
export const COMPOSER_LINE_PX = 20;
export const COMPOSER_PAD_Y = 16;

export interface ComposerFormProbe {
	/** Measured content height including the editor's vertical padding. */
	contentHeight: number;
	lineHeight: number;
	/** Top + bottom padding of the editor content box. */
	paddingY: number;
}

/** The pill↔frame flip threshold: padding + 1.5 lines. Midpoint between one
 *  and two lines, so wrap jitter around the second line cannot oscillate it. */
export function composerFormThreshold(
	lineHeightPx: number = COMPOSER_LINE_PX,
	paddingY: number = COMPOSER_PAD_Y,
): number {
	return paddingY + lineHeightPx * 1.5;
}

export function composerFormForContentHeight(
	contentHeightPx: number,
	lineHeightPx: number = COMPOSER_LINE_PX,
	paddingY: number = COMPOSER_PAD_Y,
): ComposerForm {
	return contentHeightPx <= composerFormThreshold(lineHeightPx, paddingY) ? "pill" : "frame";
}

/** Publish a fresh measurement on the editor's own probe element. The written
 *  dataset is the single source of truth the frame observes. */
export function writeComposerFormProbe(el: HTMLElement, probe: ComposerFormProbe): void {
	const lineHeight = Number.isFinite(probe.lineHeight) && probe.lineHeight > 0 ? probe.lineHeight : COMPOSER_LINE_PX;
	const paddingY = Number.isFinite(probe.paddingY) && probe.paddingY >= 0 ? probe.paddingY : COMPOSER_PAD_Y;
	const contentHeight = Number.isFinite(probe.contentHeight) ? Math.max(0, Math.round(probe.contentHeight)) : 0;
	const threshold = Math.round(composerFormThreshold(lineHeight, paddingY));
	const form = composerFormForContentHeight(contentHeight, lineHeight, paddingY);
	const data = el.dataset;
	if (data[COMPOSER_CONTENT_HEIGHT_KEY] !== String(contentHeight)) {
		data[COMPOSER_CONTENT_HEIGHT_KEY] = String(contentHeight);
	}
	if (data[COMPOSER_FORM_THRESHOLD_KEY] !== String(threshold)) {
		data[COMPOSER_FORM_THRESHOLD_KEY] = String(threshold);
	}
	if (data[COMPOSER_FORM_KEY] !== form) {
		data[COMPOSER_FORM_KEY] = form;
	}
}

/** Read the measured form from a probe element (null when nothing was probed). */
export function readComposerFormProbe(el: HTMLElement | null | undefined): ComposerForm | null {
	const value = el?.dataset[COMPOSER_FORM_KEY];
	return value === "pill" || value === "frame" ? value : null;
}
