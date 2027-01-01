/**
 * Pet window entry (pet.html) — the floating desktop companion (伙伴):
 * the active pet (builtin SVG or Petdex spritesheet) with a mood driven by
 * the main window's session store, hidden-stack badge, and a drag/hover/dock
 * gesture surface.
 *
 * The activity bubbles live in a SEPARATE window (bubbles.html,
 * bubbles-main.tsx) since 2026-09-21 — the 2026-09-16 single-window merge
 * made the stack clip at the screen edge and overlap the main window. This
 * window is back to a fixed 320×290 box; the main process pins the bubbles
 * window above the sprite and follows this window on every move.
 *
 * Pointer handling:
 *   - drag beyond 8px moves the OS window (pet-drag-client; the main
 *     process anchors ONCE per drag and tracks the DIP cursor — no
 *     readback, no scale math, exact 1:1 at any scaling)
 *   - a single click greets the pet (interaction animation) and raises the
 *     main client window (2026-09-21: the old single-click panel popup was
 *     deleted — bubbles carry their own hover actions now)
 *   - a double-click plays a random interaction reaction (the full
 *     COMPANION_INTERACTIONS set, dozing excluded — the old show/hide-main-
 *     window shortcut is gone: the window is reached from the taskbar,
 *     and a pet is for petting)
 * - hover/dragging switch the petdex sprite to rows 1/2;
 *     hover is driven by the MAIN process (it knows when the cursor is in
 *     the interactive hitbox, including when the window is click-through)
 *   - 60s idle at rest → sleep state (dimmed + zzz, CSS-only); any
 *     gesture or mood change wakes it
 */

import type { AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import {
	type CompanionActivity,
	type CompanionArtDescriptor,
	companionArtFromPush,
	type CompanionBotIdentity,
	type CompanionCapsuleStyle,
	companionCapsuleStyle,
	type CompanionInteraction,
	type CompanionMood,
	companionScale,
	type CompanionSessionCard,
	type CompanionState,
	randomCompanionInteraction,
	spriteAmbientActions,
	spriteCustomActions,
} from "@musepi/client-core/src/lib/companion";
import type { CompanionGestureInput } from "@musepi/client-core/src/lib/companion-gesture";
import { initTooltips } from "@musepi/client-core/src/lib/tooltips";
import { morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import { setLocale, t } from "@musepi/client-locale";
import { COMPACT_MORPH_SPRING } from "@musepi/client-motion";
import {
	CompanionArt,
	type CompanionArtAction,
	type GazeVec,
	useCompanionArt,
	useCompanionDecor,
} from "@musepi/client-ui-composer/src/composer/CompanionArt";
import {
	companionCapsuleDisplayName,
	companionCapsuleExpanded,
	companionCapsuleKindOf,
	CompanionCapsuleWindow,
	companionPresetDisplayName,
	unionCompanionCapsuleRects,
	useCompanionWindowFocus,
} from "@musepi/client-ui-composer/src/composer/CompanionCapsule";
import {
	COMPANION_ENTER_MS,
	CompanionTransition,
	type CompanionTransitionPhase,
} from "@musepi/client-ui-composer/src/composer/CompanionTransition";
import { AppWindow, ArrowUp, AudioLines, Camera, FilePlus, FileText, ImagePlus, Plus, SquarePen, X } from "lucide";
import { MorphIcon } from "morphicons/react";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	StrictMode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createRoot } from "react-dom/client";
import { MOTION_CLASS, motionIsOff, readMotionPreference } from "./lib/motion-pref";
import { applyOverlayTheme } from "./lib/overlay-theme";
import { capsuleWindowSize } from "./lib/pet-capsule-frame";
import { useDebouncedProximity } from "./lib/use-debounced-proximity";
import { useSpringSize } from "./lib/use-spring-size";
import { type PetVoiceSnapshot, petVoiceState } from "./pet-voice-state";

/** Horizontal travel (px) that must accumulate before the pet mirrors its
 *  walk frames — absorbs the ±1–2px per-move jitter of real mouse deltas. */
const DIR_FLIP_THRESHOLD_PX = 5;

/** Two pokes closer together than this escalate the reaction (startle →
 *  delight). Mirrors the composer pet's combo window so a poke feels the
 *  same wherever the pet lives. */
const POKE_COMBO_MS = 900;

/** How long a transient reaction holds before falling back to the live
 *  mood — pokes, double-click picks and the idle peek/curious beats alike
 *  (they are all gestures; only `dozing` is a scheduler-owned STATE). A
 *  beat longer than the composer's: here the pet is the whole surface, so
 *  the reaction deserves to be seen rather than glimpsed. */
const POKE_HOLD_MS = 1400;

// Local pet chrome comes first; shared tokens supply the overlay glass without
// painting the transparent page. Component rules precede the overlay fallback.
import "@musepi/client-core/src/styles/tokens.css";
import "./styles/pet-window.css";
import "./styles/gui-overlay-lite.css";
import "./styles/gui-pet.css";
import "./styles/gui-pixel-pet.css";
import "@musepi/client-core/src/styles/overlay-fallback.css";

interface PetBridge {
	onPetActivity?(cb: (payload: CompanionActivity) => void): () => void;
	/** Ask the main window for a fresh activity snapshot when this window
	 *  (re)appears — the capsule style, associated bot, theme and scale all
	 *  ride that push because the two documents do not share localStorage. */
	requestPetState?(): Promise<unknown>;
	onPetHover?(cb: (hovering: boolean) => void): () => void;
	/** Cursor is within reach of the sprite (40px in / 56px out) — drives the
	 *  quick bar. Deliberately separate from hover: the bar has to appear
	 *  before the cursor reaches the sprite, or the first reach for a control
	 *  lands on the desktop. */
	onPetProximity?(cb: (near: boolean) => void): () => void;
	/** Quick-bar action → main window (new chat / dictation / open app / hide the
	 *  desktop pet — the capsule's X routes through the main window so the
	 *  preference and the window state stay in one place). */
	petQuickCommand?(type: "new-chat" | "dictate" | "open-app" | "hide-pet"): Promise<unknown>;
	/** The quick bar became a text field: the pet window must be focusable
	 *  while it is open, or the caret never lands in it. */
	petComposerFocus?(focusable: boolean): Promise<unknown>;
	/** Send the quick-bar composer's text (and attached images) as a new chat. */
	petQuickSend?(
		text: string,
		images?: { type: "image"; data: string; mimeType: string }[],
		files?: { name: string; mimeType: string; path?: string; data?: string }[],
	): Promise<unknown>;
	/** Same-machine path of a dropped or picked file (webUtils). */
	getDroppedFilePath?(file: File): string;
	/** Primary-display screenshot (the same capture the main composer's
	 *  screenshot entry uses) — becomes an image attachment on the bar. */
	captureScreen?(): Promise<{ dataUrl?: string; error?: string }>;
	/** Normalized gaze vector (cursor offset from the window centre, clamped
	 *  to ±1) — eye-tracking target, pushed by the click-through poll. */
	onPetGaze?(cb: (gaze: GazeVec) => void): () => void;
	movePetWindowByClient?(clientX: number, clientY: number, screenX: number, screenY: number): Promise<unknown>;
	petDragArm?(): Promise<unknown>;
	petDragEnd?(): Promise<unknown>;
	focusMainWindow?(): Promise<unknown>;
	/** Pet single-click → open GrokBot-style Point and Chat overlay. */
	openPointAndChat?(source?: string): Promise<unknown>;
	/** Pet right-click → native context menu (main process). */
	petContextMenu?(): Promise<unknown>;
	setPetHitbox?(rect: { x: number; y: number; width: number; height: number } | null): Promise<unknown>;
	/** Sprite-only rect (without the unread badge) — used by the main
	 *  process to align the CHARACTER flush to a screen edge on dock. */
	setPetRect?(rect: { x: number; y: number; width: number; height: number } | null): Promise<unknown>;
	/** Capsule styles: desired window size (shrink-wrapped pill + controls),
	 *  or null when the classic pet box returns. */
	setPetWindowSize?(size: { width: number; height: number } | null): Promise<unknown>;
	onPetDock?(cb: (side: "left" | "right" | null) => void): () => void;
	/** The shell is showing this window — replay the entrance. */
	onPetShowing?(cb: () => void): () => void;
	/** The shell is about to hide this window — dissolve the pet first. */
	onPetAnimatingOut?(cb: () => void): () => void;
	/** Reduced motion: report it so the shell skips the dissolve delay. */
	setPetReducedMotion?(reduced: boolean): Promise<unknown>;
	/** Pet-side control → advance expanded → stacked → count → stacked. */
	bubblesAdvanceMode?(): Promise<unknown>;
}

const DRAG_THRESHOLD_PX = 8;
/** Max gap between two clicks on the pet for a double-click (→ a random
 *  interaction reaction). Single clicks defer their action (greet + raise
 *  the main window) by this window so a double click never flashes the
 *  greeting before the random pick takes over. */
const DOUBLE_CLICK_MS = 300;

/** Attachments the quick bar can carry into one message. Codex's Mini
 *  composer grows its pill by an attachment row; the same model keeps the pet
 *  surface honest — images, screenshots and files travel with the prompt,
 *  while sketches and plugins stay in the main composer where they have an
 *  editor and a command surface. */
const PET_ATTACHMENT_LIMIT = 4;
const PET_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const PET_FILE_MAX_BYTES = 12 * 1024 * 1024;

interface PetAttachment {
	id: string;
	kind: "image" | "file";
	name: string;
	mimeType: string;
	/** Image payloads (thumbnails and the model-facing part). */
	dataUrl?: string;
	/** The picked file; read at send time only when it has no local path. */
	file?: File;
}

function readImageAttachment(file: File): Promise<PetAttachment | null> {
	return new Promise(resolve => {
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = typeof reader.result === "string" ? reader.result : "";
			if (!dataUrl.startsWith("data:image/")) {
				resolve(null);
				return;
			}
			resolve({
				id: crypto.randomUUID(),
				kind: "image",
				name: file.name || "image",
				dataUrl,
				mimeType: file.type || "image/png",
			});
		};
		reader.onerror = () => resolve(null);
		reader.readAsDataURL(file);
	});
}

function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
		reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
		reader.readAsDataURL(file);
	});
}

// W573: compact quick composer surface. Single line rests at 37px; the
// multiline textarea grows up to five 18px lines before scrolling internally.
const QUICKBAR_EXPANDED = { width: 261, height: 37 };
const QUICKBAR_LINE_HEIGHT = 18;
const QUICKBAR_MIN_TEXT_HEIGHT = 22;
const QUICKBAR_MAX_LINES = 5;
const QUICKBAR_MAX_TEXT_HEIGHT = QUICKBAR_MAX_LINES * QUICKBAR_LINE_HEIGHT + 4;
/** Natural height of the one-line composer (6px padding × 2 + the 24px control
 *  row). The height spring starts from this measured-truth value so its first
 *  open target already equals the first layout measurement; otherwise that
 *  measurement nudges the target mid-flight, restarts the width spring and
 *  damps the morph's overshoot. */
const QUICKBAR_EMPTY_COMPOSER_HEIGHT = 36;
/**
 * W580: the pill composer's field is 191px wide (261px card − 2px border −
 * 12px padding − two 24px buttons − two 4px gaps). A single line wider than
 * this switches the composer to the rounded rectangle; the few px of margin
 * keep a borderline line from wrapping inside the pill.
 */
const QUICKBAR_PILL_TEXT_WIDTH = 182;
let quickbarMeasureCtx: CanvasRenderingContext2D | null = null;
function measureQuickbarTextWidth(el: HTMLTextAreaElement, text: string): number {
	const style = getComputedStyle(el);
	quickbarMeasureCtx ??= document.createElement("canvas").getContext("2d");
	if (!quickbarMeasureCtx) return 0;
	quickbarMeasureCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
	let widest = 0;
	for (const line of text.split("\n")) {
		widest = Math.max(widest, quickbarMeasureCtx.measureText(line).width);
	}
	return widest;
}

