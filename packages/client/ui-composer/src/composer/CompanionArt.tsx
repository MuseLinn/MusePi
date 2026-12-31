/**
 * CompanionArt — the agent companion (伙伴) renderer.
 *
 * Two sources:
 *  - builtin: a hand-drawn SVG MusePi mascot (note-bot) with per-mood
 *    overlay layers — silhouette stays theme-stable, mood decals adapt
 *    (layered architecture: static body + FaceLayers).
 *  - petdex: an imported Petdex spritesheet (8×9 frame grid) animated via
 *    CSS background-position; mood selects the row, columns cycle frames.
 */

import type { AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import { aoraSignalsFromCompanionHost } from "@musepi/client-core/src/lib/aora-state";
import {
	activeCompanionArt,
	type CompanionArtDescriptor,
	companionEnabled,
	type CompanionInteraction,
	type CompanionPlacement,
	companionScale,
	type CompanionState,
	companionSubagentMinisEnabled,
	effectiveCompanionPlacement,
	migrateSpritePackageContent,
	resolveSpriteAnimation,
	resolveSvgSetState,
	SPRITE_CONTENT_TARGET_H,
	SPRITE_MOOD_ANIM,
	type SpriteAtlasGeometry,
	type SpriteAtlasState,
	type SpriteMood,
	spriteMoodOfState,
} from "@musepi/client-core/src/lib/companion";
import {
	type BeadCell,
	beadHolesFromFace,
	type BodyPointLike,
	buildBeadGrid,
	classifyBeadIvory,
} from "@musepi/client-core/src/lib/companion-beads";
import { gazeShapeMulOf, isKnownBody, polyOf } from "@musepi/client-core/src/lib/companion-body";
import {
	type CompanionAccessory,
	type CompanionDecor,
	companionDecor,
} from "@musepi/client-core/src/lib/companion-decor";
import {
	CompanionEffects,
	type CompanionEffectTier,
	effectsForState,
	TIER_STRENGTH,
} from "@musepi/client-core/src/lib/companion-effects";
import {
	PET_CHANGED_EVENT,
	PET_INTERACTION_EVENT,
	type PetInteractionKind,
} from "@musepi/client-core/src/lib/companion-events";
import {
	companionStateDirection,
	DEFAULT_DRIFT_MS,
	driftMsForState,
	type Face,
	FACE_BOX,
	faceFor,
	interactionDirection,
	lerpFace,
	moodDirection,
	mouthFrame,
	mouthQuadPoints,
	mouthSpecFor,
	mouthStroke,
	springStep,
	toPath,
} from "@musepi/client-core/src/lib/companion-face";
import {
	advanceGazeMotion,
	createGazeMotionState,
	type GazeVec,
	nextBlinkDelay,
} from "@musepi/client-core/src/lib/companion-gaze";
import {
	faceTravelForAttention,
	followHeadPose,
	GAZE_HEAD_ROLL_ABSORB_DEG,
	headphonePose2D,
	headphonesAllowedForBody,
} from "@musepi/client-core/src/lib/companion-gaze-follow";
import {
	advanceCompanionGesture,
	type CompanionGestureInput,
	companionGestureTransform,
	createCompanionGestureMotion,
} from "@musepi/client-core/src/lib/companion-gesture";
import {
	COMPANION_INTERACTION_MOTION,
	COMPANION_MOOD_MOTION,
	COMPANION_STATE_MOTION,
	gazeDrift,
	motionTransform,
} from "@musepi/client-core/src/lib/companion-motion";
import { projectFaceRing, projectOpenPolyline, toOpenPath } from "@musepi/client-core/src/lib/companion-sphere";
import {
	BUILTIN_PIXEL_PETS,
	findPixelPetById,
	type PixelPetDefinition,
	type PixelPetFrameName,
} from "@musepi/client-core/src/lib/pixel-pets";
import {
	type AnimationEvent as ReactAnimationEvent,
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AnimatedPixelPet } from "./AnimatedPixelPet";
import { AoraAvatar } from "./AoraAvatar";

export type { GazeVec } from "@musepi/client-core/src/lib/companion-gaze";

/** Live pet prefs: re-resolves when settings change (the settings page
 *  dispatches PET_CHANGED_EVENT after saving; storage events cover other
 *  tabs/pet windows). */
export function useCompanionArt(): {
	enabled: boolean;
	mode: CompanionPlacement;
	art: CompanionArtDescriptor;
	decor: CompanionDecor;
} {
	const [state, setState] = useState(() => ({
		enabled: companionEnabled(),
		mode: effectiveCompanionPlacement(),
		art: activeCompanionArt(),
		decor: companionDecor(),
	}));
	useEffect(() => {
		// Old imported packages lack the contentH scan — backfill once so
		// their render size normalizes like builtins.
		migrateSpritePackageContent();
		const refresh = (): void =>
			setState({
				enabled: companionEnabled(),
				mode: effectiveCompanionPlacement(),
				art: activeCompanionArt(),
				decor: companionDecor(),
			});
		window.addEventListener(PET_CHANGED_EVENT, refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener(PET_CHANGED_EVENT, refresh);
			window.removeEventListener("storage", refresh);
		};
	}, []);
	return state;
}

/** Decoration sub-state for renderers that are NOT the settings page (chat
 *  avatar, desktop pet window): resolves once and follows the same events,
 *  so a settings toggle lands everywhere without threading props. */
export function useCompanionDecor(still = false): CompanionDecor {
	const [decor, setDecor] = useState<CompanionDecor>(() => companionDecor());
	useEffect(() => {
		if (still) return;
		const refresh = (): void => setDecor(companionDecor());
		window.addEventListener(PET_CHANGED_EVENT, refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener(PET_CHANGED_EVENT, refresh);
			window.removeEventListener("storage", refresh);
		};
	}, [still]);
	return decor;
}

/* ── Refs the engine writes to. Every value the frame clock touches lives
 *  in a ref: a morph is ~50 points changing per frame, and routing that
 *  through React state would re-render the whole composer 60× a second. */
interface MascotRefs {
	eyeRefs: [RefObject<SVGPathElement | null>, RefObject<SVGPathElement | null>];
	mouthRef: RefObject<SVGPathElement | null>;
	shellRef: RefObject<SVGGElement | null>;
	/** Outer builtin-only gesture rig. Session motion stays on shellRef. */
	gestureTransformRef: RefObject<SVGGElement | null>;
	/** The wearable group (headphones). The engine leans it with the gaze so
	 *  the wear reads as sitting on a turning head, not pasted on the front. */
	accessoryRef: RefObject<SVGGElement | null>;
	/** Per-entry clock (ms since the current state was entered). Handed to
	 *  the effects layer so the dash tails ride the same flight clock the
	 *  body's `dash` motion does — different clocks would detach the tail
	 *  from the dot it trails. */
	entryClockRef: RefObject<number>;
	/** Live bead (拼豆) rig — registered by Silhouette while bead mode is on,
	 *  null otherwise. The engine reclassifies this FIXED grid against each
	 *  frame's live face holes and rewrites only the base-circle fills whose
	 *  ivory state flipped, so the eyes blink/gaze/morph inside the beads
	 *  exactly like the r22 preview's per-frame resample — without routing
	 *  ~1000 cells through React state at 60fps. */
	beadRef: RefObject<BeadLiveState | null>;
	/** The latest frame's bead holes (live eye rings + thickened mouth),
	 *  written by the engine every tick. Silhouette reads it when the grid
	 *  mounts/remounts (body or size change) so a React re-render paints the
	 *  CURRENT face, never the rest pose. */
	beadHolesRef: RefObject<Array<[number, number]>[] | null>;
}

/** The mounted bead grid the engine paints into: the fixed cells, their
 *  base-colour circles (the glass siblings never change), the ivory flags
 *  currently painted, and the group carrying the live count attributes. */
interface BeadLiveState {
	beads: BeadCell[];
	fills: Array<SVGCircleElement | null>;
	flags: boolean[];
	group: SVGGElement | null;
}

/** Blend weight of the mood's `drift` face during idle — subtle on purpose.
 *  The face should feel like it keeps finding new poses to rest in, not like
 *  it is cycling a slideshow. */
const DRIFT_MAX = 0.18;

/** Cursor gaze lives in a ref: the engine reads it per frame, so a stream of
 *  pointer updates never re-renders React. Samples carry renderer timestamps
 *  so a stationary pointer can return attention to centre without more IPC. */
export type GazeRef = RefObject<GazeVec | null>;

/** Morph duration constants (ms). Down-blink is fast, up-blink is slower —
 *  a symmetric blink reads mechanical. */
const MORPH_MS = 420;
const BLINK_DOWN_MS = 90;
const BLINK_UP_MS = 150;

/**
 * The mascot frame loop. Three systems run on one clock so they stay
 * coherent:
 *
 *   FACE    A spring-eased morph between the face we came from, this mood's
 *           face, its drift face, and the blink lash. Because every ring has
 *           the same point count, the morph is point-by-point interpolation
 *           rather than a cut.
 *   MOUTH   Re-derived every frame from the *current* eye positions, which is
 *           why it tracks the morph instead of lagging behind it.
 *   BODY    The mood's motion numbers evaluated at the clock. Also drives the
 *           ground shadow in counter-phase, so the orb reads as floating.
 */
/** gazeRef: optional live cursor target (GazeVec). Present → the eyes track
 *  the cursor (attack/glide); absent/omitted → authored drift only.
 *
 *  `interaction` is the transient user-reaction override (poke / notice /
 *  pre-sleep): when set it REPLACES the mood's face + motion for its
 *  duration, because a startle is not a shade of "working". The engine keys
 *  off the resolved direction, so switching to (or off) an interaction
 *  replays the morph and the one-shot entrance exactly like a mood change.
 *
 *  `state` is the 31-value session axis (companion.ts). When present it WINS over
 *  `mood` for both the face and the body table — the seven moods are a
 *  spritesheet contract, not an expressive one. Absent, the engine behaves
 *  exactly as it did before (hosts migrate one call site at a time).
 *  `tier` is the render-size tier, which scales motion amplitude down so a
 *  24px avatar does not visibly vibrate. */
function useMascotEngine(
	mood: SpriteMood,
	gazeRef?: GazeRef,
	interaction?: CompanionInteraction | null,
	state?: CompanionState | null,
	tier: CompanionEffectTier = "full",
	gestureRef?: RefObject<CompanionGestureInput>,
	bodyName = "sphere",
	still = false,
): MascotRefs {
	const eye0 = useRef<SVGPathElement | null>(null);
	const eye1 = useRef<SVGPathElement | null>(null);
	const mouthRef = useRef<SVGPathElement | null>(null);
	const shellRef = useRef<SVGGElement | null>(null);
	const gestureTransformRef = useRef<SVGGElement | null>(null);
	const accessoryRef = useRef<SVGGElement | null>(null);
	const beadRef = useRef<BeadLiveState | null>(null);
	const beadHolesRef = useRef<Array<[number, number]>[] | null>(null);
	const gazeSmooth = useRef(createGazeMotionState());
	const gestureSmooth = useRef(createCompanionGestureMotion());
	// ── Cross-direction continuity (refs, NOT effect closure): every mood
	// or interaction change re-runs the frame effect, and anything a switch
	// must NOT reset outlives it in these.
	// lastExpr/lastSpec — the face as the previous frame actually painted
	// it (blink included, gaze excluded): the source the next morph eases
	// FROM. The engine used to seed `from` with the NEW target, so every
	// switch was a hard cut and the morph machinery never played once
	// (2026-09-20, user: 表情切换是「突变的」而不是自然的).
	const lastExpr = useRef<Face | null>(null);
	const lastSpec = useRef<number[] | null>(null);
	// phase — the persistent loop clock (idle drift, saccade, body loops).
	// Resetting it per switch would jump every sine mid-arc; letting it run
	// keeps loops seamless across directions.
	const phaseRef = useRef(0);
	// entry — time since THIS direction was entered; drives the one-shot
	// enter/settle motions (reset per switch by the frame effect).
	const entryRef = useRef(0);
	// blink — phase persisted too: a blink in flight is never cut short by
	// a mood change. `next` stays wall-clock (compared against `now`).
	const blinkRef = useRef({ t: 1, next: performance.now() + 900 });

	// Static per-mood face data — decoded once per mood, never per frame.
	const prepped = useMemo(() => {
		const dir = interaction
			? interactionDirection(interaction)
			: state
				? companionStateDirection(state)
				: moodDirection(mood);
		const base = faceFor(dir.eyes);
		return {
			base,
			drift: faceFor(dir.drift ?? dir.eyes),
			lash: faceFor("closed"),
			mouth: mouthSpecFor(dir.eyes),
			mouthDrift: mouthSpecFor(dir.drift ?? dir.eyes),
			blinkMs: dir.blinkMs,
			look: dir.look,
			driftMs: interaction || !state ? DEFAULT_DRIFT_MS : driftMsForState(state),
			motion:
				(interaction
					? COMPANION_INTERACTION_MOTION[interaction]
					: state
						? (COMPANION_STATE_MOTION[state] ?? COMPANION_MOOD_MOTION[spriteMoodOfState(state)])
						: COMPANION_MOOD_MOTION[mood]) ?? {},
			strength: TIER_STRENGTH[tier],
		};
	}, [mood, interaction, state, tier]);

	useEffect(() => {
		if (still) {
			// Static preview (e.g. avatar picker tiles): paint the rest pose
			// once without starting a 60fps rAF loop.
			eye0.current?.setAttribute("d", toPath(prepped.base[0]));
			eye1.current?.setAttribute("d", toPath(prepped.base[1]));
			const frame = mouthFrame(prepped.base, prepped.mouth);
			mouthRef.current?.setAttribute("d", toOpenPath(mouthQuadPoints(frame, prepped.mouth)));
			mouthRef.current?.setAttribute("stroke-width", mouthStroke(prepped.mouth).toFixed(2));
			shellRef.current?.setAttribute("transform", `translate(${SIDE} ${TOP})`);
			return;
		}
		let raf = 0;
		let last = performance.now();
		// One-shot entrance clock: a new direction replays its arrival.
		entryRef.current = 0;
		// Morph source: whatever the face ACTUALLY looked like on the last
		// frame before this change — not the new target. First mount has no
		// history: start exactly on the new base.
		const from: Face = lastExpr.current ?? prepped.base;
		const fromSpec: number[] = lastSpec.current ?? prepped.mouth;
		let morphT = lastExpr.current ? 0 : 1;
		if (!lastExpr.current) {
			// Seed the paths so the first frame never paints an invalid empty d.
			eye0.current?.setAttribute("d", toPath(prepped.base[0]));
			eye1.current?.setAttribute("d", toPath(prepped.base[1]));
		}

		const tick = (now: number): void => {
			const dt = Math.min(now - last, 64);
			last = now;
			phaseRef.current += dt;
			entryRef.current += dt;
			const elapsed = phaseRef.current;
			const entryElapsed = entryRef.current;

			// ── blink: fast close, slower open. Each state's cadence is the
			// centre of a jittered interval, not a fixed metronome. Zero keeps
			// the no-blink contract; an in-flight blink still finishes.
			const blink = blinkRef.current;
			if (prepped.blinkMs > 0 && blink.t >= 1 && now >= blink.next) {
				blink.t = 0;
				blink.next = now + nextBlinkDelay(prepped.blinkMs, Math.random());
			}
			if (blink.t < 1) blink.t = Math.min(1, blink.t + dt / (blink.t < 0.5 ? BLINK_DOWN_MS : BLINK_UP_MS));

			// ── face morph, eased FROM the last painted frame (see lastExpr).
			if (morphT < 1) morphT = Math.min(1, morphT + dt / MORPH_MS);
			const base = lerpFace(from, prepped.base, springStep(morphT));
			// The drift face eases in on a slow sine once the morph has landed,
			// so a long idle keeps making new faces without ever looking busy.
			// The drift clock is per-state (companion-face.ts STATE_DRIFT_MS): busy
			// states find a new resting pose faster than ambient ones.
			const driftT = morphT >= 1 ? (Math.sin(elapsed / prepped.driftMs) * 0.5 + 0.5) * DRIFT_MAX : 0;
			let rings = lerpFace(base, prepped.drift, driftT);
			// The mouth morphs in lockstep with the eyes (last painted spec →
			// the new base spec), then picks up the drift.
			let spec = mixSpec(
				mixSpec(fromSpec, prepped.mouth, springStep(morphT)),
				prepped.mouthDrift,
				morphT >= 1 ? driftT / DRIFT_MAX : 0,
			);
			if (blink.t < 1) {
				// Ease toward the lash on both halves of the blink. `blink.t`
				// runs 0→1 across close-then-open, so the bell is the weight.
				const w = blink.t < 0.5 ? blink.t * 2 : (1 - blink.t) * 2;
				rings = lerpFace(rings, prepped.lash, w * 0.96);
				spec = mixSpec(spec, prepped.mouth, w * 0.6);
			}
			// Remember the painted face — BEFORE the gaze offset (the gaze is
			// a view-space translate, not part of the expression) — as the
			// next switch's morph source.
			lastExpr.current = rings;
			lastSpec.current = spec;

			// ── gaze: the eyes and head sample the same pointer through
			// independent time constants. A stationary sample becomes a centre
			// target after three seconds; removing the source instead releases
			// attention back to the state's authored drift.
			const gs = advanceGazeMotion(gazeSmooth.current, gazeRef?.current ?? null, dt, now);
			const gaze = gazeDrift(elapsed, prepped.look);
			const att = gs.attention;
			// Rest travel stays at 42; follow blends both axes toward the
			// anatomy micro-translation. The Rodrigues projector, not
			// applyYaw, maps the translated face plane onto the sphere.
			const isSphere = bodyName === "sphere";
			const travel = faceTravelForAttention(att, isSphere);
			const gx = (gaze.x * (1 - att) + gs.eyeX * att) * travel.x;
			const gy = (gaze.y * (1 - att) + gs.eyeY * att) * travel.y;
			const pose = followHeadPose({
				headX: gs.headX,
				headY: gs.headY,
				attention: att,
				isSphere,
				gazeShapeMul: gazeShapeMulOf(bodyName),
			});
			const mapped: Face = [
				rings[0].map(([x, y]) => [x + gx, y + gy] as [number, number]),
				rings[1].map(([x, y]) => [x + gx, y + gy] as [number, number]),
			];
			const projected0 = projectFaceRing(mapped[0], pose);
			const projected1 = projectFaceRing(mapped[1], pose);
			const face0 = projected0.hidden ? mapped[0] : projected0.pts;
			const face1 = projected1.hidden ? mapped[1] : projected1.pts;

			eye0.current?.setAttribute("d", toPath(face0));
			eye1.current?.setAttribute("d", toPath(face1));
			// Mouth stays the product quadratic, sampled in the face plane
			// and then projected with the same map. Do not invent a mouth
			// from unused layout fields, and do not clip an open stroke
			// with a horizon arc.
			const frame = mouthFrame(mapped, spec);
			const mouthPts = projectOpenPolyline(mouthQuadPoints(frame, spec), pose);
			mouthRef.current?.setAttribute("d", toOpenPath(mouthPts));
			mouthRef.current?.setAttribute("stroke-width", mouthStroke(spec).toFixed(2));
			// ── bead holes (拼豆): the SAME projected face painted above,
			// reclassifying the fixed grid for this frame — blink, gaze,
			// head pose, mood morph and drift included, mouth hole and all
			// (the r22 preview resamples every frame; so do we). Stored even
			// while bead mode is off so a later mount paints the current
			// face, never the rest pose.
			const beadLive = beadRef.current;
			if (beadLive) {
				const beadHoles = beadHolesFromFace(face0, face1, mouthPts, mouthStroke(spec) / 2);
				beadHolesRef.current = beadHoles;
				applyBeadHoles(beadLive, beadHoles);
			}

			// ── body. The slower head channel rolls the rig toward the pointer;
			// the faster eye channel stays on the sphere's projected face.
			const shell = shellRef.current;
			if (shell) {
				// Loops ride the persistent phase; one-shot motion rides the
				// per-entry clock and replays on every direction change.
				const motion = motionTransform(prepped.motion, elapsed, prepped.strength, FACE_BOX, entryElapsed);
				shell.setAttribute(
					"transform",
					`translate(${SIDE} ${TOP}) ${motion} rotate(${(gs.headX * att * GAZE_HEAD_ROLL_ABSORB_DEG).toFixed(2)} ${ORB_C} ${ORB_C})`.trim(),
				);
			}
			const gestureRig = gestureTransformRef.current;
			if (gestureRig) {
				const gesture = advanceCompanionGesture(gestureSmooth.current, gestureRef?.current ?? null, dt, now);
				gestureRig.setAttribute("transform", companionGestureTransform(gesture, FACE_BOX));
			}
			// Wearables use the same slow head channel. Their local roll adds
			// only the part not already inherited from the shell.
			const acc = accessoryRef.current;
			if (acc) {
				// Headphones stay 2D (tx/ty only, yaw/pitch = 0) and only on
				// the default gold sphere. The 1.08 scale is authored sizing,
				// not a follow pose.
				const hp = headphonesAllowedForBody(bodyName) ? headphonePose2D(gs.headX, gs.headY, att) : { tx: 0, ty: 0 };
				acc.setAttribute(
					"transform",
					`translate(${hp.tx.toFixed(2)} ${hp.ty.toFixed(2)}) translate(${ORB_C} ${ORB_C}) scale(${HEADPHONE_SCALE}) translate(${-ORB_C} ${-ORB_C})`,
				);
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [prepped, bodyName, still]);
	return {
		eyeRefs: [eye0, eye1],
		mouthRef,
		shellRef,
		gestureTransformRef,
		accessoryRef,
		entryClockRef: entryRef,
		beadRef,
		beadHolesRef,
	};
}

/** Blend two mouth specs. All four numbers are independent, so a plain
 *  per-slot lerp is exactly right here. */
function mixSpec(a: number[], b: number[], t: number): number[] {
	if (t <= 0) return a;
	if (t >= 1) return b;
	return a.map((v, i) => v + ((b[i] ?? v) - v) * t);
}

/* ── Builtin SVG mascot (orb-bot v7, brand default) ──────────────────────
 * A levitating tech orb — the floating-desktop-pet archetype the GrokBot
 * companion mascots share: one dominant silhouette (the sphere), one
 * signature feature (the tilted gold orbit ring), one emissive face.
 *
 * This is an ENGINE, not an illustration. The face is authored as control
 * numbers in lib/companion-face.ts (two eye rings plus four mouth numbers per
 * shape) and rendered through a sphere projection with a spring morph, so it
 * eases between expressions instead of cutting. Body motion is a data table
 * (lib/companion-motion.ts) read by a frame clock, which is how a mood can bob AND
 * squash AND sway at once.
 *
 * Palette is deliberately two families — graphite shell and brand gold —
 * with red appearing exactly once, on the error face. A limited palette is
 * what makes a mascot read as designed rather than assembled. */

/** The ball plus the breathing room the orbit ring needs. The engine authors
 *  the face in a FACE_BOX square and the silhouette *is* that square, so the
 *  face paints at scale 1 straight onto the ball with no anchor scale to keep
 *  in sync — the rig only needs to frame the ring's overhang.
 *
 *  The rig used to reserve HEADROOM for the crown's beacon mast and a FLOOR
 *  for the hover-thrust / ground-shadow family. Both are gone (2026-09-20,
 *  companion-decor.ts): with them the padding was ~1.28× the ball and the ball
 *  rendered at only ~77% of the box — which is exactly why an inline 30px
 *  box produced a ~23px ball that still read as oversized once the wrapper
 *  was sized by CSS. The box now hugs the art: SIDE still frames the ring
 *  (rx 104 of a 228.5 ball, tilted -18°, so a little air is needed left and
 *  right), TOP/BOTTOM clear the ring's vertical travel plus its sink while
 *  the body motions.
 *
 *  Everything inside the rig is authored around the sphere centre
 *  (FACE_BOX/2, matching the engine's own SPHERE_C); the rig itself is
 *  shifted by (SIDE, TOP) once, in the frame loop, so the padding never
 *  leaks into the art. */
const TOP = 36;
const SIDE = 32;
const BOTTOM = 20;
const VIEW_W = FACE_BOX + SIDE * 2;
const VIEW_H = FACE_BOX + TOP + BOTTOM;

/** The box ratio every host resolves against (`.gui-pet`'s
 *  `aspect-ratio: var(--gui-pet-ratio, …)`). Exported and written by
 *  CompanionArt so the padding constants above stay the single source: the old
 *  literal 1.037 sat in two stylesheet rules and nothing ever wrote the
 *  variable, so retuning VIEW would have desynced the box silently — every
 *  host would keep reserving the OLD ratio and stretch the orb. */
export const COMPANION_ART_BOX_RATIO = VIEW_W / VIEW_H;

/** Sphere centre in orb-local coordinates — the engine's own SPHERE_C. The
 *  rig shifts this down by TOP and right by SIDE into the padded view. */
const ORB_C = FACE_BOX / 2;
const ORB_R = FACE_BOX / 2;

/** Resolve a picker body id onto the r22 catalogue; unknown values become the default sphere. */
function resolveBodyName(name?: string): string {
	return isKnownBody(name) ? name : "sphere";
}

/** Fit an r22 outline into the authored sphere radius, in orb-local
 *  coordinates (the same points `shellPathFor` joins into a path). */
function scaledBodyPoints(name: string): Array<[number, number]> {
	const poly = polyOf(name);
	let max = 0;
	for (const [x, y] of poly) max = Math.max(max, Math.hypot(x, y));
	const scale = max > 0 ? ORB_R / max : ORB_R;
	return poly.map(([x, y]) => [ORB_C + x * scale, ORB_C + y * scale]);
}

const SHELL_PATH_CACHE = new Map<string, string>();

/** Fit an r22 outline into the authored sphere radius and emit an SVG path (cached per body). */
function shellPathFor(name: string): string {
	const cached = SHELL_PATH_CACHE.get(name);
	if (cached !== undefined) return cached;
	const parts = scaledBodyPoints(name).map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
	const path = `${parts.join(" ")} Z`;
	SHELL_PATH_CACHE.set(name, path);
	return path;
}

interface StaticFacePaths {
	eye0: string;
	eye1: string;
	mouth: string;
	mouthWidth: string;
}

const STATIC_FACE_CACHE = new Map<string, StaticFacePaths>();
const STATIC_BEAD_CACHE = new Map<string, ReturnType<typeof buildBeadGrid>>();

function staticFaceFor(mood: SpriteMood, state?: CompanionState | null): StaticFacePaths {
	const key = `${mood}:${state ?? ""}`;
	const cached = STATIC_FACE_CACHE.get(key);
	if (cached) return cached;
	const dir = state ? companionStateDirection(state) : moodDirection(mood);
	const rings = faceFor(dir.eyes);
	const spec = mouthSpecFor(dir.eyes);
	const frame = mouthFrame(rings, spec);
	const out: StaticFacePaths = {
		eye0: toPath(rings[0]),
		eye1: toPath(rings[1]),
		mouth: toOpenPath(mouthQuadPoints(frame, spec)),
		mouthWidth: mouthStroke(spec).toFixed(2),
	};
	STATIC_FACE_CACHE.set(key, out);
	return out;
}

function staticBeadGridFor(bodyName: string, beadSize?: number): ReturnType<typeof buildBeadGrid> {
	const key = `${bodyName}:${beadSize ?? ""}`;
	const cached = STATIC_BEAD_CACHE.get(key);
	if (cached) return cached;
	const grid = buildBeadGrid(scaledBodyPoints(bodyName), REST_EYE_HOLES, beadSize);
	STATIC_BEAD_CACHE.set(key, grid);
	return grid;
}

/** Rest-pose eye rings, in orb-local face units — only the bead grid's
 *  FIRST-paint holes, before the engine's first tick. From the next frame
 *  on, the engine reclassifies the fixed grid against the live holes every
 *  tick (see useMascotEngine), and Silhouette repaints from those latest
 *  holes on every (re)mount, so this rest pose never persists past mount. */
const REST_EYE_HOLES: Face = faceFor(moodDirection("rest").eyes);

/** Shell palette fallbacks for bead fills — the same literals the shell
 *  gradient stops carry (companion-palette derivation), so a bead cell
 *  resolves identically before the palette vars land. */
const BEAD_SHELL_FALLBACK = {
	a: "oklch(89.07% 0.0798 79.84deg)",
	b: "oklch(75.07% 0.1036 79.84deg)",
	c: "oklch(41.29% 0.0907 79.84deg)",
} as const;

/** Resolve one bead's two-stop shade recipe to a CSS fill: a color-mix of
 *  the live shell vars at the preview's palette position. Ivory hole cells
 *  keep the preview's ivory literal. */
function beadFill(cell: BeadCell): string {
	if (cell.ivory) return "#EAE8E7";
	const { from, to, t } = cell.shade;
	const fromVar = `var(--gui-pet-shell-${from}, ${BEAD_SHELL_FALLBACK[from]})`;
	const toVar = `var(--gui-pet-shell-${to}, ${BEAD_SHELL_FALLBACK[to]})`;
	return `color-mix(in oklab, ${fromVar} ${((1 - t) * 100).toFixed(1)}%, ${toVar} ${(t * 100).toFixed(1)}%)`;
}

/** Paint one frame's live holes into the mounted bead grid: reclassify,
 *  then rewrite ONLY the base-circle fills whose ivory state flipped (and
 *  the group's count attributes when the ivory total moved). The glass
 *  highlight siblings are untouched — they carry no colour of their own. */
function applyBeadHoles(live: BeadLiveState, holes: readonly (readonly BodyPointLike[])[]): void {
	const flags = classifyBeadIvory(live.beads, holes);
	let ivoryN = 0;
	for (let i = 0; i < flags.length; i++) {
		const ivory = flags[i]!;
		if (ivory) ivoryN++;
		if (live.flags[i] === ivory) continue;
		live.flags[i] = ivory;
		const el = live.fills[i];
		if (el) el.style.fill = beadFill({ ...live.beads[i]!, ivory });
	}
	if (live.group) {
		live.group.setAttribute("data-bead-count", String(live.beads.length - ivoryN));
		live.group.setAttribute("data-bead-ivory", String(ivoryN));
	}
}

/** 2D shell lean, in degrees, at full horizontal follow attention.
 *  The face itself turns with the r22 head pose; this is only a small
 *  body roll so the shell joins the eyes. */

/** Uniform headset sizing about the sphere centre. Padding above (TOP 36 /
 *  SIDE 32) clears the concentric icon-matched arch and sculpted dome earcups
 *  even at max 2D follow gaze shift (HP_TX_ABSORB = 6, HP_TY_ABSORB = 8).
 *  Applied in the frame loop's accessory transform, NOT as a static group
 *  attribute — the engine owns that attribute and rewrites it every frame. */
const HEADPHONE_SCALE = 1.0;

const HP_BAND_R = 132;
const HP_PAD_R = 125.5;
const HP_CREASE_R = 127.5;
const HP_HI_R = 135.9;
const HP_BAND_DEG = 19;
const HP_BAND_RAD = (HP_BAND_DEG * Math.PI) / 180;
const HP_BX = +(HP_BAND_R * Math.cos(HP_BAND_RAD)).toFixed(2);
const HP_BY = +(-HP_BAND_R * Math.sin(HP_BAND_RAD)).toFixed(2);
const HP_PX = +(HP_PAD_R * Math.cos(HP_BAND_RAD)).toFixed(2);
const HP_PY = +(-HP_PAD_R * Math.sin(HP_BAND_RAD)).toFixed(2);
const HP_CX = +(HP_CREASE_R * Math.cos(HP_BAND_RAD)).toFixed(2);
const HP_CY = +(-HP_CREASE_R * Math.sin(HP_BAND_RAD)).toFixed(2);
const HP_HX1 = +(HP_HI_R * Math.cos((148 * Math.PI) / 180)).toFixed(2);
const HP_HY1 = +(-HP_HI_R * Math.sin((148 * Math.PI) / 180)).toFixed(2);
const HP_HX2 = +(HP_HI_R * Math.cos((62 * Math.PI) / 180)).toFixed(2);
const HP_HY2 = +(-HP_HI_R * Math.sin((62 * Math.PI) / 180)).toFixed(2);
const HP_CUP_X = 118.5;
const HP_CUP_Y = 5;

/** Sculpted studio over-ear cup hugging the sphere's cheek tangent
 *  (matches `apps/desktop/build/icon.png` — outer domed faceplate peeking past
 *  a stepped capsule housing, recessed shadow seam, and plump inner cushion
 *  pressed flush against the ball). Drawn in left-ear coords centered at (0, 0). */
function HeadphoneCup({ side, gradients }: { side: -1 | 1; gradients: PetGradientIds }): ReactNode {
	// Flip horizontally for the right ear so cushion always faces the sphere.
	const dir = side === -1 ? 1 : -1;
	return (
		<g transform={`scale(${dir} 1)`}>
			{/* Outer domed faceplate peeking past stepped housing ring */}
			<path
				d="M -11.5 -27.5 C -18 -27, -21 -16.5, -21 0 C -21 16.5, -18 27, -11.5 27.5 Z"
				fill={paintUrl(gradients.wearPlate)}
				stroke="rgba(92,74,52,0.38)"
				strokeWidth="1.2"
			/>
			{/* Stepped outer housing shell (smooth D-capsule profile) */}
			<path
				d="M 1.5 -34.5 C -7.5 -35, -14.8 -27.5, -15.6 0 C -14.8 27.5, -7.5 35, 1.5 34.5 C 4.2 22, 4.2 -22, 1.5 -34.5 Z"
				fill={paintUrl(gradients.wear)}
				stroke="rgba(92,74,52,0.36)"
				strokeWidth="1.35"
			/>
			{/* Recessed bezel groove separating outer shell & faceplate */}
			<path
				d="M -10 -30 C -13.5 -23, -14.8 -12, -14.8 0 C -14.8 12, -13.5 23, -10 30"
				fill="none"
				stroke="rgba(92,74,52,0.28)"
				strokeWidth="1.2"
				strokeLinecap="round"
			/>
			{/* Upper specular sheen following the sphere's top-left light */}
			<path
				d="M -3.5 -30.5 C -8.6 -27.5, -11.4 -18, -11.8 -4"
				fill="none"
				stroke="var(--gui-pet-wear-hi, #ffffff)"
				strokeWidth="2.2"
				strokeLinecap="round"
				opacity="0.72"
			/>
			{/* Soft shadow seam separating outer housing from plush cushion */}
			<path
				d="M 1.4 -33.6 C 3.8 -20, 3.8 20, 1.4 33.6"
				fill="none"
				stroke="rgba(78,60,38,0.42)"
				strokeWidth="2.1"
				strokeLinecap="round"
			/>
			{/* Plush inner ear cushion pressed flush against curved sphere cheek */}
			<ellipse
				cx={6.2}
				cy={0}
				rx={8.0}
				ry={33.5}
				fill={paintUrl(gradients.wearPad)}
				stroke="rgba(92,74,52,0.3)"
				strokeWidth="1.25"
			/>
			<path
				d="M 4.5 -26 C 2.0 -18, 1.8 -8, 2.2 -1"
				fill="none"
				stroke="rgba(255,253,248,0.65)"
				strokeWidth="1.8"
				strokeLinecap="round"
			/>
		</g>
	);
}

/** Machined slider collar aligned tangent to the headband arch + tapered yoke
 *  stem flaring into the earcup housing shoulder. Drawn in sphere-centered coords. */
function HeadphoneYoke({ side, gradients }: { side: -1 | 1; gradients: PetGradientIds }): ReactNode {
	const dir = side === -1 ? 1 : -1;
	const cx1 = -HP_BX - 14.5 * Math.sin(HP_BAND_RAD);
	const cy1 = HP_BY + 14.5 * Math.cos(HP_BAND_RAD);
	return (
		<g transform={`scale(${dir} 1)`}>
			<path
				d={`M ${(cx1 + 4.0).toFixed(2)} ${(cy1 - 3).toFixed(2)} C ${(cx1 + 3.2).toFixed(2)} ${(cy1 + 6).toFixed(2)}, ${(-HP_CUP_X - 1.0).toFixed(2)} ${(HP_CUP_Y - 35).toFixed(2)}, ${(-HP_CUP_X + 0.5).toFixed(2)} ${(HP_CUP_Y - 26).toFixed(2)} L ${(-HP_CUP_X - 11.6).toFixed(2)} ${(HP_CUP_Y - 25).toFixed(2)} C ${(-HP_CUP_X - 11.0).toFixed(2)} ${(HP_CUP_Y - 34).toFixed(2)}, ${(cx1 - 4.8).toFixed(2)} ${(cy1 + 4).toFixed(2)}, ${(cx1 - 4.4).toFixed(2)} ${(cy1 - 4).toFixed(2)} Z`}
				fill={paintUrl(gradients.wear)}
				stroke="rgba(92,74,52,0.34)"
				strokeWidth="1.25"
				strokeLinejoin="round"
			/>
			<g transform={`translate(${-HP_BX} ${HP_BY}) rotate(${HP_BAND_DEG})`}>
				<rect
					x={-8.4}
					y={-3}
					width={16.8}
					height={14.2}
					rx={3.2}
					fill={paintUrl(gradients.wear)}
					stroke="rgba(92,74,52,0.36)"
					strokeWidth="1.3"
				/>
				<line x1={-8} y1={1.2} x2={8} y2={1.2} stroke="rgba(92,74,52,0.28)" strokeWidth="1.1" />
				<rect
					x={-6.6}
					y={10.4}
					width={13.2}
					height={4.4}
					rx={1.6}
					fill="#dcd3c3"
					stroke="rgba(92,74,52,0.32)"
					strokeWidth="1.1"
				/>
			</g>
		</g>
	);
}

/**
 * Surface finish for the builtin shell, mapped onto the existing gloss
 * modulation (the `gloss` boolean + `--flat` class + gloss ellipses):
 * - `plane` (and a bot with no material): gloss off — flat class on, no
 *   gloss ellipses;
 * - `matte`: gloss off without the flat class (shaded shell, no specular);
 * - `metallic`: gloss on, specular strengthened by CSS
 *   (`.gui-pet-svg--finish-metallic`);
 * - `fluffy`: gloss on, specular softened by CSS
 *   (`.gui-pet-svg--finish-fluffy`).
 * When `finish` is absent the legacy `gloss` prop rules alone (the
 * floating pet's decor pref) — bot avatars pass an explicit finish
 * derived from their stored material, absent material = `plane`.
 */
/** Per-instance gradient ids. Static ids (`gui-pet-grad-shell`, …) were shared
 *  by every mounted CompanionArt: with several pet faces in one document
 *  (bot management, chat, toasts) every `url(#…)` resolved to the FIRST
 *  gradient in tree order, so later faces wore the first face's palette. */
interface PetGradientIds {
	shell: string;
	ring: string;
	wear: string;
	wearPad: string;
	wearPlate: string;
	wearShadow: string;
	rose: string;
	beadGlass: string;
	eye: string;
	eyeErr: string;
}

function petGradientIds(seed: string): PetGradientIds {
	const base = `gui-pet-g-${seed}`;
	return {
		shell: `${base}-shell`,
		ring: `${base}-ring`,
		wear: `${base}-wear`,
		wearPad: `${base}-wear-pad`,
		wearPlate: `${base}-wear-plate`,
		wearShadow: `${base}-wear-shadow`,
		rose: `${base}-rose`,
		eye: `${base}-eye`,
		eyeErr: `${base}-eye-err`,
		beadGlass: `${base}-bead-glass`,
	};
}

function paintUrl(id: string): string {
	return `url(#${id})`;
}

export type CompanionFinish = "plane" | "matte" | "metallic" | "fluffy";

function Mascot({
	mood,
	state,
	tier = "full",
	gazeRef,
	gestureRef,
	interaction,
	gloss,
	finish,
	accessory = "none",
	body,
	bead,
	beadSize,
	still = false,
	paused = false,
}: {
	mood: SpriteMood;
	/** Session state (companion.ts CompanionState). Optional — without it the sprite
	 *  renders the legacy 7-mood behaviour with no effects. */
	state?: CompanionState | null;
	/** Render-size tier: which effects survive and how loud the body moves. */
	tier?: CompanionEffectTier;
	gazeRef?: GazeRef;
	gestureRef?: RefObject<CompanionGestureInput>;
	interaction?: CompanionInteraction | null;
	gloss: boolean;
	/** Surface finish override; see {@link CompanionFinish}. */
	finish?: CompanionFinish;
	accessory?: CompanionAccessory;
	/** r22 companion body id (sphere, capsule, bean, …). */
	body?: string;
	/** Bead (拼豆) paint mode (companion-beads.ts). Default off — smooth
	 *  rendering is untouched when omitted/false. */
	bead?: boolean;
	/** Bead cell size in face units (clamped 6–28 inside the grid builder). */
	beadSize?: number;
	/** Static thumbnail mode: paints rest pose once with no rAF loop or effects. */
	still?: boolean;
	/** Pause the live silhouette (accessories stay) without the still thumbnail. */
	paused?: boolean;
}): ReactNode {
	const bodyName = resolveBodyName(body);
	const glossOn = finish ? finish === "metallic" || finish === "fluffy" : gloss;
	const flat = finish ? finish === "plane" : !gloss;
	if (still) {
		return (
			<StillCompanionArt
				mood={mood}
				state={state}
				bodyName={bodyName}
				gloss={glossOn}
				flat={flat}
				finish={finish}
				bead={bead}
				beadSize={beadSize}
			/>
		);
	}
	return (
		<LiveCompanionArt
			mood={mood}
			state={state}
			tier={tier}
			gazeRef={gazeRef}
			interaction={interaction}
			gestureRef={gestureRef}
			gloss={glossOn}
			flat={flat}
			finish={finish}
			accessory={accessory}
			bodyName={bodyName}
			bead={bead}
			beadSize={beadSize}
			paused={paused}
		/>
	);
}

/** Ultra-lightweight pure-SVG preview for static thumbnails (avatar picker
 *  tiles, mood swatches): zero engine hooks, zero refs, zero effects, and
 *  module-cached silhouette/face paths. */
function StillCompanionArt({
	mood,
	state,
	bodyName,
	gloss,
	flat,
	finish,
	bead,
	beadSize,
}: {
	mood: SpriteMood;
	state?: CompanionState | null;
	bodyName: string;
	gloss: boolean;
	flat: boolean;
	finish?: CompanionFinish;
	bead?: boolean;
	beadSize?: number;
}): ReactNode {
	const seed = useId().replace(/[^a-zA-Z0-9]/g, "");
	const shellId = `${seed}-s`;
	const eyeId = `${seed}-e`;
	const ringId = `${seed}-r`;
	const beadGlassId = `${seed}-b`;
	const isSphere = bodyName === "sphere";
	const beadOn = bead === true;
	const face = staticFaceFor(mood, state);
	const beadGrid = beadOn ? staticBeadGridFor(bodyName, beadSize) : null;
	return (
		<svg
			className={`gui-pet-svg gui-pet-svg--${mood}${state ? ` gui-pet-svg--${state}` : ""}${flat ? " gui-pet-svg--flat" : ""}${finish ? ` gui-pet-svg--finish-${finish}` : ""} gui-pet-svg--still`}
			viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
			xmlns="http://www.w3.org/2000/svg"
			style={
				{
					"--gui-pet-paint-shell": paintUrl(shellId),
					"--gui-pet-paint-ring": paintUrl(ringId),
					"--gui-pet-paint-eye": paintUrl(eyeId),
				} as CSSProperties
			}
			aria-hidden
		>
			<defs>
				<radialGradient id={shellId} cx="0.34" cy="0.26" r="0.92">
					<stop offset="0" stopColor="var(--gui-pet-shell-a, oklch(89.07% 0.0798 79.84deg))" />
					<stop offset="0.5" stopColor="var(--gui-pet-shell-b, oklch(75.07% 0.1036 79.84deg))" />
					<stop offset="1" stopColor="var(--gui-pet-shell-c, oklch(41.29% 0.0907 79.84deg))" />
				</radialGradient>
				{isSphere ? (
					<linearGradient id={ringId} x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stopColor="var(--gui-pet-gold-a, oklch(93.07% 0.0518 79.85deg))" />
						<stop offset="0.5" stopColor="var(--gui-pet-gold-b, oklch(81.07% 0.1101 79.85deg))" />
						<stop offset="1" stopColor="var(--gui-pet-gold-c, oklch(45.04% 0.0777 79.85deg))" />
					</linearGradient>
				) : null}
				<radialGradient id={eyeId} cx="0.5" cy="0.3" r="0.78">
					<stop offset="0" stopColor="#ffffff" />
					<stop offset="0.45" stopColor="var(--gui-pet-face, #f4f6f9)" />
					<stop offset="1" stopColor="color-mix(in oklab, var(--gui-pet-face, #f4f6f9) 82%, #8f96a3)" />
				</radialGradient>
				{beadOn ? (
					<radialGradient id={beadGlassId} cx="0.32" cy="0.28" r="0.72">
						<stop offset="0" stopColor="#ffffff" stopOpacity="0.55" />
						<stop offset="1" stopColor="#ffffff" stopOpacity="0" />
					</radialGradient>
				) : null}
			</defs>
			<g transform={`translate(${SIDE} ${TOP})`}>
				{isSphere ? (
					<ellipse
						className="gui-pet-svg__ring gui-pet-svg__ring--back"
						cx={ORB_C}
						cy={ORB_C + 3}
						rx="104"
						ry="34"
						transform={`rotate(-18 ${ORB_C} ${ORB_C + 3})`}
					/>
				) : null}
				{isSphere ? (
					<circle
						className="gui-pet-svg__shell"
						cx={ORB_C}
						cy={ORB_C}
						r={ORB_R}
						style={beadOn ? { fill: "none", stroke: "none" } : undefined}
					/>
				) : (
					<path
						className="gui-pet-svg__shell"
						d={shellPathFor(bodyName)}
						style={beadOn ? { fill: "none", stroke: "none" } : undefined}
					/>
				)}
				{beadGrid ? (
					<g className="gui-pet-svg__beads">
						{beadGrid.beads.map((cell, i) => (
							<circle key={i} cx={cell.x} cy={cell.y} r={cell.r} style={{ fill: beadFill(cell) }} />
						))}
					</g>
				) : null}
				{gloss && !beadOn ? (
					<ellipse
						className="gui-pet-svg__gloss"
						cx={ORB_C - 26}
						cy={ORB_C - 48}
						rx="42"
						ry="24"
						transform={`rotate(-26 ${ORB_C - 26} ${ORB_C - 48})`}
					/>
				) : null}
				<g className="gui-pet-svg__face">
					<path className="gui-pet-svg__eye" d={face.eye0} />
					<path className="gui-pet-svg__eye" d={face.eye1} />
					<path className="gui-pet-svg__mouth" d={face.mouth} strokeWidth={face.mouthWidth} />
				</g>
				{isSphere ? (
					<path
						className="gui-pet-svg__ring gui-pet-svg__ring--front"
						d={`M ${ORB_C - 98.9} ${ORB_C + 35.1} A 104 34 -18 0 0 ${ORB_C + 98.9} ${ORB_C - 29.1}`}
					/>
				) : null}
			</g>
		</svg>
	);
}

function LiveCompanionArt({
	mood,
	state,
	tier,
	gazeRef,
	interaction,
	gestureRef,
	gloss,
	flat,
	finish,
	accessory,
	bodyName,
	bead,
	beadSize,
	paused = false,
}: {
	mood: SpriteMood;
	state?: CompanionState | null;
	tier?: CompanionEffectTier;
	gazeRef?: RefObject<GazeVec | null>;
	interaction?: CompanionInteraction | null;
	gestureRef?: RefObject<CompanionGestureInput>;
	gloss: boolean;
	flat: boolean;
	finish?: CompanionFinish;
	accessory: CompanionAccessory;
	bodyName: string;
	bead?: boolean;
	beadSize?: number;
	/** Rest pose with no rAF; accessories stay on the live silhouette. */
	paused?: boolean;
}): ReactNode {
	const gradientSeed = useId().replace(/[^a-zA-Z0-9]/g, "");
	const gradients = useMemo(() => petGradientIds(gradientSeed), [gradientSeed]);
	const refs = useMascotEngine(mood, gazeRef, interaction, state, tier, gestureRef, bodyName, paused);
	const bodyRef = useRef<SVGGElement | null>(null);
	return (
		<svg
			className={`gui-pet-svg gui-pet-svg--${mood}${state ? ` gui-pet-svg--${state}` : ""}${flat ? " gui-pet-svg--flat" : ""}${finish ? ` gui-pet-svg--finish-${finish}` : ""}${interaction ? ` gui-pet-svg--${interaction}` : ""}`}
			viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
			xmlns="http://www.w3.org/2000/svg"
			style={
				{
					"--gui-pet-paint-shell": paintUrl(gradients.shell),
					"--gui-pet-paint-ring": paintUrl(gradients.ring),
					"--gui-pet-paint-eye": paintUrl(gradients.eye),
					"--gui-pet-paint-eye-err": paintUrl(gradients.eyeErr),
				} as CSSProperties
			}
			aria-hidden
		>
			<Silhouette
				{...refs}
				bodyRef={bodyRef}
				gloss={gloss}
				accessory={accessory}
				state={state}
				tier={tier}
				bodyName={bodyName}
				bead={bead}
				beadSize={beadSize}
				gradients={gradients}
				still={paused}
			/>
		</svg>
	);
}

/** The silhouette, the materials and the mounting points the engine drives.
 *  Order matters: the orbit ring is drawn in two halves so it reads as one
 *  loop passing around the body rather than a band stuck on its front.
 *
 *  Floor layers (thrust / bounce / ground) and the crown beacon used to live
 *  here unconditionally. They are gone — see companion-decor.ts. `gloss` is the
 *  surface-shading opt-out; `accessory` is the wearable pick (none / note /
 *  headphones), drawn inside the rig so it rides the body motion. */
function Silhouette({
	eyeRefs,
	mouthRef,
	shellRef,
	gestureTransformRef,
	accessoryRef,
	entryClockRef,
	beadRef,
	beadHolesRef,
	bodyRef,
	gloss,
	accessory,
	state,
	tier = "full",
	bodyName = "sphere",
	bead,
	beadSize,
	gradients,
	still = false,
}: MascotRefs & {
	/** The shared body unit the effects layer drives (see Mascot). */
	bodyRef: RefObject<SVGGElement | null>;
	gloss: boolean;
	accessory: CompanionAccessory;
	state?: CompanionState | null;
	tier?: CompanionEffectTier;
	bodyName?: string;
	bead?: boolean;
	beadSize?: number;
	gradients: PetGradientIds;
	still?: boolean;
}): ReactNode {
	const isSphere = bodyName === "sphere";
	const showHeadphones = accessory === "headphones" && headphonesAllowedForBody(bodyName);
	const shellPath = useMemo(() => (isSphere ? "" : shellPathFor(bodyName)), [isSphere, bodyName]);
	const beadOn = bead === true;
	// The bead GRID (cell positions + shades) is fixed per body+size; only
	// the ivory classification is live — the engine reclassifies it against
	// each frame's holes. The rest-pose holes passed here paint frame one,
	// before the first tick. Null while bead mode is off, so smooth
	// rendering pays nothing for the feature.
	const beadGrid = useMemo(
		() => (beadOn ? buildBeadGrid(scaledBodyPoints(bodyName), REST_EYE_HOLES, beadSize) : null),
		[beadOn, bodyName, beadSize],
	);
	const beadFillRefs = useRef<Array<SVGCircleElement | null>>([]);
	const beadGroupRef = useRef<SVGGElement | null>(null);
	// Hand the mounted grid to the frame engine — and paint the LATEST live
	// holes into the fresh circles before first paint, so a body/size/mood
	// re-render never flashes the rest pose back. Layout effect, not passive:
	// it runs after commit, before paint.
	useLayoutEffect(() => {
		if (!beadGrid) {
			beadRef.current = null;
			return;
		}
		const live: BeadLiveState = {
			beads: beadGrid.beads,
			fills: beadFillRefs.current,
			flags: beadGrid.beads.map(b => b.ivory),
			group: beadGroupRef.current,
		};
		beadRef.current = live;
		const holes = beadHolesRef.current;
		if (holes) applyBeadHoles(live, holes);
		return () => {
			if (beadRef.current === live) beadRef.current = null;
		};
	}, [beadGrid, beadRef, beadHolesRef]);
	const clipId = `gui-pet-shell-clip-${useId().replace(/:/g, "")}`;
	// The face yields where an effect OWNS the read: during a dash flight
	// the body IS a 21% comet head, and a morphing face on it is noise. The
	// dots/glyph body-yields no longer live here — they drive the shared
	// body group itself (bodyRef, pet-effects updateDots/updateGlyph), so
	// the face fades and shrinks WITH the ball instead of being CSS-dimmed
	// behind an effect.
	const fx = state ? effectsForState(state, tier) : [];
	const faceClass = `gui-pet-svg__face${fx.includes("dash") ? " gui-pet-svg__face--hidden" : ""}`;
	return (
		<g aria-hidden className="gui-pet-svg__silhouette">
			<defs>
				{/* Shell: the sphere IS the accent — lit crown, body, terminator.
				 * The fallback trio is the brand-gold dark-theme derivation
				 * (companion-palette.ts: L .87/.75/.41 at the accent hue, accent-level
				 * chroma), so the pre-palette first paint is already the bright
				 * warm orb. History is the lesson here: two hand-picked
				 * graphite fallbacks shipped (#4a5768/#26303d/#0e141c then
				 * #7d7159/#453a24/#1c1408) and were reported as 「颜色都是黑色
				 * 球体而不是主题色」 / 「品牌金色，但显示的还是黑色带点黄」; the
				 * DERIVED value then fixed the fallbacks but the derivation
				 * itself (dark graphite at L .56/.36/.19) was read as black a
				 * THIRD time (「现在依然是黑色为底色」). A dark desaturated shell
				 * is a black ball to the eye — the derivation now rides the
				 * accent and the fallback must always be the derived value.
				 * CompanionPaletteVars is the single source. */}
				<radialGradient id={gradients.shell} cx="0.34" cy="0.26" r="0.92">
					<stop offset="0" stopColor="var(--gui-pet-shell-a, oklch(89.07% 0.0798 79.84deg))" />
					<stop offset="0.5" stopColor="var(--gui-pet-shell-b, oklch(75.07% 0.1036 79.84deg))" />
					<stop offset="1" stopColor="var(--gui-pet-shell-c, oklch(41.29% 0.0907 79.84deg))" />
				</radialGradient>
				{/* Orbit ring: the accent (brand gold by default), brightest where
				 * it crosses the light (top-left) and dimmest at the far side.
				 * This is the surface that carries the theme, now that the face
				 * is white. */}
				{isSphere ? (
					<linearGradient id={gradients.ring} x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stopColor="var(--gui-pet-gold-a, oklch(93.07% 0.0518 79.85deg))" />
						<stop offset="0.15" stopColor="var(--gui-pet-gold-a, oklch(93.07% 0.0518 79.85deg))" />
						<stop offset="0.5" stopColor="var(--gui-pet-gold-b, oklch(81.07% 0.1101 79.85deg))" />
						<stop offset="0.86" stopColor="var(--gui-pet-gold-c, oklch(45.04% 0.0777 79.85deg))" />
						<stop
							offset="1"
							stopColor="color-mix(in oklab, var(--gui-pet-gold-c, oklch(45.04% 0.0777 79.85deg)) 70%, var(--gui-pet-gold-b, oklch(81.07% 0.1101 79.85deg)))"
						/>
					</linearGradient>
				) : null}
				{showHeadphones ? (
					<>
						<linearGradient id={gradients.wear} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0" stopColor="var(--gui-pet-wear-a, #fffdf9)" />
							<stop offset="0.58" stopColor="var(--gui-pet-wear-b, #e8dfd2)" />
							<stop offset="1" stopColor="var(--gui-pet-wear-shade, #bdb2a0)" />
						</linearGradient>
						<linearGradient id={gradients.wearPad} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0" stopColor="#ece5d9" />
							<stop offset="0.5" stopColor="#d8cebe" />
							<stop offset="1" stopColor="#a59a88" />
						</linearGradient>
						<linearGradient id={gradients.wearPlate} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0" stopColor="#fffdf9" />
							<stop offset="0.65" stopColor="#e6ddd0" />
							<stop offset="1" stopColor="#c6bba8" />
						</linearGradient>
						<radialGradient id={gradients.wearShadow} cx="0.5" cy="0.5" r="0.5">
							<stop offset="0" stopColor="rgba(48, 30, 8, 0.46)" />
							<stop offset="1" stopColor="rgba(48, 30, 8, 0)" />
						</radialGradient>
						<linearGradient id={gradients.rose} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0" stopColor="var(--gui-pet-rose-a, oklch(83% 0.05 40))" />
							<stop offset="0.55" stopColor="var(--gui-pet-rose-b, oklch(72% 0.075 35))" />
							<stop offset="1" stopColor="var(--gui-pet-rose-c, oklch(58% 0.07 32))" />
						</linearGradient>
					</>
				) : null}
				<radialGradient id={gradients.eye} cx="0.5" cy="0.3" r="0.78">
					<stop offset="0" stopColor="#ffffff" />
					<stop offset="0.45" stopColor="var(--gui-pet-face, #f4f6f9)" />
					<stop offset="1" stopColor="color-mix(in oklab, var(--gui-pet-face, #f4f6f9) 82%, #8f96a3)" />
				</radialGradient>
				{still ? null : (
					<radialGradient id={gradients.eyeErr} cx="0.5" cy="0.3" r="0.78">
						<stop offset="0" stopColor="#ffd9d5" />
						<stop offset="0.45" stopColor="var(--color-danger)" />
						<stop offset="1" stopColor="color-mix(in oklab, var(--color-danger) 60%, #000)" />
					</radialGradient>
				)}
				{beadOn ? (
					<radialGradient id={gradients.beadGlass} cx="0.32" cy="0.28" r="0.72">
						<stop offset="0" stopColor="#ffffff" stopOpacity="0.55" />
						<stop offset="0.35" stopColor="#ffffff" stopOpacity="0.14" />
						<stop offset="1" stopColor="#ffffff" stopOpacity="0" />
					</radialGradient>
				) : null}
			</defs>
			<g className="gui-pet-svg__body">
				{/* The rig. Orb-local coordinates; shifted into the padded view
				 * and then driven by the frame loop for mood motion. THREE
				 * siblings share the padding shift: the effects layers sit
				 * OUTSIDE the motion rig on purpose — they are authored in
				 * world space (the dash tails sample the flight path on their
				 * own, via the shared entry clock), and inheriting the body's
				 * motion transform would fling the dash head to twice the
				 * flight offset and drag every trail along with the body it
				 * is supposed to trail. */}
				<g transform={`translate(${SIDE} ${TOP})`}>
					{/* ── Effects, BACK layer (trails / dash) ── drawn under the
					 * shell on purpose: the ball occludes whatever passes
					 * behind it, and that occlusion is what turns a flat decal
					 * into something orbiting a body. This mount point replaces
					 * the old hardcoded three-dot CSS spinner (2026-09-20) —
					 * three static lights on a spun circle could say "busy" and
					 * nothing else, while the session has 31 things to say. */}
					{still ? null : (
						<CompanionEffects
							state={state}
							layer="behind"
							tier={tier}
							clockRef={entryClockRef}
							bodyRef={bodyRef}
							bodyPaint={paintUrl(gradients.shell)}
						/>
					)}
				</g>
				<g ref={gestureTransformRef} className="gui-pet-svg__gesture">
					<g ref={shellRef} transform={`translate(${SIDE} ${TOP})`}>
						{/* The body unit the effects drive directly (bodyRef): the
						 * dots dissolve it, the glyph steps it aside. Everything
						 * that IS the pet rides inside — wearables too, so the
						 * headphones dissolve with the ball instead of hovering
						 * over a dot. */}
						<g ref={bodyRef}>
							{/* Orbit ring, back half — behind the shell, so the front arc
							 * reads as the same loop coming round. The ring is a signature
							 * of the default sphere; other r22 silhouettes omit it. */}
							{isSphere ? (
								<ellipse
									className="gui-pet-svg__ring gui-pet-svg__ring--back"
									cx={ORB_C}
									cy={ORB_C + 3}
									rx="104"
									ry="34"
									transform={`rotate(-18 ${ORB_C} ${ORB_C + 3})`}
								/>
							) : (
								<clipPath id={clipId}>
									<path d={shellPath} />
								</clipPath>
							)}
							{/* Shell — the default sphere keeps its authored circle; other
							 * r22 bodies use the approved outline, scaled to the same radius.
							 * Bead mode keeps the same silhouette element fill-less
							 * (the preview's bead-silhouette path) and paints the bead
							 * grid in its place; the inline style outranks the
							 * stylesheet shell fill. */}
							{isSphere ? (
								<circle
									className="gui-pet-svg__shell"
									cx={ORB_C}
									cy={ORB_C}
									r={ORB_R}
									style={beadOn ? { fill: "none", stroke: "none" } : undefined}
									data-bead-silhouette={beadOn ? "1" : undefined}
								/>
							) : (
								<path
									className="gui-pet-svg__shell"
									d={shellPath}
									style={beadOn ? { fill: "none", stroke: "none" } : undefined}
									data-bead-silhouette={beadOn ? "1" : undefined}
								/>
							)}
							{beadGrid && (
								<g
									ref={beadGroupRef}
									className="gui-pet-svg__beads"
									data-bead-count={beadGrid.count}
									data-bead-ivory={beadGrid.ivory}
									data-bead-size={beadGrid.size}
								>
									{beadGrid.beads.map((cell, i) => (
										<g key={i} transform={`translate(${cell.x} ${cell.y})`}>
											<circle
												cx={0}
												cy={0}
												r={cell.r}
												ref={el => {
													beadFillRefs.current[i] = el;
												}}
												style={{ fill: beadFill(cell) }}
											/>
											<circle cx={0} cy={0} r={cell.r} fill={paintUrl(gradients.beadGlass)} />
										</g>
									))}
								</g>
							)}
							{/* Crown gloss + secondary catch-light + specular sweep:
							 * cheap sphericity, and the one decoration that is correct
							 * in every context (companion-decor.ts). Off → the shell reads as
							 * a flat silhouette, which is the quieter look some users
							 * asked for. Non-sphere silhouettes clip the highlights so they
							 * do not spill past the outline. */}
							{gloss && !beadOn && (
								<g clipPath={isSphere ? undefined : `url(#${clipId})`}>
									<ellipse
										className="gui-pet-svg__gloss"
										cx={ORB_C - 34}
										cy={ORB_C - 57}
										rx="31"
										ry="14"
										transform={`rotate(-22 ${ORB_C - 34} ${ORB_C - 57})`}
									/>
									<ellipse
										className="gui-pet-svg__gloss-dot"
										cx={ORB_C - 56}
										cy={ORB_C - 30}
										rx="7"
										ry="4"
										transform={`rotate(-22 ${ORB_C - 56} ${ORB_C - 30})`}
									/>
									<ellipse
										className="gui-pet-svg__sweep"
										cx={ORB_C - 20}
										cy={ORB_C - 64}
										rx="15"
										ry="5.6"
										transform={`rotate(-22 ${ORB_C - 20} ${ORB_C - 64})`}
									/>
								</g>
							)}
							{/* The face, in the engine's own coordinates — no offset needed,
							 * because the rig already sits on the sphere centre. All three
							 * paths are rewritten every frame. */}
							<g className={faceClass}>
								{/* Bead mode (r22): the ivory beads ARE the eyes — the filled
								 * eye paths would cover the live holes and double the blink,
								 * so they stand down while beads are on. The mouth stroke
								 * stays, drawn over its own ivory hole. Smooth mode is
								 * untouched (no style at all). */}
								<path
									className="gui-pet-svg__eye"
									ref={eyeRefs[0]}
									style={beadOn ? { display: "none" } : undefined}
								/>
								<path
									className="gui-pet-svg__eye"
									ref={eyeRefs[1]}
									style={beadOn ? { display: "none" } : undefined}
								/>
								<path className="gui-pet-svg__mouth" ref={mouthRef} />
							</g>
							{/* ── Wearable accessories (companion-decor.ts CompanionAccessory) ──
							 * Static art in orb-local coordinates: they scale with the
							 * ball and ride the body motion for free. Both are authored
							 * to stay inside the rig's TOP/SIDE padding — the note's
							 * stem top and the band apex were checked against the
							 * viewBox (TOP=24 / SIDE=20) so nothing clips. */}
							{showHeadphones && (
								<g ref={accessoryRef} className="gui-pet-svg__accessory">
									{/* Concentric circular headband arch + tangent-aligned collars +
									 * sculpted dome earcups (matching apps/desktop/build/icon.png). */}
									<g transform={`translate(${ORB_C} ${ORB_C})`}>
										{/* Soft cheek contact shadows right behind the ear cushions */}
										<ellipse
											cx={-ORB_R + 6}
											cy={HP_CUP_Y + 2}
											rx={12}
											ry={34}
											transform={`rotate(-5 ${-ORB_R + 6} ${HP_CUP_Y + 2})`}
											fill={paintUrl(gradients.wearShadow)}
										/>
										<ellipse
											cx={ORB_R - 6}
											cy={HP_CUP_Y + 2}
											rx={12}
											ry={34}
											transform={`rotate(5 ${ORB_R - 6} ${HP_CUP_Y + 2})`}
											fill={paintUrl(gradients.wearShadow)}
										/>
										{/* Outer rim outline, pearl headband shell, inner cushion pad, crease & specular */}
										<path
											d={`M ${-HP_BX} ${HP_BY} A ${HP_BAND_R} ${HP_BAND_R} 0 0 1 ${HP_BX} ${HP_BY}`}
											fill="none"
											stroke="rgba(92,74,52,0.36)"
											strokeWidth="16.4"
											strokeLinecap="butt"
										/>
										<path
											d={`M ${-HP_BX} ${HP_BY} A ${HP_BAND_R} ${HP_BAND_R} 0 0 1 ${HP_BX} ${HP_BY}`}
											fill="none"
											stroke={paintUrl(gradients.wear)}
											strokeWidth="13.8"
											strokeLinecap="butt"
										/>
										<path
											d={`M ${-HP_PX} ${HP_PY} A ${HP_PAD_R} ${HP_PAD_R} 0 0 1 ${HP_PX} ${HP_PY}`}
											fill="none"
											stroke="#aba08f"
											strokeWidth="4.2"
											strokeLinecap="butt"
										/>
										<path
											d={`M ${-HP_CX} ${HP_CY} A ${HP_CREASE_R} ${HP_CREASE_R} 0 0 1 ${HP_CX} ${HP_CY}`}
											fill="none"
											stroke="rgba(80,64,44,0.32)"
											strokeWidth="1.0"
											strokeLinecap="round"
										/>
										<path
											d={`M ${HP_HX1} ${HP_HY1} A ${HP_HI_R} ${HP_HI_R} 0 0 1 ${HP_HX2} ${HP_HY2}`}
											fill="none"
											stroke="rgba(255,255,255,0.88)"
											strokeWidth="2.6"
											strokeLinecap="round"
										/>
										<HeadphoneYoke side={-1} gradients={gradients} />
										<HeadphoneYoke side={1} gradients={gradients} />
										<g transform={`translate(${-HP_CUP_X} ${HP_CUP_Y}) rotate(-5)`}>
											<HeadphoneCup side={-1} gradients={gradients} />
										</g>
										<g transform={`translate(${HP_CUP_X} ${HP_CUP_Y}) rotate(5)`}>
											<HeadphoneCup side={1} gradients={gradients} />
										</g>
									</g>
								</g>
							)}
							{accessory === "note" && (
								<g className="gui-pet-svg__accessory">
									{/* An eighth-note mark ON the shell's upper right — a
									 * decal, not a floating charm (a floater would clip at
									 * the rig's headroom and read as the old beacon noise).
									 * Head + stem + flag, all in the ring's gold. */}
									<ellipse
										cx={ORB_C + 40}
										cy={ORB_C - 64}
										rx="11.5"
										ry="8.8"
										transform={`rotate(-18 ${ORB_C + 40} ${ORB_C - 64})`}
										fill={paintUrl(gradients.ring)}
									/>
									<path
										d={`M ${ORB_C + 50} ${ORB_C - 62} L ${ORB_C + 50} ${ORB_C - 100}`}
										stroke={paintUrl(gradients.ring)}
										strokeWidth="5.5"
										strokeLinecap="round"
									/>
									<path
										d={`M ${ORB_C + 50} ${ORB_C - 100} C ${ORB_C + 63} ${ORB_C - 94}, ${ORB_C + 66} ${ORB_C - 82}, ${ORB_C + 57} ${ORB_C - 70}`}
										fill="none"
										stroke={paintUrl(gradients.ring)}
										strokeWidth="5.5"
										strokeLinecap="round"
									/>
									{/* Echo dot — keeps the mark from reading as a lone
									 * speck; tucked back inside the shell edge. */}
									<circle
										cx={ORB_C + 58}
										cy={ORB_C - 44}
										r="4"
										fill={paintUrl(gradients.ring)}
										opacity="0.75"
									/>
								</g>
							)}
						</g>
					</g>
				</g>
				<g transform={`translate(${SIDE} ${TOP})`}>
					{/* ── Effects, FRONT layer (dots / confetti / pops / badge /
					 * glyph) ── content, not weather: they replace or annotate
					 * the face, so they paint over the whole body unit. */}
					<CompanionEffects
						state={state}
						layer="front"
						tier={tier}
						clockRef={entryClockRef}
						bodyRef={bodyRef}
						bodyPaint={paintUrl(gradients.shell)}
					/>
				</g>
			</g>
		</g>
	);
}

/** Builtin SVG pet (orb-bot v8) — natively speaks every SpriteMood,
 *  including the floating desktop pet's hover/dragging rows. `gazeRef`
 *  (optional) turns eye tracking on — see GazeVec. `interaction` overlays a
 *  transient user reaction (see companion-face.ts COMPANION_INTERACTIONS). `gloss`
 *  toggles the shell's surface shading (companion-decor.ts) — the React prop so
 *  the settings preview can render a specific option without touching
 *  storage; renderers that just want the live pref pass `useCompanionDecor()`. */
export function BuiltinCompanionArt({
	mood,
	state,
	tier,
	gazeRef,
	gestureRef,
	interaction,
	gloss = true,
	finish,
	accessory = "none",
	body,
	bead,
	beadSize,
	still = false,
	paused = false,
}: {
	mood: SpriteMood;
	/** Session state — see Mascot. Omit for legacy 7-mood rendering. */
	state?: CompanionState | null;
	tier?: CompanionEffectTier;
	gazeRef?: GazeRef;
	gestureRef?: RefObject<CompanionGestureInput>;
	interaction?: CompanionInteraction | null;
	gloss?: boolean;
	/** Surface finish (see {@link CompanionFinish}); when set it fully
	 *  determines the gloss modulation and `gloss` is ignored. */
	finish?: CompanionFinish;
	accessory?: CompanionAccessory;
	/** r22 companion body id. Omit for the default sphere. */
	body?: string;
	/** Bead (拼豆) paint mode — see Mascot. Default off. */
	bead?: boolean;
	beadSize?: number;
	/** Static thumbnail mode: paints rest pose once with no rAF loop. */
	still?: boolean;
	/** Pause the live silhouette while keeping accessories. */
	paused?: boolean;
}): ReactNode {
	return (
		<Mascot
			mood={mood}
			state={state}
			tier={tier}
			gazeRef={gazeRef}
			gestureRef={gestureRef}
			interaction={interaction}
			gloss={gloss}
			finish={finish}
			accessory={accessory}
			body={body}
			bead={bead}
			beadSize={beadSize}
			still={still}
			paused={paused}
		/>
	);
}

/** The sizing box for a bare builtin SVG — `.gui-pet` plus the two variables
 *  that make it resolvable outside a `CompanionArt`.
 *
 *  This exists because `.gui-pet-svg` (the svg root) has NO size rule of its
 *  own: gui-pet.css only sizes `.gui-pet svg`, a DESCENDANT selector. Any
 *  call site that rendered `<BuiltinCompanionArt>` without the wrapper — the
 *  chat avatar did, and every avatar slot went blank (2026-09-20 user:
 *  「头像小球不显示了」) — handed the svg an unresolvable box. Wrapping is
 *  the contract, so it is a component instead of a rule to remember.
 *
 *  `size` is the fallback box only (see CompanionArt); hosts that want a fixed
 *  slot size their own wrapper through `--gui-pet-height` (`.gui-pet--h`
 *  hosts) or `--gui-pet-width`. */
export function CompanionArtBox({
	size = 48,
	className,
	style,
	children,
}: {
	size?: number;
	className?: string;
	style?: CSSProperties;
	children: ReactNode;
}): ReactNode {
	return (
		<div
			className={`gui-pet${className ? ` ${className}` : ""}`}
			style={
				{
					"--gui-pet-fallback": `${size}px`,
					"--gui-pet-ratio": `${COMPANION_ART_BOX_RATIO}`,
					...style,
				} as CSSProperties
			}
		>
			{children}
		</div>
	);
}

/** The state-axis stage for imported sprites (SpriteSheetArt `state`).
 *
 *  This is the blobstudio SHAPE contract absorbed: the source's motion and
 *  effects are deliberately shape-agnostic ("an uploaded logo behaves
 *  exactly like the built-in circle"), so an imported pet rides the SAME
 *  engine as the builtin — body motion (pet-motion COMPANION_STATE_MOTION) and the
 *  effects layers (pet-effects) — with no per-shape code. Only the face
 *  tables do not apply: an arbitrary sheet has no eye/mouth rings to
 *  project onto.
 *
 *  Everything inside the stage is authored in FACE_BOX face units and
 *  normalized to the art's rendered size with ONE scale (`u`), so motion
 *  amplitudes and effect coordinates keep their source proportions at any
 *  host size. The effects' `htmlBodyRef` points at the art wrapper, so the
 *  dots dissolve the sprite and the glyph steps it aside exactly as they
 *  dissolve the builtin ball. */
function SpriteStateStage({
	mood,
	src,
	state,
	tier,
	frozen,
	smooth,
	isSvg,
	columns,
	rowCount,
	row,
	valid,
	cycleMs,
	loop,
	animationKey,
	onCycleEnd,
	u,
	artW,
	artH,
}: {
	mood: SpriteMood;
	src: string;
	state: CompanionState;
	tier: CompanionEffectTier;
	frozen: boolean;
	smooth: boolean;
	isSvg: boolean;
	columns: number;
	rowCount: number;
	row: number;
	valid: number;
	cycleMs: number;
	loop: boolean;
	animationKey?: string;
	onCycleEnd?(): void;
	/** px per face unit — the stage-to-host scale. */
	u: number;
	/** Art frame size in face units (content height = full box). */
	artW: number;
	artH: number;
}): ReactNode {
	const entryRef = useRef(0);
	const motionRef = useRef<HTMLDivElement | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const shellGradientId = `gui-pet-g-${useId().replace(/[^a-zA-Z0-9]/g, "")}-shell`;

	useEffect(() => {
		if (frozen) {
			const m = motionRef.current;
			if (m) m.style.transform = "";
			return;
		}
		let raf = 0;
		let last = performance.now();
		entryRef.current = 0;
		const motion = COMPANION_STATE_MOTION[state] ?? {};
		const strength = TIER_STRENGTH[tier];
		const tick = (now: number): void => {
			const dt = Math.min(now - last, 64);
			last = now;
			entryRef.current += dt;
			const m = motionRef.current;
			if (m) {
				m.style.transform = motionTransform(motion, entryRef.current, strength, FACE_BOX, entryRef.current) || "";
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [state, tier, frozen]);

	const artStyle: CSSProperties = {
		position: "absolute",
		left: `${(FACE_BOX - artW) / 2}px`,
		top: "0px",
		width: `${artW}px`,
		height: `${artH}px`,
		backgroundImage: `url("${src}")`,
		backgroundSize: `${artW * columns}px ${artH * rowCount}px`,
		backgroundPosition: isSvg ? "0 0" : `0 ${-(row * artH)}px`,
		animation: frozen ? "none" : `gui-petdex-cycle ${cycleMs}ms steps(${valid}) ${loop ? "infinite" : "1 forwards"}`,
		...(isSvg ? {} : { "--gui-petdex-cycle-end": `${-(artW * valid)}px` }),
	} as CSSProperties;

	const fxBox: CSSProperties = {
		position: "absolute",
		left: 0,
		top: 0,
		overflow: "visible",
		pointerEvents: "none",
	};
	const onAnimationEnd = (event: ReactAnimationEvent<HTMLDivElement>): void => {
		if (!loop && event.animationName === "gui-petdex-cycle") onCycleEnd?.();
	};

	return (
		<div style={{ position: "relative", width: `${artW * u}px`, height: `${artH * u}px` }} aria-hidden>
			<div
				style={{
					position: "absolute",
					left: "50%",
					top: "50%",
					width: `${FACE_BOX}px`,
					height: `${FACE_BOX}px`,
					transform: `translate(-50%, -50%) scale(${u})`,
					transformOrigin: "center",
				}}
			>
				<svg viewBox={`0 0 ${FACE_BOX} ${FACE_BOX}`} width={FACE_BOX} height={FACE_BOX} style={fxBox}>
					<defs>
						<radialGradient id={shellGradientId} cx="0.34" cy="0.26" r="0.92">
							<stop offset="0" stopColor="var(--gui-pet-shell-a, oklch(89.07% 0.0798 79.84deg))" />
							<stop offset="0.5" stopColor="var(--gui-pet-shell-b, oklch(75.07% 0.1036 79.84deg))" />
							<stop offset="1" stopColor="var(--gui-pet-shell-c, oklch(41.29% 0.0907 79.84deg))" />
						</radialGradient>
					</defs>
					<CompanionEffects
						state={state}
						layer="behind"
						tier={tier}
						clockRef={entryRef}
						htmlBodyRef={bodyRef}
						bodyPaint={paintUrl(shellGradientId)}
					/>
				</svg>
				<div ref={motionRef} style={{ position: "absolute", inset: 0 }}>
					<div ref={bodyRef} style={{ position: "absolute", inset: 0 }}>
						<div
							key={animationKey}
							className={`gui-petdex-sprite gui-petdex-sprite--${mood}${smooth || isSvg ? " gui-petdex-sprite--smooth" : ""}`}
							style={artStyle}
							onAnimationEnd={onAnimationEnd}
						/>
					</div>
				</div>
				<svg viewBox={`0 0 ${FACE_BOX} ${FACE_BOX}`} width={FACE_BOX} height={FACE_BOX} style={fxBox}>
					<CompanionEffects
						state={state}
						layer="front"
						tier={tier}
						clockRef={entryRef}
						htmlBodyRef={bodyRef}
						bodyPaint={paintUrl(shellGradientId)}
					/>
				</svg>
			</div>
		</div>
	);
}

export interface CompanionArtAction {
	name: string;
	nonce: number;
}

/** Spritesheet pet with a shared descriptor for legacy Petdex grids,
 *  explicit-state atlases and single-frame SVG packages. */
export function SpriteSheetArt({
	mood,
	src,
	width,
	height,
	format,
	rows,
	atlas,
	states,
	svgStates,
	contentH,
	scale = 1,
	frozen = false,
	smooth = false,
	state,
	tier = "full",
	action = null,
	direction = "left",
	onActionEnd,
}: {
	mood: SpriteMood;
	src: string;
	width: number;
	height: number;
	format?: "sheet" | "atlas" | "svg" | "svgset";
	rows?: readonly number[];
	atlas?: SpriteAtlasGeometry;
	states?: Readonly<Record<string, SpriteAtlasState>>;
	/** `svgset`: sanitized SVG data URLs per state (idle required). */
	svgStates?: Readonly<Record<string, string>>;
	contentH?: number;
	scale?: number;
	frozen?: boolean;
	smooth?: boolean;
	state?: CompanionState | null;
	tier?: CompanionEffectTier;
	action?: CompanionArtAction | null;
	direction?: "left" | "right";
	onActionEnd?(): void;
}): ReactNode {
	const anim = SPRITE_MOOD_ANIM[mood];
	const isSvg = format === "svg" || format === "svgset";
	const resolvedSrc =
		format === "svgset" && svgStates
			? (resolveSvgSetState(svgStates, mood, state, action?.name, direction)?.src ?? src)
			: src;
	const descriptor = resolveSpriteAnimation(
		{ width, height, format, rows, atlas, states },
		mood,
		action?.name,
		direction,
	);
	const { frameW, frameH, columns, rowCount, row, valid, cycleMs, loop } = descriptor;
	const k = scale * (contentH && contentH > 0 ? SPRITE_CONTENT_TARGET_H / contentH : 1);
	const animationKey = action ? `${action.name}:${action.nonce}` : undefined;
	const onAnimationEnd = (event: ReactAnimationEvent<HTMLDivElement>): void => {
		if (!loop && event.animationName === "gui-petdex-cycle") onActionEnd?.();
	};

	if (state) {
		const u = frameH > 0 ? (frameH * k) / FACE_BOX : 1;
		return (
			<SpriteStateStage
				mood={mood}
				src={resolvedSrc}
				state={state}
				tier={tier}
				frozen={frozen}
				smooth={smooth}
				isSvg={isSvg}
				columns={columns}
				rowCount={rowCount}
				row={row}
				valid={valid}
				cycleMs={cycleMs}
				loop={loop}
				animationKey={animationKey}
				onCycleEnd={onActionEnd}
				u={u}
				artW={FACE_BOX * (frameW / frameH)}
				artH={FACE_BOX}
			/>
		);
	}

	const style: CSSProperties = {
		width: `${frameW * k}px`,
		height: `${frameH * k}px`,
		backgroundImage: `url("${resolvedSrc}")`,
		backgroundSize: `${frameW * columns * k}px ${frameH * rowCount * k}px`,
		backgroundPosition: isSvg ? "0 0" : `0 ${-(row * frameH * k)}px`,
		animation: frozen
			? `gui-petdex-${anim.transform} ${anim.transformMs}ms ease-in-out infinite`
			: `gui-petdex-cycle ${cycleMs}ms steps(${valid}) ${loop ? "infinite" : "1 forwards"}, gui-petdex-${anim.transform} ${anim.transformMs}ms ease-in-out infinite`,
		...(frozen || isSvg ? {} : { "--gui-petdex-cycle-end": `${-(frameW * valid * k)}px` }),
	} as CSSProperties;
	return (
		<div
			key={animationKey}
			className={`gui-petdex-sprite gui-petdex-sprite--${mood}${smooth || isSvg ? " gui-petdex-sprite--smooth" : ""}`}
			style={style}
			onAnimationEnd={onAnimationEnd}
			aria-hidden
		/>
	);
}

/** Unified pet renderer, dispatching on the descriptor's drawing mode.
 *
 *  `vector` + builtin → the hand-drawn sphere engine below; every other
 *  resolved pet (sprite sheets, atlases, single-frame SVG packages) draws
 *  packaged art through `SpriteSheetArt`. The mode is the only dispatch key —
 *  `SpritePackage.format` is read by the frame resolver, never by callers.
 *
 *  Sizing is deliberately NOT the same for the two paths:
 *
 *  - petdex spritesheets bake their own frame geometry, so they carry an
 *    inline width/height (that is their intrinsic size) — unchanged.
 *  - the builtin SVG is a vector whose natural size is whatever its box is.
 *    It used to set an inline `width: size * scale` too, which was a bug:
 *    an inline style outranks every stylesheet rule, so the composer's
 *    `.gui-composer-pet` container clamp (34–46px) never applied and the
 *    pet rendered at the authoring scale instead. Docked on an input's edge
 *    that read as "a giant ball stuck on the window" (2026-09-20, user:
 *    「顶栏的小球怎么还是这么大，我换其他头像就正常」 — other presets never
 *    went through this branch). The wrapper now owns the width; the SVG
 *    keeps its aspect ratio through the box's `aspect-ratio`, so height
 *    follows for free. Hosts that need a fixed size (avatar slot, desktop
 *    pet window) set it on their own wrapper — see `.gui-avatar-pet`,
 *    `.pet-window__stage`.
 *
 *  `size` therefore only survives as the FALLBACK for a host that gives the
 *  box neither a width nor a height, so the mascot cannot collapse to 0. */
/** Aora's pet-window identity. The window is one companion, not a roster, so
 *  the seed is fixed: the body must not change shape between launches. */
const AORA_PET_SEED = "musepi";

export function CompanionArt({
	mood,
	state,
	tier,
	art,
	size = 48,
	scale,
	frozen = false,
	gazeRef,
	gestureRef,
	interaction,
	hovering = false,
	dragging = false,
	sleeping = false,
	dictating = false,
	disconnected = false,
	hostSignals = null,
	gloss,
	finish,
	accessory,
	body,
	bead,
	beadSize,
	action = null,
	direction = "left",
	onActionEnd,
}: {
	mood: SpriteMood;
	/** Session state (companion.ts CompanionState) — only when the host has moved to the
	 *  state axis. Builtin: drives the 31-value face/motion tables and the
	 *  effects layer. Petdex: rides the same motion/effects engine
	 *  (SpriteStateStage) — the imported-pet parity with the builtin; the
	 *  face tables do not apply (no eye rings to project onto). */
	state?: CompanionState | null;
	/** Render-size tier — builtin and petdex state mode. Defaults to "full". */
	tier?: CompanionEffectTier;
	art: CompanionArtDescriptor;
	/** Fallback box (px) for the vector-builtin path when the host sizes the
	 *  wrapper via CSS. Packaged art carries its own frame geometry. */
	size?: number;
	/** Packaged art only: frame scale (the sprite size slider). */
	scale?: number;
	/** Packaged art only: freeze the frame loop, keep the transform. */
	frozen?: boolean;
	/** Vector-builtin only: eye-tracking target. Packaged frames are baked
	 *  bitmaps, so their eyes cannot move. */
	gazeRef?: GazeRef;
	/** Vector-builtin only: pointer gesture input for the deformation rig. */
	gestureRef?: RefObject<CompanionGestureInput>;
	/** Vector-builtin only: transient user reaction layered over `mood`. A
	 *  packaged pet keeps its own frame instead of remapping to a row it does
	 *  not have. */
	interaction?: CompanionInteraction | null;
	/** Pointer is over the companion. Aora maps this to curious when no louder
	 *  session fact is live; the builtin sphere already owns hover on its
	 *  gesture rig. */
	hovering?: boolean;
	dragging?: boolean;
	sleeping?: boolean;
	dictating?: boolean;
	/** Daemon link is down. Aora maps this to alerting unless sleep or drag
	 *  already owns the face. */
	disconnected?: boolean;
	/** Full session facts from the main window. When present they outrank the
	 *  mood/state fallback so Aora can show searching, writing, composing. */
	hostSignals?: AgentSignals | null;
	/** Vector-builtin only surface shading (companion-decor.ts). Pass the live pref
	 *  from useCompanionArt()/useCompanionDecor(); an explicit value previews an option in
	 *  settings. (Omitting does NOT read storage — there is no subscription
	 *  in this subtree.) */
	gloss?: boolean;
	/** Vector-builtin only surface finish (see {@link CompanionFinish});
	 *  when set it determines the gloss modulation instead of `gloss`. */
	finish?: CompanionFinish;
	/** Vector-builtin only wearable (companion-decor.ts). Same contract as `gloss`. */
	accessory?: CompanionAccessory;
	/** Vector-builtin only: r22 body silhouette. The companion's own body pref
	 *  (companion-decor.ts `body`) for the desktop pet / settings previews; bot
	 *  avatars pass their identity's style instead. Unknown ids fall back to
	 *  the sphere inside Mascot. Packaged/pixel art ignores it. */
	body?: string;
	/** Vector-builtin only: bead (拼豆) paint mode + cell size. Same contract
	 *  as `body` — packaged/pixel art ignores them. */
	bead?: boolean;
	beadSize?: number;
	/** Packaged art only: one-shot atlas action, walk direction, its end. */
	action?: CompanionArtAction | null;
	direction?: "left" | "right";
	onActionEnd?(): void;
}): ReactNode {
	const [microReaction, setMicroReaction] = useState<PetInteractionKind | null>(null);
	useEffect(() => {
		if (typeof window === "undefined") return;
		let timer = 0;
		const onReact = (event: Event): void => {
			const detail = (event as CustomEvent<{ kind?: PetInteractionKind }>).detail;
			if (!detail?.kind) return;
			setMicroReaction(detail.kind);
			if (timer) window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				timer = 0;
				setMicroReaction(null);
			}, 480);
		};
		window.addEventListener(PET_INTERACTION_EVENT, onReact);
		return () => {
			window.removeEventListener(PET_INTERACTION_EVENT, onReact);
			if (timer) window.clearTimeout(timer);
		};
	}, []);
	if (art.mode === "vector" && art.kind === "builtin" && art.renderer === "aora") {
		// Aora is its own body engine: one state per signal, no sphere. The
		// host's box owns the footprint, as it does for the sphere.
		const signals = aoraSignalsFromCompanionHost({
			hostSignals,
			companionState: state,
			mood,
			interaction,
			hovering: hovering || mood === "hover",
			dragging: dragging || mood === "dragging",
			sleeping,
			dictating,
			disconnected,
		});
		return (
			<span
				className="gui-pet gui-pet--aora"
				data-micro-reaction={microReaction ?? undefined}
				style={{ "--gui-pet-fallback": `${size}px`, "--gui-pet-ratio": "1" } as CSSProperties}
			>
				<AoraAvatar
					signals={signals}
					size={size}
					seed={AORA_PET_SEED}
					still={frozen || sleeping}
					surface="assistant"
				/>
			</span>
		);
	}
	if (art.mode === "vector" && art.kind === "builtin") {
		// The builtin orb speaks hover/dragging natively — no face mapping.
		// The box publishes its own ratio (see COMPANION_ART_BOX_RATIO) so no stylesheet
		// has to hardcode a number that must track the VIEW constants.
		return (
			<div
				className="gui-pet"
				data-micro-reaction={microReaction ?? undefined}
				style={
					{ "--gui-pet-fallback": `${size}px`, "--gui-pet-ratio": `${COMPANION_ART_BOX_RATIO}` } as CSSProperties
				}
			>
				<BuiltinCompanionArt
					mood={mood}
					state={state}
					tier={tier}
					gazeRef={gazeRef}
					gestureRef={gestureRef}
					interaction={interaction}
					gloss={gloss}
					finish={finish}
					accessory={accessory}
					body={body}
					bead={bead}
					beadSize={beadSize}
					paused={sleeping || frozen}
				/>
			</div>
		);
	}
	// Pixel pets animate directly on the crisp integer pixel grid via AnimatedPixelPet.
	if (art.mode === "pixel") {
		const pixelPet = findPixelPetById(art.pkg.id);
		if (pixelPet) {
			const pixelState: PixelPetFrameName =
				mood === "working" || mood === "analyzing" || mood === "dragging"
					? "working"
					: mood === "waiting" || mood === "error"
						? "sleep"
						: mood === "hover"
							? "happy"
							: "idle";
			return (
				<span
					className="gui-pet-react-wrap gui-pet-react-wrap--pixel"
					data-micro-reaction={microReaction ?? undefined}
				>
					<AnimatedPixelPet pet={pixelPet} state={pixelState} size={size} paused={frozen} />
				</span>
			);
		}
	}
	// Sprite mode, and vector packages: both are packaged art drawn through
	// the frame descriptor (a single-frame SVG reports one frame). Sheets keep
	// their own scale slider because their intrinsic size is the frame grid.
	return (
		<span
			className={`gui-pet-react-wrap${art.mode === "pixel" ? " gui-pet-react-wrap--pixel" : ""}`}
			data-micro-reaction={microReaction ?? undefined}
		>
			<SpriteSheetArt
				mood={mood}
				src={art.pkg.spritesheet}
				width={art.pkg.width}
				height={art.pkg.height}
				format={art.pkg.format}
				rows={art.pkg.rows}
				atlas={art.pkg.atlas}
				states={art.pkg.states}
				svgStates={art.pkg.svgStates}
				contentH={art.pkg.contentH}
				scale={scale ?? companionScale()}
				frozen={frozen}
				smooth={art.pkg.smooth}
				state={state}
				tier={tier}
				action={action}
				direction={direction}
				onActionEnd={onActionEnd}
			/>
		</span>
	);
}

const MINI_PET_ORDER = ["pixel:deepy", "pixel:crab", "pixel:musepi", "pixel:cat", "pixel:fox", "pixel:slime"] as const;

/**
 * Compact animated pixel companions for active subagents beside the docked
 * composer pet. Respects `musepi-gui-pet-subagent-minis` and carries zero floor
 * shadow/glow (`docs/gui/companion.md` §7).
 */
export function SubagentMiniPets({
	count,
	size = 22,
	forceShow = false,
}: {
	count: number;
	size?: number;
	forceShow?: boolean;
}): ReactNode {
	const [enabled, setEnabled] = useState<boolean>(() => companionSubagentMinisEnabled());
	useEffect(() => {
		if (typeof window === "undefined") return;
		const sync = (): void => setEnabled(companionSubagentMinisEnabled());
		window.addEventListener(PET_CHANGED_EVENT, sync);
		return () => window.removeEventListener(PET_CHANGED_EVENT, sync);
	}, []);
	const pets = useMemo<PixelPetDefinition[]>(() => {
		return MINI_PET_ORDER.map(id => BUILTIN_PIXEL_PETS.find(p => p.id === id) ?? BUILTIN_PIXEL_PETS[0]).filter(
			(x): x is PixelPetDefinition => x !== undefined,
		);
	}, []);
	if ((!forceShow && !enabled) || count <= 0 || pets.length === 0) return null;
	const visible = Math.min(3, count);
	const overflow = count - visible;
	return (
		<span
			className="gui-subagent-minis"
			role="status"
			aria-label={`${count} active subagents`}
			data-subagent-minis={count}
		>
			{Array.from({ length: visible }, (_, idx) => {
				const item = pets[idx % pets.length]!;
				return (
					<AnimatedPixelPet
						key={`${item.id}-${idx}`}
						pet={item}
						state="working"
						size={size}
						className="gui-subagent-mini"
						style={{ animationDelay: `${idx * 140}ms` }}
					/>
				);
			})}
			{overflow > 0 && <span className="gui-subagent-minis__more">+{overflow}</span>}
		</span>
	);
}
