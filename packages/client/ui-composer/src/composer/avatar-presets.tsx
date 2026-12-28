import { punkAvatarUri } from "@musepi/client-core";
import { type AgentSignals, orbStateFromSignals } from "@musepi/client-core/src/lib/agent-signals";
import type { BotFaceColor, BotMaterial } from "@musepi/client-core/src/lib/bot-face";
import {
	type CompanionInteraction,
	type CompanionState,
	companionStateFromSignals,
	randomCompanionInteraction,
	type SpriteMood,
	spriteMoodOfState,
} from "@musepi/client-core/src/lib/companion";
import type { CompanionEffectTier } from "@musepi/client-core/src/lib/companion-effects";
import { companionPaletteVars, resolvedTheme } from "@musepi/client-core/src/lib/companion-palette";
import {
	BUILTIN_PIXEL_PETS,
	findPixelPetById,
	PIXEL_PET_PREFIX,
	type PixelPetFrameName,
} from "@musepi/client-core/src/lib/pixel-pets";
import { dispatchUserAvatarChanged, USER_AVATAR_EVENT } from "@musepi/client-core/src/lib/user-avatar";
import { type OrbState, ThinkingOrb } from "@musepi/client-core/src/vendor/thinking-orbs/index";
import { AnimatedPixelPet } from "@musepi/client-ui-composer/src/composer/AnimatedPixelPet";
import { AoraAvatar } from "@musepi/client-ui-composer/src/composer/AoraAvatar";
import {
	BuiltinCompanionArt,
	CompanionArtBox,
	type GazeVec,
	useCompanionDecor,
} from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

/**
 * Agent-avatar presets (companion-style switcher): the chat avatar is a
 * thinking-orb by default, but users can swap in alternative SVG
 * definitions — each preset renders its own state-aware animation.
 * Selection persists as musepi-gui-avatar (localStorage) and broadcasts
 * omp-avatar-changed so every mounted avatar re-renders live.
 */
export const AVATAR_STORAGE_KEY = "musepi-gui-avatar";

export function avatarPresetId(): string {
	try {
		return localStorage.getItem(AVATAR_STORAGE_KEY) ?? "orbs";
	} catch {
		return "orbs";
	}
}

/** Live look a host can pass into a preset: a tint for the art itself, and
 *  a concrete body style when that family has more than one. */
export interface AvatarLook {
	/** CSS hex painted into the orb / companion shell / Aora body / accent glyphs. */
	tint?: string;
	/** Aora body or r22 companion body id, when the person picked one. */
	style?: string;
	/** ONE face-ink parameter threaded to every preset branch (never
	 *  per-shape ink definitions): branches that draw their face ink
	 *  (pet shell face, hex/spark glyph paint) consume it; the orb
	 *  shader, the baked punk pixels and Aora's internal face expose no
	 *  face-ink surface and keep their own ink. Absent = renderer's own. */
	ink?: BotFaceColor;
	/** Surface material for the companion (pet) branch; absent = plane.
	 *  Other branches ignore it. */
	material?: BotMaterial;
	/** Static thumbnail mode (e.g. avatar picker grid): disables rAF loops,
	 *  window pointermove gaze listeners, and ambient animations. */
	still?: boolean;
}

/** Paint values for the two face inks. White mirrors the companion
 *  palette's own face white (`--gui-pet-face` in companion-palette.ts) so
 *  an explicit white matches the auto look exactly. */
export const FACE_INK_COLORS: Record<BotFaceColor, string> = {
	white: "oklch(0.985 0.004 90)",
	black: "oklch(0.24 0.008 80)",
};

const EMPTY_STYLE: CSSProperties = {};
const TINT_STYLE_CACHE = new Map<string, CSSProperties>();

/** Derive the companion shell/ring CSS vars from a bot colour, cached by
 *  (theme, tint) so 60+ picker tiles share one OKLCH derivation. */
function companionTintStyle(tint: string | undefined): CSSProperties {
	if (!tint) return EMPTY_STYLE;
	try {
		const theme = typeof document !== "undefined" ? resolvedTheme(document.documentElement) : "dark";
		const key = `${theme}:${tint}`;
		const cached = TINT_STYLE_CACHE.get(key);
		if (cached) return cached;
		const vars = companionPaletteVars(tint, theme);
		const style: Record<string, string> = {};
		for (const [name, value] of Object.entries(vars)) {
			style[`--${name}`] = value;
		}
		if (TINT_STYLE_CACHE.size >= 64) TINT_STYLE_CACHE.clear();
		TINT_STYLE_CACHE.set(key, style as CSSProperties);
		return style as CSSProperties;
	} catch {
		return EMPTY_STYLE;
	}
}

