/**
 * Companion bubbles (companion-bubbles.tsx) — the pet's activity/message cards.
 *
 * Window hosting history: dedicated bubble window (双窗口) → merged into
 * the pet window (single window, 2026-09-16) → SPLIT BACK OUT into
 * bubbles.html (2026-09-21, user: 气泡应该和桌宠分开窗口). The merged
 * single-window absolute positioning is what made the bubbles clip at the
 * screen edge and overlap the main window: the stack grew the pet window
 * upward from its bottom-anchored rect with no work-area awareness, and
 * the 320px-wide window's left:50% centre often landed the stack over the
 * app window. The split window is sized to its content, pinned above the
 * sprite with proper work-area clamping, and hidden when empty.
 *
 * 2026-09-21 redesign (kimi-work bubble parity, user review screenshots):
 *  - the single-click interaction PANEL is gone (user: 单击弹窗删除) — a
 *    single click on the pet greets it and raises the main window instead;
 *    everything the panel did now lives on the bubbles themselves
 *  - hovering a bubble reveals its quick actions: ✓ confirm (approval →
 *    批准, finished session cards → 已读), ✗ deny on approval bubbles, and
 *    💬 回复 on session bubbles — the reply button expands an inline input
 *    that sends via petReply (no panel hop)
 *
 * Session cards are authoritative: the main window pushes working and unread
 * main sessions. A stacked card with multiple items expands first; an expanded
 * card opens its session and leaves the list expanded. Quick actions, inline
 * replies and approvals stay on the cards. Dismissal never marks a session read.
 *
 * One pet-side control advances expanded → stacked → count → stacked. Count
 * mode hides this window; it never marks sessions read. Expanded mode has only
 * a small clear-all control above the list.
 *
 * The standalone window is content-sized. The renderer reports content bounds,
 * interactive bounds (including overhanging controls) and occupancy. Count mode
 * and an empty stack both hide the window. The main process pins its bottom 8px
 * above the sprite and follows every pet move.
 */

import { motionDisabled, setLocale, t } from "@musepi/client-core";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import {
	type CompanionActivity,
	type CompanionBotIdentity,
	type CompanionSessionCard,
	type SpriteBubbleTheme,
	spriteBubbleTheme,
} from "@musepi/client-core/src/lib/companion";
import { readVersionedOneOf } from "@musepi/client-core/src/lib/storage-keys";
import { THEME_KEY } from "@musepi/client-core/src/lib/theme";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Reveal } from "@musepi/client-ui-primitives";
import { ArrowUp, ArrowUpRight, Check, MessageSquare, Square, X } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type CSSProperties, isValidElement, type ReactNode, useEffect, useRef, useState } from "react";
import { motionIsOff, rootMotionIsOff } from "./lib/motion-pref";

interface CompanionBubblesBridge {
	onPetActivity?(cb: (payload: CompanionActivity) => void): () => void;
	/** A global approval hotkey (Ctrl/Cmd+Shift+Y / N) decided a request —
	 *  drop the bubble. */
	onPetApprovalResolved?(cb: (payload: { requestId: string; approved: boolean }) => void): () => void;
	petReply?(text: string, sessionId?: string): Promise<unknown>;
	petApprove?(requestId: string, approved: boolean): Promise<unknown>;
	petAskAnswer?(requestId: string, answer: string | null): Promise<unknown>;
	/** ■ on a working session card → abort that session (main window owns
	 *  the RPC; fires session.abort on the target session). */
	petStopSession?(sessionId: string): Promise<unknown>;
	focusMainWindow?(): Promise<unknown>;
	petOpenSession?(sessionId: string): Promise<unknown>;
	/** ✓ on a finished session card → clear its unread state in the main window. */
	petMarkRead?(sessionId: string): Promise<unknown>;
	/** Report the content size the window must take (CSS px). The main
	 *  process sizes the bubbles window to exactly this. */
	setBubblesContentSize?(size: { width: number; height: number }): Promise<unknown>;
	/** Report whether any bubble is showing — empty stack hides the
	 *  window entirely. */
	setBubblesVisible?(visible: boolean): Promise<unknown>;
	/** Mirror the collapse mode + live item count to the pet-side control. */
	bubblesSetMode?(mode: "expanded" | "stacked" | "hidden", count: number): Promise<unknown>;
	/** The pet-side control requested expanded → stacked → hidden → stacked. */
	onBubblesAdvance?(cb: () => void): () => void;
	/** Report the interactive card union (window-relative CSS px) — the
	 *  main process keeps the transparent padding ring click-through. */
	setBubblesHitbox?(rect: { x: number; y: number; width: number; height: number } | null): Promise<unknown>;
	/** Ask the main window to re-push its latest pet state (on mount — the
	 *  push also carries the active pet descriptor, which this window
	 *  cannot read from localStorage under file://). */
	requestPetState?(): Promise<unknown>;
}

const BUBBLE_MS = 8000;
const MAX_VISIBLE_BUBBLES = 5;
/** Exit budget. Must cover the longest exit animation in pet-window.css
 *  (`--duration-settle` 200ms + the largest stagger delay). The node stays
 *  mounted with `data-exiting` for exactly this long, then is removed — a
 *  list re-render that drops it first can never show an exit at all. */
const BUBBLE_EXIT_MS = 220;
/** Entrance stagger. The first card starts almost immediately and each
 *  following one trails by a fixed step, so a stack that arrives together
 *  reads as arriving in order rather than as one flash. */
const BUBBLE_STAGGER_MS = 48;
const BUBBLE_STAGGER_BASE_MS = 32;
/** Beyond this many cards the trailing delay stops growing: a long list
 *  would otherwise hold its last card invisible for most of a second. */
const BUBBLE_STAGGER_MAX = 4;

/** Stack collapse state (kimi-work parity): the full list, the single
 *  stacked card, or fully hidden behind a count badge by the pet. */
type StackMode = "expanded" | "stacked" | "hidden";

interface Bubble {
	id: number;
	kind: string;
	text: string;
	/** Session this notification belongs to — click opens it directly and
	 *  回复 routes to it. */
	sessionId?: string;
	/** Tool-approval or AskCard request — ✓/✗ on the hover actions decide it. */
	requestId?: string;
	/** AskCard request. Select options answer in place; other modes open the session. */
	ask?: boolean;
	askMode?: "select" | "input" | "dialog";
	options?: string[] | null;
	/** The bot that produced this notification, when the session is a bot
	 *  chat (stamped by the main window from the session's agentRole). */
	bot?: CompanionBotIdentity;
	visible: string;
}

/** The face ids this build draws — the same table the main window's bot
 *  surfaces read, so a bot's chosen face means the same thing in the bubble
 *  window. */