function PetApp(): ReactNode {
	const { enabled, art: localArt } = useCompanionArt();
	// The main window owns petdex state (its localStorage is unreachable from
	// this window under file://) — it pushes the active pet descriptor on
	// pet:activity; until the first push lands we render the local hook's
	// reading (the same builtin default).
	const [pushedPet, setPushedPet] = useState<CompanionArtDescriptor | null>(null);
	const pet = pushedPet ?? localArt;
	// Surface shading (companion-decor.ts) — the floating pet is the one renderer
	// that has NO settings page of its own, so it subscribes to the same
	// broadcast the composer/avatar do rather than receiving a prop.
	const decor = useCompanionDecor();
	// The body pref rides the same push as scale (cross-window localStorage
	// is unreliable under file://); until the first push lands the decor
	// hook's local reading applies, and an unknown pushed id falls back to
	// the sphere inside the mascot.
	const [pushedBody, setPushedBody] = useState<string | null>(null);
	const petBody = pushedBody ?? decor.body;
	const [pushedBead, setPushedBead] = useState<boolean | null>(null);
	const [pushedBeadSize, setPushedBeadSize] = useState<number | null>(null);
	const petBead = pushedBead ?? decor.bead;
	const petBeadSize = pushedBeadSize ?? decor.beadSize;
	const [mood, setMood] = useState<CompanionMood>("rest");
	// The 31-state session reading pushed from the main window. Separate from
	// `mood` for the same reason the two axes exist at all: the mood picks the
	// spritesheet row, the state picks the face / motion / effects.
	const [sessionState, setSessionState] = useState<CompanionState | null>(null);
	const [hostSignals, setHostSignals] = useState<AgentSignals | null>(null);
	const [connection, setConnection] = useState<CompanionActivity["connection"]>("open");
	const [pageHidden, setPageHidden] = useState(() => document.hidden);
	const [motionOff, setMotionOff] = useState(() => {
		const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		return motionIsOff(readMotionPreference()) || reduce;
	});
	const motionPushRef = useRef<boolean | null>(null);
	const [hovering, setHovering] = useState(false);
	// W480 — desktop capsule styles. The style and the associated bot ride the
	// existing pet:activity push from the main window (this document's storage
	// is a separate file:// bucket); companionCapsuleStyle() is the first-paint
	// fallback, matching the main window's default ("classic").
	const [capsuleStyle, setCapsuleStyle] = useState<CompanionCapsuleStyle>(() => companionCapsuleStyle());
	const capsuleStyleRef = useRef(capsuleStyle);
	capsuleStyleRef.current = capsuleStyle;
	const lastWindowSizeRef = useRef<{ width: number; height: number } | null>(null);
	const lastPetRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
	const lastPetHitboxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
	const petClickPointRef = useRef<boolean>(true);
	const [pushedBot, setPushedBot] = useState<CompanionBotIdentity | null>(null);
	const [bubbleBot, setBubbleBot] = useState<CompanionBotIdentity | null>(null);
	const [approvalBot, setApprovalBot] = useState<CompanionBotIdentity | null>(null);
	const [activitySessions, setActivitySessions] = useState<readonly CompanionSessionCard[] | null>(null);
	const windowFocused = useCompanionWindowFocus();
	// Cursor within reach of the sprite — the quick bar's expanded state. The
	// main process owns the 40/56px hysteresis so this flips only on a real
	// crossing, never on poll-to-poll jitter.
	const [petNearRaw, setPetNearRaw] = useState(false);
	// Temporal pass-through filter on top of the distance hysteresis: a
	// cursor sweeping THROUGH the halo on its way elsewhere must not flash
	// the bar open (enter waits 140ms of dwell, exit waits 220ms).
	const petNearDebounced = useDebouncedProximity(petNearRaw);
	// Held open by an explicit gesture — clicking the collapsed sliver, or
	// the window taking keyboard focus — so touch taps and Tab-only users
	// can reach the bar without a mouse dwelling in the halo. Released by
	// pointer-leave (mouse) or a pointer-down outside the bar (touch).
	const [quickbarHeld, setQuickbarHeld] = useState(false);
	/** Files hovering the bar: drives the drop-target ring. Depth-counted
	 *  because dragenter/leave fire per child crossing. */
	const [dragOverBar, setDragOverBar] = useState(false);
	const dragDepthRef = useRef(0);
	const petNear = petNearDebounced || quickbarHeld;
	// The quick bar in composer state: the same surface has become a text
	// field. Kept separate from `petNear` because the composer survives the
	// cursor leaving — the field has to stay reachable while the user types.
	const [composerOpen, setComposerOpen] = useState(false);
	/** Measured natural height of the in-flow composer (W573). Drives the
	 *  quick-bar height spring while the reserved slot stays fixed. */
	const [composerBoxHeight, setComposerBoxHeight] = useState(QUICKBAR_EMPTY_COMPOSER_HEIGHT);
	const composerBoxRef = useRef<HTMLDivElement>(null);
	/** Window-width target held through the composer open/close width spring
	 *  so the transparent window resizes once instead of per spring frame. */
	const [composerSizingWidth, setComposerSizingWidth] = useState<number | null>(null);
	/** The add menu inside the composer. */
	const [quickMenuOpen, setQuickMenuOpen] = useState(false);
	/**
	 * Voice button state comes from the main window's dictation snapshot
	 * (pushed over pet:activity — the active composer's real phase), not
	 * from a local timer guessing whether the click landed. `pending`
	 * bridges the IPC round-trip until the first snapshot answers; the
	 * safety timer turns a never-answered click into the error state so
	 * the button can never hang in "starting".
	 */
	const [dictateSnapshot, setDictateSnapshot] = useState<PetVoiceSnapshot | null>(null);
	const [dictatePending, setDictatePending] = useState(false);
	/** Local-only failures a snapshot cannot describe: "request" = the IPC
	 *  send itself failed (main window unreachable), "timeout" = no snapshot
	 *  answered within the pending window. Both fade on a timer. */
	const [dictateLocalError, setDictateLocalError] = useState<null | "request" | "timeout">(null);
	const dictateTimer = useRef<number | null>(null);
	const dictateSnapshotRef = useRef<PetVoiceSnapshot | null>(null);
	dictateSnapshotRef.current = dictateSnapshot;
	/** The snapshot that was current when the pending window opened; the
	 *  first different snapshot is the answer that closes it. */
	const dictatePendingFrom = useRef<PetVoiceSnapshot | null>(null);
	const [composerText, setComposerText] = useState("");
	/** W580: the textarea content wraps past its first line. Single-line keeps
	 *  the pill; wrapped content turns the writer into a rounded rectangle. */
	const [composerWrapped, setComposerWrapped] = useState(false);
	/** Images riding this message: photos picked here or one screenshot. */
	const [attachments, setAttachments] = useState<PetAttachment[]>([]);
	const attachmentsRef = useRef<PetAttachment[]>([]);
	attachmentsRef.current = attachments;
	const [attachError, setAttachError] = useState<string | null>(null);
	const attachErrorTimer = useRef<number | null>(null);
	/** A pick or capture is still being read — send waits for it. */
	const [attachPending, setAttachPending] = useState(false);
	const composerOpenRef = useRef(false);
	composerOpenRef.current = composerOpen;
	const imagePickerRef = useRef<HTMLInputElement>(null);
	const filePickerRef = useRef<HTMLInputElement>(null);
	// The OS file dialog takes focus away from this window. That blur is not
	// a dismissal — the composer must survive the pick and still be there to
	// receive the thumbnails.
	const pickingRef = useRef(false);
	// Whether this window ever held focus while the composer is open. A blur
	// only dismisses a field that actually had the keyboard; on a display with
	// no window manager (the Linux smoke's Xvfb) `focus()` can be refused and
	// the resulting blur must not close the composer the click just opened.
	const windowFocusedRef = useRef(false);
	const composerRef = useRef<HTMLTextAreaElement>(null);
	// The bar's DOM node, for the focus check that decides whether a blur is
	// a dismissal or just a move inside the bar. The spring hook has its
	// own callback ref; this one is read-only.
	const quickbarNodeRef = useRef<HTMLDivElement | null>(null);
	// Holding the bar open: the window taking focus (a keyboard arrival, an
	// activation click) holds it so Tab can reach the row buttons; a
	// pointer-down outside (touch tap elsewhere) releases it. Mouse users
	// release on pointer-leave at the bar itself (see the bar's handlers).
	useEffect(() => {
		const onFocus = (): void => setQuickbarHeld(true);
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);
	useEffect(() => {
		if (!quickbarHeld || composerOpen) return;
		const onPointer = (event: PointerEvent): void => {
			if (!quickbarNodeRef.current?.contains(event.target as Node)) setQuickbarHeld(false);
		};
		window.addEventListener("pointerdown", onPointer, true);
		return () => window.removeEventListener("pointerdown", onPointer, true);
	}, [quickbarHeld, composerOpen]);
	// Losing window focus releases a held-open bar (clicking the pet raises
	// the main window; the bar must not stay expanded behind it forever).
	// Composer state is exempt — it has its own blur dismissal above.
	useEffect(() => {
		if (!quickbarHeld || composerOpen) return;
		const onBlur = (): void => setQuickbarHeld(false);
		window.addEventListener("blur", onBlur);
		return () => window.removeEventListener("blur", onBlur);
	}, [quickbarHeld, composerOpen]);
	// A closed composer clears any stale drag-hover state.
	useEffect(() => {
		if (!composerOpen) {
			dragDepthRef.current = 0;
			setDragOverBar(false);
		}
	}, [composerOpen]);
	// Focus safety: collapsing while a row button holds focus would strand
	// it inside an aria-hidden subtree. Blur first (every render, like the
	// deck's stranded-focus guard); the composer state is exempt.
	useEffect(() => {
		if (petNear || composerOpen) return;
		const active = document.activeElement;
		if (active && quickbarNodeRef.current?.contains(active)) (active as HTMLElement).blur();
	});
	/* The bar's two shapes. The spring drives the surface between them.
	 *
	 * The two widths are MEASURED, not estimated: the row's width comes from
	 * its content (three 24px buttons, two hairlines, the gaps and the row's
	 * own padding), and a number that is off by a few pixels shows up as the
	 * surface shrinking before it grows — the spring faithfully animating from
	 * a start that was never on screen. The numbers are measured at runtime
	 * from the row's own layout rather than hard-coded, for the same reason. */
	const [dragging, setDragging] = useState(false);
	// Ambient idle choreography: while the pet sits calm at rest, briefly swap
	// to a livelier idle row (thinking / lingering) so it has a life of its own
	// instead of breathing in place forever (open-design `pet-overlay` parity).
	const [ambientMood, setAmbientMood] = useState<CompanionMood | null>(null);
	const [ambientAction, setAmbientAction] = useState<CompanionArtAction | null>(null);
	const [customAction, setCustomAction] = useState<CompanionArtAction | null>(null);
	const actionNonceRef = useRef(0);
	const ambientCompletionRef = useRef<(() => void) | null>(null);
	const lastCustomActionRef = useRef<string | null>(null);
	// Transient user reaction (poke / notice / pre-sleep). Layered OVER the
	// mood, never written to it — see companion-face.ts COMPANION_INTERACTIONS.
	const [interaction, setInteraction] = useState<CompanionInteraction | null>(null);
	// Horizontal drag direction: the dragging row's frames are a fixed-
	// direction walk cycle, so moving the other way must mirror them
	// (BitFun doesn't — it reads as running backwards on rightward drags).
	const [flip, setFlip] = useState(false);
	const [sizeScale, setSizeScale] = useState<number>(() => companionScale());
	const [dockSide, setDockSide] = useState<"left" | "right" | null>(null);
	// The single pet-side control mirrors the bubble window's three modes.
	// It stays visible whenever items exist; only count mode shows a number.
	const [bubblesState, setBubblesState] = useState<{ mode: "expanded" | "stacked" | "hidden"; count: number }>({
		mode: "stacked",
		count: 0,
	});
	// Sleep state: after 60s of no interaction AND
	// no task activity, the pet dims and shows a "zzz" (CSS-only — no new
	// sprite rows needed for imported sheets). Any gesture or mood change
	// wakes it.
	const [sleeping, setSleeping] = useState(false);
	const bridge = (window as unknown as { electronAPI?: PetBridge }).electronAPI;
	const bumpRef = useRef<HTMLDivElement>(null);
	// The builtin frame loop samples this input directly. Pointer events update
	// only refs; Petdex continues to use its spritesheet rows and mirror state.
	const gestureRef = useRef<CompanionGestureInput>({
		pressed: false,
		dragging: false,
		vx: 0,
		vy: 0,
		at: 0,
		releasedAt: null,
	});
	// RAF-coalesced drag move: pointermove can fire 120Hz+, and firing one
	// IPC per event queues up behind the main process's setPosition — the
	// window then lags the cursor and the lag noise shows up as jitter.
	// One move per animation frame with the LATEST client point (Clawd's
	// queueDragMove pattern) keeps the window glued to the cursor.
	const dragMoveRafRef = useRef<number | null>(null);
	const pendingMoveRef = useRef<{ clientX: number; clientY: number; screenX: number; screenY: number } | null>(null);
	// Click-vs-double-click discrimination: the first click's action (greet
	// + raise the main window) is deferred; if a second click lands within
	// DOUBLE_CLICK_MS it is cancelled and the random interaction plays.
	const lastClickRef = useRef(0);
	const clickTimerRef = useRef<number | null>(null);
	// Poke escalation + reaction lifetime. `pokes` counts presses within
	// POKE_COMBO_MS so a deliberate double-poke escalates while an accidental
	// double-tap merges; `reactionTimerRef` releases the override;
	// `lastReactionRef` remembers the previous random pick so a double-click
	// never repeats the same reaction back to back.
	const lastPokeRef = useRef(0);
	const [pokes, setPokes] = useState(0);
	const pokeTimerRef = useRef<number | null>(null);
	const reactionTimerRef = useRef<number | null>(null);
	const lastReactionRef = useRef<CompanionInteraction | null>(null);

	// Drag state
	const dragRef = useRef<{
		startX: number;
		startY: number;
		lastX: number;
		lastY: number;
		dragging: boolean;
		pressed: boolean;
		/** Accumulated horizontal travel since the last flip — per-move
		 *  deltas jitter ±1–2px, so flipping on raw deltas makes the pet
		 *  stutter left/right mid-drag. Only cross a threshold to flip. */
		dirAcc: number;
		/** True once travel exceeded the drag threshold. Survives
		 *  resetDrag (which zeroes lastX/lastY): a drag interrupted by
		 *  lostpointercapture/blur must still count as a drag, not a
		 *  click — otherwise moving the pet fires the click action. */
		moved: boolean;
	}>({
		startX: 0,
		startY: 0,
		lastX: 0,
		lastY: 0,
		dragging: false,
		pressed: false,
		dirAcc: 0,
		moved: false,
	});

	useEffect(() => {
		if (!bridge?.onPetActivity) return;
		return bridge.onPetActivity?.(payload => {
			if (payload.mood) setMood(payload.mood);
			// Dictation snapshot from the main window's active composer — the
			// voice button's single source of truth (phase/error/starting).
			if (
				payload.dictation &&
				(payload.dictation.phase === "idle" ||
					payload.dictation.phase === "recording" ||
					payload.dictation.phase === "transcribing")
			) {
				setDictateSnapshot({
					phase: payload.dictation.phase,
					error: typeof payload.dictation.error === "string" ? payload.dictation.error : null,
					starting: payload.dictation.starting === true,
				});
			}
			if (payload.companionState) setSessionState(payload.companionState);
			if (payload.agentSignals) setHostSignals(payload.agentSignals);
			if (
				payload.connection === "idle" ||
				payload.connection === "connecting" ||
				payload.connection === "open" ||
				payload.connection === "closed"
			) {
				setConnection(payload.connection);
			}
			if (payload.motion === "full" || payload.motion === "reduced" || payload.motion === "off") {
				const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
				const off = payload.motion !== "full" || reduce;
				motionPushRef.current = payload.motion !== "full";
				document.documentElement.classList.toggle(MOTION_CLASS, off);
				setMotionOff(off);
			}
			if (
				(payload.capsuleStyle === "classic" ||
					payload.capsuleStyle === "pure" ||
					payload.capsuleStyle === "muse") &&
				payload.capsuleStyle !== capsuleStyleRef.current
			) {
				const nextStyle = payload.capsuleStyle;
				capsuleStyleRef.current = nextStyle;
				// W526: classic body ↔ capsule (and pure ↔ muse) is one shared
				// companion face moving between two shapes — the same View
				// Transition helper the avatar island uses. Reduced motion or no
				// View Transitions support falls back to a plain state update.
				const origin = document.querySelector<HTMLElement>(
					".pet-window .gui-pet-capsule__avatar, .pet-window__pet-flip > .gui-pet",
				);
				const apply = (): void => setCapsuleStyle(nextStyle);
				if (origin) {
					morphSurfaceFrom(origin, "pet-companion-face", apply, {
						surfaceOnly: true,
						extraClass: "gui-vt-pet-face",
					});
				} else {
					apply();
				}
			}
			if ("bot" in payload) setPushedBot(payload.bot ?? null);
			if (payload.bubble?.bot) setBubbleBot(payload.bubble.bot);
			if (payload.approval?.bot) setApprovalBot(payload.approval.bot);
			if (Array.isArray(payload.sessions)) setActivitySessions(payload.sessions);
			if (typeof payload.scale === "number" && payload.scale > 0) setSizeScale(payload.scale);
			if (payload.bubbles) setBubblesState(payload.bubbles);
			if (typeof payload.locale === "string") setLocale(payload.locale);
			// Active-pet override (petdex packages live in the main window's
			// localStorage — unreachable from here; the descriptor arrives
			// inline, spritesheet data URL and all).
			const pushed = companionArtFromPush(payload.pet);
			if (typeof payload.petBody === "string" && payload.petBody) setPushedBody(payload.petBody);
			if (typeof payload.petBead === "boolean") setPushedBead(payload.petBead);
			if (typeof payload.petBeadSize === "number" && payload.petBeadSize > 0) setPushedBeadSize(payload.petBeadSize);
			if (pushed) setPushedPet(pushed);
			if (typeof payload.petClickPointAndChat === "boolean") {
				petClickPointRef.current = payload.petClickPointAndChat;
			}
			// Main-window scheme push (the reliable path — storage events
			// don't fire cross-window under file://).
			if (
				payload.theme === "light" ||
				payload.theme === "dark" ||
				(typeof payload.accent === "string" && payload.accent)
			) {
				applyOverlayTheme(document.documentElement, {
					theme: payload.theme === "light" || payload.theme === "dark" ? payload.theme : undefined,
					accent: typeof payload.accent === "string" && payload.accent ? payload.accent : undefined,
					applyPetPalette: true,
				});
			}
		});
		// bridge is a window-level constant (preload) — subscribe once.
	}, []);
	// The main window answers with a fresh snapshot (theme, locale, capsule
	// style, associated bot, pet descriptor, scale) — a late-loading pet window
	// must not sit on first-paint defaults until the next preference change.
	useEffect(() => {
		void bridge?.requestPetState?.();
	}, []);

	// Hover state comes from the main process: it alone knows when the
	// cursor is inside the interactive hitbox (the window is click-through
	// outside it, so pointer events would otherwise be lost on exit).
	useEffect(() => {
		if (!bridge?.onPetHover) return;
		return bridge.onPetHover?.(setHovering);
	}, []);

	// Proximity drives the quick bar. Same reason as hover: the window is
	// click-through, so the renderer cannot watch the cursor itself.
	useEffect(() => {
		if (!bridge?.onPetProximity) return;
		return bridge.onPetProximity?.(setPetNearRaw);
	}, []);

	// The morph: the surface's width and height are written every frame by
	// the spring, so the change carries a real overshoot rather than a
	// bezier fitted by eye. The same parameters are a shared design
	// resource (client-core/lib/spring-motion) — any surface that changes
	// shape can adopt them.
	const composerTargetWidth = QUICKBAR_EXPANDED.width + (attachments.length > 0 ? 100 : 0);
	const { ref: quickbarRef } = useSpringSize({
		expanded: composerOpen,
		// Attachment chips live inside the field: their names need more
		// horizontal room, and only a third chip forces a second line.
		expandedWidth: composerTargetWidth,
		expandedHeight: composerOpen
			? Math.max(QUICKBAR_EXPANDED.height, composerBoxHeight + 2)
			: QUICKBAR_EXPANDED.height,
		spring: COMPACT_MORPH_SPRING,
		onDone: () => {
			// Keep the reserved composer width while the close spring is in
			// flight; once it settles, one final report shrinks the window.
			if (!composerOpenRef.current) setComposerSizingWidth(null);
		},
	});
	useEffect(() => {
		if (composerOpen) setComposerSizingWidth(composerTargetWidth);
	}, [composerOpen, composerTargetWidth]);

	/** Auto-size the composer textarea like the client capsule composer:
	 *  measure its content without transitions, clamp to 5 lines, then let
	 *  the composer's ResizeObserver drive the quick-bar height spring. */
	const autoSizeComposer = useCallback((): void => {
		const el = composerRef.current;
		if (!el) return;
		const text = el.value;
		// The composer SHAPE is content-decided, never layout-decided. Deciding
		// "wrapped" from the textarea's live scrollHeight fed back on itself:
		// while the opening spring was still narrow the text wrapped, the
		// rounded rectangle widened the textarea so it un-wrapped, the pill
		// narrowed it and it wrapped again — an endless shape/height flicker.
		// Measure the unwrapped single-line width against the pill's fixed
		// field instead, so the decision is the same at every frame.
		const needsBlock =
			attachmentsRef.current.length > 0 ||
			text.includes("\n") ||
			measureQuickbarTextWidth(el, text) > QUICKBAR_PILL_TEXT_WIDTH;
		setComposerWrapped(needsBlock);
		if (!needsBlock) {
			el.style.height = `${QUICKBAR_MIN_TEXT_HEIGHT}px`;
			el.style.overflowY = "hidden";
			return;
		}
		el.style.height = "0px";
		const contentHeight = el.scrollHeight;
		const height = Math.max(QUICKBAR_MIN_TEXT_HEIGHT, Math.min(contentHeight, QUICKBAR_MAX_TEXT_HEIGHT));
		el.style.height = `${height}px`;
		el.style.overflowY = contentHeight > QUICKBAR_MAX_TEXT_HEIGHT + QUICKBAR_LINE_HEIGHT / 2 ? "auto" : "hidden";
	}, []);

	useLayoutEffect(() => {
		if (!composerOpen) return;
		autoSizeComposer();
	}, [autoSizeComposer, composerOpen, composerText, attachments.length]);

	// Re-autosize when the quick-bar width spring changes the textarea's
	// wrapping width (guarding height-induced observer callbacks).
	useEffect(() => {
		if (!composerOpen) return;
		const el = composerRef.current;
		if (!el) return;
		let width = el.clientWidth;
		const ro = new ResizeObserver(() => {
			if (el.clientWidth === width) return;
			width = el.clientWidth;
			autoSizeComposer();
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [autoSizeComposer, composerOpen]);

	// Composer natural height → the quick-bar height target. The reserved
	// capsule slot is fixed, so this only moves the surface inside the slot
	// and never resizes the window or lifts the pill.
	useLayoutEffect(() => {
		if (!composerOpen) {
			setComposerBoxHeight(QUICKBAR_EMPTY_COMPOSER_HEIGHT);
			return;
		}
		const node = composerBoxRef.current;
		if (!node) return;
		const sync = (): void => {
			const next = Math.ceil(node.getBoundingClientRect().height);
			if (next > 0) setComposerBoxHeight(next);
		};
		sync();
		const ro = new ResizeObserver(sync);
		ro.observe(node);
		return () => ro.disconnect();
	}, [composerOpen, composerText, attachments.length]);

	// ── Quick-bar composer ────────────────────────────────────────────────
	// Opening it morphs the bar into a text field (the same surface — see
	// pet-window.css). The pet window is created non-focusable so it never
	// steals the keyboard from the app the user is working in; a composer
	// needs the opposite, so the window has to become focusable for as long
	// as the field is open.
	const openComposer = useCallback((): void => {
		setComposerOpen(true);
		void bridge?.petComposerFocus?.(true);
	}, []);
	const closeComposer = useCallback((): void => {
		setComposerOpen(false);
		setQuickMenuOpen(false);
		setComposerText("");
		setComposerWrapped(false);
		setAttachments([]);
		setAttachError(null);
		setAttachPending(false);
		void bridge?.petComposerFocus?.(false);
	}, [bridge]);

	const showAttachError = useCallback((message: string): void => {
		setAttachError(message);
		if (attachErrorTimer.current !== null) window.clearTimeout(attachErrorTimer.current);
		attachErrorTimer.current = window.setTimeout(() => {
			setAttachError(null);
			attachErrorTimer.current = null;
		}, 2600);
	}, []);

	/**
	 * Picked photos join the message. The bar grows by one attachment row (the
	 * spring animates the height), mirroring Codex's Mini composer: the same
	 * pill carries the prompt and what travels with it.
	 */
	const addImageFiles = useCallback(
		(files: File[]): void => {
			const images = files.filter(file => file.type.startsWith("image/"));
			if (images.length === 0) return;
			const room = PET_ATTACHMENT_LIMIT - attachmentsRef.current.length;
			if (room <= 0) {
				showAttachError(t("settings.petQuickbarAttachLimit"));
				return;
			}
			const usable = images.filter(file => file.size <= PET_IMAGE_MAX_BYTES);
			if (usable.length < images.length) showAttachError(t("settings.petQuickbarImageTooLarge"));
			if (images.length > room) showAttachError(t("settings.petQuickbarAttachLimit"));
			if (usable.length === 0) return;
			setAttachPending(true);
			void Promise.all(usable.slice(0, room).map(readImageAttachment))
				.then(loaded => {
					// The field can be folded while the reader runs; thumbnails
					// belong to the open message, not to the next one.
					if (!composerOpenRef.current) return;
					const accepted = loaded.filter((item): item is PetAttachment => item !== null);
					if (accepted.length === 0) {
						showAttachError(t("settings.petQuickbarImageTooLarge"));
						return;
					}
					setAttachments(current => [...current, ...accepted].slice(0, PET_ATTACHMENT_LIMIT));
				})
				.finally(() => setAttachPending(false));
		},
		[showAttachError],
	);

	/** Files (and folders zipped by the user) join the same message. The
	 *  bytes stay out of the renderer until send: a same-machine path goes to
	 *  the daemon directly, and only a pasted Blob needs a base64 read. */
	const addFiles = useCallback(
		(files: File[]): void => {
			const images = files.filter(file => file.type.startsWith("image/"));
			if (images.length > 0) addImageFiles(images);
			const others = files.filter(file => !file.type.startsWith("image/"));
			if (others.length === 0) return;
			const room = PET_ATTACHMENT_LIMIT - attachmentsRef.current.length - images.length;
			if (room <= 0) {
				showAttachError(t("settings.petQuickbarAttachLimit"));
				return;
			}
			const usable = others.filter(file => file.size <= PET_FILE_MAX_BYTES).slice(0, room);
			if (usable.length < others.length) showAttachError(t("settings.petQuickbarFileTooLarge"));
			if (usable.length === 0) return;
			setAttachments(current =>
				[
					...current,
					...usable.map(file => ({
						id: crypto.randomUUID(),
						kind: "file" as const,
						name: file.name || "file",
						mimeType: file.type || "application/octet-stream",
						file,
					})),
				].slice(0, PET_ATTACHMENT_LIMIT),
			);
		},
		[addImageFiles, showAttachError],
	);

	/** One primary-display screenshot, same capture the composer's screenshot entry uses. */
	const attachScreen = useCallback((): void => {
		setQuickMenuOpen(false);
		const capture = bridge?.captureScreen;
		if (!capture) return;
		if (attachmentsRef.current.length >= PET_ATTACHMENT_LIMIT) {
			showAttachError(t("settings.petQuickbarAttachLimit"));
			return;
		}
		setAttachPending(true);
		void capture()
			.then(result => {
				const dataUrl = result?.dataUrl;
				if (!dataUrl?.startsWith("data:image/") || !composerOpenRef.current) return;
				const mimeType = dataUrl.slice(5, dataUrl.indexOf(";")) || "image/png";
				setAttachments(current =>
					current.length >= PET_ATTACHMENT_LIMIT
						? current
						: [
								{
									id: crypto.randomUUID(),
									kind: "image" as const,
									name: "screenshot.png",
									dataUrl,
									mimeType,
								},
							],
				);
			})
			.catch(() => {})
			.finally(() => setAttachPending(false));
	}, [bridge, showAttachError]);

	const removeAttachment = useCallback((id: string): void => {
		setAttachments(current => current.filter(attachment => attachment.id !== id));
	}, []);
	/**
	 * Voice entry: the request goes to the main window, which owns the
	 * dictation lifecycle (active composer surface + engine). The button
	 * shows "starting" until the main window's snapshot answers; the IPC
	 * result only distinguishes "main window unreachable" (its own copy)
	 * from "delivered" (the snapshot decides from there). A click that no
	 * snapshot answers within the pending window becomes the error state
	 * instead of spinning forever.
	 */
	const requestDictate = useCallback((): void => {
		setQuickMenuOpen(false);
		setDictateLocalError(null);
		setDictatePending(true);
		dictatePendingFrom.current = dictateSnapshotRef.current;
		if (dictateTimer.current !== null) window.clearTimeout(dictateTimer.current);
		dictateTimer.current = window.setTimeout(() => {
			dictateTimer.current = null;
			setDictatePending(false);
			setDictateLocalError("timeout");
			dictateTimer.current = window.setTimeout(() => {
				dictateTimer.current = null;
				setDictateLocalError(null);
			}, 4000);
		}, 2500);
		const bridgeCall = bridge?.petQuickCommand?.("dictate");
		const failRequest = (): void => {
			setDictatePending(false);
			setDictateLocalError("request");
			if (dictateTimer.current !== null) window.clearTimeout(dictateTimer.current);
			dictateTimer.current = window.setTimeout(() => {
				dictateTimer.current = null;
				setDictateLocalError(null);
			}, 1400);
		};
		void Promise.resolve(bridgeCall)
			.then(result => {
				const ok =
					result === undefined || result === null
						? true
						: typeof result === "object" && result !== null && "ok" in result
							? (result as { ok?: unknown }).ok !== false
							: true;
				if (!ok) failRequest();
				// ok: delivered — the answering snapshot (or the safety
				// timer above) settles the pending window.
			})
			.catch(failRequest);
	}, [bridge]);

	useEffect(
		() => () => {
			if (dictateTimer.current !== null) window.clearTimeout(dictateTimer.current);
			if (attachErrorTimer.current !== null) window.clearTimeout(attachErrorTimer.current);
		},
		[],
	);

	// The first snapshot that differs from the one current at click time
	// answers the pending window and disarms its safety timer — from there
	// the snapshot alone drives the button.
	useEffect(() => {
		if (!dictatePending) return;
		if (dictateSnapshot === dictatePendingFrom.current) return;
		setDictatePending(false);
		if (dictateTimer.current !== null) window.clearTimeout(dictateTimer.current);
		dictateTimer.current = null;
	}, [dictatePending, dictateSnapshot]);

	/** The voice button's one state enum (see pet-voice-state): drives the
	 *  busy/failed classes the painter hooks, the data attribute, and the
	 *  accessible label — recording/transcribing press = stop, exactly like
	 *  the main composer's mic. */
	const voiceState = petVoiceState(dictateSnapshot, dictatePending, dictateLocalError !== null);
	const voiceBusy = voiceState === "starting" || voiceState === "recording" || voiceState === "transcribing";
	const voiceFailed = voiceState === "error";
	const voiceLabel = voiceFailed
		? t(
				dictateLocalError === "request" && !dictateSnapshot?.error
					? "settings.petQuickbarVoiceFailed"
					: "settings.petQuickbarVoiceError",
			)
		: voiceState === "recording" || voiceState === "transcribing"
			? t("settings.voiceRecordingStop")
			: t("settings.petQuickbarDictate");

	const submitComposer = useCallback((): void => {
		const text = composerText.trim();
		if (!text) {
			closeComposer();
			return;
		}
		// A read/capture still in flight: sending now would silently drop the
		// thumbnails the user just picked.
		if (attachPending) return;
		const selected = attachmentsRef.current;
		const images = selected
			.filter(attachment => attachment.kind === "image" && attachment.dataUrl)
			.map(attachment => ({
				type: "image" as const,
				data: attachment.dataUrl!.split(",")[1] ?? "",
				mimeType: attachment.mimeType,
			}))
			.filter(part => part.data.length > 0);
		const fileParts = selected.filter(
			(attachment): attachment is PetAttachment & { file: File } =>
				attachment.kind === "file" && attachment.file !== undefined,
		);
		// A same-machine file travels by path (the daemon reads it); a pasted
		// Blob has none and is inlined. The field stays open until this settles.
		void Promise.all(
			fileParts.map(async attachment => {
				const path = bridge?.getDroppedFilePath?.(attachment.file) ?? "";
				if (path) return { name: attachment.name, mimeType: attachment.mimeType, path };
				return {
					name: attachment.name,
					mimeType: attachment.mimeType,
					data: await readFileAsBase64(attachment.file),
				};
			}),
		)
			.then(files => {
				// `new-chat-send` creates the conversation itself; asking for a
				// new chat first would create a second, empty one.
				void bridge?.petQuickSend?.(
					text,
					images.length > 0 ? images : undefined,
					files.length > 0 ? files : undefined,
				);
				closeComposer();
			})
			.catch(() => showAttachError(t("settings.petQuickbarImageTooLarge")));
	}, [composerText, closeComposer, attachPending, bridge, showAttachError]);

	// Focus the field once the surface has begun morphing, so the caret
	// appears in a field that is already visible rather than in one that
	// is still zero-width.
	useEffect(() => {
		if (!composerOpen) return;
		const timer = window.setTimeout(() => composerRef.current?.focus(), 120);
		return () => window.clearTimeout(timer);
	}, [composerOpen]);

	// The add menu closes on any pointer outside the bar.
	useEffect(() => {
		if (!quickMenuOpen) return;
		const onPointer = (event: PointerEvent): void => {
			if (quickbarNodeRef.current?.contains(event.target as Node)) return;
			setQuickMenuOpen(false);
		};
		window.addEventListener("pointerdown", onPointer, true);
		return () => window.removeEventListener("pointerdown", onPointer, true);
	}, [quickMenuOpen]);

	// Escape dismisses the TOP layer first: the add menu while it is open, and
	// only then the composer. It is bound on the window, not only on the input:
	// the field can lose focus (the click-through poll, a native focus change)
	// and a key event that goes nowhere would leave the pet holding an open
	// composer the user cannot dismiss.
	useEffect(() => {
		if (!composerOpen) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.preventDefault();
				if (quickMenuOpen) {
					setQuickMenuOpen(false);
					composerRef.current?.focus();
					return;
				}
				closeComposer();
				return;
			}
			if (!quickMenuOpen) return;
			const step =
				event.key === "ArrowDown"
					? 1
					: event.key === "ArrowUp"
						? -1
						: event.key === "Home"
							? Number.NEGATIVE_INFINITY
							: event.key === "End"
								? Number.POSITIVE_INFINITY
								: 0;
			if (step === 0) return;
			// Arrow keys walk the visible menu rows, so the add menu is usable
			// without a pointer (Codex's list behaves the same way).
			const rows = [...document.querySelectorAll<HTMLElement>(".pet-window__quickbar-menu-row")];
			if (rows.length === 0) return;
			event.preventDefault();
			const current = rows.indexOf(document.activeElement as HTMLElement);
			const next =
				step === Number.NEGATIVE_INFINITY
					? 0
					: step === Number.POSITIVE_INFINITY
						? rows.length - 1
						: ((current === -1 ? (step > 0 ? -1 : 0) : current) + step + rows.length) % rows.length;
			rows[next]?.focus();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [composerOpen, closeComposer, quickMenuOpen]);

	// Opening the add menu hands the keyboard to its first row; closing it
	// (Escape, a pick, a click outside) hands it back to the field.
	useEffect(() => {
		if (!quickMenuOpen) return;
		const timer = window.setTimeout(() => {
			document.querySelector<HTMLElement>(".pet-window__quickbar-menu-row")?.focus();
		}, 0);
		return () => window.clearTimeout(timer);
	}, [quickMenuOpen]);

	// The composer must not survive the pet being hidden: an invisible text
	// field holding the keyboard focus would strand the user.
	useEffect(() => {
		if (!composerOpen) return;
		return bridge?.onPetAnimatingOut?.(() => closeComposer());
	}, [composerOpen, closeComposer]);

	// Focus leaving the pet closes the composer and puts the bar back. The
	// window is click-through by default, so the pet only holds the keyboard
	// while the composer is open — and a field the user cannot see (because
	// the pet scrolled behind another window) is worse than no field at all.
	useEffect(() => {
		if (!composerOpen) return;
		// `window` blur means the WINDOW lost focus, not that focus moved
		// inside it. The old activeElement guard kept the composer open on
		// a real blur (the field remains activeElement while blurred), which
		// is why clicking anywhere else left the field unfolded.
		windowFocusedRef.current = document.hasFocus();
		const onBlur = (): void => {
			if (!windowFocusedRef.current) return;
			windowFocusedRef.current = false;
			if (pickingRef.current) return;
			closeComposer();
		};
		window.addEventListener("blur", onBlur);
		// The system picker returning focus is the only signal a cancelled
		// pick gives — clearing the flag here keeps a later blur honest.
		// Chromium also fires `cancel` on the input itself; that arrives
		// without the focus round-trip and is the reliable reset.
		const onFocus = (): void => {
			windowFocusedRef.current = true;
			pickingRef.current = false;
		};
		window.addEventListener("focus", onFocus);
		const pickers = [imagePickerRef.current, filePickerRef.current];
		const onPickerCancel = (): void => {
			pickingRef.current = false;
		};
		for (const picker of pickers) picker?.addEventListener("cancel", onPickerCancel);
		return () => {
			window.removeEventListener("blur", onBlur);
			window.removeEventListener("focus", onFocus);
			for (const picker of pickers) picker?.removeEventListener("cancel", onPickerCancel);
		};
	}, [composerOpen, closeComposer]);

	// Gaze refs: the engine reads gazeRef per frame (no React state — an
	// IPC stream must never re-render). gazeMirrorRef tracks the sprite's
	// mirror state for write-time compensation: the flip is CSS scaleX(-1)
	// over the whole rig, so a mirrored pet renders its gaze mirrored too —
	// negate x on write and the pet keeps looking at the TRUE cursor.
	const gazeRef = useRef<GazeVec | null>(null);
	const gazeMirrorRef = useRef(false);
	useEffect(() => {
		if (!bridge?.onPetGaze) return;
		return bridge.onPetGaze?.(gaze => {
			gazeRef.current = { x: gazeMirrorRef.current ? -gaze.x : gaze.x, y: gaze.y, at: performance.now() };
		});
	}, []);
	useEffect(() => {
		gazeMirrorRef.current = pet.kind === "petdex" && ((flip && pet.pkg.format !== "atlas") || dockSide === "left");
	}, [flip, dockSide, pet]);

	// Dock side after an edge snap (settings → 宠物 → 挂靠左右侧): the
	// main process pushes it; the edge highlight bar follows.
	useEffect(() => {
		if (!bridge?.onPetDock) return;
		return bridge.onPetDock?.(setDockSide);
	}, []);

	// Show/hide transition. The particle orb is a transition, never the pet:
	// the shell signals every show (the window outlives its own hide, so
	// mounting only covers the first one) and every hide, and holds the
	// window open for the dissolve. Reduced motion is reported to the shell
	// — it skips the hold — and the stylesheet drops the particles and the
	// scale, so both directions stay instant.
	// Mount is a show: start in the enter phase so the first painted frame is
	// already the transition, never a full-size sphere that then jumps back.
	const [transition, setTransition] = useState<CompanionTransitionPhase>("enter");
	const [showNonce, setShowNonce] = useState(0);
	const enterTimerRef = useRef<number | null>(null);
	useEffect(() => {
		if (!bridge?.onPetShowing) return;
		return bridge.onPetShowing(() => setShowNonce(n => n + 1));
	}, []);
	useEffect(() => {
		if (!bridge?.onPetAnimatingOut) return;
		return bridge.onPetAnimatingOut(() => {
			if (enterTimerRef.current !== null) {
				window.clearTimeout(enterTimerRef.current);
				enterTimerRef.current = null;
			}
			setTransition("leave");
		});
	}, []);
	useEffect(() => {
		if (!bridge?.setPetReducedMotion) return;
		const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
		const report = (): void => void bridge.setPetReducedMotion?.(mq.matches);
		report();
		mq.addEventListener("change", report);
		return () => mq.removeEventListener("change", report);
	}, []);
	// First paint and every later show replay the converge.
	useEffect(() => {
		setTransition("enter");
		enterTimerRef.current = window.setTimeout(() => {
			enterTimerRef.current = null;
			setTransition("idle");
		}, COMPANION_ENTER_MS);
		return () => {
			if (enterTimerRef.current !== null) {
				window.clearTimeout(enterTimerRef.current);
				enterTimerRef.current = null;
			}
		};
	}, [showNonce]);

	// Ambient idle choreography scheduler (open-design `pet-overlay` parity).
	// While the pet rests calm and nothing is hovering/dragging, occasionally
	// play a livelier idle row (thinking / lingering) for a few seconds, then
	// return to the baseline rest for a longer, randomised rest window. Both
	// windows are randomised so the rhythm never feels mechanical; the rest
	// window is deliberately generous so the pet reads calm rather than fidgety.
	// Any user gesture (hover / drag) cancels the beat via cleanup.
	useEffect(() => {
		if (mood !== "rest" || hovering || dragging || customAction) {
			setAmbientMood(null);
			setAmbientAction(null);
			return;
		}
		if (pet.kind !== "petdex") return;
		const AMBIENT_PLAY_MIN_MS = 1800;
		const AMBIENT_PLAY_VARIANCE_MS = 1200;
		const AMBIENT_REST_MIN_MS = 9000;
		const AMBIENT_REST_VARIANCE_MS = 9000;
		const AMBIENT_INITIAL_DELAY_MIN_MS = 4000;
		const AMBIENT_INITIAL_DELAY_VARIANCE_MS = 4000;
		const AMBIENT_MOODS: CompanionMood[] = ["waiting", "analyzing"];
		const packageActions = spriteAmbientActions(pet.pkg);
		let playTimer: number | undefined;
		let restTimer: number | undefined;

		const scheduleRest = (): void => {
			const restMs = AMBIENT_REST_MIN_MS + Math.floor(Math.random() * AMBIENT_REST_VARIANCE_MS);
			restTimer = window.setTimeout(playBeat, restMs);
		};
		const finishPackageAction = (): void => {
			setAmbientAction(null);
			scheduleRest();
		};
		ambientCompletionRef.current = finishPackageAction;

		function playBeat(): void {
			if (packageActions.length > 0) {
				const name = packageActions[Math.floor(Math.random() * packageActions.length)]!;
				actionNonceRef.current += 1;
				setAmbientAction({ name, nonce: actionNonceRef.current });
				return;
			}
			setAmbientMood(AMBIENT_MOODS[Math.floor(Math.random() * AMBIENT_MOODS.length)] ?? "waiting");
			const playMs = AMBIENT_PLAY_MIN_MS + Math.floor(Math.random() * AMBIENT_PLAY_VARIANCE_MS);
			playTimer = window.setTimeout(() => {
				setAmbientMood(null);
				scheduleRest();
			}, playMs);
		}

		const initialDelay = AMBIENT_INITIAL_DELAY_MIN_MS + Math.floor(Math.random() * AMBIENT_INITIAL_DELAY_VARIANCE_MS);
		restTimer = window.setTimeout(playBeat, initialDelay);

		return () => {
			ambientCompletionRef.current = null;
			if (playTimer !== undefined) window.clearTimeout(playTimer);
			if (restTimer !== undefined) window.clearTimeout(restTimer);
			setAmbientMood(null);
			setAmbientAction(null);
		};
	}, [mood, hovering, dragging, pet, customAction]);

	useEffect(() => {
		if (mood === "rest") return;
		setCustomAction(null);
	}, [mood]);

	// Sleep scheduler: 60s with no gesture and no task activity (mood at
	// rest) → asleep. Any change to mood/hover/drag re-runs this effect,
	// which both wakes the pet and restarts the timer.
	useEffect(() => {
		if (mood !== "rest" || hovering || dragging) {
			setSleeping(state => (state ? false : state));
			return;
		}
		const SLEEP_AFTER_MS = 60_000;
		const timer = window.setTimeout(() => setSleeping(true), SLEEP_AFTER_MS);
		return () => window.clearTimeout(timer);
	}, [mood, hovering, dragging]);

	// Pre-sleep drowse: 20s before the 60s sleep latch, the pet starts
	// dropping off — half-lidded eyes with a long, heavy blink — so the
	// transition into sleep is a wind-down rather than a hard cut. Runs on
	// the same cancel conditions as the sleep scheduler (any gesture or
	// task activity wakes it) and yields to a live reaction.
	useEffect(() => {
		if (mood !== "rest" || hovering || dragging) {
			setInteraction(cur => (cur === "dozing" ? null : cur));
			return;
		}
		const DROWSE_AFTER_MS = 40_000;
		const timer = window.setTimeout(() => setInteraction("dozing"), DROWSE_AFTER_MS);
		return () => window.clearTimeout(timer);
	}, [mood, hovering, dragging]);

	// Release any transient reaction after POKE_HOLD_MS. Keyed on the value
	// so a new reaction (a second poke, a double-click pick, an idle beat)
	// restarts the hold instead of expiring on the previous one's clock.
	// `dozing` is excluded — it is a scheduler-owned STATE (the pre-sleep
	// drowse), released by its own wake conditions, not a gesture. (This
	// also fixes the idle peek/curious beats, which the old three-name
	// release list let stick forever once scheduled.)
	useEffect(() => {
		if (interaction === null || interaction === "dozing") return;
		reactionTimerRef.current = window.setTimeout(() => {
			reactionTimerRef.current = null;
			setInteraction(null);
		}, POKE_HOLD_MS);
		return () => {
			if (reactionTimerRef.current !== null) {
				window.clearTimeout(reactionTimerRef.current);
				reactionTimerRef.current = null;
			}
		};
	}, [interaction]);

	// "Caught looking" idle beat: while calm at rest, occasionally glance off
	// to one side (peek) or tilt toward the cursor (curious) — the pet has an
	// inner life rather than a single resting face. Each beat holds for
	// POKE_HOLD_MS (the shared transient-reaction release above) and the
	// scheduler re-arms once `interaction` returns to null.
	useEffect(() => {
		if (mood !== "rest" || hovering || dragging || interaction !== null) return;
		const PEEK_MIN_MS = 12_000;
		const PEEK_VARIANCE_MS = 14_000;
		const timer = window.setTimeout(
			() => setInteraction(Math.random() < 0.5 ? "peek" : "curious"),
			PEEK_MIN_MS + Math.floor(Math.random() * PEEK_VARIANCE_MS),
		);
		return () => window.clearTimeout(timer);
	}, [mood, hovering, dragging, interaction]);

	// Light/dark scheme: mirror the main app's scheme (local pref +
	// system default); the main window's petActivity push overrides it.
	// Both paths re-derive the themed pet palette from the resolved
	// --accent (local tokens on first paint; the pushed accent wins once
	// the first petActivity lands).
	useEffect(() => {
		const doc = document.documentElement;
		const applyScheme = (): void => {
			applyOverlayTheme(doc, { applyPetPalette: true });
			const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			const prefOff = motionPushRef.current ?? motionIsOff(readMotionPreference());
			const off = prefOff || reduce;
			doc.classList.toggle(MOTION_CLASS, off);
			setMotionOff(off);
		};
		applyScheme();
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		const motionMq = window.matchMedia("(prefers-reduced-motion: reduce)");
		const onMq = (): void => applyScheme();
		mq.addEventListener("change", onMq);
		motionMq.addEventListener("change", applyScheme);
		return () => {
			mq.removeEventListener("change", onMq);
			motionMq.removeEventListener("change", applyScheme);
		};
	}, []);

	useEffect(() => {
		const onVis = (): void => setPageHidden(document.hidden);
		document.addEventListener("visibilitychange", onVis);
		return () => document.removeEventListener("visibilitychange", onVis);
	}, []);

	// Capsule state (W480): the style decides whether the window shows the
	// floating body or a pill; the pill expands its controls on hover / focus /
	// interaction and relaxes back to the resting pill when all of them end.
	const capsuleKind = companionCapsuleKindOf(capsuleStyle);
	const capsuleExpanded =
		capsuleKind !== null &&
		companionCapsuleExpanded({ hovering, near: petNear, composerOpen, windowFocused, dragging });
	/** W580: the composer has left the pill for the rounded-rectangle card. */
	const rectComposer = composerOpen && (composerWrapped || attachments.length > 0);

	// Report the interactive rect (pet or capsule pill + expanded controls)
	// whenever the layout changes. The MAIN process resizes this window's
	// click-through state; re-measure on window resize too. Capsule styles
	// report ONLY the visible pill at rest — the transparent room around it
	// stays click-through and passes clicks to the desktop. Re-runs on a style
	// or expansion change so the observers attach to the live DOM.
	useEffect(() => {
		if (!bridge?.setPetHitbox) return;
		let frame = 0;
		const schedule = (): void => {
			if (!frame) frame = requestAnimationFrame(report);
		};
		const report = (): void => {
			frame = 0;
			const capsuleMode = capsuleKind !== null;
			const petEl = document.querySelector<HTMLElement>(
				capsuleMode ? ".pet-window__capsule-pill" : ".pet-window__pet",
			);
			const badge = document.querySelector<HTMLElement>(".pet-window__badge");
			// Body-only rect (sprite, or the capsule pill): dock alignment snaps
			// the visible body flush to the edge, and the bubbles window anchors
			// its bottom edge to this rect's top.
			let petRect: { x: number; y: number; width: number; height: number } | null = null;
			if (petEl) {
				const r = petEl.getBoundingClientRect();
				if (r.width > 0 && r.height > 0) {
					petRect = {
						x: Math.round(r.left),
						y: Math.round(r.top),
						width: Math.round(r.width),
						height: Math.round(r.height),
					};
				}
			}
			const sameRect = (
				a: { x: number; y: number; width: number; height: number } | null,
				b: { x: number; y: number; width: number; height: number } | null,
			): boolean =>
				a === b ||
				(a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
			if (!sameRect(lastPetRectRef.current, petRect)) {
				lastPetRectRef.current = petRect;
				void bridge.setPetRect?.(petRect);
			}
			// Classic: the quick bar is part of the interactive surface in every
			// state (the collapsed sliver clicks to expand). Capsule styles: the
			// resting pill is the ONLY interactive area; the quick bar, hide
			// button and badge join the union only while expanded.
			const quickbar = document.querySelector<HTMLElement>(".pet-window__quickbar");
			const quickbarSlot = document.querySelector<HTMLElement>(".pet-window__quickbar-slot");
			const quickbarMenu = document.querySelector<HTMLElement>(".pet-window__quickbar-menu");
			const parts: Array<HTMLElement | null> = capsuleMode
				? [petEl, ...(capsuleExpanded ? [badge, quickbar] : [])]
				: rectComposer
					? [quickbar]
					: [petEl, badge, quickbar];
			const attachStatus = document.querySelector<HTMLElement>(".pet-window__quickbar-attach-status");
			const rects = [...parts, composerOpen ? quickbarMenu : null, attachStatus]
				.filter((el): el is HTMLElement => el !== null)
				.map(el => el.getBoundingClientRect());
			const rect = unionCompanionCapsuleRects(rects);
			if (!sameRect(lastPetHitboxRef.current, rect)) {
				lastPetHitboxRef.current = rect;
				void bridge.setPetHitbox?.(rect);
			}
			// W526/W568: shrink-wrap the transparent pet window to the capsule's
			// visible content (the main process anchors bottom-center and clamps
			// into the work area). Classic mode reports null → 320×290. Capsules
			// measure the reserved quick-bar slot (untransformed, present at rest)
			// plus an open composer menu so hover never resizes/ lifts the pill or
			// clips popovers.
			if (capsuleMode) {
				const toBox = (r: DOMRect | null | undefined) =>
					r && r.width > 0 && r.height > 0
						? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
						: null;
				const pillBox = petEl?.getBoundingClientRect() ?? null;
				const pill = toBox(pillBox);
				const slotBox = toBox((quickbarSlot ?? quickbar)?.getBoundingClientRect());
				// W573: measure the composer's target width (not the spring's
				// per-frame inline width) so opening/closing/attachments resize
				// the transparent window once. Hold the target through the close
				// spring until onDone, then shrink once to the resting pill.
				const sizingWidth = composerOpen ? composerTargetWidth : composerSizingWidth;
				let quickbarBox = slotBox;
				if (quickbarBox && pill && sizingWidth) {
					const centerX = pill.left + pill.width / 2;
					const left = centerX - sizingWidth / 2;
					quickbarBox = {
						...quickbarBox,
						left,
						right: left + sizingWidth,
						width: sizingWidth,
					};
				}
				// The popover animation scales/translates the menu; measuring its
				// transformed rect made the window chase every animation frame.
				// Read its untransformed layout size and anchor it to the slot.
				let popoverBox = null;
				if (composerOpen && quickbarMenu && slotBox) {
					const width = quickbarMenu.offsetWidth;
					const height = quickbarMenu.offsetHeight;
					if (width > 0 && height > 0) {
						const left = slotBox.left + quickbarMenu.offsetLeft;
						const bottom = slotBox.top - 6;
						const top = bottom - height;
						popoverBox = { left, top, right: left + width, bottom, width, height };
					}
				}
				if (pill) {
					const size = capsuleWindowSize({
						pill,
						quickbar: quickbarBox,
						badge: capsuleExpanded ? toBox(badge?.getBoundingClientRect()) : null,
						popover: popoverBox,
					});
					if (
						size &&
						(size.width !== lastWindowSizeRef.current?.width || size.height !== lastWindowSizeRef.current?.height)
					) {
						lastWindowSizeRef.current = size;
						void bridge.setPetWindowSize?.(size);
					}
				}
			} else if (lastWindowSizeRef.current !== null) {
				lastWindowSizeRef.current = null;
				void bridge.setPetWindowSize?.(null);
			}
			// ResizeObserver misses transform-only motion. Track the finite
			// entrance, hover and landing animations so the bubble anchor and the
			// native hitbox never retain the pre-animation position.
			if (petEl?.getAnimations().some(animation => animation.playState === "running")) schedule();
		};
		report();
		window.addEventListener("resize", schedule);
		const ro = new ResizeObserver(schedule);
		const observed = capsuleKind
			? document.querySelectorAll<HTMLElement>(
					".pet-window__capsule, .pet-window__capsule-pill, .pet-window__quickbar-slot, .pet-window__quickbar, .pet-window__quickbar-menu, .pet-window__badge, .gui-pet-capsule",
				)
			: document.querySelectorAll<HTMLElement>(".pet-window__pet, .pet-window__badge, .pet-window__quickbar");
		for (const el of observed) ro.observe(el);
		const motionEvents = [
			"animationstart",
			"animationend",
			"animationcancel",
			"transitionrun",
			"transitionend",
			"transitioncancel",
		] as const;
		for (const el of observed) {
			for (const type of motionEvents) el.addEventListener(type, schedule);
		}
		const mo = new MutationObserver(schedule);
		const root = document.getElementById("root");
		if (root) mo.observe(root, { childList: true, subtree: true });
		return () => {
			if (frame) cancelAnimationFrame(frame);
			window.removeEventListener("resize", schedule);
			for (const el of observed) {
				for (const type of motionEvents) el.removeEventListener(type, schedule);
			}
			ro.disconnect();
			mo.disconnect();
		};
	}, [
		capsuleKind,
		capsuleExpanded,
		composerOpen,
		attachments.length,
		quickMenuOpen,
		composerSizingWidth,
		rectComposer,
	]);

	// Mood transition micro-bump (BitFun's stage-bump): replay the one-shot
	// on the wrapper without remounting the sprite (which would restart the
	// frame cycle).
	useEffect(() => {
		const el = bumpRef.current;
		if (!el) return;
		el.classList.remove("gui-pet-bump");
		void el.offsetWidth; // force reflow so the class re-triggers
		el.classList.add("gui-pet-bump");
	}, []);

	// Petdex needs the wrapper squash because its frames cannot react. The
	// builtin already owns an interaction spring and a press deformation;
	// applying both would double its bounce.
	const squashRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (pet.kind !== "petdex" || !interaction || interaction === "dozing") return;
		const el = squashRef.current;
		if (!el) return;
		el.classList.remove("pet-window__squash");
		void el.offsetWidth;
		el.classList.add("pet-window__squash");
	}, [interaction, pet.kind]);

	const releaseGesture = (): void => {
		const now = performance.now();
		gestureRef.current = {
			pressed: false,
			dragging: false,
			vx: 0,
			vy: 0,
			at: now,
			releasedAt: now,
		};
	};

	const petIdentity = pet.kind === "petdex" ? pet.pkg.id : pet.id;
	// The renderer kind is the mechanism boundary. A selection change ends the
	// old mechanism's gesture before the other engine mounts: Petdex must not
	// inherit orb deformation, and the orb must not inherit a bitmap mirror,
	// walk row or pending window move. Display position remains independent.
	useEffect(() => {
		setDragging(false);
		setFlip(false);
		setAmbientMood(null);
		setAmbientAction(null);
		setCustomAction(null);
		setInteraction(null);
		const drag = dragRef.current;
		drag.pressed = false;
		drag.dragging = false;
		drag.dirAcc = 0;
		drag.moved = false;
		if (dragMoveRafRef.current !== null) cancelAnimationFrame(dragMoveRafRef.current);
		dragMoveRafRef.current = null;
		pendingMoveRef.current = null;
		releaseGesture();
		void bridge?.petDragEnd?.();
	}, [pet.kind, petIdentity]);

	const resetDrag = (): void => {
		if (!dragRef.current.pressed) return;
		dragRef.current.pressed = false;
		dragRef.current.dragging = false;
		releaseGesture();
		dragMoveRafRef.current = null;
		pendingMoveRef.current = null;
		if (dragging) {
			setDragging(false);
		}
		// Always disarm: a drag interrupted by lostpointercapture (e.g. the
		// click-through flip on Windows) must still release the main-process
		// arm, or the pet window stays interactive forever.
		void bridge?.petDragEnd?.();
	};

	// Window blur (focus lost mid-drag — e.g. clicking another app while
	// holding the pet): teardown identical to lostpointercapture, or the
	// main-process arm stays locked and the pointer stream is dropped.
	// Same teardown path as the other interrupters, and `moved` survives
	// resetDrag so an interrupted drag still counts as a drag, not a click.
	const resetDragRef = useRef(resetDrag);
	resetDragRef.current = resetDrag;
	useEffect(() => {
		const onBlur = (): void => resetDragRef.current();
		window.addEventListener("blur", onBlur);
		return () => window.removeEventListener("blur", onBlur);
	}, []);

	const onPointerDown = (e: ReactPointerEvent): void => {
		// Right-click opens the native context menu (onContextMenu) — it is
		// not a drag/click gesture and must not arm one (a right-click
		// would otherwise fire the deferred single-click action too).
		if (e.button !== 0) return;
		// A new gesture starts: any deferred single-click action from the
		// previous click is void — otherwise a click followed within the
		// double-click window by a drag would fire it mid-drag.
		if (clickTimerRef.current !== null) {
			window.clearTimeout(clickTimerRef.current);
			clickTimerRef.current = null;
		}
		// A gesture wakes the sleeper (and restarts the 60s timer via the
		// hover state this pointerdown is about to produce).
		setSleeping(false);
		// The first press startles and a quick follow-up delights. The builtin
		// keeps that expression during a drag; Petdex switches to its walk row.
		const now = performance.now();
		gestureRef.current = { pressed: true, dragging: false, vx: 0, vy: 0, at: now, releasedAt: null };
		const combo = now - lastPokeRef.current <= POKE_COMBO_MS;
		const nextPokes = combo ? Math.min(pokes + 1, 4) : 1;
		setPokes(nextPokes);
		lastPokeRef.current = now;
		setInteraction(nextPokes > 1 ? "delighted" : "startled");
		if (pokeTimerRef.current !== null) window.clearTimeout(pokeTimerRef.current);
		pokeTimerRef.current = window.setTimeout(() => setPokes(0), POKE_COMBO_MS);
		// Drag uses clientX/Y (window-relative logical pixels — unit-stable,
		// unlike screenX which flips between logical/physical across
		// down/move on macOS Retina). The main process converts to screen
		// coordinates with the window position; window moves cancel out.
		const s = dragRef.current;
		s.startX = e.clientX;
		s.startY = e.clientY;
		s.lastX = e.clientX;
		s.lastY = e.clientY;
		s.dragging = false;
		s.pressed = true;
		s.moved = false;
		e.currentTarget.setPointerCapture(e.pointerId);
		// Arm the click-through gate: from this point until pointerup the
		// window must stay interactive (the 120ms poll would otherwise flip
		// ignore and drop the pointer stream between down and first move).
		void bridge?.petDragArm?.();
	};
	const queueDragMove = (clientX: number, clientY: number): void => {
		pendingMoveRef.current = { clientX, clientY, screenX: window.screenX, screenY: window.screenY };
		if (dragMoveRafRef.current !== null) return;
		dragMoveRafRef.current = requestAnimationFrame(() => {
			dragMoveRafRef.current = null;
			const p = pendingMoveRef.current;
			pendingMoveRef.current = null;
			if (!p || !dragRef.current.dragging) return;
			void bridge?.movePetWindowByClient?.(p.clientX, p.clientY, p.screenX, p.screenY);
		});
	};

	const onPointerMove = (e: ReactPointerEvent): void => {
		// Ignore hover moves entirely — the window must never move unless a
		// pointer is actually down. Without this gate, a plain click (down
		// then up) leaves `startX` stale and any later hover move >8px
		// would arm `dragging` and drag the window.
		if (!dragRef.current.pressed) return;
		const s = dragRef.current;
		const dx = e.clientX - s.startX;
		const dy = e.clientY - s.startY;
		if (!s.dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
			s.dragging = true;
			s.moved = true;
			setDragging(true);
		}
		if (s.dragging) {
			const moveNow = performance.now();
			const moveDt = Math.max(8, moveNow - gestureRef.current.at);
			gestureRef.current = {
				pressed: true,
				dragging: true,
				vx: ((e.clientX - s.lastX) * 1000) / moveDt,
				vy: ((e.clientY - s.lastY) * 1000) / moveDt,
				at: moveNow,
				releasedAt: null,
			};
			if (pet.kind === "petdex") {
				// Only bitmap walk frames need directional mirroring.
				s.dirAcc += e.clientX - s.lastX;
				if (s.dirAcc > DIR_FLIP_THRESHOLD_PX) {
					setFlip(true);
					s.dirAcc = 0;
				} else if (s.dirAcc < -DIR_FLIP_THRESHOLD_PX) {
					setFlip(false);
					s.dirAcc = 0;
				}
			}
			queueDragMove(e.clientX, e.clientY);
			s.lastX = e.clientX;
			s.lastY = e.clientY;
		}
	};

	const onPointerUp = (e: ReactPointerEvent): void => {
		// Right button is the context menu gesture, never a click — without
		// this gate the pointerup falls through to the click/double-click
		// path and greets the pet alongside the native menu.
		if (e.button !== 0) return;
		const s = dragRef.current;
		s.pressed = false;
		s.dragging = false;
		releaseGesture();
		if (s.moved) {
			// A completed drag is a drag, never a click — the greeting must
			// not fire after moving the pet.
			s.moved = false;
			setDragging(false);
			void bridge?.petDragEnd?.();
			return;
		}
		// Click vs double-click: a double-click plays a random interaction
		// reaction from the full set (dozing excluded — waking up is the
		// drowse scheduler's job; never the same pick twice in a row). A
		// single click greets the pet and raises the main window (the old
		// bubble-panel popup is gone — the bubbles carry their own hover
		// actions now, 2026-09-21 user: 单击弹窗删除，改为前台显示客户端窗口).
		const now = Date.now();
		if (now - lastClickRef.current <= DOUBLE_CLICK_MS) {
			if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
			clickTimerRef.current = null;
			lastClickRef.current = 0;
			const packageActions = pet.kind === "petdex" && mood === "rest" ? spriteCustomActions(pet.pkg) : [];
			if (packageActions.length > 0) {
				const candidates = packageActions.filter(name => name !== lastCustomActionRef.current);
				const pool = candidates.length > 0 ? candidates : packageActions;
				const name = pool[Math.floor(Math.random() * pool.length)]!;
				lastCustomActionRef.current = name;
				actionNonceRef.current += 1;
				setCustomAction({ name, nonce: actionNonceRef.current });
				setInteraction(null);
			} else {
				const pick = randomCompanionInteraction(lastReactionRef.current, ["dozing"]);
				lastReactionRef.current = pick;
				setInteraction(pick);
			}
			// Disarm (no drag happened — pointer just went down and up).
			void bridge?.petDragEnd?.();
			return;
		}
		lastClickRef.current = now;
		// Defer the single-click action by the double-click window so a
		// double click never fires it — and so its greeting never flashes
		// before the random double-click pick takes over.
		clickTimerRef.current = window.setTimeout(() => {
			clickTimerRef.current = null;
			setInteraction("greeting");
			if (petClickPointRef.current && bridge?.openPointAndChat) {
				void bridge.openPointAndChat("pet");
			} else {
				void bridge?.focusMainWindow?.();
			}
			// Disarm after the click's pointer stream ends too.
			void bridge?.petDragEnd?.();
		}, DOUBLE_CLICK_MS + 20);
	};

	if (!enabled) return null;

	const petdexPointer = pet.kind === "petdex" && (dragging || hovering);
	const displayMood =
		pet.kind === "petdex" && dragging
			? "dragging"
			: pet.kind === "petdex" && hovering
				? "hover"
				: (ambientMood ?? mood);
	// Pointer rows belong to Petdex. The orb keeps its session direction and
	// composes pointer deformation on the independent gesture rig.
	const displayState = petdexPointer || ambientMood ? null : sessionState;
	// Package actions play only over a calm rest row. Pointer, sleep and live
	// session states keep their existing priority; a hidden one-shot resumes
	// when the pet returns to rest instead of replacing a more important row.
	const displayAction =
		pet.kind === "petdex" && !petdexPointer && !ambientMood && !sleeping && mood === "rest"
			? (customAction ?? ambientAction)
			: null;
	// Sleep owns the face. Petdex drag owns its walk row; the builtin keeps its
	// poke expression while the gesture rig carries the drag.
	const displayInteraction = (pet.kind === "petdex" && dragging) || sleeping ? null : interaction;
	const motionPaused = pageHidden || sleeping || motionOff;
	const daemonDown = connection === "closed";
	const artFrozen = motionPaused || (pet.kind === "petdex" && displayMood === "hover");
	// Explicit atlases own separate left/right rows. Mirroring those rows would
	// reverse the direction a second time; legacy sheets still need the mirror.
	const mirrored = pet.kind === "petdex" && ((flip && pet.pkg.format !== "atlas") || dockSide === "left");
	// The transition belongs to the brand sphere and to capsule chrome — an
	// imported spritesheet in classic keeps the instant swap.
	const petTransition = capsuleKind !== null || pet.kind === "builtin" ? transition : "idle";

	// Capsule name (Muse style): associated bot → preset → localized "Companion".
	const capsuleName = companionCapsuleDisplayName({
		pushedBotName: pushedBot?.name,
		bubbleBotName: bubbleBot?.name,
		approvalBotName: approvalBot?.name,
		sessions: activitySessions,
		presetName: companionPresetDisplayName(pet),
		genericName: t("settings.petCapsuleFallbackName"),
	});
	const quickbarActive = composerOpen || petNear || (capsuleKind !== null && capsuleExpanded);
	const quickbarButtonsActive = !composerOpen && (capsuleKind !== null ? capsuleExpanded : petNear);
	const hidePet = (): void => {
		void bridge?.petQuickCommand?.("hide-pet");
	};
	const badgeTitle =
		bubblesState.mode === "hidden"
			? t("settings.petBubblesShow")
			: bubblesState.mode === "expanded"
				? t("settings.petBubblesCollapse")
				: t("settings.petBubblesHide");

	return (
		<div
			className={`pet-window${dockSide ? ` pet-window--dock-${dockSide}` : ""}${capsuleKind ? ` pet-window--capsule pet-window--capsule--${capsuleKind}${capsuleExpanded ? " pet-window--capsule-expanded" : ""}${composerOpen ? " pet-window--capsule-composing" : ""}` : ""}${capsuleKind && composerOpen && attachments.length > 0 ? " pet-window--capsule-attachments" : ""}${!capsuleKind && rectComposer ? " pet-window--classic-rect-composer" : ""}`}
			data-pet-transition={petTransition}
			data-pet-capsule-style={capsuleStyle}
			data-pet-capsule-expanded={capsuleKind ? (capsuleExpanded ? "true" : "false") : undefined}
			data-pet-capsule-kind={capsuleKind ?? undefined}
		>
			{/* The stage shrink-wraps the sprite (or the capsule pill) so the
			 * single three-state control stays 8px beside the character / pill. */}
			<div className="pet-window__stage" style={{ "--gui-pet-window-scale": sizeScale } as CSSProperties}>
				{capsuleKind ? (
					<CompanionCapsuleWindow
						kind={capsuleKind}
						art={pet}
						name={capsuleName}
						body={petBody}
						bead={petBead}
						beadSize={petBeadSize}
						expanded={capsuleExpanded}
						hideLabel={t("settings.petCapsuleHide")}
						onHide={hidePet}
						mood={displayMood}
						state={displayState}
						interaction={displayInteraction}
						hovering={hovering}
						dragging={dragging}
						sleeping={sleeping}
						frozen={artFrozen}
						dictating={dictateSnapshot?.phase === "recording" || dictateSnapshot?.phase === "transcribing"}
						disconnected={daemonDown}
						hostSignals={hostSignals}
						gloss={decor.gloss}
						accessory={decor.accessory}
						badge={
							bubblesState.count > 0
								? {
										count: bubblesState.count,
										mode: bubblesState.mode,
										title: badgeTitle,
										onAdvance: () => void bridge?.bubblesAdvanceMode?.(),
									}
								: null
						}
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={onPointerUp}
						onPointerCancel={resetDrag}
						onLostPointerCapture={resetDrag}
						onContextMenu={e => {
							e.preventDefault();
							void bridge?.petContextMenu?.();
						}}
					/>
				) : (
					<>
						{bubblesState.count > 0 && (
							<button
								type="button"
								className={`pet-window__badge pet-window__badge--${bubblesState.mode}`}
								aria-label={
									bubblesState.mode === "hidden"
										? t("settings.petBubblesShow")
										: bubblesState.mode === "expanded"
											? t("settings.petBubblesCollapse")
											: t("settings.petBubblesHide")
								}
								title={
									bubblesState.mode === "hidden"
										? t("settings.petBubblesShow")
										: bubblesState.mode === "expanded"
											? t("settings.petBubblesCollapse")
											: t("settings.petBubblesHide")
								}
								onClick={() => void bridge?.bubblesAdvanceMode?.()}
							>
								{bubblesState.mode === "hidden" ? (bubblesState.count > 99 ? "99+" : bubblesState.count) : "⌃"}
							</button>
						)}
						<div
							ref={bumpRef}
							className={`pet-window__pet${sleeping ? " pet-window__pet--sleeping" : ""}`}
							onPointerDown={onPointerDown}
							onPointerMove={onPointerMove}
							onPointerUp={onPointerUp}
							onPointerCancel={resetDrag}
							onLostPointerCapture={resetDrag}
							// Hover is driven by the MAIN process (pet:hover): the
							// renderer's own pointerenter/leave fire spuriously on
							// click-through flips (the window stops/restarts
							// receiving mouse events), fighting the main push and
							// flickering the hover mood row. The main poll knows
							// the true cursor-vs-hitbox state.
							onContextMenu={e => {
								e.preventDefault();
								void bridge?.petContextMenu?.();
							}}
						>
							<div
								ref={squashRef}
								className={`pet-window__pet-flip${mirrored ? " pet-window__pet-flip--mirror" : ""}`}
							>
								<CompanionArt
									mood={displayMood}
									state={displayState}
									// The desktop pet is the largest host (104px box) —
									// every effect runs at full count here.
									tier="full"
									art={pet}
									/* The builtin SVG derives its own size from
									 * `--gui-pet-window-scale` (pet-window.css); this
									 * is the fallback box. The petdex sheets still need
									 * the real number, and `scale` is the user's size
									 * slider for both. */
									size={104}
									scale={sizeScale}
									gloss={decor.gloss}
									accessory={decor.accessory}
									body={petBody}
									bead={petBead}
									beadSize={petBeadSize}
									frozen={artFrozen}
									gazeRef={gazeRef}
									gestureRef={gestureRef}
									interaction={displayInteraction}
									hovering={hovering}
									dragging={dragging}
									sleeping={sleeping}
									dictating={
										dictateSnapshot?.phase === "recording" || dictateSnapshot?.phase === "transcribing"
									}
									disconnected={daemonDown}
									hostSignals={hostSignals}
									action={displayAction}
									direction={flip ? "right" : "left"}
									onActionEnd={() => {
										if (customAction) {
											setCustomAction(null);
											return;
										}
										if (ambientCompletionRef.current) ambientCompletionRef.current();
										else setAmbientAction(null);
									}}
								/>
							</div>
							<CompanionTransition phase={petTransition} />
							{sleeping && (
								// Sleep indicator (CSS-only): floats up from the
								// sprite's head, aria-hidden — purely decorative.
								<span className="pet-window__zzz" aria-hidden="true">
									z z z
								</span>
							)}
						</div>
					</>
				)}
				{connection && connection !== "open" && (
					<span className="pet-window__link" role="status">
						{connection === "connecting" || connection === "idle"
							? t("settings.petConnectionConnecting")
							: t("settings.petConnectionOffline")}
					</span>
				)}
				{/* Quick bar: one control in two shapes (see pet-window.css).
				 * Collapsed it is a thin sliver with no hit targets, so it
				 * cannot intercept the pet's own click/drag; expanded it is a
				 * row of 24px buttons. The expansion is driven by proximity,
				 * not by hover — see onPetProximity.
				 *
				 * The row and the composer are ONE surface: clicking 新聊天
				 * morphs this very element into a text field, driven by the
				 * JS spring (use-spring-size) so the shape change carries a
				 * real overshoot instead of a fitted bezier.
				 *
				 * Buttons keep their DOM order across both states: the row is
				 * laid out the same way in each, so nothing jumps when the
				 * shell resizes. Dividers are absolute so they never take a
				 * button's flex slot. */}
				{/* W568: the wrapper is display:contents in classic mode and the
				 * reserved slot below the pill in capsule modes, so the quick bar
				 * unfolds without changing layout height or lifting the pill. */}
				<div className="pet-window__quickbar-slot">
					<div
						ref={element => {
							quickbarRef(element);
							quickbarNodeRef.current = element;
						}}
						className={`pet-window__quickbar pet-window__quickbar--${composerOpen ? "composing" : capsuleKind ? (capsuleExpanded ? "expanded" : "capsule-rest") : petNear ? "expanded" : "collapsed"}${attachments.length > 0 ? " pet-window__quickbar--attachments" : ""}${composerOpen && (composerWrapped || attachments.length > 0) ? " pet-window__quickbar--composer-rect" : ""}${dragOverBar ? " pet-window__quickbar--drag-over" : ""}`}
						role={composerOpen ? undefined : "toolbar"}
						aria-label={t("settings.petQuickbarLabel")}
						aria-hidden={quickbarActive ? undefined : true}
						onPointerDown={e => e.stopPropagation()}
						// The collapsed sliver is the touch/keyboard affordance: a
						// click on it holds the bar open (proximity alone would
						// never fire for a tap), and leaving it with a mouse
						// releases the hold. Buttons inside stay inert while
						// collapsed (CSS), so this click can only be the sliver's.
						onClick={() => {
							if (!quickbarButtonsActive && !composerOpen) setQuickbarHeld(true);
						}}
						onPointerLeave={e => {
							if (e.pointerType === "mouse") setQuickbarHeld(false);
						}}
						onDragEnter={e => {
							if (!composerOpen) return;
							if ([...e.dataTransfer.items].some(item => item.kind === "file")) {
								e.preventDefault();
								dragDepthRef.current++;
								setDragOverBar(true);
							}
						}}
						onDragLeave={() => {
							dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
							if (dragDepthRef.current === 0) setDragOverBar(false);
						}}
						onDragOver={e => {
							if (!composerOpen) return;
							if ([...e.dataTransfer.items].some(item => item.kind === "file")) {
								e.preventDefault();
								e.dataTransfer.dropEffect = "copy";
							}
						}}
						onDrop={e => {
							dragDepthRef.current = 0;
							setDragOverBar(false);
							if (!composerOpen) return;
							const files = [...e.dataTransfer.files];
							if (files.length === 0) return;
							e.preventDefault();
							addFiles(files);
						}}
					>
						<input
							ref={imagePickerRef}
							type="file"
							accept="image/*"
							multiple
							hidden
							onChange={e => {
								const files = Array.from(e.currentTarget.files ?? []);
								e.currentTarget.value = "";
								pickingRef.current = false;
								addImageFiles(files);
								requestAnimationFrame(() => composerRef.current?.focus());
							}}
						/>
						<input
							ref={filePickerRef}
							type="file"
							multiple
							hidden
							onChange={e => {
								const files = Array.from(e.currentTarget.files ?? []);
								e.currentTarget.value = "";
								pickingRef.current = false;
								addFiles(files);
								requestAnimationFrame(() => composerRef.current?.focus());
							}}
						/>
						{attachError || attachPending ? (
							<span
								className={`pet-window__quickbar-attach-status${attachError ? " pet-window__quickbar-attach-status--error" : ""}`}
								role={attachError ? "alert" : "status"}
							>
								{attachError ?? t("settings.petQuickbarPreparingImages")}
							</span>
						) : null}
						{!composerOpen && (
							<>
								<button
									type="button"
									className="pet-window__quickbar-btn"
									aria-label={t("settings.petQuickbarNewChat")}
									title={t("settings.petQuickbarNewChat")}
									tabIndex={quickbarButtonsActive ? 0 : -1}
									onClick={() => openComposer()}
								>
									<MorphIcon icon={SquarePen} size={14} />
								</button>
								<span className="pet-window__quickbar-divider" aria-hidden="true" />
								<button
									type="button"
									className={`pet-window__quickbar-btn${voiceBusy ? " pet-window__quickbar-btn--busy" : ""}${voiceFailed ? " pet-window__quickbar-btn--failed" : ""}`}
									data-voice-state={voiceState}
									aria-label={voiceLabel}
									title={voiceLabel}
									tabIndex={quickbarButtonsActive ? 0 : -1}
									onClick={requestDictate}
								>
									<MorphIcon icon={AudioLines} size={14} />
								</button>
								<span className="pet-window__quickbar-divider" aria-hidden="true" />
								<button
									type="button"
									className="pet-window__quickbar-btn"
									aria-label={t("settings.petQuickbarOpen")}
									title={t("settings.petQuickbarOpen")}
									tabIndex={quickbarButtonsActive ? 0 : -1}
									onClick={() => void bridge?.petQuickCommand?.("open-app")}
								>
									<MorphIcon icon={AppWindow} size={14} />
								</button>
							</>
						)}
						{/* The composer is the SAME surface as the row — it appears
						 * where the buttons were, so the pill morphs into a field
						 * instead of a second panel opening next to it.
						 *
						 * The field keeps the composer grammar: add menu on the
						 * left (images, screenshot, voice, the main window), the
						 * field, and a send button on the right. Images and
						 * screenshots ride the message; files, sketches and
						 * plugins stay in the main composer where they have a
						 * picker and a place to land. */}
						{quickMenuOpen && composerOpen && (
							<div className="pet-window__quickbar-menu" role="menu" aria-label={t("settings.petQuickbarAdd")}>
								<button
									type="button"
									role="menuitem"
									className="pet-window__quickbar-menu-row"
									onClick={() => {
										setQuickMenuOpen(false);
										pickingRef.current = true;
										imagePickerRef.current?.click();
									}}
								>
									<MorphIcon icon={ImagePlus} size={13} />
									<span>{t("settings.petQuickbarAttachImage")}</span>
								</button>
								<button
									type="button"
									role="menuitem"
									className="pet-window__quickbar-menu-row"
									onClick={() => {
										setQuickMenuOpen(false);
										pickingRef.current = true;
										filePickerRef.current?.click();
									}}
								>
									<MorphIcon icon={FilePlus} size={13} />
									<span>{t("settings.petQuickbarAttachFile")}</span>
								</button>
								<button
									type="button"
									role="menuitem"
									className="pet-window__quickbar-menu-row"
									onClick={attachScreen}
								>
									<MorphIcon icon={Camera} size={13} />
									<span>{t("settings.petQuickbarCapture")}</span>
								</button>
								<button
									type="button"
									role="menuitem"
									className={`pet-window__quickbar-menu-row${voiceBusy ? " pet-window__quickbar-menu-row--busy" : ""}${voiceFailed ? " pet-window__quickbar-menu-row--failed" : ""}`}
									data-voice-state={voiceState}
									onClick={requestDictate}
								>
									<MorphIcon icon={AudioLines} size={13} />
									<span>{voiceLabel}</span>
								</button>
								<button
									type="button"
									role="menuitem"
									className="pet-window__quickbar-menu-row"
									onClick={() => {
										setQuickMenuOpen(false);
										void bridge?.petQuickCommand?.("open-app");
									}}
								>
									<MorphIcon icon={AppWindow} size={13} />
									<span>{t("settings.petQuickbarOpen")}</span>
								</button>
							</div>
						)}
						{composerOpen && (
							<div ref={composerBoxRef} className="pet-window__quickbar-composer">
								<button
									type="button"
									className="pet-window__quickbar-btn pet-window__quickbar-btn--lead"
									aria-label={t("settings.petQuickbarAdd")}
									title={t("settings.petQuickbarAdd")}
									aria-expanded={quickMenuOpen}
									aria-busy={attachPending}
									data-busy={attachPending ? "" : undefined}
									tabIndex={composerOpen ? 0 : -1}
									onClick={() => setQuickMenuOpen(open => !open)}
								>
									<MorphIcon icon={Plus} size={13} />
								</button>
								<div className="pet-window__quickbar-field">
									{attachments.length > 0 && (
										<div
											className="pet-window__quickbar-attachments"
											role="list"
											aria-label={t("settings.petQuickbarAttachments")}
										>
											{attachments.map(attachment => (
												<span
													key={attachment.id}
													className="pet-window__quickbar-attachment"
													role="listitem"
													title={attachment.name}
												>
													{attachment.kind === "image" && attachment.dataUrl ? (
														<img src={attachment.dataUrl} alt="" draggable={false} />
													) : (
														<span className="pet-window__quickbar-attachment-file" aria-hidden="true">
															<MorphIcon icon={FileText} size={11} />
														</span>
													)}
													<span className="pet-window__quickbar-attachment-name">{attachment.name}</span>
													<button
														type="button"
														className="pet-window__quickbar-attachment-remove"
														aria-label={t("settings.petQuickbarRemoveAttachment", {
															name: attachment.name,
														})}
														title={t("settings.petQuickbarRemoveAttachment", { name: attachment.name })}
														tabIndex={composerOpen ? 0 : -1}
														onClick={() => removeAttachment(attachment.id)}
													>
														<MorphIcon icon={X} size={9} />
													</button>
												</span>
											))}
										</div>
									)}
									<textarea
										ref={composerRef}
										className="pet-window__quickbar-input"
										rows={1}
										placeholder={attachments.length > 0 ? "" : t("settings.petQuickbarPlaceholder")}
										value={composerText}
										tabIndex={composerOpen ? 0 : -1}
										aria-label={t("settings.petQuickbarLabel")}
										onChange={e => setComposerText(e.target.value)}
										onPaste={e => {
											// A screenshot lives on the clipboard as an image; a plain
											// text input would otherwise silently ignore it.
											const files = Array.from(e.clipboardData?.items ?? [])
												.filter(item => item.kind === "file" && item.type.startsWith("image/"))
												.map(item => item.getAsFile())
												.filter((file): file is File => file !== null);
											if (files.length === 0) return;
											e.preventDefault();
											addImageFiles(files);
										}}
										onKeyDown={e => {
											if (e.key === "Enter") {
												// IME composition: Enter confirms the candidate —
												// never submit mid-composition (229 = legacy
												// IME processing keyCode, still emitted by some IMEs).
												if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
												// Shift+Enter inserts a newline; the textarea grows
												// and the quick bar expands inside its reserved slot.
												if (e.shiftKey) return;
												e.preventDefault();
												submitComposer();
											} else if (e.key === "Escape") {
												e.preventDefault();
												if (quickMenuOpen) setQuickMenuOpen(false);
												else closeComposer();
											}
										}}
									/>
								</div>
								<button
									type="button"
									className="pet-window__quickbar-btn pet-window__quickbar-btn--send"
									aria-label={t("settings.petQuickbarSend")}
									title={t("settings.petQuickbarSend")}
									tabIndex={composerOpen ? 0 : -1}
									disabled={!composerText.trim() || attachPending}
									onClick={() => submitComposer()}
								>
									<MorphIcon icon={ArrowUp} size={13} />
								</button>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

// Platform-aware overlays must not activate the opaque workspace backdrop.
document.documentElement.dataset.transparentWindow = "true";
initTooltips();

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<PetApp />
	</StrictMode>,
);