export interface AvatarPresetDef {
	id: string;
	labelKey: string;
	render(state: OrbState, size: number, seed?: string, look?: AvatarLook): ReactNode;
	/** Presets that render from the shared `AgentSignals` contract (richer than
	 *  OrbState) declare this. When the call site supplies signals, this wins
	 *  over `render`; `render` stays the OrbState fallback for previews and
	 *  legacy call sites. */
	renderSignals?(signals: AgentSignals, size: number, seed?: string, look?: AvatarLook): ReactNode;
}

/** Hexagon glyph: slow ring rotation while working, gentle breathing
 *  when idle. The six states share the geometry; the animation differs. */
function HexAvatar({
	state,
	size,
	tint,
	ink: faceInk,
}: {
	state: OrbState;
	size: number;
	tint?: string;
	ink?: string;
}): ReactNode {
	const ink = faceInk || tint || "var(--accent, currentColor)";
	const anim =
		state === "working" || state === "solving"
			? "gui-avatar-hex--spin"
			: state === "listening"
				? "gui-avatar-hex--breathe"
				: "";
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 64 64"
			className={`gui-avatar-hex${anim ? ` ${anim}` : ""}`}
			role="img"
		>
			<polygon
				points="32,6 55,19 55,45 32,58 9,45 9,19"
				fill="none"
				stroke={ink}
				strokeWidth="3"
				strokeLinejoin="round"
			/>
			<circle cx="32" cy="32" r="7" fill={ink} opacity="0.85" />
		</svg>
	);
}

/** Spark/star glyph: pulsing star while working, still when idle. */
function SparkAvatar({
	state,
	size,
	tint,
	ink: faceInk,
}: {
	state: OrbState;
	size: number;
	tint?: string;
	ink?: string;
}): ReactNode {
	const ink = faceInk || tint || "var(--accent, currentColor)";
	const anim = state === "working" || state === "searching" || state === "composing" ? "gui-avatar-spark--pulse" : "";
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 64 64"
			className={`gui-avatar-spark${anim ? ` ${anim}` : ""}`}
			role="img"
		>
			<path
				d="M32 6 C34 22 38 28 48 32 C38 36 34 42 32 58 C30 42 26 36 16 32 C26 28 30 22 32 6 Z"
				fill={ink}
				opacity="0.9"
			/>
			<circle cx="32" cy="32" r="14" fill="none" stroke={ink} strokeWidth="2" opacity="0.5" />
		</svg>
	);
}

/** Pixel-punk face (sweeterio/pixelpunks port): deterministic per seed.
 *  Seed resolution order: explicit `seed` prop (identity-bound: swarm
 *  member, git user) → user-chosen face (设置 → 常规, persisted) → a
 *  per-install random face. So the main agent avatar shows the face the
 *  user picked, while identity-bound faces stay stable regardless. State
 *  is ignored (static face; the surrounding state chrome stays on the
 *  host). */
export const PUNK_SEED_KEY = "musepi-gui-avatar-punk-seed";

/** The user-chosen face seed (null when never customized — falls back to a
 *  stable per-install random face). */
export function userPunkSeed(): string | null {
	try {
		return localStorage.getItem(PUNK_SEED_KEY);
	} catch {
		return null;
	}
}

/** Persist a chosen face seed and broadcast so mounted avatars re-render. */
export function setPunkSeed(seed: string): void {
	try {
		localStorage.setItem(PUNK_SEED_KEY, seed);
	} catch {
		// storage unavailable — face stays random this session
	}
	if (typeof window !== "undefined") dispatchUserAvatarChanged();
}

export function randomPunkSeed(): string {
	return `punk-${Math.random().toString(36).slice(2, 10)}`;
}

