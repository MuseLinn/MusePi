import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { motionDisabled } from "@musepi/client-motion/client";
import { dispatchPetInteraction } from "../../lib/companion-events";
import { valuePropWrite } from "./composer-editor-code";

export const SMOOTH_CARET_KEY = "musepi-gui-smooth-caret";
export const SMOOTH_CARET_CHANGED_EVENT = "musepi-smooth-caret-changed";

const TYPING_PAUSE_MS = 420;
const MOVE_PAUSE_MS = 220;
const MIN_CARET_HEIGHT_PX = 14;
const MAX_CARET_HEIGHT_PX = 30;
const DEFAULT_CARET_HEIGHT_PX = 18;
const MIN_CARET_RATIO = 0.06;
const MAX_CARET_RATIO = 0.94;
const JUMP_SNAP_PX_X = 48;
const JUMP_SNAP_PX_Y = 36;

/** Live horizontal caret ratio (0..1) keyed by the nearest composer shell (or
 *  editor host). WeakMap keeps zero DOM mutation overhead on every keystroke. */
const caretRatios = new WeakMap<Element, number>();

export function readSmoothCaretEnabled(): boolean {
	try {
		return localStorage.getItem(SMOOTH_CARET_KEY) !== "0";
	} catch {
		return true;
	}
}

export function setSmoothCaretEnabled(enabled: boolean): void {
	try {
		localStorage.setItem(SMOOTH_CARET_KEY, enabled ? "1" : "0");
	} catch {
		// localStorage unavailable (private browsing / restricted host)
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(SMOOTH_CARET_CHANGED_EVENT, { detail: { enabled } }));
	}
}

export function snapDevicePx(value: number, dpr = 1): number {
	const safeDpr = Number.isFinite(dpr) && dpr > 0 ? Math.min(4, dpr) : 1;
	const safeVal = Number.isFinite(value) ? value : 0;
	return Number((Math.round(safeVal * safeDpr) / safeDpr).toFixed(3));
}

export function clampCaretRatio(x: number, containerWidth: number): number {
	if (!Number.isFinite(x) || !Number.isFinite(containerWidth) || containerWidth <= 0) {
		return 0.5;
	}
	const ratio = x / containerWidth;
	if (!Number.isFinite(ratio)) return 0.5;
	return Math.max(MIN_CARET_RATIO, Math.min(MAX_CARET_RATIO, ratio));
}

export function readComposerCaretRatio(shell: Element | null): number | undefined {
	if (!shell) return undefined;
	return caretRatios.get(shell);
}

export interface CaretSnapContext {
	wasVisible: boolean;
	scrollOnly: boolean;
	becameEmpty: boolean;
	docReplaced: boolean;
	reducedMotion: boolean;
	prevX: number;
	prevY: number;
	nextX: number;
	nextY: number;
}

/** Decide whether the caret should teleport without transition to avoid
 *  ghosting across the editor on focus, scroll, session switch, or reset. */
export function shouldSnapCaret(ctx: CaretSnapContext): boolean {
	if (ctx.reducedMotion || !ctx.wasVisible || ctx.scrollOnly || ctx.becameEmpty || ctx.docReplaced) {
		return true;
	}
	const dx = Math.abs(ctx.nextX - ctx.prevX);
	const dy = Math.abs(ctx.nextY - ctx.prevY);
	return dx > JUMP_SNAP_PX_X * 12 || dy > JUMP_SNAP_PX_Y * 6;
}

interface CaretMeasurement {
	visible: boolean;
	x: number;
	y: number;
	height: number;
	ratio: number | null;
	snap: boolean;
	pauseMs: number;
	docReplaced: boolean;
}

const SMOOTH_CARET_MEASURE_KEY = "musepi-composer-smooth-caret";

/**
 * CodeMirror 6 smooth typing caret extension.
 *
 * Uses CodeMirror's own `requestMeasure` read/write cycle and `coordsAtPos`
 * relative to `view.scrollDOM` (zero Lexical DOM heuristics, zero forced
 * reflows). Native caret stays intact whenever the extension is disabled,
 * motion is reduced, the selection is non-collapsed, or coords are unavailable.
 */
