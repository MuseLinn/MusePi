import { hasBrandIcon, ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import type { AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import { USER_AVATAR_EVENT } from "@musepi/client-core/src/lib/user-avatar";
import type { OrbState } from "@musepi/client-core/src/vendor/thinking-orbs/index";
import { Crown } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { AVATAR_PRESETS, AVATAR_STORAGE_KEY, type AvatarLook, avatarPreset, ORB_TO_SIGNALS } from "./avatar-presets";

/**
 * Agent avatar — a thinking-orb by default whose animation reflects the
 * agent's current state (idle → working, searching, composing…).
 * Alternative presets (hex, spark) swap in via 设置 → 常规 → Agent 头像
 * (companion-style switcher, persisted musepi-gui-avatar); all presets receive
 * the same OrbState so the animation still tracks the agent. Presets that
 * declare `renderSignals` (Aora) instead receive the shared `AgentSignals`
 * contract when the call site supplies it; OrbState stays the fallback for
 * previews and legacy call sites.
 * Theme-aware via data-theme. The orb engine ships three hand-tuned designs —
 * 20, 32 and 64 — and they are separate designs rather than one scaled: each
 * carries its own dot count and radius. Any other box size is allowed (a 28px
 * chat island), but it renders the nearest design's parameters into that
 * canvas, so the grid is a little denser than the tuned sizes. Prefer 20/32/64
 * when the layout lets you choose.
 *
 * While idle (`listening`) the orb leisurely cycles through a few pleasant
 * effects (wave → globe → morph) every few seconds, crossfaded — a subtle
 * "waiting for you" pulse instead of a frozen waveform. Working/composing
 * states stay pinned to their distinct animation.
 *
 * A call site may pin the expression (`pinnedMood`, from a bot identity's
 * `defaultMood`): a valid pin wins over both the `state` prop and live
 * `signals`, in the reference's order (OpenMausBot `stateForBot`: pinned
 * first, derivation only after). Hover/poke gestures still layer on top.
 * `badge="crown"` hangs the main bot's crown disc straddling the face's
 * top-left corner, so no host draws its own chief mark.
 * `modelBadge` hangs the bot's model-provider brand disc straddling the
 * face's bottom-left corner (compact identity faces only).
 */
/** Crown disc geometry (fixed, never scaled with the face): a 17px disc
 *  (11px icon + 3px padding) whose center sits just inside the corner —
 *  it overhangs the top/left edges by 5px so the disc reads as pinned ON
 *  the corner from outside the picture, not printed on the art. Hosts
 *  that clip the art (tile/row faces) must clip the art itself, never
 *  this badge: see the `.gui-agent-avatar > *:not(.gui-agent-avatar-badge)`
 *  rules beside their wrappers. */
const BADGE_DISC_PX = 17;
const BADGE_ICON_PX = 11;
const BADGE_OVERHANG_PX = 5;
/** Provider model disc (bottom-left): diameter follows the face —
 *  `max(14, size × 0.4)` rounded (OpenMausBot parity) — with the same
 *  5px overhang and 2px separating ring as the crown, in the opposite
 *  corner so the two corner marks never contend. */
export function modelBadgeDiscPx(size: number): number {
	return Math.round(Math.max(14, size * 0.4));
}
const MODEL_BADGE_OVERHANG_PX = 5;
const IDLE_CYCLE: OrbState[] = ["listening", "searching", "shaping"];
/** Every state a pin may name — the full OrbState axis, validated at render
 *  so an identity written by another build degrades to automatic. */
const ORB_STATES: readonly OrbState[] = [
	"working",
	"searching",
	"solving",
	"listening",
	"composing",
	"shaping",
	"waiting",
];
const CYCLE_MS = 4000;
/** How long a click reaction holds before the live mood shows through again
 *  (the desktop pet's own reaction uses the same 1.5s). */
const AVATAR_POKE_HOLD_MS = 1500;

export function AgentAvatar({
	state = "working",
	size = 20,
	seed,
	signals,
	pinnedMood,
	badge,
	modelBadge,
	preset: pinnedPreset,
	tint,
	style: aoraStyle,
	ink,
	material,
	photoSrc,
	still = false,
	className,
}: {
	state?: OrbState;
	/** Data URL of the bot's uploaded photo, threaded by surfaces that fetch
	 *  it (`bot.avatarRead`). Only read when the pinned preset is `photo`;
	 *  without it the photo face renders a letter disc (never a blank box). */
	photoSrc?: string;
	/** Rendered box in px. Presets receive the number as-is (a literal union
	 *  here would force call sites to fake a size they do not want). */
	size?: number;
	/** Identity-bound avatar seed (session id, agent id, model…) — punk
	 *  preset renders a deterministic face per seed. */
	seed?: string;
	/** The shared presence contract. Presets that declare `renderSignals`
	 *  (Aora) render from this instead of the compact OrbState. */
	signals?: AgentSignals;
	/** The identity's pinned default expression (`BotIdentity.defaultMood`).
	 *  A valid OrbState wins over `state` and `signals`; anything else is
	 *  automatic (the historical derivation, untouched). */
	pinnedMood?: string;
	/** `"crown"` hangs the main bot's fixed-size crown disc straddling the
	 *  face's top-left corner. Hosts pass it for the main bot only, and only
	 *  on identity surfaces (tiles, rows, panes) — conversation chrome
	 *  (island, DM capsule, transcript) passes none. The disc separating
	 *  ring is painted here so no host improvises its own badge. */
	badge?: "crown";
	/** The bot's model selector (`provider/id[:level]`). When it resolves to
	 *  a provider with a real brand glyph (the shared ModelBrandIcon
	 *  catalog), a provider disc straddles the face's bottom-left corner.
	 *  Compact identity faces only (tiles, rows) — wide rows already carry
	 *  the model as text, and conversation chrome carries no marks. An
	 *  unparseable selector or an unbranded provider renders nothing. */
	modelBadge?: string;
	/** The face this call site draws, overriding the app-wide choice.
	 *
	 *  An identity that carries its own face (a bot's `avatar`) cannot use the
	 *  global `musepi-gui-avatar` preference: that key is one person's taste
	 *  for the assistant, and reading it here made every bot render the same
	 *  shape no matter what its identity said. An unknown id falls back to the
	 *  global preset, so a bot saved with a preset this build no longer ships
	 *  keeps looking like everything else instead of turning into a blank box. */
	preset?: string;
	/** CSS hex painted into the orb or Aora body, not a box around the face. */
	tint?: string;
	/** Concrete Aora body shape, when the identity picked one. */
	style?: string;
	/** Face ink override (`BotIdentity.mascotFaceColor`), threaded through
	 *  the single `AvatarLook.ink` parameter to every preset branch. */
	ink?: "white" | "black";
	/** Surface material (`BotIdentity.material`), companion branch only. */
	material?: "fluffy" | "matte" | "metallic" | "bead";
	/** Static thumbnail mode (e.g. avatar picker swatches): skips observers,
	 *  window listeners, idle cycling, and rAF loops. */
	still?: boolean;
	/** Extra class on the root face element (e.g. the pick-pop animation). */
	className?: string;
}): ReactNode {
	const [presetId, setPresetId] = useState(() => {
		try {
			return localStorage.getItem(AVATAR_STORAGE_KEY) ?? "orbs";
		} catch {
			return "orbs";
		}
	});
	// Live preset switch (设置 → 常规): every mounted avatar re-renders.
	useEffect(() => {
		if (still) return;
		const on = (): void => {
			try {
				setPresetId(localStorage.getItem(AVATAR_STORAGE_KEY) ?? "orbs");
			} catch {
				// storage unavailable
			}
		};
		window.addEventListener(USER_AVATAR_EVENT, on);
		window.addEventListener("storage", on);
		return () => {
			window.removeEventListener(USER_AVATAR_EVENT, on);
			window.removeEventListener("storage", on);
		};
	}, [still]);
	// Hover/poke are transient gestures, not session facts: they live in local
	// state for the hold window and then fall back to the live signals. Aora's
	// engine reads them as interaction signals (hover → emphasis + curious,
	// poke → surprised); other presets ignore them.
	const [hovered, setHovered] = useState(false);
	const [poked, setPoked] = useState(false);
	// A broken/expired photo data URL: fall back to the letter disc instead of
	// leaving the browser's broken-image glyph (or a blank dot) in the face.
	const [photoFailedSrc, setPhotoFailedSrc] = useState<string | null>(null);
	const pokeTimer = useRef<number | null>(null);
	useEffect(
		() => () => {
			if (pokeTimer.current !== null) window.clearTimeout(pokeTimer.current);
		},
		[],
	);
	const poke = (): void => {
		setPoked(true);
		if (pokeTimer.current !== null) window.clearTimeout(pokeTimer.current);
		pokeTimer.current = window.setTimeout(() => setPoked(false), AVATAR_POKE_HOLD_MS);
	};
	const [cycleIndex, setCycleIndex] = useState(0);
	/** Whether the app's motion preference is off.
	 *
	 *  Read from `html.gui-motion-off`, not from localStorage: that class is
	 *  the single place the preference is resolved (storage value plus the
	 *  system's `prefers-reduced-motion`), and reading it here means a switch
	 *  in 设置 → 外观 reaches every mounted avatar on the same paint. A
	 *  one-time `localStorage.getItem` left the idle cycle running after the
	 *  person turned motion off, and could not see the system preference at
	 *  all. `MutationObserver` on the root attribute is what makes it live. */
	const [motionOff, setMotionOff] = useState(false);
	useEffect(() => {
		if (still) return;
		const root = document.documentElement;
		const read = (): void => setMotionOff(root.classList.contains("gui-motion-off"));
		read();
		const observer = new MutationObserver(read);
		observer.observe(root, { attributes: true, attributeFilter: ["class"] });
		return () => observer.disconnect();
	}, [still]);
	// An explicit face wins only when this build ships it; otherwise the global
	// choice stands, so an identity written by a newer build still renders.
	const resolvedPresetId = pinnedPreset && AVATAR_PRESETS.some(p => p.id === pinnedPreset) ? pinnedPreset : presetId;
	const preset = avatarPreset(resolvedPresetId);
	// Signal/state-bound presets opt out of the idle cycle: the pet's mood
	// binding (THINKING_ORB_TO_SPRITE_MOOD in avatar-presets.tsx) and Aora's
	// signal projection are authoritative — a scripted cycle would fake work
	// states (searching/shaping) while the session is simply idle.
	// The pin resolves before any derivation (and silences the idle cycle,
	// which would fake searching/shaping over a listening pin).
	const pinnedState: OrbState | undefined =
		pinnedMood !== undefined && (ORB_STATES as readonly string[]).includes(pinnedMood)
			? (pinnedMood as OrbState)
			: undefined;
	const cycling =
		!still &&
		pinnedState === undefined &&
		state === "listening" &&
		!motionOff &&
		resolvedPresetId !== "pet" &&
		resolvedPresetId !== "pixel" &&
		resolvedPresetId !== "aora";
	useEffect(() => {
		if (!cycling) return;
		let id = window.setInterval(() => setCycleIndex(i => (i + 1) % IDLE_CYCLE.length), CYCLE_MS);
		// Cosmetic idle animation: skip ticks while the tab is hidden.
		const onVis = (): void => {
			window.clearInterval(id);
			if (document.visibilityState === "visible")
				id = window.setInterval(() => setCycleIndex(i => (i + 1) % IDLE_CYCLE.length), CYCLE_MS);
		};
		document.addEventListener("visibilitychange", onVis);
		return () => {
			window.clearInterval(id);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [cycling]);
	const active = pinnedState ?? (cycling ? IDLE_CYCLE[cycleIndex % IDLE_CYCLE.length] : state);
	// Signal-driven presets (Aora) render the richer contract when the call
	// site has it; every other preset, and every legacy call site, keeps the
	// compact OrbState path.
	const look: AvatarLook | undefined =
		tint || aoraStyle || ink || material || still
			? { tint, style: aoraStyle, ink, material, ...(still ? { still: true } : {}) }
			: undefined;
	const draw = (s: OrbState): ReactNode => {
		if (!preset.renderSignals) return preset.render(s, size, seed, look);
		// No live signals (toolbar, previews) still renders honestly: the compact
		// orb state is the base, the gesture is layered on top.
		const base = pinnedState ? ORB_TO_SIGNALS[pinnedState] : (signals ?? ORB_TO_SIGNALS[s]);
		const merged: AgentSignals = poked
			? { ...base, interaction: "poke" }
			: hovered
				? { ...base, interaction: "hover" }
				: base;
		return preset.renderSignals(merged, size, seed, look);
	};
	const tintStyle = tint ? ({ "--bot-tint": tint, "--accent": tint, color: tint } as CSSProperties) : undefined;
	// The provider disc: parse `provider/id` (level suffix rides the id,
	// so it needs no stripping) and gate on the brand catalog — an
	// unbranded provider gets no disc instead of an initials chip.
	const modelPair = ((): { provider: string; modelId: string } | null => {
		const raw = modelBadge?.trim() ?? "";
		const slash = raw.indexOf("/");
		if (slash <= 0 || slash === raw.length - 1) return null;
		const provider = raw.slice(0, slash);
		const modelId = raw.slice(slash + 1);
		return hasBrandIcon(provider, modelId) ? { provider, modelId } : null;
	})();
	const hasBadges = badge === "crown" || modelPair !== null;
	const rootStyle: CSSProperties | undefined = hasBadges ? { ...(tintStyle ?? {}), position: "relative" } : tintStyle;
	const badgeSize = BADGE_DISC_PX;
	const badgeIconSize = BADGE_ICON_PX;
	const modelDiscPx = modelBadgeDiscPx(size);
	const modelIconPx = Math.max(9, Math.round(modelDiscPx * 0.62));
	// A photo face is a picture, not an orb state: while its turn runs, the
	// ring of motion stays with the procedural faces — a still photo with a
	// working badge reads better than a wobbling picture. The letter disc is
	// the honest stand-in while the image has not been fetched yet.
	const photoNode =
		pinnedPreset === "photo" ? (
			photoSrc && photoFailedSrc !== photoSrc ? (
				<img
					className="gui-agent-avatar-photo"
					src={photoSrc}
					alt=""
					draggable={false}
					onError={() => setPhotoFailedSrc(photoSrc)}
					style={{ width: size, height: size }}
				/>
			) : (
				<span
					className="gui-agent-avatar-photo-fallback"
					style={{
						width: size,
						height: size,
						fontSize: Math.max(10, Math.round(size * 0.45)),
						background: tint ?? "var(--color-text-muted)",
					}}
					aria-hidden="true"
				>
					{[...(seed ?? "?")][0]?.toUpperCase() ?? "?"}
				</span>
			)
		) : null;
	return (
		<span
			className={`gui-agent-avatar${className ? ` ${className}` : ""}`}
			role="img"
			aria-label={`agent ${active}`}
			data-agent-mood={active}
			style={rootStyle}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			// Only presets with a signal renderer (Aora) take the poke here; the
			// pet preset owns its own click reaction inside its art box.
			onClick={preset.renderSignals ? poke : undefined}
		>
			{photoNode ??
				(cycling && presetId === "orbs" ? (
					<span className="gui-agent-avatar-cycle">
						{IDLE_CYCLE.map(s => (
							<span
								key={s}
								className={`gui-agent-avatar-frame${s === active ? " gui-agent-avatar-frame--active" : ""}`}
							>
								{draw(s)}
							</span>
						))}
					</span>
				) : (
					draw(active)
				))}
			{badge === "crown" ? (
				<span
					className="gui-agent-avatar-badge"
					aria-hidden="true"
					style={{
						width: badgeSize,
						height: badgeSize,
						top: -BADGE_OVERHANG_PX,
						left: -BADGE_OVERHANG_PX,
					}}
				>
					<Crown size={badgeIconSize} strokeWidth={2.25} />
				</span>
			) : null}
			{modelPair ? (
				<span
					className="gui-agent-avatar-badge gui-agent-avatar-model-badge"
					aria-hidden="true"
					data-model-badge={modelPair.provider}
					style={{
						width: modelDiscPx,
						height: modelDiscPx,
						bottom: -MODEL_BADGE_OVERHANG_PX,
						left: -MODEL_BADGE_OVERHANG_PX,
					}}
				>
					<ModelBrandIcon provider={modelPair.provider} modelId={modelPair.modelId} size={modelIconPx} />
				</span>
			) : null}
		</span>
	);
}