const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/** The bot's own face + tinted display name, above a card's message content.
 *  Reads `CompanionBotIdentity` exactly as the main window pushes it; the
 *  name wears the bot's configured colour (absent → default text colour) so
 *  cards from different bots are told apart at a glance. */
function BotSender({ bot }: { bot: CompanionBotIdentity }): ReactNode {
	const face = botFace(bot, FACE_IDS);
	return (
		<div className="pet-bubble__sender" data-bot-id={bot.id}>
			<span className="pet-bubble__sender-face" aria-hidden="true">
				<AgentAvatar
					state="listening"
					size={18}
					preset={face.preset}
					seed={face.seed}
					style={face.style}
					tint={bot.color}
					photoSrc={bot.photoSrc}
				/>
			</span>
			<span
				className="pet-bubble__sender-name"
				style={bot.color ? ({ color: bot.color } as CSSProperties) : undefined}
			>
				{bot.name}
			</span>
		</div>
	);
}

/** Remember dismissal per activity revision, not only per phase. A later turn
 *  must be able to surface the same session again. */
function sessionActivityKey(card: CompanionSessionCard): string {
	const revision = card.activityKey?.trim();
	if (revision) return ["revision", card.sessionId, revision].join("\0");
	return ["legacy", card.sessionId, card.title, card.phase, card.statusText, card.replyPreview ?? ""].join("\0");
}

/** Short tag shown on each notification card so the four notification
 *  kinds are distinguishable at a glance. Session CARDS don't need a tag —
 *  their title row identifies them. Unknown kinds get no tag rather than a
 *  misleading one: the daemon may add kinds before this window learns
 *  about them. */
function bubbleKindLabel(kind: string): string | null {
	switch (kind) {
		case "completed":
			return t("settings.petBubbleKindCompleted");
		case "error":
			return t("settings.petBubbleKindError");
		case "question":
			return t("settings.petBubbleKindQuestion");
		case "subtask":
			return t("settings.petBubbleKindSubtask");
		default:
			return null;
	}
}