export function smoothCaretExtension(options?: { isEnabled?: () => boolean; onCaretRatio?: (ratio: number) => void }) {
	const isEnabled = options?.isEnabled ?? readSmoothCaretEnabled;
	const onCaretRatio = options?.onCaretRatio;

	return ViewPlugin.fromClass(
		class SmoothCaretPlugin {
			#view: EditorView;
			#caret: HTMLDivElement;
			#pauseTimer: number | null = null;
			#rafRestore = 0;
			#visible = false;
			#prevX = Number.NaN;
			#prevY = Number.NaN;
			#prevH = 0;
			#lastTypingAt = 0;
			#lastScrollLeft = 0;
			#lastScrollTop = 0;
			#wasEmpty = true;
			#destroyed = false;

			constructor(view: EditorView) {
				this.#view = view;
				this.#wasEmpty = view.state.doc.length === 0;
				this.#lastScrollLeft = view.scrollDOM.scrollLeft;
				this.#lastScrollTop = view.scrollDOM.scrollTop;

				const caret = document.createElement("div");
				caret.className = "musepi-smooth-caret";
				caret.setAttribute("aria-hidden", "true");
				view.dom.appendChild(caret);
				this.#caret = caret;

				view.scrollDOM.addEventListener("scroll", this.#onScroll, { passive: true });
				window.addEventListener(SMOOTH_CARET_CHANGED_EVENT, this.#onPrefChange);
				this.#scheduleMeasure(false, false, false);
			}

			#onScroll = (): void => {
				if (this.#destroyed) return;
				this.#scheduleMeasure(false, true, false);
			};

			#onPrefChange = (): void => {
				if (this.#destroyed) return;
				this.#scheduleMeasure(false, false, true);
			};

			update(update: ViewUpdate): void {
				const docReplaced = update.transactions.some(tr => tr.annotation(valuePropWrite) === true);
				const userTyped =
					update.docChanged &&
					!docReplaced &&
					update.transactions.some(tr => tr.isUserEvent("input") || tr.isUserEvent("delete"));
				const needMeasure =
					update.selectionSet ||
					update.docChanged ||
					update.focusChanged ||
					update.geometryChanged ||
					update.viewportChanged;
				if (!needMeasure) return;
				this.#scheduleMeasure(userTyped, false, docReplaced);
			}

			#setActive(active: boolean): void {
				this.#view.dom.classList.toggle("musepi-cm-smooth-caret", active);
			}

			#hide(): void {
				this.#visible = false;
				this.#caret.removeAttribute("data-visible");
				this.#caret.removeAttribute("data-typing");
				this.#setActive(false);
				this.#clearPauseTimer();
			}

			#clearPauseTimer(): void {
				if (this.#pauseTimer !== null) {
					window.clearTimeout(this.#pauseTimer);
					this.#pauseTimer = null;
				}
			}

			#scheduleMeasure(userTyped: boolean, fromScroll: boolean, docReplaced: boolean): void {
				const view = this.#view;
				view.requestMeasure<CaretMeasurement>({
					key: SMOOTH_CARET_MEASURE_KEY,
					read: live => {
						const reduced = motionDisabled();
						const enabled = isEnabled();
						const sel = live.state.selection.main;
						const nowEmpty = live.state.doc.length === 0;
						const becameEmpty = !this.#wasEmpty && nowEmpty;
						this.#wasEmpty = nowEmpty;

						if (!enabled || reduced || !live.hasFocus || !sel.empty) {
							return {
								visible: false,
								x: 0,
								y: 0,
								height: DEFAULT_CARET_HEIGHT_PX,
								ratio: null,
								snap: true,
								pauseMs: 0,
								docReplaced,
							};
						}

						const coords = live.coordsAtPos(sel.head, sel.assoc || -1);
						if (!coords) {
							return {
								visible: false,
								x: 0,
								y: 0,
								height: DEFAULT_CARET_HEIGHT_PX,
								ratio: null,
								snap: true,
								pauseMs: 0,
								docReplaced,
							};
						}

						const domRect = live.dom.getBoundingClientRect();
						const scrollRect = live.scrollDOM.getBoundingClientRect();
						const sl = live.scrollDOM.scrollLeft;
						const st = live.scrollDOM.scrollTop;
						const scrollOnly = fromScroll || sl !== this.#lastScrollLeft || st !== this.#lastScrollTop;
						this.#lastScrollLeft = sl;
						this.#lastScrollTop = st;

						// Hide when scrolled outside the visible editor viewport.
						if (
							scrollRect.height > 0 &&
							(coords.bottom < scrollRect.top - 2 || coords.top > scrollRect.bottom + 2)
						) {
							return {
								visible: false,
								x: 0,
								y: 0,
								height: DEFAULT_CARET_HEIGHT_PX,
								ratio: null,
								snap: true,
								pauseMs: 0,
								docReplaced,
							};
						}

						const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
						const rawH = coords.bottom - coords.top;
						const height = snapDevicePx(
							Math.max(
								MIN_CARET_HEIGHT_PX,
								Math.min(MAX_CARET_HEIGHT_PX, rawH > 0 ? rawH : DEFAULT_CARET_HEIGHT_PX),
							),
							dpr,
						);
						const x = snapDevicePx(coords.left - domRect.left, dpr);
						const y = snapDevicePx(coords.top - domRect.top, dpr);

						const snap = shouldSnapCaret({
							wasVisible: this.#visible,
							scrollOnly,
							becameEmpty,
							docReplaced,
							reducedMotion: reduced,
							prevX: this.#prevX,
							prevY: this.#prevY,
							nextX: x,
							nextY: y,
						});

						const shell = live.dom.closest(".gui-composer-shell") ?? live.dom;
						const shellRect = shell.getBoundingClientRect();
						const shellWidth = shellRect.width || domRect.width;
						const shellLeft = shellRect.width > 0 ? shellRect.left : domRect.left;
						const ratio = clampCaretRatio(coords.left - shellLeft, shellWidth);

						const moved = !Number.isNaN(this.#prevX) && (this.#prevX !== x || this.#prevY !== y);
						const now = Date.now();
						let pauseMs = 0;
						if (userTyped) {
							this.#lastTypingAt = now;
							pauseMs = TYPING_PAUSE_MS;
							const prevChar = sel.head > 0 ? live.state.doc.sliceString(sel.head - 1, sel.head) : "";
							if (prevChar === "?" || prevChar === "!" || prevChar === "？" || prevChar === "！") {
								dispatchPetInteraction("punct");
							}
						} else if (moved && now - this.#lastTypingAt >= 60) {
							this.#lastTypingAt = now;
							pauseMs = MOVE_PAUSE_MS;
						}

						return {
							visible: true,
							x,
							y,
							height,
							ratio,
							snap,
							pauseMs,
							docReplaced,
						};
					},
					write: measured => {
						if (this.#destroyed) return;
						if (!measured.visible) {
							this.#hide();
							return;
						}

						if (measured.ratio !== null) {
							const shell = this.#view.dom.closest(".gui-composer-shell");
							if (shell) caretRatios.set(shell, measured.ratio);
							caretRatios.set(this.#view.dom, measured.ratio);
							onCaretRatio?.(measured.ratio);
						}

						const style = this.#caret.style;
						const transform = `translate3d(${measured.x}px, ${measured.y}px, 0)`;
						const heightPx = `${measured.height}px`;

						if (measured.snap) {
							style.transition = "none";
							style.transform = transform;
							style.height = heightPx;
							if (this.#rafRestore) cancelAnimationFrame(this.#rafRestore);
							this.#rafRestore = requestAnimationFrame(() => {
								this.#rafRestore = 0;
								if (!this.#destroyed) style.transition = "";
							});
						} else {
							if (this.#prevX !== measured.x || this.#prevY !== measured.y) {
								style.transform = transform;
							}
							if (this.#prevH !== measured.height) {
								style.height = heightPx;
							}
						}

						this.#prevX = measured.x;
						this.#prevY = measured.y;
						this.#prevH = measured.height;
						this.#visible = true;
						this.#caret.setAttribute("data-visible", "1");
						this.#setActive(true);

						if (measured.pauseMs > 0) {
							this.#caret.setAttribute("data-typing", "1");
							this.#clearPauseTimer();
							this.#pauseTimer = window.setTimeout(() => {
								this.#pauseTimer = null;
								if (!this.#destroyed) {
									this.#caret.removeAttribute("data-typing");
								}
							}, measured.pauseMs);
						}
					},
				});
			}

			destroy(): void {
				this.#destroyed = true;
				this.#clearPauseTimer();
				if (this.#rafRestore) {
					cancelAnimationFrame(this.#rafRestore);
					this.#rafRestore = 0;
				}
				this.#view.scrollDOM.removeEventListener("scroll", this.#onScroll);
				window.removeEventListener(SMOOTH_CARET_CHANGED_EVENT, this.#onPrefChange);
				this.#setActive(false);
				this.#caret.remove();
			}
		},
	);
}