export function PunkAvatar({ size, seed }: { size: number; seed?: string }): ReactNode {
	// Re-resolve the seed when the user shuffles/edits the face in settings
	// (设置 → 常规 broadcasts omp-avatar-changed; storage covers cross-tab).
	// Without this, useMemo([seed]) keeps the old face after 换一个/Apply —
	// the preview and chat avatar would visibly ignore the control.
	const [bump, setBump] = useState(0);
	useEffect(() => {
		const on = (): void => setBump(b => b + 1);
		window.addEventListener(USER_AVATAR_EVENT, on);
		window.addEventListener("storage", on);
		return () => {
			window.removeEventListener(USER_AVATAR_EVENT, on);
			window.removeEventListener("storage", on);
		};
	}, []);
	const stableSeed = useMemo(() => {
		void bump; // dependency: force re-resolution on broadcast
		if (seed) return seed;
		const chosen = userPunkSeed();
		if (chosen) return chosen;
		// Persist the first random face WITHOUT broadcasting (would loop the
		// listener); the bump re-resolves it on the next event anyway.
		const fresh = randomPunkSeed();
		try {
			localStorage.setItem(PUNK_SEED_KEY, fresh);
		} catch {
			// storage unavailable — face falls back to the fixed default
		}
		return userPunkSeed() ?? "punk";
	}, [seed, bump]);
	return <img src={punkAvatarUri(stableSeed)} width={size} height={size} alt="" className="gui-avatar-punk" />;
}

/** Orb state → mascot mood (the builtin orb-bot's faces). Mirrors the
 *  floating pet's state binding instead of the old random idle cycle:
 *  composing spins as working, searching/solving/shaping squint as
 *  analyzing, approvals pin the waiting face. */
const THINKING_ORB_TO_SPRITE_MOOD: Record<OrbState, SpriteMood> = {
	listening: "rest",
	working: "working",
	searching: "analyzing",
	solving: "analyzing",
	composing: "working",
	shaping: "analyzing",
	waiting: "waiting",
};

/**
 * OrbState → the 31-state axis. This is the mapping that finally answers
 * "does the session AVATAR get the morph richness too?" — yes, and it gets it
 * from the same table the desktop pet does.
 *
 * The win over the mood mapping above is not more states for their own sake:
 * `searching` and `solving` were both "analyzing" (one face, one motion) and
 * `composing` and `working` were both "working". On the state axis they split,
 * so the avatar can finally tell "reading the codebase" from "reasoning about
 * it" and "writing the answer" from "running a tool".
 */
const THINKING_ORB_TO_COMPANION_STATE: Record<OrbState, CompanionState> = {
	listening: "listening",
	working: "working",
	searching: "searching",
	solving: "thinking",
	composing: "writing",
	shaping: "progress",
	waiting: "notifying",
};

/**
 * Effect tier by render size. The avatar ships at 20 / 32 / 64px and the
 * pet's own vocabulary does not survive all three: at 20px the eyes are a few
 * pixels and confetti ribbons are sub-pixel smears, so only the badge (a
 * colour and a position) is worth drawing. See companion-effects.tsx TIER_KEEP.
 */
const tierForSize = (size: number): CompanionEffectTier => (size >= 64 ? "full" : size >= 32 ? "compact" : "micro");

/** How long an avatar click reaction holds before the live mood shows
 *  through again. A touch longer than the desktop pet's hold
 *  (INTERACTION_HOLD_MS): the avatar is small, its faces read slowly. */
const AVATAR_REACTION_HOLD_MS = 1500;

/** Pet avatar (orb-bot): the desktop mascot rendered in the avatar slot.
 *  Eyes track the cursor — one window-level pointermove writes the gaze
 *  ref per mounted avatar (the engine reads it per frame; no React
 *  re-render). Normalized to ±1 over a 150px reach and clamped: beyond
 *  that the eyes stay pinned toward the pointer, "watching you" across
 *  the room. 120px was too tight — the avatar's own box is up to 64px, so
 *  the full-deflection band covered barely one box-width of cursor travel
 *  and the eyes looked pinned almost immediately; 150px keeps the follow
 *  reading as tracking across the panel without going sluggish.
 *
 *  Click-to-react (2026-09-20, blobstudio-grade richness request): poking
 *  the avatar plays a random reaction from the FULL interaction set —
 *  never the same one twice in a row — and resolves back to the live
 *  agent mood on its own clock. Transient by contract: a reaction is a
 *  gesture, never a session state, so it lives in local state only and
 *  is never written to the store.
 *
 *  The box size comes from CSS (`.gui-avatar-pet`, font-size driven) —
 *  NOT from an inline width. An inline size here outranks the transcript's
 *  40px gutter column, so the 64px chat avatar would overflow the very
 *  column the layout reserved for it; the avatar slot is exactly the case
 *  where the stylesheet, not the call site, knows the right number. */
