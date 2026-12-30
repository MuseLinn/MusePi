import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { closestCenter, DndContext, PointerSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ImageLightbox, playPoof, SpotlightCard, t, unmarkImageOrigin } from "@musepi/client-core";
import {
	morphSurfaceBack,
	morphSurfaceFrom,
	sharedSurfaceTransitionAllowed,
} from "@musepi/client-core/src/lib/view-transition";
import {
	Icon,
	type IconName,
	type SeasonId,
	useSeasonalTouches,
	writeSeasonalEnabled,
} from "@musepi/client-ui-primitives";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { ComposerFrostCorners, ComposerSnowCap } from "../components/ComposerSnowOverlay";
import { BorderBeam } from "../vendor/border-beam";
import { type CompanionInteraction, randomCompanionInteraction } from "./companion";
import {
	COMPOSER_CONTENT_HEIGHT_KEY,
	COMPOSER_FORM_KEY,
	COMPOSER_FORM_THRESHOLD_KEY,
	COMPOSER_LINE_PX,
	COMPOSER_PAD_Y,
	composerFormThreshold,
} from "./composer-form";
import { useComposerInputStyle } from "./composer-input-style";
import { useComposerVoiceHold } from "./use-composer-voice-hold";

/**
 * Shared composer container (welcome + in-session parity): one frame shell
 * renders the textarea, the attachment chips and the footer row for BOTH
 * scenes, so the welcome→session transition can morph one container into
 * the other (FLIP in ChatView) instead of cross-fading two different trees.
 *
 */
/** Icon name for a file chip by extension (icon-set parity: the same
 *  mapping the workspace tree uses for its entries). */
function fileIconFor(name: string): IconName {
	const ext = name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
	if (ext === "pdf") return "file-pdf";
	if (["md", "txt", "rtf", "doc", "docx", "pages"].includes(ext)) return "file-text";
	if (
		[
			"js",
			"ts",
			"tsx",
			"jsx",
			"py",
			"go",
			"rs",
			"java",
			"c",
			"h",
			"cpp",
			"cs",
			"rb",
			"php",
			"sh",
			"bat",
			"ps1",
			"json",
			"yaml",
			"yml",
			"toml",
			"xml",
			"html",
			"css",
			"sql",
		].includes(ext)
	)
		return "file-code";
	if (["mp3", "wav", "flac", "ogg", "m4a", "aac"].includes(ext)) return "file-music";
	if (["mp4", "mov", "avi", "mkv", "webm"].includes(ext)) return "file-video";
	if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "heic"].includes(ext)) return "file-image";
	return "file";
}