export function CompanionBubbles(): ReactNode {
	// Transient + approval notifications (session-scoped completion/error
	// pushes are superseded by the authoritative session cards).
	const [bubbles, setBubbles] = useState<Bubble[]>([]);
	// Keys currently playing their exit. A dismissal marks the key here,
	// leaves the node mounted so the CSS animation can run, and removes it
	// after BUBBLE_EXIT_MS. Removal is centralized so every path (auto-
	// dismiss, ✓, ✗, clear-all, main-window-driven) gets the same exit.
	const [exiting, setExiting] = useState<ReadonlySet<string>>(() => new Set());
	/** The same set, readable from the long-lived IPC subscription. */
	const exitingRef = useRef<ReadonlySet<string>>(exiting);
	const exitTimersRef = useRef<Map<string, number>>(new Map());
	/** Latest lists for the long-lived IPC subscriptions (they are registered
	 *  once, so a direct state read would be the mount-time snapshot). */
	const cardsRef = useRef<CompanionSessionCard[]>([]);
	const bubblesRef = useRef<Bubble[]>([]);
	/** Set once exitItems exists — the subscriptions above are declared before
	 *  it and call through the ref. */
	const exitItemsRef = useRef<(keys: string[]) => void>(() => {});
	// Authoritative session cards pushed by the main window (working +
	// unread finished sessions).
	const [cards, setCards] = useState<CompanionSessionCard[]>([]);
	// Optional package palette. Invalid or low-contrast values resolve to null,
	// which leaves every package CSS variable unset and preserves the glass UI.
	const [packageTheme, setPackageTheme] = useState<SpriteBubbleTheme | null>(null);
	// iOS Notification-Center style collapse: stacked shows the top card +
	// "N more" chip; expanded the full list; hidden only the count badge.
	const [stackMode, setStackMode] = useState<StackMode>("stacked");
	// Size morph between collapse states: capture the old size on switch,
	// render the new view locked to that size, then transition (spring).
	const [stackMorph, setStackMorph] = useState<{ from: { width: number; height: number } } | null>(null);
	const stackRef = useRef<HTMLDivElement | null>(null);
	const reportContentSizeRef = useRef<(() => void) | null>(null);
	// Dismissals and notifications are scoped to an activity revision. A poll
	// with the same snapshot cannot undo the user's action; a new turn can.
	const hiddenSessionsRef = useRef<Map<string, string>>(new Map());
	const notifiedSessionsRef = useRef<Map<string, { activityKey: string; kinds: Set<string> }>>(new Map());
	const dismissedRequestIdsRef = useRef<Set<string>>(new Set());
	const notifiedRequestIdsRef = useRef<Set<string>>(new Set());
	// The newest actionable notification moves to the front once. Ordinary
	// polls retain the existing order instead of repeatedly stealing priority.
	const priorityItemRef = useRef<string | null>(null);
	const nextBubbleIdRef = useRef(1);
	// Inline reply: which card/bubble's input is open (null = none). Keys:
	// `c:<sessionId>` for session cards, `b:<bubble id>` for bubbles.
	const [replyFor, setReplyFor] = useState<string | null>(null);
	const [replyText, setReplyText] = useState("");
	const [sending, setSending] = useState(false);
	// Reply rows stay mounted so their height can animate; autoFocus would
	// claim every mounted row, so focus follows the row that just opened.
	useEffect(() => {
		if (!replyFor) return;
		document.querySelector<HTMLInputElement>(".pet-bubble__reply-wrap--open .pet-bubble__reply-input")?.focus();
	}, [replyFor]);
	const bridge = (window as unknown as { electronAPI?: CompanionBubblesBridge }).electronAPI;

	// ── Exit choreography ─────────────────────────────────────────────────
	/** Remove the items behind `keys` from both lists. Keys are render keys
	 *  (`c:<sessionId>` / `b:<id>`), so one sweep covers whichever list owns
	 *  the item. */
	const dropKeys = (keys: ReadonlySet<string>): void => {
		setCards(prev =>
			prev.some(c => keys.has(`c:${c.sessionId}`)) ? prev.filter(c => !keys.has(`c:${c.sessionId}`)) : prev,
		);
		setBubbles(prev => (prev.some(b => keys.has(`b:${b.id}`)) ? prev.filter(b => !keys.has(`b:${b.id}`)) : prev));
	};

	/** Mark items as exiting and remove them once their animation has played.
	 *  The caller has already applied whatever the dismissal implies (read
	 *  state, approval decision) — this only owns the visual removal. */
	const exitItems = (keys: string[]): void => {
		if (keys.length === 0) return;
		const set = new Set(keys);
		if (motionDisabled()) {
			dropKeys(set);
			return;
		}
		// The ref is updated SYNCHRONOUSLY, not inside the state updater:
		// an updater runs during the render phase, so a ref written there
		// would still be stale when the same tick's list replacement reads
		// it — and the cards playing their exit would be unmounted mid-
		// animation.
		const nextExiting = new Set(exitingRef.current);
		for (const key of keys) nextExiting.add(key);
		exitingRef.current = nextExiting;
		setExiting(nextExiting);
		// One timer per batch: every key in this call exits together, so the
		// list is swept once instead of once per key.
		const timer = window.setTimeout(() => {
			dropKeys(set);
			const remaining = new Set(exitingRef.current);
			let changed = false;
			for (const key of keys) {
				if (remaining.delete(key)) changed = true;
			}
			if (changed) {
				exitingRef.current = remaining;
				setExiting(remaining);
			}
		}, BUBBLE_EXIT_MS);
		exitTimersRef.current.set(keys.join("\n"), timer);
	};
	exitItemsRef.current = exitItems;

	// Keep the subscription-facing snapshots current. The IPC effects above
	// register once, so they read through these refs instead of their
	// mount-time closure.
	useEffect(() => {
		cardsRef.current = cards;
	}, [cards]);
	useEffect(() => {
		bubblesRef.current = bubbles;
	}, [bubbles]);

	// Timers outlive a single render but never the window; clear them so a
	// teardown cannot fire a state update into an unmounted root.
	useEffect(() => {
		const timers = exitTimersRef.current;
		return () => {
			for (const timer of timers.values()) window.clearTimeout(timer);
			timers.clear();
		};
	}, []);

	// ── Entrance stagger ──────────────────────────────────────────────────
	// Only keys first seen in this mount get a delay; a re-render must not
	// replay the entrance on cards that are already on screen.
	const seenKeysRef = useRef<Set<string>>(new Set());
	const [staggerDelays, setStaggerDelays] = useState<ReadonlyMap<string, number>>(() => new Map());

	const cardKeys = cards.map(c => `c:${c.sessionId}`);
	const bubbleKeys = bubbles.map(b => `b:${b.id}`);
	const renderKeys = [...cardKeys, ...bubbleKeys].join("\n");

	useEffect(() => {
		const keys = renderKeys ? renderKeys.split("\n") : [];
		const seen = seenKeysRef.current;
		const fresh = keys.filter(key => !seen.has(key));
		if (fresh.length === 0) return;
		for (const key of keys) seen.add(key);
		// Forget keys that left the list so a returning session re-enters.
		for (const key of seen) if (!keys.includes(key)) seen.delete(key);
		setStaggerDelays(prev => {
			const next = new Map(prev);
			// Delay is assigned by order among the items appearing together,
			// capped so a long list does not leave its tail blank.
			fresh.forEach((key, index) => {
				next.set(key, Math.min(index, BUBBLE_STAGGER_MAX) * BUBBLE_STAGGER_MS + BUBBLE_STAGGER_BASE_MS);
			});
			return next;
		});
	}, [renderKeys]);

	// pet:activity — session cards, bubbles, approvals, theme/locale push.
	useEffect(() => {
		const promote = (key: string): void => {
			priorityItemRef.current = key;
			// A genuinely new notification leaves count mode, but an unchanged
			// polling snapshot never reopens cards the user hid.
			setStackMode(current => (current === "hidden" ? "stacked" : current));
		};
		const off = bridge?.onPetActivity?.(payload => {
			if (payload.pet) {
				setPackageTheme(payload.pet.kind === "petdex" ? spriteBubbleTheme(payload.pet.pkg) : null);
			}
			if (Array.isArray(payload.sessions)) {
				const hidden = hiddenSessionsRef.current;
				for (const card of payload.sessions) {
					const kind = card.phase === "working" ? null : card.phase;
					if (!kind) continue;
					const activityKey = sessionActivityKey(card);
					let notified = notifiedSessionsRef.current.get(card.sessionId);
					if (!notified || notified.activityKey !== activityKey) {
						notified = { activityKey, kinds: new Set() };
						notifiedSessionsRef.current.set(card.sessionId, notified);
					}
					if (!notified.kinds.has(kind)) {
						notified.kinds.add(kind);
						if (hidden.get(card.sessionId) !== activityKey) promote(`c:${card.sessionId}`);
					}
				}
				// Authoritative list — replace wholesale. Dismissal memory is
				// keyed by activity revision so a later turn can reappear.
				//
				// Cards that are PLAYING THEIR EXIT are carried over: the
				// authoritative list knows nothing about them, and
				// replacing the array outright would unmount them mid-
				// animation — the exit would be cut off the moment a new
				// activity arrived.
				setCards(prev => {
					// The sessions were captured above, outside the updater —
					// TypeScript cannot narrow `payload.sessions` inside a
					// closure, and the array is the same one either way.
					const sessions = payload.sessions ?? [];
					const next = sessions.filter(card => {
						const activityKey = sessionActivityKey(card);
						const dismissed = hidden.get(card.sessionId);
						if (dismissed === activityKey) return false;
						if (dismissed) hidden.delete(card.sessionId);
						return true;
					});
					const leaving = prev.filter(
						card =>
							exitingRef.current.has(`c:${card.sessionId}`) && !next.some(c => c.sessionId === card.sessionId),
					);
					return leaving.length > 0 ? [...next, ...leaving] : next;
				});
			}
			if (payload.ask?.requestId) {
				const ask = payload.ask;
				const { requestId } = ask;
				if (!dismissedRequestIdsRef.current.has(requestId) && !notifiedRequestIdsRef.current.has(requestId)) {
					notifiedRequestIdsRef.current.add(requestId);
					const id = nextBubbleIdRef.current++;
					promote(`b:${id}`);
					setBubbles(prev =>
						prev.some(b => b.requestId === requestId)
							? prev
							: [
									...prev,
									{
										id,
										kind: "question",
										text: t("settings.petAskWithTitle", { title: ask.title }),
										requestId,
										sessionId: ask.sessionId,
										bot: ask.bot,
										ask: true,
										askMode: ask.mode,
										options: ask.options,
										visible: "",
									},
								].slice(-MAX_VISIBLE_BUBBLES),
					);
				}
			}
			if (typeof payload.dismissAsk === "string" && payload.dismissAsk) {
				const requestId = payload.dismissAsk;
				dismissedRequestIdsRef.current.add(requestId);
				const ids = bubblesRef.current.filter(b => b.requestId === requestId).map(b => b.id);
				if (ids.length > 0) exitItemsRef.current(ids.map(id => `b:${id}`));
			}
			if (payload.approval?.requestId) {
				const approval = payload.approval;
				const { requestId } = approval;
				if (!dismissedRequestIdsRef.current.has(requestId) && !notifiedRequestIdsRef.current.has(requestId)) {
					notifiedRequestIdsRef.current.add(requestId);
					const id = nextBubbleIdRef.current++;
					promote(`b:${id}`);
					setBubbles(prev =>
						prev.some(b => b.requestId === requestId)
							? prev
							: [
									...prev,
									{
										id,
										kind: "question",
										text: t("settings.petApprovalWithTool", { tool: approval.tool }),
										requestId,
										bot: approval.bot,
										visible: "",
									},
								].slice(-MAX_VISIBLE_BUBBLES),
					);
				}
			}
			if (payload.bubble?.text) {
				const bubble = payload.bubble;
				// Session-scoped completion/error pushes are OWNED by the
				// authoritative session cards — skip them here so a
				// background session never double-notifies.
				const superseded = !!bubble.sessionId && (bubble.kind === "completed" || bubble.kind === "error");
				const dismissedRequest = !!bubble.requestId && dismissedRequestIdsRef.current.has(bubble.requestId);
				if (!superseded && !dismissedRequest) {
					const newRequest = !!bubble.requestId && !notifiedRequestIdsRef.current.has(bubble.requestId);
					if (bubble.requestId && newRequest) notifiedRequestIdsRef.current.add(bubble.requestId);
					const id = nextBubbleIdRef.current++;
					const actionable = bubble.kind === "question" || bubble.kind === "error" || bubble.kind === "completed";
					if (actionable && (!bubble.requestId || newRequest)) promote(`b:${id}`);
					setBubbles(prev => {
						const next = bubble.sessionId
							? // Replace the prior bubble for this session — each session
								// shows only its latest transient note, not an ever-growing
								// stack. Session-less bubbles still append.
								prev.some(b => b.sessionId === bubble.sessionId)
								? prev.map(b =>
										b.sessionId === bubble.sessionId
											? {
													id,
													kind: bubble.kind,
													text: bubble.text,
													sessionId: bubble.sessionId,
													requestId: bubble.requestId,
													bot: bubble.bot,
													visible: "",
												}
											: b,
									)
								: [
										...prev,
										{
											id,
											kind: bubble.kind,
											text: bubble.text,
											sessionId: bubble.sessionId,
											requestId: bubble.requestId,
											bot: bubble.bot,
											visible: "",
										},
									]
							: [
									...prev,
									{
										id,
										kind: bubble.kind,
										text: bubble.text,
										sessionId: bubble.sessionId,
										requestId: bubble.requestId,
										bot: bubble.bot,
										visible: "",
									},
								];
						return next.length > MAX_VISIBLE_BUBBLES ? next.slice(next.length - MAX_VISIBLE_BUBBLES) : next;
					});
					// Transient bubbles auto-dismiss; question bubbles persist
					// until decided (completion/error live on the cards now).
					if (bubble.kind !== "question") {
						window.setTimeout(() => {
							exitItemsRef.current([`b:${id}`]);
						}, BUBBLE_MS);
					}
				}
			}
			if (typeof payload.locale === "string") setLocale(payload.locale);
			// Opening or acknowledging in the main window removes its cards.
			// Unrelated local dismissals remain suppressed.
			if (Array.isArray(payload.dismissSessions) && payload.dismissSessions.length > 0) {
				const ids = new Set(payload.dismissSessions);
				const keys = [
					...cardsRef.current.filter(c => ids.has(c.sessionId)).map(c => `c:${c.sessionId}`),
					...bubblesRef.current.filter(b => b.sessionId && ids.has(b.sessionId)).map(b => `b:${b.id}`),
				];
				if (keys.length > 0) {
					// Exits first, removal after the animation — the main window
					// already dropped these from its own view.
					for (const key of keys) {
						if (key.startsWith("b:")) {
							const id = Number(key.slice(2));
							const bubble = bubblesRef.current.find(b => b.id === id);
							if (bubble?.requestId) dismissedRequestIdsRef.current.add(bubble.requestId);
						}
					}
					exitItemsRef.current(keys);
				}
			}
			if (payload.theme === "light" || payload.theme === "dark") {
				document.documentElement.dataset.theme = payload.theme;
				document.documentElement.dataset.colorScheme = payload.theme;
				document.documentElement.style.colorScheme = payload.theme;
			}
			if (typeof payload.accent === "string" && payload.accent) {
				document.documentElement.style.setProperty("--accent", payload.accent);
			}
			if (payload.motion === "full" || payload.motion === "reduced" || payload.motion === "off") {
				document.documentElement.classList.toggle("gui-motion-off", payload.motion !== "full");
			}
		});
		// Ask the main window for the latest state — it re-pushes mood,
		// theme AND the active pet descriptor (this window's localStorage
		// carries no petdex state under file://).
		void bridge?.requestPetState?.();
		return off;
	}, []);

	// A global hotkey (Ctrl/Cmd+Shift+Y / N) decided a request — drop the
	// bubble (the main window was already told via pet:command).
	useEffect(() => {
		return bridge?.onPetApprovalResolved?.(({ requestId }) => {
			const ids = bubblesRef.current.filter(b => b.requestId === requestId).map(b => b.id);
			if (ids.length > 0) dismissedRequestIdsRef.current.add(requestId);
			exitItemsRef.current(ids.map(id => `b:${id}`));
		});
	}, []);

	// Mirror theme and the application's motion preference into this window.
	useEffect(() => {
		const doc = document.documentElement;
		const applyScheme = (): void => {
			let pref: "system" | "light" | "dark" = "system";
			// Off if EITHER the shared preference says so or the root already
			// carries the class: the class is what every stylesheet gates on, so
			// following it cannot drift from what is on screen.
			const motionOff = rootMotionIsOff() || motionIsOff();
			try {
				const v = readVersionedOneOf(THEME_KEY, ["system", "light", "dark"] as const);
				if (v !== null) pref = v;
			} catch {
				/* storage unavailable — follow the system */
			}
			const resolved =
				pref === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : pref;
			doc.dataset.theme = resolved;
			doc.dataset.colorScheme = resolved;
			doc.style.colorScheme = resolved;
			doc.classList.toggle("gui-motion-off", motionOff);
		};
		applyScheme();
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		const onMq = (): void => {
			try {
				if ((readVersionedOneOf(THEME_KEY, ["system", "light", "dark"] as const) ?? "system") === "system") {
					applyScheme();
				}
			} catch {
				applyScheme();
			}
		};
		const onStorage = (event: StorageEvent): void => {
			if (event.key === "musepi-gui-motion" || event.key === THEME_KEY.key) applyScheme();
		};
		mq.addEventListener("change", onMq);
		window.addEventListener("storage", onStorage);
		return () => {
			mq.removeEventListener("change", onMq);
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	// Typewriter reveal for notification bubbles. Reduced motion shows the
	// complete message immediately instead of animating each character.
	useEffect(() => {
		if (bubbles.length === 0 || bubbles.every(b => b.visible === b.text)) return;
		if (motionDisabled()) {
			setBubbles(prev => prev.map(b => (b.visible === b.text ? b : { ...b, visible: b.text })));
			return;
		}
		const timer = window.setInterval(() => {
			setBubbles(prev => {
				let changed = false;
				const next = prev.map(b => {
					if (b.visible === b.text) return b;
					const gap = b.text.length - b.visible.length;
					const step = Math.max(1, Math.floor(gap / 6));
					changed = true;
					return { ...b, visible: b.text.slice(0, b.visible.length + step) };
				});
				return changed ? next : prev;
			});
		}, 28);
		return () => window.clearInterval(timer);
	}, [bubbles]);

	// Measure the painted stack and its visible controls. The pet-side
	// control lives in another window. Entrance transforms can push a
	// button past the stack box, so the native window follows that union.
	// The morph effect reuses this report every frame and after unlocking.
	// The stack first appears after an activity push, so every instance is
	// observed the moment it is found: a layout-only change (hover, reply row
	// height) must still reach the native window or the card overflows the
	// transparent window's top edge.
	useEffect(() => {
		if (!bridge?.setBubblesContentSize) return;
		const MEASURED = ".pet-bubbles";
		const observed = new Set<HTMLElement>();
		const awaitingEnd = new Set<HTMLElement>();
		let observer: ResizeObserver | null = null;
		const observe = (): void => {
			for (const el of document.querySelectorAll<HTMLElement>(MEASURED)) {
				if (observed.has(el)) continue;
				observed.add(el);
				observer?.observe(el);
			}
		};
		const report = (): void => {
			observe();
			const bodyStyle = getComputedStyle(document.body);
			const padTop = parseFloat(bodyStyle.paddingTop);
			const padBottom = parseFloat(bodyStyle.paddingBottom);
			let top = Infinity;
			let left = Infinity;
			let right = -Infinity;
			let bottom = -Infinity;
			const include = (el: HTMLElement): void => {
				const r = el.getBoundingClientRect();
				if (r.width <= 0 || r.height <= 0) return;
				top = Math.min(top, r.top);
				left = Math.min(left, r.left);
				right = Math.max(right, r.right);
				bottom = Math.max(bottom, r.bottom);
			};
			for (const el of document.querySelectorAll<HTMLElement>(MEASURED)) {
				include(el);
				const animating =
					typeof el.getAnimations === "function" &&
					el.getAnimations({ subtree: true }).some(a => a.playState === "running");
				if (animating && !awaitingEnd.has(el)) {
					awaitingEnd.add(el);
					const settle = (): void => {
						awaitingEnd.delete(el);
						report();
					};
					el.addEventListener("animationend", settle, { once: true });
					el.addEventListener("transitionend", settle, { once: true });
				}
			}
			for (const el of document.querySelectorAll<HTMLElement>(
				".pet-bubble button, .pet-bubbles__clear, .pet-bubble__dismiss",
			)) {
				if (el.getClientRects().length === 0) continue;
				if (el.closest(".gui-collapse:not(.gui-collapse--open)")) continue;
				include(el);
			}
			const w = right > left ? right - left : 0;
			const h = bottom > top ? Math.max(0, top) + (bottom - top) + padBottom : padTop + padBottom;
			void bridge.setBubblesContentSize?.({ width: Math.ceil(w), height: Math.ceil(h) });
		};
		reportContentSizeRef.current = report;
		observer = new ResizeObserver(() => report());
		observe();
		report();
		const timer = window.setTimeout(report, 300);
		const mo = new MutationObserver(report);
		const root = document.getElementById("root");
		if (root) mo.observe(root, { childList: true, subtree: true, characterData: true });
		return () => {
			if (reportContentSizeRef.current === report) reportContentSizeRef.current = null;
			observer?.disconnect();
			mo.disconnect();
			window.clearTimeout(timer);
		};
	}, []);

	// Cards that are PLAYING THEIR EXIT are excluded from the pet-side badge
	// count immediately, while `totalItems` keeps the native window visible
	// until the BUBBLE_EXIT_MS animation finishes and unmounts them — hiding
	// mid-exit both clips the animation and triggers hidden-window throttling
	// that stalls the exit cleanup timer.
	const totalItems = bubbles.length + cards.length;
	const itemCount =
		cards.filter(c => !exiting.has(`c:${c.sessionId}`)).length +
		bubbles.filter(b => !exiting.has(`b:${b.id}`)).length;
	useEffect(() => {
		// Mirror the mode before hiding the native window. The reverse order can
		// leave the pet showing the previous mode when the hidden renderer stalls.
		void bridge?.bubblesSetMode?.(stackMode, itemCount);
		void bridge?.setBubblesVisible?.(totalItems > 0 && stackMode !== "hidden");
	}, [itemCount, totalItems, stackMode]);

	// Include overhanging dismiss buttons and the clear-all capsule. Re-report
	// after transitions so their delayed hover reveal never remains click-through.
	// Cards and the stack mount after the first activity push, so observe each
	// instance when it is first seen instead of only at mount.
	useEffect(() => {
		if (!bridge?.setBubblesHitbox) return;
		const INTERACTIVE = ".pet-bubble, .pet-bubble__dismiss, .pet-bubbles__head, .pet-bubbles__clear";
		const observed = new Set<HTMLElement>();
		const awaitingEnd = new Set<HTMLElement>();
		let observer: ResizeObserver | null = null;
		const observe = (): void => {
			for (const el of document.querySelectorAll<HTMLElement>(`${INTERACTIVE}, .pet-bubbles`)) {
				if (observed.has(el)) continue;
				observed.add(el);
				observer?.observe(el);
			}
		};
		const report = (): void => {
			observe();
			let left = Infinity;
			let top = Infinity;
			let right = -Infinity;
			let bottom = -Infinity;
			for (const el of document.querySelectorAll<HTMLElement>(INTERACTIVE)) {
				const r = el.getBoundingClientRect();
				if (r.width <= 0 || r.height <= 0) continue;
				left = Math.min(left, r.left);
				top = Math.min(top, r.top);
				right = Math.max(right, r.right);
				bottom = Math.max(bottom, r.bottom);
				if (!awaitingEnd.has(el)) {
					awaitingEnd.add(el);
					const settle = (): void => {
						awaitingEnd.delete(el);
						report();
					};
					el.addEventListener("animationend", settle, { once: true });
					el.addEventListener("transitionend", settle, { once: true });
				}
			}
			void bridge.setBubblesHitbox?.(
				left === Infinity
					? null
					: {
							x: Math.round(left),
							y: Math.round(top),
							width: Math.round(right - left),
							height: Math.round(bottom - top),
						},
			);
		};
		observer = new ResizeObserver(() => report());
		observe();
		report();
		const timer = window.setTimeout(report, 300);
		const mo = new MutationObserver(report);
		const root = document.getElementById("root");
		if (root) mo.observe(root, { childList: true, subtree: true, characterData: true });
		return () => {
			observer?.disconnect();
			mo.disconnect();
			window.clearTimeout(timer);
		};
	}, []);

	const switchMode = (next: StackMode): void => {
		if (next === stackMode) return;
		const r = stackRef.current?.getBoundingClientRect();
		setStackMode(next);
		setStackMorph(!motionDisabled() && r ? { from: { width: r.width, height: r.height } } : null);
		if (next === "hidden") {
			setReplyFor(null);
			setReplyText("");
		}
	};

	const stackModeRef = useRef(stackMode);
	stackModeRef.current = stackMode;
	const switchModeRef = useRef(switchMode);
	switchModeRef.current = switchMode;
	useEffect(() => {
		return bridge?.onBubblesAdvance?.(() => {
			const current = stackModeRef.current;
			switchModeRef.current(current === "expanded" ? "stacked" : current === "stacked" ? "hidden" : "stacked");
		});
	}, []);

	useScrollShadow(stackRef);

	useEffect(() => {
		if (!stackMorph) return;
		const el = stackRef.current;
		if (!el || motionDisabled()) {
			setStackMorph(null);
			return;
		}
		// Lift the inline lock to measure the true target, then restore it in
		// the same frame. No paint can occur between these operations.
		el.style.transition = "none";
		el.style.width = "";
		el.style.height = "";
		const toW = el.getBoundingClientRect().width;
		const toH = el.getBoundingClientRect().height;
		el.style.width = `${stackMorph.from.width}px`;
		el.style.height = `${stackMorph.from.height}px`;
		void el.offsetHeight;
		if (Math.abs(toH - stackMorph.from.height) < 1 && Math.abs(toW - stackMorph.from.width) < 1) {
			setStackMorph(null);
			return;
		}
		const liquid = getComputedStyle(el).getPropertyValue("--spring-liquid").trim() || "ease";
		el.style.transition = `width 320ms ${liquid}, height 320ms ${liquid}`;
		el.style.width = `${toW}px`;
		el.style.height = `${toH}px`;
		let frame = 0;
		let finished = false;
		const reportFrame = (): void => {
			if (finished) return;
			reportContentSizeRef.current?.();
			frame = window.requestAnimationFrame(reportFrame);
		};
		const done = (): void => {
			if (finished) return;
			finished = true;
			window.cancelAnimationFrame(frame);
			el.style.transition = "";
			el.style.width = "";
			el.style.height = "";
			reportContentSizeRef.current?.();
			setStackMorph(null);
		};
		el.addEventListener("transitionend", done, { once: true });
		const fallback = window.setTimeout(done, 420);
		frame = window.requestAnimationFrame(reportFrame);
		return () => {
			finished = true;
			window.cancelAnimationFrame(frame);
			window.clearTimeout(fallback);
			el.removeEventListener("transitionend", done);
		};
	}, [stackMorph]);

	// ── Session card actions ──────────────────────────────────────────────

	/** × closes only this activity card. Read state remains owned by the
	 *  main window; a later activity revision may surface the session again. */
	const dismissCard = (c: CompanionSessionCard): void => {
		hiddenSessionsRef.current.set(c.sessionId, sessionActivityKey(c));
		exitItems([`c:${c.sessionId}`]);
		if (replyFor === `c:${c.sessionId}`) {
			setReplyFor(null);
			setReplyText("");
		}
	};

	/** ✓ acknowledges the session through the main window's shared unread state. */
	const acknowledgeCard = (c: CompanionSessionCard): void => {
		void bridge?.petMarkRead?.(c.sessionId);
		dismissCard(c);
	};

	/** ■ stop — abort the run and dismiss only the current activity card. */
	const stopCard = (c: CompanionSessionCard): void => {
		void bridge?.petStopSession?.(c.sessionId);
		hiddenSessionsRef.current.set(c.sessionId, sessionActivityKey(c));
		exitItems([`c:${c.sessionId}`]);
		if (replyFor === `c:${c.sessionId}`) {
			setReplyFor(null);
			setReplyText("");
		}
	};

	/** Card body click → jump to that conversation in the main window. */
	const openCard = (c: CompanionSessionCard): void => {
		void bridge?.petOpenSession?.(c.sessionId);
	};

	// ── Notification bubble actions ───────────────────────────────────────

	const dismissBubble = (b: Bubble): void => {
		if (b.requestId) dismissedRequestIdsRef.current.add(b.requestId);
		exitItems([`b:${b.id}`]);
		if (replyFor === `b:${b.id}`) {
			setReplyFor(null);
			setReplyText("");
		}
	};

	/** ✓ confirm — the meaning follows the bubble kind: a tool approval is
	 *  批准'd, anything else just closes (completion/error live on the
	 *  session cards now). */
	const confirmBubble = (b: Bubble): void => {
		if (b.ask && b.requestId) {
			if (b.askMode === "select" && b.options && b.options.length === 1) {
				dismissedRequestIdsRef.current.add(b.requestId);
				void bridge?.petAskAnswer?.(b.requestId, b.options[0] ?? null);
				exitItems([`b:${b.id}`]);
				return;
			}
			if (b.sessionId) void bridge?.petOpenSession?.(b.sessionId);
			else void bridge?.focusMainWindow?.();
			return;
		}
		if (b.requestId) {
			dismissedRequestIdsRef.current.add(b.requestId);
			void bridge?.petApprove?.(b.requestId, true);
			exitItems([`b:${b.id}`]);
			return;
		}
		dismissBubble(b);
	};

	const denyBubble = (b: Bubble): void => {
		if (!b.requestId) return;
		dismissedRequestIdsRef.current.add(b.requestId);
		if (b.ask) void bridge?.petAskAnswer?.(b.requestId, null);
		else void bridge?.petApprove?.(b.requestId, false);
		exitItems([`b:${b.id}`]);
	};

	const answerAskOption = (b: Bubble, option: string): void => {
		if (!b.requestId) return;
		dismissedRequestIdsRef.current.add(b.requestId);
		void bridge?.petAskAnswer?.(b.requestId, option);
		exitItems([`b:${b.id}`]);
	};

	/** Inline reply row shared by session cards and session-scoped bubbles. */
	const sendReply = (sessionId: string): void => {
		const text = replyText.trim();
		if (!text || sending) return;
		setSending(true);
		void bridge?.petReply?.(text, sessionId).finally(() => {
			setSending(false);
			setReplyText("");
			setReplyFor(null);
		});
	};

	/** The row stays mounted and collapses to zero height (Reveal): the card
	 *  grows/shrinks with its height instead of jumping when it mounts, and a
	 *  closed row is inert, so its input is never a tab stop. */
	const renderReplyRow = (replyKey: string, sessionId: string): ReactNode => {
		const open = replyFor === replyKey;
		return (
			<Reveal open={open} className={`pet-bubble__reply-wrap${open ? " pet-bubble__reply-wrap--open" : ""}`}>
				<div
					className="pet-bubble__reply"
					// Clicking into the input must not trigger the card's own click.
					onClick={e => e.stopPropagation()}
				>
					<input
						className="pet-bubble__reply-input"
						placeholder={t("settings.petReplyPlaceholder")}
						value={replyText}
						onChange={e => setReplyText(e.target.value)}
						onKeyDown={e => {
							// IME composition: Enter confirms the candidate — never send mid-composition (229 = legacy IME key).
							if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
							if (e.key === "Enter") sendReply(sessionId);
							if (e.key === "Escape") {
								setReplyFor(null);
								setReplyText("");
							}
						}}
					/>
					<button
						type="button"
						className="pet-bubble__reply-send"
						aria-label={t("settings.send2")}
						title={t("settings.send2")}
						onClick={() => sendReply(sessionId)}
						disabled={!replyText.trim() || sending}
					>
						<MorphIcon icon={ArrowUp} size={13} />
					</button>
				</div>
			</Reveal>
		);
	};

	const clearAll = (): void => {
		// Clear only the visible activity cards. This never marks conversations
		// read and never decides pending approvals on the user's behalf.
		for (const card of cards) hiddenSessionsRef.current.set(card.sessionId, sessionActivityKey(card));
		for (const bubble of bubbles) {
			if (bubble.requestId) dismissedRequestIdsRef.current.add(bubble.requestId);
		}
		priorityItemRef.current = null;
		// Same exit path as a single dismissal: the whole visible list leaves
		// together instead of vanishing on the next frame.
		exitItems([...cards.map(c => `c:${c.sessionId}`), ...bubbles.map(b => `b:${b.id}`)]);
		setReplyFor(null);
		setReplyText("");
		setStackMode("stacked");
	};

	// The stack renders while a card is playing its exit so the animation has a
	// surface to play on; the window hides once `totalItems` reaches zero.
	if (totalItems === 0) return null;

	// A stacked stack with multiple cards expands before an action runs. This
	// prevents a hidden priority card from being replied to or dismissed by
	// accident. Expanded cards keep the list open when their session opens.
	//
	// The check counts EVERY card, including the ones playing their exit:
	// they still occupy the stack visually, and a click that lands while
	// one is fading out must not be swallowed by a stack that refuses to
	// expand.
	const runAction = (action: () => void): void => {
		if (stackMode === "stacked" && totalItems > 1) switchMode("expanded");
		else action();
	};

	/** Entrance delay for a card, or nothing once it has entered. Applied as
	 *  an inline `animation-delay`; a card with no recorded delay (it was
	 *  already on screen when this mount began) starts immediately and is not
	 *  replayed. An exiting card drops the delay: `animation-delay` would
	 *  otherwise hold the exit back for the entrance's stagger. */
	const staggerStyle = (key: string): CSSProperties | undefined => {
		if (exiting.has(key)) return undefined;
		const delay = staggerDelays.get(key);
		return delay ? ({ animationDelay: `${delay}ms` } as CSSProperties) : undefined;
	};
	const items: ReactNode[] = [
		...cards.map((c): ReactNode => {
			const replyKey = `c:${c.sessionId}`;
			const unread = c.phase !== "working";
			return (
				<div
					key={replyKey}
					className={`pet-bubble pet-bubble--session pet-bubble--${c.phase}${unread ? " pet-bubble--unread" : ""}`}
					data-actions={3}
					data-mood={c.mood}
					data-state={c.companionState}
					data-attention={c.attention}
					data-exiting={exiting.has(replyKey) ? "" : undefined}
					style={staggerStyle(replyKey)}
					onClick={() => runAction(() => openCard(c))}
				>
					<button
						type="button"
						className="pet-bubble__dismiss"
						aria-label={t("settings.petBubbleDismiss")}
						onClick={e => {
							e.stopPropagation();
							runAction(() => dismissCard(c));
						}}
					>
						<MorphIcon icon={X} size={12} />
					</button>
					{/* The same ladder a note row uses: headline, ONE line of body,
					 *  and the quiet line under it. `statusText` used to share the
					 *  body's weight with the reply preview, so a finished card read
					 *  as two competing paragraphs ("Completed just now" over the
					 *  actual reply) when the reader only needs to know what the
					 *  session said. The preview IS the body; the status becomes the
					 *  metadata line. A card with no preview keeps its status as the
					 *  body, because then there is nothing better to show. */}
					<div className="pet-bubble__body">
						{c.bot && <BotSender bot={c.bot} />}
						<div className="pet-bubble__title">{c.title}</div>
						<div className="pet-bubble__preview">
							{c.phase === "error" && <span className="pet-bubble__flag">❗</span>}
							{c.replyPreview || c.statusText}
						</div>
						{c.replyPreview && <div className="pet-bubble__status">{c.statusText}</div>}
					</div>
					{/* Phase-scoped quick actions (kimi-work parity): working
					 * cards get 💬 回复 + ■ 停止 (hover); finished cards get 💬 +
					 * ✓ 确认 — and on unread cards the ✓/❗ are ALWAYS visible,
					 * no hover needed to spot the acknowledge target. */}
					<div className="pet-bubble__actions">
						<button
							type="button"
							className="pet-bubble__action pet-bubble__action--open"
							aria-label={t("settings.petBubbleOpen")}
							title={t("settings.petBubbleOpen")}
							onClick={e => {
								e.stopPropagation();
								runAction(() => openCard(c));
							}}
						>
							<MorphIcon icon={ArrowUpRight} size={13} />
						</button>
						<button
							type="button"
							className={`pet-bubble__action${replyFor === replyKey ? " pet-bubble__action--active" : ""}`}
							aria-label={t("settings.petBubbleReply")}
							title={t("settings.petBubbleReply")}
							onClick={e => {
								e.stopPropagation();
								runAction(() => {
									setReplyFor(prev => (prev === replyKey ? null : replyKey));
									setReplyText("");
								});
							}}
						>
							<MorphIcon icon={MessageSquare} size={13} />
						</button>
						{c.phase === "working" ? (
							<button
								type="button"
								className="pet-bubble__action pet-bubble__action--stop"
								aria-label={t("settings.petBubbleStop")}
								title={t("settings.petBubbleStop")}
								onClick={e => {
									e.stopPropagation();
									runAction(() => stopCard(c));
								}}
							>
								<MorphIcon icon={Square} size={11} />
							</button>
						) : (
							<button
								type="button"
								className="pet-bubble__action pet-bubble__action--primary"
								aria-label={t("settings.petBubbleConfirm")}
								title={t("settings.petBubbleConfirm")}
								onClick={e => {
									e.stopPropagation();
									runAction(() => acknowledgeCard(c));
								}}
							>
								<MorphIcon icon={Check} size={13} />
							</button>
						)}
					</div>
					{renderReplyRow(replyKey, c.sessionId)}
				</div>
			);
		}),
		...bubbles.map((b): ReactNode => {
			const replyKey = `b:${b.id}`;
			// Without a session or a pending approval there is nothing to act
			// on: the card is a one-line notice, so it enters and leaves as a
			// caption (opacity only) instead of as a card that lifts and blurs.
			const caption = !b.sessionId && !b.requestId;
			return (
				<div
					key={replyKey}
					className={`pet-bubble pet-bubble--${b.kind}${caption ? " pet-bubble--caption" : ""}`}
					data-actions={2 + (b.sessionId ? 1 : 0) + (b.requestId ? 1 : 0)}
					data-exiting={exiting.has(replyKey) ? "" : undefined}
					style={staggerStyle(replyKey)}
					onClick={() =>
						runAction(() => {
							if (b.sessionId) void bridge?.petOpenSession?.(b.sessionId);
							else void bridge?.focusMainWindow?.();
						})
					}
				>
					<button
						type="button"
						className="pet-bubble__dismiss"
						aria-label={t("settings.petBubbleDismiss")}
						onClick={e => {
							e.stopPropagation();
							dismissBubble(b);
						}}
					>
						<MorphIcon icon={X} size={12} />
					</button>
					{b.bot && <BotSender bot={b.bot} />}
					{bubbleKindLabel(b.kind) && <span className="pet-bubble__kind">{bubbleKindLabel(b.kind)}</span>}
					<div className="pet-bubble__text">{b.visible}</div>
					{b.ask && b.askMode === "select" && b.options && b.options.length > 0 && (
						<div className="pet-bubble__ask-options">
							{b.options.map(option => (
								<button
									key={option}
									type="button"
									className="pet-bubble__ask-option"
									onClick={e => {
										e.stopPropagation();
										runAction(() => answerAskOption(b, option));
									}}
								>
									{option}
								</button>
							))}
						</div>
					)}
					<div className="pet-bubble__actions">
						<button
							type="button"
							className="pet-bubble__action pet-bubble__action--open"
							aria-label={t("settings.petBubbleOpen")}
							title={t("settings.petBubbleOpen")}
							onClick={e => {
								e.stopPropagation();
								runAction(() => {
									if (b.sessionId) void bridge?.petOpenSession?.(b.sessionId);
									else void bridge?.focusMainWindow?.();
								});
							}}
						>
							<MorphIcon icon={ArrowUpRight} size={13} />
						</button>
						{b.sessionId && (
							<button
								type="button"
								className={`pet-bubble__action${replyFor === replyKey ? " pet-bubble__action--active" : ""}`}
								aria-label={t("settings.petBubbleReply")}
								title={t("settings.petBubbleReply")}
								onClick={e => {
									e.stopPropagation();
									runAction(() => {
										setReplyFor(prev => (prev === replyKey ? null : replyKey));
										setReplyText("");
									});
								}}
							>
								<MorphIcon icon={MessageSquare} size={13} />
							</button>
						)}
						<button
							type="button"
							className="pet-bubble__action pet-bubble__action--primary"
							aria-label={t("settings.petBubbleConfirm")}
							title={t("settings.petBubbleConfirm")}
							onClick={e => {
								e.stopPropagation();
								runAction(() => confirmBubble(b));
							}}
						>
							<MorphIcon icon={Check} size={13} />
						</button>
						{b.requestId && (
							<button
								type="button"
								className="pet-bubble__action pet-bubble__action--deny"
								aria-label={t("settings.petBubbleDeny")}
								title={t("settings.petBubbleDeny")}
								onClick={e => {
									e.stopPropagation();
									runAction(() => denyBubble(b));
								}}
							>
								<MorphIcon icon={X} size={13} />
							</button>
						)}
					</div>
					{b.sessionId && renderReplyRow(replyKey, b.sessionId)}
				</div>
			);
		}),
	];
	const priorityIndex = items.findIndex(item => isValidElement(item) && item.key === priorityItemRef.current);
	if (priorityIndex > 0) items.unshift(items.splice(priorityIndex, 1)[0]!);

	if (stackMode === "hidden") return null;

	const stackStyle: CSSProperties = {
		...(packageTheme
			? ({
					"--color-text": packageTheme.foreground,
					"--pet-package-bubble-bg": packageTheme.background,
					"--pet-package-bubble-border": packageTheme.border,
				} as CSSProperties)
			: {}),
		...(stackMorph ? { width: `${stackMorph.from.width}px`, height: `${stackMorph.from.height}px` } : {}),
	};

	if (stackMode === "expanded") {
		return (
			<div
				ref={stackRef}
				className={`pet-bubbles pet-bubbles--expanded${stackMorph ? " pet-bubbles--morphing" : ""}`}
				style={stackStyle}
				data-top-scroll="false"
				data-bottom-scroll="false"
				aria-live="polite"
			>
				<div className="pet-bubbles__head">
					<button type="button" className="pet-bubbles__clear" onClick={clearAll}>
						{t("settings.petBubblesClearAll")}
					</button>
				</div>
				{items}
			</div>
		);
	}

	const top = items[0];
	const more = items.length - 1;
	return (
		<div
			ref={stackRef}
			className={`pet-bubbles pet-bubbles--stacked${stackMorph ? " pet-bubbles--morphing pet-bubbles--shrinking" : ""}`}
			style={stackStyle}
			aria-live="polite"
		>
			{more > 1 && <span className="pet-bubbles__stack-layer pet-bubbles__stack-layer--far" aria-hidden />}
			{more > 0 && <span className="pet-bubbles__stack-layer pet-bubbles__stack-layer--near" aria-hidden />}
			{more > 0 && <span className="pet-bubble__more">{t("settings.petBubblesMore", { count: more })}</span>}
			{top}
		</div>
	);
}