function CompanionAvatar({
	companionState,
	state,
	size,
	tint,
	style: body,
	ink,
	material,
	still = false,
}: {
	/** The 31-state session reading (companion.ts). Absent only in previews
	 *  that fabricate a compact orb state; the orb mapping below is then the
	 *  honest fallback, never the primary source. */
	companionState?: CompanionState;
	state: OrbState;
	size: number;
	tint?: string;
	style?: string;
	/** Face ink override: repaints the palette's `--gui-pet-face` only. */
	ink?: BotFaceColor;
	/** Per-bot surface material; absent = plane (gloss off) for bot faces. */
	material?: BotMaterial;
	/** Static thumbnail mode: skips pointermove listeners, timers, and rAF loop. */
	still?: boolean;
}): ReactNode {
	const boxRef = useRef<HTMLSpanElement | null>(null);
	const gazeRef = useRef<GazeVec | null>(null);
	// Live decoration prefs — the avatar must match the floating pet and
	// the composer orb (gloss off / a wearable shows up here too).
	const decor = useCompanionDecor(still);
	// The transient click reaction (see the component doc above).
	const [reaction, setReaction] = useState<CompanionInteraction | null>(null);
	const lastReaction = useRef<CompanionInteraction | null>(null);
	const reactionTimer = useRef<number | null>(null);
	useEffect(
		() => () => {
			if (reactionTimer.current !== null) window.clearTimeout(reactionTimer.current);
		},
		[],
	);
	const poke = (): void => {
		if (still) return;
		const pick = randomCompanionInteraction(lastReaction.current);
		lastReaction.current = pick;
		setReaction(pick);
		if (reactionTimer.current !== null) window.clearTimeout(reactionTimer.current);
		reactionTimer.current = window.setTimeout(() => setReaction(null), AVATAR_REACTION_HOLD_MS);
	};
	useEffect(() => {
		if (still) return;
		const GAZE_RANGE_PX = 150;
		const onMove = (e: PointerEvent): void => {
			const el = boxRef.current;
			if (!el) return;
			const r = el.getBoundingClientRect();
			if (r.width <= 0) return;
			let gx = (e.clientX - (r.left + r.width / 2)) / GAZE_RANGE_PX;
			let gy = (e.clientY - (r.top + r.height / 2)) / GAZE_RANGE_PX;
			const len = Math.hypot(gx, gy);
			if (len > 1) {
				gx /= len;
				gy /= len;
			}
			gazeRef.current = { x: gx, y: gy, at: performance.now() };
		};
		window.addEventListener("pointermove", onMove);
		return () => window.removeEventListener("pointermove", onMove);
	}, [still]);
	return (
		<span
			ref={boxRef}
			className="gui-avatar-pet"
			style={
				{
					"--gui-pet-size": `${size}px`,
					...companionTintStyle(tint),
					...(ink ? { "--gui-pet-face": FACE_INK_COLORS[ink] } : {}),
				} as CSSProperties
			}
			role="img"
			onClick={still ? undefined : poke}
		>
			{/* CompanionArtBox, not a bare svg: `.gui-pet-svg` has no size rule of its own
			 * (gui-pet.css sizes `.gui-pet svg`, a descendant) — without the box
			 * the avatar svg resolves to nothing and the slot renders empty
			 * (2026-09-20 user: 「头像小球不显示了」). */}
			<CompanionArtBox size={size}>
				<BuiltinCompanionArt
					mood={companionState ? spriteMoodOfState(companionState) : THINKING_ORB_TO_SPRITE_MOOD[state]}
					state={companionState ?? THINKING_ORB_TO_COMPANION_STATE[state]}
					tier={tierForSize(size)}
					gazeRef={still ? undefined : gazeRef}
					interaction={still ? null : reaction}
					gloss={decor.gloss}
					finish={material && material !== "bead" ? material : "plane"}
					bead={material === "bead"}
					beadSize={material === "bead" ? (size <= 36 ? 16 : size <= 64 ? 12 : undefined) : undefined}
					accessory={decor.accessory}
					body={body}
					still={still}
				/>
			</CompanionArtBox>
		</span>
	);
}

/** OrbState → the shared signals contract, for call sites that only have the
 *  compact orb state (settings previews, older hosts). Aora renders from
 *  `renderSignals` whenever real signals are present; this fallback keeps the
 *  preset legible instead of faking states Aora cannot honestly receive. */
export const ORB_TO_SIGNALS: Record<OrbState, AgentSignals> = {
	listening: { phase: "idle" },
	working: { phase: "tool", activity: "working" },
	searching: { phase: "tool", activity: "searching" },
	solving: { phase: "thinking" },
	composing: { phase: "streaming" },
	shaping: { phase: "tool", activity: "generating" },
	waiting: { approvals: 1 },
};