/** "1.2 MB"-style size label. */
function attachSizeLabel(bytes: number | undefined): string {
	if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** One attachment chip as the frame renders it (a structural subset of both
 *  composers' full chip types — the hosts keep the raw File handles etc.). */
export interface ComposerFrameAttachment {
	id: number;
	kind?: "image" | "file";
	dataUrl: string;
	mimeType: string;
	name: string;
	size?: number;
	/** Collapsed-paste marker and full text (click opens the editor). */
	paste?: boolean;
	editText?: string;
	/** Send-time upload in flight → progress ring overlay (file chips). */
	uploading?: boolean;
	/** Board-drawn chip: click reopens the sketch canvas for editing. */
	sketch?: boolean;
}

/**
 * One drag-sortable attachment chip (Kimi desktop parity: the chips drag to
 * reorder; chip order is the send order).
 *
 * Drag surface = the whole chip, with dnd-kit's distance-8 pointer
 * constraint keeping plain clicks click-y (surface-tabs precedent) — the
 * thumbnail's preview click, the @ mention button and the X remove button
 * all still receive their clicks; a drag that DID activate suppresses the
 * click that follows pointerup via the row's capture-phase guard, so a drag
 * ending on a thumbnail never pops the lightbox. The drag pointer handling
 * lives on the wrapper while the interactive children keep their own
 * semantics — unlike surface-tabs there is no role/tabIndex on the wrapper
 * (no keyboard sort exists in this repo to align with, and a role=button
 * wrapping real buttons would be a nested-interactive lie).
 *
 * The shift transition (dnd-kit's `transition` option) uses the shared
 * spring token; gui-motion-off / prefers-reduced-motion zero it in CSS.
 */
function SortableAttachmentChip({
	a,
	mentionLabel,
	ordinal,
	onRemove,
	onMention,
	onEditSketch,
	onPreview,
	onEditText,
}: {
	a: ComposerFrameAttachment;
	mentionLabel: string;
	/** 1-based position among same-kind chips — the corner badge (Kimi
	 *  desktop parity) and the number the mention token (`@图片N`/`@文件N`)
	 *  refers to. */
	ordinal: number;
	onRemove(id: number): void;
	onMention?(id: number): void;
	onEditSketch(id: number): void;
	onPreview(id: number, el: HTMLElement): void;
	/** Collapsed-paste chip clicked: open its text editor. */
	onEditText?(id: number): void;
}): ReactNode {
	const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
		id: a.id,
		transition: { duration: 200, easing: "var(--spring-snappy)" },
	});
	const isFile = a.kind === "file";
	return (
		<div
			ref={setNodeRef}
			{...listeners}
			className={`gui-attach-chip${isFile ? " gui-attach-chip--file" : ""}${
				a.uploading ? " gui-attach-chip--uploading" : ""
			}${a.sketch && !isFile ? " gui-attach-chip--sketch" : ""}${isDragging ? " gui-attach-chip--dragging" : ""}`}
			style={{ transform: CSS.Translate.toString(transform), transition }}
			title={isFile ? `${a.name}${attachSizeLabel(a.size) ? ` · ${attachSizeLabel(a.size)}` : ""}` : undefined}
		>
			{isFile ? (
				<button
					type="button"
					className="gui-attach-file-open"
					disabled={a.editText === undefined}
					title={a.editText !== undefined ? t("composer.viewPastedText") : undefined}
					onClick={() => {
						if (a.editText !== undefined) onEditText?.(a.id);
					}}
				>
					<span className="gui-attach-file-icon">
						<Icon name={fileIconFor(a.name)} className="h-5 w-5" />
					</span>
					<span className="gui-attach-file-name">{a.name}</span>
					{a.uploading && <span className="gui-attach-ring" aria-hidden />}
				</button>
			) : (
				<img
					src={a.dataUrl}
					alt={a.name}
					className="gui-attach-thumb"
					role="button"
					tabIndex={0}
					// Close-time re-measure anchor for the lightbox morph.
					data-attach-id={a.id}
					title={a.sketch ? `${t("settings.previewImage")} · ${t("composer.sketch")}` : t("settings.previewImage")}
					// Preview first, always — a sketch chip opens the same lightbox, where
					// the edit button (or a double-click) reopens the board. Jumping
					// straight into the editor made one scene behave unlike the other.
					onClick={e => onPreview(a.id, e.currentTarget)}
					onDoubleClick={a.sketch ? () => onEditSketch(a.id) : undefined}
					onKeyDown={e => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							onPreview(a.id, e.currentTarget);
						}
					}}
				/>
			)}
			{onMention && (
				<button
					type="button"
					className="gui-attach-mention"
					aria-label={mentionLabel}
					title={mentionLabel}
					onClick={() => onMention(a.id)}
				>
					@
				</button>
			)}
			{/* Kimi desktop parity: the always-on numbered badge tying the chip
			 *  to its `@图片N` / `@文件N` mention token. */}
			<span className="gui-attach-badge" aria-hidden>
				{ordinal}
			</span>
			<button
				type="button"
				className="gui-attach-x"
				aria-label={t("composer.removeAttachment")}
				onClick={event => {
					playPoof(event.currentTarget.closest<HTMLElement>(".gui-attach-chip") ?? event.currentTarget, {
						mode: "vanish",
					});
					onRemove(a.id);
				}}
			>
				<Icon name="close" className="h-3 w-3" />
			</button>
		</div>
	);
}

/**
 * The composer-docked pet, made tangible.
 *
 * The slot used to be `pointer-events: none` — a decoration the mouse passed
 * straight through, which read as a rendering bug the moment anyone tried to
 * poke it. It is now a real target: hovering perks it up, clicking makes it
 * hop.
 *
 * Three rules keep it from fighting the input it sits on:
 *   - the wrapper takes pointer events, the SVG art does not, so the hit box
 *     is the pet's own rect rather than its transparent bounding square;
 *   - it PRESERVES the caret. Not taking focus is not enough: a mousedown on a
 *     non-focusable element blurs whatever was focused, so clicking the pet
 *     used to drop the textarea out from under the user mid-sentence
 *     (measured — activeElement went from the textarea to body). Cancelling
 *     the default on pointerdown suppresses that focus shift while leaving the
 *     click itself intact;
 *   - it is a presentational toggle, not a control — no ARIA button role and
 *     no tab stop, because a companion that appears in the tab order ahead of
 *     the message box is worse than one that is simply pettable.
 *
 * `children` may be a render prop so the caller can reflect the interaction in
 * the pet's own face (hover perk, post-poke chirp) rather than only in CSS.
 *
 * Sizing lives entirely in CSS (`.gui-composer-pet` + `--gui-composer-pet-size`):
 * the box must stay above the legibility floor where the eye capsule is still
 * a capsule, and that floor is a function of the composer's width, not of a
 * constant baked in here. The `--micro` flag is the one exception — the
 * stylesheet owns what it does, this component only mirrors the resolved width
 * onto the node so the CSS has something to react to.
 */
export interface ComposerPetState {
	hovered: boolean;
	/** True for the duration of the poke animation. */
	hopping: boolean;
	/** The transient click reaction — a random pick from the FULL
	 *  interaction set, never the same one twice in a row (see
	 *  randomCompanionInteraction). Null once the hold expires; the caller
	 *  passes it straight to CompanionArt's `interaction`. */
	reaction: CompanionInteraction | null;
}

/** Box width under which the mouth stroke stops resolving (see gui-pet.css). */
const MICRO_BOX_PX = 46;
/** How long a click reaction holds before the live mood shows through
 *  again. Matches the chat avatar's hold: the composer pet is small, its
 *  faces read slowly. */
const REACTION_HOLD_MS = 1500;