function pixelFrameForOrb(state: OrbState): PixelPetFrameName {
	switch (state) {
		case "working":
		case "searching":
		case "solving":
		case "composing":
		case "shaping":
			return "working";
		default:
			return "idle";
	}
}

function pixelFrameForSignals(signals: AgentSignals): PixelPetFrameName {
	const cState = companionStateFromSignals(signals);
	if (cState === "happy" || cState === "celebrate" || cState === "proud" || cState === "playful") return "happy";
	if (cState === "drowsy" || cState === "powering-down") return "sleep";
	const mood = spriteMoodOfState(cState);
	return mood === "working" || mood === "analyzing" ? "working" : "idle";
}

function PixelPetAvatar({
	state,
	signals,
	size,
	style,
	still,
}: {
	state: OrbState;
	signals?: AgentSignals;
	size: number;
	style?: string;
	still?: boolean;
}): ReactNode {
	const targetId = `${PIXEL_PET_PREFIX}${style?.trim() || "musepi"}`;
	const pet = findPixelPetById(targetId) ?? BUILTIN_PIXEL_PETS[0]!;
	const frame = signals ? pixelFrameForSignals(signals) : pixelFrameForOrb(state);
	return <AnimatedPixelPet pet={pet} state={frame} size={size} paused={still} className="gui-avatar-pixel" />;
}

export const AVATAR_PRESETS: readonly AvatarPresetDef[] = [
	{
		id: "orbs",
		labelKey: "avatar orbs",
		render: (state, size, _seed, look) => (
			<ThinkingOrb state={state} size={size as 20 | 32 | 64} theme="auto" tint={look?.tint} />
		),
	},
	{
		id: "pet",
		labelKey: "avatar pet",
		render: (state, size, _seed, look) => (
			<CompanionAvatar
				state={state}
				size={size}
				tint={look?.tint}
				style={look?.style}
				ink={look?.ink}
				material={look?.material}
				still={look?.still}
			/>
		),
		// The r22 set has faces the seven-state orb cannot name. Reading the
		// signals directly is what makes the designed set follow a running
		// tool instead of showing the same "working" face for all of them.
		renderSignals: (signals, size, _seed, look) => (
			<CompanionAvatar
				companionState={companionStateFromSignals(signals)}
				state={orbStateFromSignals(signals)}
				size={size}
				tint={look?.tint}
				style={look?.style}
				ink={look?.ink}
				material={look?.material}
				still={look?.still}
			/>
		),
	},
	{
		id: "pixel",
		labelKey: "avatar pixel",
		render: (state, size, _seed, look) => (
			<PixelPetAvatar state={state} size={size} style={look?.style} still={look?.still} />
		),
		renderSignals: (signals, size, _seed, look) => (
			<PixelPetAvatar
				state={orbStateFromSignals(signals)}
				signals={signals}
				size={size}
				style={look?.style}
				still={look?.still}
			/>
		),
	},
	{
		id: "hex",
		labelKey: "avatar hex",
		render: (state, size, _seed, look) => (
			<HexAvatar
				state={state}
				size={size}
				tint={look?.tint}
				ink={look?.ink ? FACE_INK_COLORS[look.ink] : undefined}
			/>
		),
	},
	{
		id: "spark",
		labelKey: "avatar spark",
		render: (state, size, _seed, look) => (
			<SparkAvatar
				state={state}
				size={size}
				tint={look?.tint}
				ink={look?.ink ? FACE_INK_COLORS[look.ink] : undefined}
			/>
		),
	},
	{ id: "punk", labelKey: "avatar punk", render: (_state, size, seed) => <PunkAvatar size={size} seed={seed} /> },
	{
		id: "aora",
		labelKey: "avatar aora",
		render: (state, size, seed, look) => (
			<AoraAvatar
				signals={ORB_TO_SIGNALS[state]}
				size={size}
				seed={seed}
				tint={look?.tint}
				shape={look?.style}
				still={look?.still}
			/>
		),
		renderSignals: (signals, size, seed, look) => (
			<AoraAvatar
				signals={signals}
				size={size}
				seed={seed}
				tint={look?.tint}
				shape={look?.style}
				still={look?.still}
			/>
		),
	},
];

export function avatarPreset(id: string): AvatarPresetDef {
	return AVATAR_PRESETS.find(p => p.id === id) ?? AVATAR_PRESETS[0]!;
}