function ComposerPet({ children }: { children: ReactNode | ((s: ComposerPetState) => ReactNode) }): ReactNode {
	const [hovered, setHovered] = useState(false);
	const [hopping, setHopping] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const [micro, setMicro] = useState(false);
	// The click reaction: a random pick from the FULL interaction set (the
	// old two-face startle/delight escalation was the "limited reactions"
	// complaint), never the same one twice in a row. Local + transient by
	// contract — a reaction is a gesture, never session state.
	const [reaction, setReaction] = useState<CompanionInteraction | null>(null);
	const lastReaction = useRef<CompanionInteraction | null>(null);
	const reactionTimer = useRef<number | null>(null);

	useEffect(() => {
		const el = ref.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(entries => {
			const w = entries[0]?.contentRect.width ?? 0;
			setMicro(w > 0 && w < MICRO_BOX_PX);
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	useEffect(
		() => () => {
			if (reactionTimer.current !== null) window.clearTimeout(reactionTimer.current);
		},
		[],
	);

	return (
		<div
			ref={ref}
			className={`gui-composer-pet${micro ? " gui-composer-pet--micro" : ""}${
				hovered ? " gui-composer-pet--hover" : ""
			}${hopping ? " gui-composer-pet--hop" : ""}`}
			aria-hidden
			data-hovered={hovered ? "true" : undefined}
			data-hopping={hopping ? "true" : undefined}
			data-reaction={reaction ?? undefined}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onPointerDown={e => {
				// A mousedown on any non-focusable element blurs the focused
				// element — clicking the pet would drop the caret out of the
				// composer (measured: activeElement goes from #ta to <body>).
				// Cancelling pointerdown suppresses the compatibility mouse
				// events the browser derives from it, so the blur never runs;
				// `click` still fires, so the poke action is unaffected.
				e.preventDefault();
				setHopping(true);
				const pick = randomCompanionInteraction(lastReaction.current);
				lastReaction.current = pick;
				setReaction(pick);
				if (reactionTimer.current !== null) window.clearTimeout(reactionTimer.current);
				reactionTimer.current = window.setTimeout(() => setReaction(null), REACTION_HOLD_MS);
			}}
			onAnimationEnd={e => {
				// Only the hop's own animation should clear the flag; the
				// ambient antenna/beacon keyframes bubble here too.
				if (e.animationName === "gui-pet-composer-hop") setHopping(false);
			}}
		>
			{typeof children === "function" ? children({ hovered, hopping, reaction }) : children}
			{hovered || hopping ? (
				<span className="gui-composer-pet__hint" aria-hidden>
					{hopping ? t("companion.composerPetPoke") : t("companion.composerPetHover")}
				</span>
			) : null}
		</div>
	);
}

const FORM_THRESHOLD_PX = composerFormThreshold(COMPOSER_LINE_PX, COMPOSER_PAD_Y);
/** Editor probes carry a measured height; the frame's own `data-composer-form`
 *  state does not, so it can never be mistaken for a probe. */
const FORM_PROBE_SELECTOR = "[data-composer-form][data-composer-content-height]";

/** The probe element inside THIS composer's own shell (never a document-wide
 *  query: several composers — and other textareas — can be mounted at once).
 *  When more than one element inside one shell carries a probe (an auxiliary
 *  hidden editor), the last one wins. */
function findFormProbe(root: HTMLElement | null): HTMLElement | null {
	if (!root) return null;
	const probes = root.querySelectorAll<HTMLElement>(FORM_PROBE_SELECTOR);
	return probes.length > 0 ? (probes[probes.length - 1] ?? null) : null;
}

/**
 * The frame's resting form under the input-style preference:
 *  - `"frame"` setting: always the frame (hero included untouched).
 *  - `"pill"` setting: capsule while the probed content is one line,
 *    frame once it crosses the 1.5-line threshold; collapsing back
 *    re-verifies on the next frame so a stale probe height cannot fake it.
 *  Attachments force the frame: the chip row must stay reachable.
 *  Both textarea and CodeMirror editors publish the same dataset on their own
 *  element; the observer watches this shell's subtree so each composer reads
 *  only its own editor and reacts the moment the probe is written.
 */
function useComposerForm(
	hasAttachments: boolean,
	frameOnly: boolean,
	shellRef: { current: HTMLDivElement | null },
	textLength: number,
): "pill" | "frame" {
	const style = useComposerInputStyle();
	const [form, setForm] = useState<"pill" | "frame">("frame");
	const latchedFrameRef = useRef(false);
	const textLengthRef = useRef(textLength);
	textLengthRef.current = textLength;
	useEffect(() => {
		if (textLength === 0 && !hasAttachments) {
			const wasLatched = latchedFrameRef.current;
			latchedFrameRef.current = false;
			if (wasLatched && style === "pill" && !frameOnly) {
				setForm(current => (current === "pill" ? current : "pill"));
			}
		}
	}, [textLength, hasAttachments, style, frameOnly]);
	useEffect(() => {
		const root = shellRef.current;
		if (style !== "pill" || hasAttachments || frameOnly || !root) {
			latchedFrameRef.current = false;
			setForm("frame");
			return;
		}
		let raf = 0;
		let cancelled = false;
		const read = (): void => {
			const probe = findFormProbe(root);
			if (!probe) return;
			const hint = probe.dataset[COMPOSER_FORM_KEY];
			if (hint === "frame") {
				if (textLengthRef.current > 0) {
					latchedFrameRef.current = true;
				}
				setForm(current => (current === "frame" ? current : "frame"));
				return;
			}
			if (hint === "pill") {
				// Hysteresis (GrokBot parity): once content wraps/expands into frame
				// mode, keep frame until the input is cleared so widening the editor
				// cannot un-wrap the same text and oscillate back into pill mode.
				if (latchedFrameRef.current && textLengthRef.current > 0) {
					return;
				}
				// Collapse direction: re-verify next frame
				// so a probe read mid-shrink can't fake the pill.
				cancelAnimationFrame(raf);
				raf = requestAnimationFrame(() => {
					if (cancelled) return;
					if (latchedFrameRef.current && textLengthRef.current > 0) return;
					const live = findFormProbe(root) ?? probe;
					const again = live.dataset[COMPOSER_FORM_KEY];
					const h = Number(live.dataset[COMPOSER_CONTENT_HEIGHT_KEY]);
					const threshold = Number(live.dataset[COMPOSER_FORM_THRESHOLD_KEY]);
					const limit = Number.isFinite(threshold) && threshold > 0 ? threshold : FORM_THRESHOLD_PX;
					if (again === "frame" || (Number.isFinite(h) && h > limit)) {
						if (textLengthRef.current > 0) {
							latchedFrameRef.current = true;
						}
						setForm("frame");
						return;
					}
					setForm(current => (current === "pill" ? current : "pill"));
				});
			}
			// No probe yet: stay frame until the editor's first measure lands.
		};
		read();
		const mo = new MutationObserver(read);
		mo.observe(root, {
			attributes: true,
			attributeFilter: ["data-composer-form", "data-composer-content-height", "data-composer-form-threshold"],
			subtree: true,
		});
		return () => {
			cancelled = true;
			cancelAnimationFrame(raf);
			mo.disconnect();
		};
	}, [style, hasAttachments, frameOnly, shellRef]);
	return style !== "pill" || hasAttachments || frameOnly ? "frame" : form;
}

const COMPOSER_HEIGHT_EASING =
	"linear(0, 0.05322 8.333%, 0.16852 16.667%, 0.30261 25%, 0.43297 33.333%, 0.54919 41.667%, 0.6476 50%, 0.72816 58.333%, 0.79252 66.667%, 0.84303 75%, 0.8821 83.333%, 0.912 91.667%, 1 100%)";

/** Animate `.gui-composer-frame` height smoothly via WAAPI whenever content
 *  lines are added/removed or when switching between pill and frame forms.
 *  CSS cannot transition between two different `height: auto` values, so
 *  we measure before/after deltas via ResizeObserver without leaving stale
 *  inline heights behind. */
function useComposerFrameHeightMorph(shellRef: RefObject<HTMLDivElement | null>): void {
	useEffect(() => {
		const shell = shellRef.current;
		const frame = shell?.querySelector<HTMLElement>(".gui-composer-frame");
		if (!shell || !frame || typeof ResizeObserver === "undefined" || typeof shell.animate !== "function") return;
		const reduced =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (reduced) return;

		const initialRect = shell.getBoundingClientRect();
		let lastShellWidth = Math.round(initialRect.width);
		let lastShellHeight = Math.round(initialRect.height);
		let lastFrameHeight = Math.round(frame.getBoundingClientRect().height);
		let shellAnim: Animation | null = null;
		let frameAnim: Animation | null = null;
		let animating = false;

		const shouldSkipMorph = (): boolean => {
			const root = document.documentElement;
			if (root.classList.contains("gui-motion-off") || root.classList.contains("gui-vt-focus")) return true;
			return Boolean(
				shell.closest(
					".gui-composer--focused, .gui-welcome[data-focused], .gui-composer-wrap--morphing, .gui-morphing",
				),
			);
		};

		const ro = new ResizeObserver(() => {
			const shellRect = shell.getBoundingClientRect();
			const nextShellWidth = Math.round(shellRect.width);
			const nextShellHeight = Math.round(shellRect.height);
			const nextFrameHeight = Math.round(frame.getBoundingClientRect().height);
			const widthChanged =
				lastShellWidth > 0 && nextShellWidth > 0 && Math.abs(nextShellWidth - lastShellWidth) >= 2;
			if (nextShellWidth > 0) lastShellWidth = nextShellWidth;
			if (shouldSkipMorph() || widthChanged) {
				shellAnim?.cancel();
				frameAnim?.cancel();
				if (nextShellHeight > 0) lastShellHeight = nextShellHeight;
				if (nextFrameHeight > 0) lastFrameHeight = nextFrameHeight;
				return;
			}
			if (animating) return;
			if (nextShellHeight <= 0 || nextFrameHeight <= 0) return;
			if (lastShellHeight <= 0 || lastFrameHeight <= 0) {
				lastShellHeight = nextShellHeight;
				lastFrameHeight = nextFrameHeight;
				return;
			}
			const shellDelta = Math.abs(nextShellHeight - lastShellHeight);
			const frameDelta = Math.abs(nextFrameHeight - lastFrameHeight);
			if (shellDelta < 2 && frameDelta < 2) {
				lastShellHeight = nextShellHeight;
				lastFrameHeight = nextFrameHeight;
				return;
			}
			const fromShell = lastShellHeight;
			const fromFrame = lastFrameHeight;
			lastShellHeight = nextShellHeight;
			lastFrameHeight = nextFrameHeight;
			shellAnim?.cancel();
			frameAnim?.cancel();
			animating = true;
			const prevShellJustify = shell.style.justifyContent;
			const prevFrameJustify = frame.style.justifyContent;
			const prevFrameAlignContent = frame.style.alignContent;
			const prevFrameOverflow = frame.style.overflow;
			const allowOverflowClip = !frame.hasAttribute("data-pet");
			// Animate outer shell and inner frame in lockstep while keeping both
			// bottom-anchored (flex `justifyContent: flex-end` for frame mode and
			// grid `alignContent: end` for pill mode) so the concentric 4px bezel
			// never separates, buttons never stick to the top edge while shrinking
			// back to a pill, and content clips cleanly to the animated height.
			shell.style.justifyContent = "flex-end";
			frame.style.justifyContent = "flex-end";
			frame.style.alignContent = "end";
			if (allowOverflowClip) {
				frame.style.overflow = "hidden";
			}
			try {
				const opts: KeyframeAnimationOptions = { duration: 220, easing: COMPOSER_HEIGHT_EASING };
				shellAnim = shell.animate([{ height: `${fromShell}px` }, { height: `${nextShellHeight}px` }], opts);
				if (typeof frame.animate === "function" && frameDelta >= 2) {
					frameAnim = frame.animate([{ height: `${fromFrame}px` }, { height: `${nextFrameHeight}px` }], opts);
				}
				const done = (): void => {
					animating = false;
					shellAnim = null;
					frameAnim = null;
					shell.style.justifyContent = prevShellJustify;
					frame.style.justifyContent = prevFrameJustify;
					frame.style.alignContent = prevFrameAlignContent;
					if (allowOverflowClip) {
						frame.style.overflow = prevFrameOverflow;
					}
					lastShellHeight = Math.round(shell.getBoundingClientRect().height);
					lastFrameHeight = Math.round(frame.getBoundingClientRect().height);
				};
				shellAnim.onfinish = done;
				shellAnim.oncancel = done;
			} catch {
				animating = false;
				shellAnim = null;
				frameAnim = null;
				shell.style.justifyContent = prevShellJustify;
				frame.style.justifyContent = prevFrameJustify;
				frame.style.alignContent = prevFrameAlignContent;
				if (allowOverflowClip) {
					frame.style.overflow = prevFrameOverflow;
				}
			}
		});
		ro.observe(shell);
		return () => {
			shellAnim?.cancel();
			frameAnim?.cancel();
			ro.disconnect();
		};
	}, [shellRef]);
}

export function ComposerFrame({
	className = "",
	children,
	attachments,
	onRemoveAttachment,
	onEditSketch,
	onEditImage,
	onMentionAttachment,
	onEditTextAttachment,
	onReorderAttachments,
	onAddAttachment,
	onAnnotated,
	aboveRow,
	belowRow,
	footerLeft,
	footerRight,
	hero = false,
	heroActive = false,
	enhancing = false,
	pet = null,
	petStage = null,
	chatInput = false,
	snow = true,
	textLength = 0,
	shellHeader = null,
	frameOnly = false,
	voiceDock = null,
	voiceActive,
	onVoiceHoldStart,
}: {
	className?: string;
	/** Textarea + any floating menus the composer needs (absolute). */
	children: ReactNode;
	attachments: ComposerFrameAttachment[];
	onRemoveAttachment(id: number): void;
	/** Board-drawn chip clicked: reopen the sketch board for editing (Codex
	 *  parity — clicking the drawn image falls back into the canvas).
	 *
	 *  Deliberately NOT optional: making it optional let a host that renders
	 *  chips omit it, and the click then silently degraded to the plain image
	 *  lightbox with nothing failing loudly. The marker was in fact being
	 *  dropped upstream, but "no handler" is the failure mode this signature
	 *  now makes unrepresentable. Hosts that render chips must wire it. */
	onEditSketch(id: number): void;
	/** Edit an image in the sketch board from the attachment lightbox
	 *  (Codex 编辑预览 parity). Receives the image source. */
	onEditImage?(src: string): void;
	/** Chip "mention" button (Kimi desktop parity): insert a reference
	 *  token for that attachment into the composer text at the caret. The
	 *  host owns the textarea; the frame only owns the button. */
	onMentionAttachment?(id: number): void;
	/** Collapsed-paste chip clicked: open its text editor. */
	onEditTextAttachment?(id: number): void;
	/** Drag-reorder (Kimi desktop parity): chip `fromId` was dropped onto
	 *  chip `toId`. The host applies the move to its attachments state —
	 *  chip order is the send order (images ride the wire images channel in
	 *  array order, file chips upload/reference in array order), and the
	 *  mention numbering (@图片N/@文件N) re-derives from the new order on
	 *  the next render; the host also rewrites ordinal tokens already in
	 *  the text (retargetMentionTokens) so they keep pointing at the same
	 *  chip. */
	onReorderAttachments?(fromId: number, toId: number): void;
	/** Render the trailing "+" card in the attachment row (opens the
	 *  all-types picker). Omitted on scenes without attachment intake. */
	onAddAttachment?(): void;
	/** Annotation text from the attachment lightbox (open-science parity):
	 *  pins + notes formatted for the composer/agent. */
	onAnnotated?(text: string): void;
	/** Row(s) hanging ABOVE the input card, outside the framed surface —
	 *  todo/queue chips and the agent status line live here so the input
	 *  box itself stays clean (user direction: status belongs above the
	 *  input, not inside it). */
	aboveRow?: ReactNode;
	/** Row docked BELOW the framed surface (the §5w stats pill line): the
	 *  pills are L1 glass on the window backdrop, not children of the
	 *  input card's frosted surface. */
	belowRow?: ReactNode;
	footerLeft: ReactNode;
	footerRight: ReactNode;
	/** Border-beam hero glow (welcome scene). */
	hero?: boolean;
	/** Drive the beam's active state — focus-triggered: the beam fades in
	 *  while the composer has focus and fades out on blur (never a static
	 *  box). Only meaningful with hero. */
	heroActive?: boolean;
	/** data-enhancing marker (session). */
	enhancing?: boolean;
	/** Companion pet, docked outside the input's top edge, right-aligned
	 *  (input mode). Rendered absolutely against the frame so welcome and
	 *  session scenes share one placement. Pass a function to react to the
	 *  user poking it. */
	pet?: ReactNode | ((s: ComposerPetState) => ReactNode);
	/** Optional interactive multi-pet stage replacing the single clamped pet slot. */
	petStage?: ReactNode;
	/** Mark the frame as the chat-input host ([data-chat-input="true"])
	 *  so global selection capture never re-quotes
	 *  what is being typed. */
	chatInput?: boolean;
	/** Render seasonal touches (snow/frost/particles) on the composer. */
	snow?: boolean;
	/** Current composer text length — scales winter corner frost intensity. */
	textLength?: number;
	/** Optional header row seated inside the outer shell above the inner card. */
	shellHeader?: ReactNode;
	/** Keep the frame form even under the pill preference (the welcome hero
	 *  composer keeps its three-row frame and BorderBeam geometry). Session
	 *  composers — shared by workbench and bot lanes — honor the preference. */
	frameOnly?: boolean;
	/** Floating voice status dock rendered directly inside the outer shell,
	 *  above the inner frame so overflow clipping and frost corners never interfere. */
	voiceDock?: ReactNode;
	/** Active voice phase driving the composer shell's luminous edge glow. */
	voiceActive?: "recording" | "transcribing";
	/** Callback fired after a stationary long-press inside the composer. */
	onVoiceHoldStart?: () => void;
}): ReactNode {
	const shellRef = useRef<HTMLDivElement | null>(null);
	const form = useComposerForm(attachments.length > 0, frameOnly, shellRef, textLength);
	useComposerFrameHeightMorph(shellRef);
	const voiceHold = useComposerVoiceHold({
		enabled: Boolean(onVoiceHoldStart) && !voiceActive,
		onTrigger: onVoiceHoldStart,
	});
	const seasonal = useSeasonalTouches();
	const activeSeason: SeasonId = seasonal.activeSeason;
	const seasonalActive = snow && seasonal.enabled;
	const hideSeasonLabel =
		activeSeason === "winter"
			? t("composer.hideSnow")
			: activeSeason === "spring"
				? t("composer.hideSpringTouches")
				: activeSeason === "summer"
					? t("composer.hideSummerTouches")
					: t("composer.hideAutumnTouches");
	// Click-to-preview lightbox for image attachment thumbnails (before
	// send); the gallery covers image chips only — file chips are inert
	// icon cards with nothing to zoom. The origin rect captured at open
	// time drives the lightbox's 一镜到底 morph (M1.10 §3.3); at close the
	// chip is RE-MEASURED via its data-attach-id — a chip deleted or
	// scrolled away mid-preview yields null and the close degrades to the
	// plain fade.
	const [preview, setPreview] = useState<{
		items: { src: string; alt: string; id: number }[];
		index: number | null;
		originRect: { left: number; top: number; width: number; height: number } | null;
		/** Chip the shown image came from; hidden while previewed. */
		originEl: HTMLElement | null;
	} | null>(null);
	const imageChips = attachments.filter(a => a.kind !== "file" && a.dataUrl);
	// One mirror of the preview state for the close path: a View Transition must
	// read the showing image and re-measure its chip synchronously, outside a
	// state updater.
	const previewRef = useRef(preview);
	previewRef.current = preview;
	const vtAllowed = sharedSurfaceTransitionAllowed();
	const chipEl = (id: number | undefined): HTMLElement | null => {
		if (id === undefined) return null;
		const el = document.querySelector<HTMLImageElement>(`img[data-attach-id="${id}"]`);
		return el?.isConnected ? el : null;
	};
	const openPreview = (chipId: number, el: HTMLElement | null) => {
		const next = {
			items: imageChips.map(x => ({ src: x.dataUrl, alt: x.name, id: x.id })),
			index: imageChips.findIndex(x => x.id === chipId),
			originEl: el ?? null,
			// With a View Transition the browser owns the geometry; the WAAPI
			// origin rect is only the fallback for runtimes without it.
			originRect: vtAllowed ? null : (el?.getBoundingClientRect() ?? null),
		};
		// The origin is the chip itself, so the thumbnail must carry the shared
		// name for the old snapshot; the stage carries it on the other side.
		if (el && vtAllowed) morphSurfaceFrom(el, "composer-image", () => setPreview(next), { surfaceOnly: true });
		else setPreview(next);
	};
	// Close-time re-measure of the chip the lightbox is currently showing.
	const closePreview = () => {
		const prev = previewRef.current;
		if (!prev || prev.index === null) return;
		const id = prev.items[prev.index]?.id;
		const trigger = chipEl(id);
		const stage = document.querySelector<HTMLElement>("[data-image-stage]");
		if (trigger && stage && vtAllowed) {
			// Restore the origin inside the VT update so the new snapshot
			// captures the visible thumbnail rather than a hidden hole.
			morphSurfaceBack(
				stage,
				trigger,
				"composer-image",
				() => {
					unmarkImageOrigin(trigger);
					setPreview(null);
				},
				{
					surfaceOnly: true,
					onFinished: () => {
						unmarkImageOrigin();
					},
				},
			);
			return;
		}
		// VT path without a flight partner: the lightbox exits immediately
		// and never unmarks at a landing, so restore here. Otherwise the
		// lightbox unmarks itself when its WAAPI/fade exit lands.
		if (vtAllowed) unmarkImageOrigin();
		setPreview(p =>
			p
				? {
						...p,
						index: null,
						originRect: trigger?.getBoundingClientRect() ?? null,
						originEl: trigger,
					}
				: null,
		);
	};
	// Drag-sort (Kimi desktop parity): same sensor tuning as surface-tabs —
	// distance 8 keeps clicks click-y, the touch long-press delay keeps
	// scrolling scrolling. rectSortingStrategy because the chip row is a
	// wrapping flex line (grid geometry, not a single axis).
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
	);
	// A drag that activated swallows the click that follows pointerup:
	// without this guard a drag ending on a thumbnail would fire its onClick
	// and pop the lightbox (Kimi's consumeClick pattern). Set on drag start,
	// cleared one macrotask after drag end — the click event lands in
	// between and gets eaten by the row's capture-phase onClick.
	const dragGuard = useRef(false);
	const onDragStart = (_e: DragStartEvent): void => {
		dragGuard.current = true;
	};
	const onDragEnd = (e: DragEndEvent): void => {
		window.setTimeout(() => {
			dragGuard.current = false;
		}, 0);
		if (!onReorderAttachments || !e.over) return;
		const fromId = Number(e.active.id);
		const toId = Number(e.over.id);
		if (fromId === toId) return;
		onReorderAttachments(fromId, toId);
	};
	const petNode = petStage ? petStage : pet ? <ComposerPet>{pet}</ComposerPet> : null;
	const frame = (
		<SpotlightCard
			className={`${className} gui-composer-frame ${form === "pill" ? "gui-composer-frame--pill" : "gui-composer-spotlight"}`}
			spotlightColor="transparent"
			restingOpacity={0}
			nearDistance={200}
			data-enhancing={enhancing || undefined}
			data-chat-input={chatInput ? "true" : undefined}
			data-pet={pet || petStage ? "true" : undefined}
			data-composer-form={form}
		>
			{seasonalActive && <ComposerFrostCorners textLength={textLength} season={activeSeason} />}
			{children}
			{/* The attach row exists to hold chips. With no attachments it used
			 * to still render — and with `onAddAttachment` always wired by the
			 * session composer, that meant a permanent empty 72×72 dashed box
			 * floating in the input (redundant: the attach menu in the footer
			 * already owns "+ add"). Show the row only when it has chips, and
			 * the trailing "+" only once there are chips to append to. */}
			{attachments.length > 0 && form !== "pill" && (
				<div
					className="gui-attach-row px-4 pb-2"
					// Capture-phase click guard: a drag that activated eats the
					// click its pointerup produces (see dragGuard above).
					onClickCapture={e => {
						if (!dragGuard.current) return;
						e.preventDefault();
						e.stopPropagation();
					}}
				>
					<DndContext
						sensors={sensors}
						collisionDetection={closestCenter}
						onDragStart={onDragStart}
						onDragEnd={onDragEnd}
					>
						<SortableContext items={attachments.map(a => a.id)} strategy={rectSortingStrategy}>
							{(() => {
								// Mention numbering (Kimi parity): images count 图片 1..n in
								// chip order, files count 文件 1..n independently — the
								// numbering re-derives from the array on every render, so
								// a drag-reorder renumbers the labels for free.
								let imageNo = 0;
								let fileNo = 0;
								return attachments.map(a => {
									const no = a.kind === "file" ? ++fileNo : ++imageNo;
									const mentionLabel = t(
										a.kind === "file" ? "composer.mentionFileWithN" : "composer.mentionImageWithN",
										{
											n: String(no),
										},
									);
									return (
										<SortableAttachmentChip
											key={a.id}
											a={a}
											mentionLabel={mentionLabel}
											ordinal={no}
											onRemove={onRemoveAttachment}
											onMention={onMentionAttachment}
											onEditSketch={onEditSketch}
											onPreview={openPreview}
											onEditText={onEditTextAttachment}
										/>
									);
								});
							})()}
						</SortableContext>
					</DndContext>
					{onAddAttachment && (
						<button
							type="button"
							className="gui-attach-add"
							aria-label={t("composer.addAttachments")}
							title={t("composer.addAttachments")}
							onClick={onAddAttachment}
						>
							<Icon name="add" className="h-5 w-5" />
						</button>
					)}
				</div>
			)}
			<div className="gui-composer-row">
				<div className="gui-composer-left">{footerLeft}</div>
				<div className="gui-composer-right">{footerRight}</div>
			</div>
		</SpotlightCard>
	);
	const shell = (
		<div
			// The OUTER tray is the floating glass pane: it is the surface that
			// floats over the page, so its warp samples the welcome art and the
			// transcript behind it. The inner card repeats the material's 1px
			// edge — a child of the pane cannot refract, so the material itself
			// must live here, not one level down.
			ref={shellRef}
			className={`gui-composer-shell gui-liquid-glass${form === "pill" ? " gui-composer-shell--pill" : ""}`}
			data-composer-form-root=""
			data-snow={seasonalActive ? "true" : undefined}
			data-season={seasonalActive ? activeSeason : undefined}
			data-has-header={shellHeader ? "true" : undefined}
			data-voice-active={voiceActive || undefined}
			data-voice-hold={voiceHold.charging ? "charging" : undefined}
			{...voiceHold.handlers}
		>
			{voiceDock}
			{seasonalActive && (
				<div className="gui-seasonal-hide-zone">
					<button
						type="button"
						className="gui-seasonal-hide-btn"
						title={t("composer.hideSeasonalTouches")}
						aria-label={hideSeasonLabel}
						onClick={() => writeSeasonalEnabled(false)}
					>
						<span>{hideSeasonLabel}</span>
						<Icon name="close" className="h-3 w-3" />
					</button>
				</div>
			)}
			{seasonalActive && <ComposerSnowCap season={activeSeason} />}
			{shellHeader && <div className="gui-composer-shell-head">{shellHeader}</div>}
			{shellHeader && petNode}
			{frame}
		</div>
	);
	const lightbox = (
		<ImageLightbox
			items={preview?.items ?? []}
			index={preview?.index ?? null}
			originRect={preview?.originRect ?? null}
			originEl={preview?.originEl ?? null}
			stageName={vtAllowed ? "composer-image" : undefined}
			onClose={closePreview}
			onIndexChange={i =>
				setPreview(prev => {
					if (!prev) return prev;
					// The mark (and the close flight's home) follows the
					// image actually shown after a gallery step.
					return { ...prev, index: i, originEl: chipEl(prev.items[i]?.id) ?? prev.originEl };
				})
			}
			onEdit={
				onEditImage
					? src => {
							const stage = document.querySelector<HTMLElement>("[data-image-stage]");
							const open = (): void => {
								setPreview(null);
								onEditImage(src);
							};
							// Preview → board is a shared-surface move too: the browser pairs
							// the stage rect with the board's (gui-sketch-board names itself).
							if (stage) {
								morphSurfaceFrom(stage, "sketch-stage", open, {
									surfaceOnly: true,
									onFinished: () => unmarkImageOrigin(),
								});
							} else {
								unmarkImageOrigin();
								open();
							}
						}
					: undefined
			}
			onAnnotate={notes => {
				const text = notes
					.map(n => `标注 #${n.index}(${n.x.toFixed(1)}%, ${n.y.toFixed(1)}%): ${n.note || "（无说明）"}`)
					.join("\n");
				onAnnotated?.(text);
			}}
		/>
	);
	if (hero)
		return (
			<>
				<div
					className="gui-composer-pet-anchor"
					data-composer-form={form}
					data-pet={pet || petStage ? "true" : undefined}
				>
					{!shellHeader && petNode}
					{aboveRow}
					<BorderBeam
						className={`gui-border-beam${pet || petStage ? " gui-border-beam--pet" : ""}${seasonalActive ? " gui-border-beam--snow" : ""}`}
						size="md"
						colorVariant="ocean"
						theme="auto"
						// Match the outer shell radius (30px = --radius-composer-pill-shell in
						// pill form, 16px = --radius-2xl in frame form) so the beam stroke
						// hugs the capsule corners instead of cutting across them.
						borderRadius={form === "pill" ? 30 : 16}
						active={heroActive}
					>
						{shell}
					</BorderBeam>
				</div>
				{belowRow}
				{lightbox}
			</>
		);
	return (
		<>
			<div
				className="gui-composer-pet-anchor"
				data-composer-form={form}
				data-pet={pet || petStage ? "true" : undefined}
			>
				{!shellHeader && petNode}
				{aboveRow}
				{shell}
			</div>
			{belowRow}
			{lightbox}
		</>
	);
}
