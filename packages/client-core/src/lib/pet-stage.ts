/**
 * Clean-room multi-pet composer stage physics, preferences, seasonal habitat
 * props, and all-season pixel headwear overlays (Apache-2.0, authored fresh
 * for MusePi).
 *
 * Pure state/step helpers stay DOM-free so unit tests exercise roaming,
 * leapfrog hops, tower stacking (max 5 high), squished carried faces,
 * velocity-based ballistic fling & slingshot physics (including downward bank
 * shots), collision knockback, and day/night idle sleep deterministically.
 */

export type PetStageSeasonId = "spring" | "summer" | "autumn" | "winter";

export const PET_STAGE_STORAGE_KEY = "musepi-gui-pet-stage-v1";
export const PET_STAGE_CHANGED_EVENT = "musepi-pet-stage-changed";
export const PET_STAGE_MAX_CAST = 4;
export const PET_STAGE_MAX_STACK = 5;
export const PET_STAGE_SLOT_WIDTH = 44;
export const PET_STAGE_STACK_OFFSET_Y = 25;
export const PET_DRAG_BUMP_SPEED = 220;
export const PET_DRAG_MAX_TILT_DEG = 14;
export const PET_DRAG_PASS_DIST_X = 34;
export const PET_SNAP_DIST_X = 36;
export const PET_SNAP_DIST_Y = 44;
export const PET_STAGE_DAY_SLEEP_MS = 45_000;
export const PET_STAGE_NIGHT_SLEEP_MS = 30_000;
export const PET_STAGE_GRAVITY = 1320;
export const PET_STAGE_THROW_RESTITUTION_X = 0.58;
export const PET_STAGE_THROW_RESTITUTION_Y = 0.42;
export const PET_STAGE_THROW_MAX_VX = 680;
export const PET_STAGE_THROW_MAX_VY = -560;
export const PET_STAGE_THROW_MAX_VY_DOWN = 520;
export const PET_STAGE_THROW_SPEED_THRESHOLD = 280;
export const PET_STAGE_RELEASE_PAUSE_MS = 85;
export const PET_STAGE_VELOCITY_WINDOW_MS = 110;
export const PET_SLINGSHOT_MAX_PULL = 86;
export const PET_SLINGSHOT_POWER = 8.4;

export const PET_HABITAT_IDS = [
	"auto",
	"none",
	"blossom",
	"campfire",
	"coffee",
	"crystal",
	"lantern",
	"books",
	"cactus",
	"hourglass",
] as const;
export type PetHabitatId = (typeof PET_HABITAT_IDS)[number];
export type ConcretePetHabitatId = Exclude<PetHabitatId, "auto" | "none">;

export const PRISM_SPECTRUM_IDS = ["accent", "warm", "cobalt", "iris", "amber", "mono"] as const;
export type PrismSpectrumId = (typeof PRISM_SPECTRUM_IDS)[number];

/** Default habitat mapping when `habitat === "auto"` (follows seasonal theme). */
export const SEASON_HABITAT_MAP: Readonly<Record<PetStageSeasonId, ConcretePetHabitatId>> = {
	spring: "blossom",
	summer: "cactus",
	autumn: "lantern",
	winter: "campfire",
};

/** Resolve which concrete pixel prop to draw (or null when hidden). */
export function resolveHabitatForSeason(
	habitat: PetHabitatId,
	activeSeason: PetStageSeasonId | null,
): ConcretePetHabitatId | null {
	if (habitat === "none") return null;
	if (habitat === "auto") {
		return activeSeason ? SEASON_HABITAT_MAP[activeSeason] : "coffee";
	}
	return habitat;
}

export interface PetStageConfig {
	/** When true (and composer companion is enabled), render the multi-pet stage. */
	enabled: boolean;
	/** Up to 4 pixel pet ids perched along the composer top rim. */
	cast: string[];
	/** Decorative pixel prop placed at the right shoulder (`"auto"` follows season). */
	habitat: PetHabitatId;
	/** Spectrum palette applied to prism rim highlights (`data-prism-spectrum`). */
	prismSpectrum: PrismSpectrumId;
	/** Subtle bottom-edge rainbow/spectrum reflection along the composer frame. */
	prismRim: boolean;
}

export const DEFAULT_PET_STAGE_CONFIG: PetStageConfig = {
	enabled: true,
	cast: ["pixel:cat", "pixel:crab", "pixel:deepy"],
	habitat: "auto",
	prismSpectrum: "accent",
	prismRim: true,
};

export function readPetStageConfig(): PetStageConfig {
	try {
		if (typeof localStorage === "undefined")
			return { ...DEFAULT_PET_STAGE_CONFIG, cast: [...DEFAULT_PET_STAGE_CONFIG.cast] };
		const raw = localStorage.getItem(PET_STAGE_STORAGE_KEY);
		if (!raw) return { ...DEFAULT_PET_STAGE_CONFIG, cast: [...DEFAULT_PET_STAGE_CONFIG.cast] };
		const parsed = JSON.parse(raw) as Partial<PetStageConfig>;
		const cast = Array.isArray(parsed.cast)
			? parsed.cast
					.filter((id): id is string => typeof id === "string" && id.startsWith("pixel:"))
					.slice(0, PET_STAGE_MAX_CAST)
			: [];
		const habitat = PET_HABITAT_IDS.includes(parsed.habitat as PetHabitatId)
			? (parsed.habitat as PetHabitatId)
			: DEFAULT_PET_STAGE_CONFIG.habitat;
		const prismSpectrum = PRISM_SPECTRUM_IDS.includes(parsed.prismSpectrum as PrismSpectrumId)
			? (parsed.prismSpectrum as PrismSpectrumId)
			: DEFAULT_PET_STAGE_CONFIG.prismSpectrum;
		return {
			enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_PET_STAGE_CONFIG.enabled,
			cast: cast.length > 0 ? cast : [...DEFAULT_PET_STAGE_CONFIG.cast],
			habitat,
			prismSpectrum,
			prismRim: typeof parsed.prismRim === "boolean" ? parsed.prismRim : DEFAULT_PET_STAGE_CONFIG.prismRim,
		};
	} catch {
		return { ...DEFAULT_PET_STAGE_CONFIG, cast: [...DEFAULT_PET_STAGE_CONFIG.cast] };
	}
}

export function writePetStageConfig(patch: Partial<PetStageConfig>): PetStageConfig {
	const current = readPetStageConfig();
	const next: PetStageConfig = {
		...current,
		...patch,
		cast: patch.cast ? patch.cast.filter(id => id.startsWith("pixel:")).slice(0, PET_STAGE_MAX_CAST) : current.cast,
	};
	if (next.cast.length === 0) next.cast = [...DEFAULT_PET_STAGE_CONFIG.cast];
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(PET_STAGE_STORAGE_KEY, JSON.stringify(next));
		}
		if (typeof document !== "undefined") {
			document.documentElement.dataset.prismSpectrum = next.prismSpectrum;
			document.documentElement.dataset.prismRim = next.prismRim ? "on" : "off";
		}
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent(PET_STAGE_CHANGED_EVENT, { detail: next }));
		}
	} catch {
		// Ignore quota / sandboxed storage errors.
	}
	return next;
}

export function applyPrismSpectrumAttributes(
	config: Pick<PetStageConfig, "prismSpectrum" | "prismRim"> = readPetStageConfig(),
): void {
	if (typeof document === "undefined") return;
	document.documentElement.dataset.prismSpectrum = config.prismSpectrum;
	document.documentElement.dataset.prismRim = config.prismRim ? "on" : "off";
}

export type PetActorMode = "idle" | "walk" | "sleep" | "carried" | "angry" | "leap" | "thrown";

export interface PetActorState {
	id: string;
	petId: string;
	/** Horizontal position (px from stage left). */
	x: number;
	/** Horizontal velocity (px/s). */
	vx: number;
	dir: 1 | -1;
	/** Vertical lift relative to ground (negative moves up). */
	yOffset: number;
	vy: number;
	mode: PetActorMode;
	stackedOn: string | null;
	poseTimerMs: number;
	idleMs: number;
	leapProgress: number;
	/** True when released calmly in mid-air so gravity settles into idle (no angry hop). */
	softDrop?: boolean;
	/** Remembered horizontal perch saved when a narrow resize pushes the pet inward. */
	preferredX?: number;
}

export interface PetPointerSample {
	x: number;
	y: number;
	t: number;
}

/**
 * Compute release velocity purely from real recent pointer moves inside
 * `[now - windowMs, now]`. Holding still for `> pauseMs` before release
 * returns zero velocity so calm mid-air drops never misfire as throws.
 */
export function computePetReleaseVelocity(
	samples: readonly PetPointerSample[],
	now: number,
): { vx: number; vy: number } {
	if (samples.length < 2) return { vx: 0, vy: 0 };
	const last = samples[samples.length - 1]!;
	if (now - last.t > PET_STAGE_RELEASE_PAUSE_MS) return { vx: 0, vy: 0 };
	const windowStart = now - PET_STAGE_VELOCITY_WINDOW_MS;
	const recent = samples.filter(s => s.t >= windowStart && s.t <= now);
	if (recent.length < 2) return { vx: 0, vy: 0 };
	const first = recent[0]!;
	const tail = recent[recent.length - 1]!;
	const dtSec = (tail.t - first.t) / 1000;
	if (dtSec < 0.008) return { vx: 0, vy: 0 };
	return {
		vx: (tail.x - first.x) / dtSec,
		vy: (tail.y - first.y) / dtSec,
	};
}

export interface PetStageStepOptions {
	stageWidth: number;
	/** Optional left bound for thrown pets (e.g. negative offset spanning the full composer rim). */
	thrownMinX?: number;
	working: boolean;
	isNight?: boolean;
	rng?: () => number;
	draggedId?: string | null;
	/** Fired when a thrown pet bumps and knocks another pet. */
	onCollide?: (attackerId: string, hitId: string) => void;
}

export interface SlingshotLaunch {
	dx: number;
	dy: number;
	vx: number;
	vy: number;
	power: number;
}

/** Convert a slingshot pullback vector (px) into a true inverted launch velocity. */
export function computeSlingshotLaunch(pullDx: number, pullDy: number): SlingshotLaunch {
	const rawX = Number.isFinite(pullDx) ? pullDx : 0;
	const rawY = Number.isFinite(pullDy) ? pullDy : 0;
	const rawDist = Math.hypot(rawX, rawY);
	const clampedDist = Math.min(PET_SLINGSHOT_MAX_PULL, rawDist);
	const scale = rawDist > 0.001 ? clampedDist / rawDist : 0;
	const dx = rawX * scale;
	const dy = rawY * scale;
	const vx = Math.max(-PET_STAGE_THROW_MAX_VX, Math.min(PET_STAGE_THROW_MAX_VX, -dx * PET_SLINGSHOT_POWER));
	// Preserve true inverted vertical angle: pulling down aims up, pulling up aims down!
	const vy = Math.max(PET_STAGE_THROW_MAX_VY, Math.min(PET_STAGE_THROW_MAX_VY_DOWN, -dy * PET_SLINGSHOT_POWER));
	return { dx, dy, vx, vy, power: clampedDist / PET_SLINGSHOT_MAX_PULL };
}

/** Sample dotted trajectory points using the exact same drag/gravity & 1 bounce as `stepPetStage`. */
export function sampleSlingshotTrajectory(
	originX: number,
	originY: number,
	vx: number,
	vy: number,
	opts: { thrownMinX?: number; maxX?: number; count?: number; stepMs?: number; sampleEvery?: number } = {},
): Array<{ x: number; y: number }> {
	const thrownMinX = opts.thrownMinX ?? -260;
	const maxX = opts.maxX ?? 260;
	const count = opts.count ?? 10;
	const dtSec = (opts.stepMs ?? 16) / 1000;
	const sampleEvery = opts.sampleEvery ?? 3;
	const pts: Array<{ x: number; y: number }> = [];
	let x = originX;
	let y = originY;
	let curVx = vx;
	let curVy = vy;
	let bounces = 0;
	for (let tick = 1; tick <= count * sampleEvery + 10 && pts.length < count; tick++) {
		x += curVx * dtSec;
		y += curVy * dtSec;
		curVy += PET_STAGE_GRAVITY * dtSec;
		curVx *= Math.exp(-0.45 * dtSec);
		if (x < thrownMinX) {
			x = thrownMinX;
			curVx = Math.abs(curVx) * PET_STAGE_THROW_RESTITUTION_X;
		} else if (x > maxX) {
			x = maxX;
			curVx = -Math.abs(curVx) * PET_STAGE_THROW_RESTITUTION_X;
		}
		if (y >= 0 && curVy > 0) {
			y = 0;
			pts.push({ x, y: 0 });
			if (bounces >= 1 || curVy <= 130) break;
			bounces += 1;
			curVy = -curVy * PET_STAGE_THROW_RESTITUTION_Y;
			curVx *= 0.72;
			continue;
		}
		if (tick % sampleEvery === 0) pts.push({ x, y });
	}
	return pts;
}

export function isNightHour(hour: number): boolean {
	return hour < 7 || hour >= 19;
}

export function createInitialPetActors(cast: readonly string[], stageWidth = 220): PetActorState[] {
	const count = Math.max(1, Math.min(PET_STAGE_MAX_CAST, cast.length));
	const span = Math.max(PET_STAGE_SLOT_WIDTH * count, stageWidth - 28);
	const gap = Math.min(48, Math.max(30, span / Math.max(1, count)));
	const startX = Math.max(8, stageWidth - gap * count - 32);
	return cast.slice(0, PET_STAGE_MAX_CAST).map((petId, idx) => ({
		id: `actor-${idx}-${petId}`,
		petId,
		x: Math.round(startX + idx * gap),
		vx: 0,
		dir: idx % 2 === 0 ? 1 : -1,
		yOffset: 0,
		vy: 0,
		mode: "idle",
		stackedOn: null,
		poseTimerMs: 1600 + idx * 700,
		idleMs: 0,
		leapProgress: 0,
	}));
}

export function stackDepthOf(actors: readonly PetActorState[], actorId: string): number {
	const byId = new Map(actors.map(a => [a.id, a]));
	let depth = 0;
	let cur = byId.get(actorId);
	const seen = new Set<string>();
	while (cur?.stackedOn) {
		if (seen.has(cur.id)) break;
		seen.add(cur.id);
		depth += 1;
		cur = byId.get(cur.stackedOn);
	}
	return depth;
}

export function stackTopOf(actors: readonly PetActorState[], baseId: string): string {
	let top = baseId;
	const seen = new Set<string>([baseId]);
	while (true) {
		const child = actors.find(a => a.stackedOn === top && !seen.has(a.id));
		if (!child) return top;
		seen.add(child.id);
		top = child.id;
	}
}

function isDescendant(actors: readonly PetActorState[], candidateId: string, ancestorId: string): boolean {
	const byId = new Map(actors.map(a => [a.id, a]));
	let cur = byId.get(candidateId);
	const seen = new Set<string>();
	while (cur?.stackedOn) {
		if (seen.has(cur.id)) return false;
		seen.add(cur.id);
		if (cur.stackedOn === ancestorId) return true;
		cur = byId.get(cur.stackedOn);
	}
	return false;
}

export function hasRider(actors: readonly PetActorState[], actorId: string): boolean {
	return actors.some(a => a.stackedOn === actorId);
}

/** Return `actorId` and every rider stacked above it (bottom-up order). */
export function getTowerMemberIds(actors: readonly PetActorState[], actorId: string): string[] {
	const ids: string[] = [actorId];
	const seen = new Set<string>(ids);
	let cur = actorId;
	while (true) {
		const child = actors.find(a => a.stackedOn === cur && !seen.has(a.id));
		if (!child) return ids;
		seen.add(child.id);
		ids.push(child.id);
		cur = child.id;
	}
}

/** Smoothed pointer-drag tilt angle (degrees), damped & clamped to [-14, 14]. */
export function computeDragTiltDeg(vxPxPerSec: number): number {
	if (!Number.isFinite(vxPxPerSec) || vxPxPerSec === 0) return 0;
	const raw = -vxPxPerSec * 0.022;
	return Math.max(-PET_DRAG_MAX_TILT_DEG, Math.min(PET_DRAG_MAX_TILT_DEG, raw));
}

/**
 * Move `actorId` during pointer drag while keeping every rider stacked above it
 * attached in formation, detaching only from any pet beneath `actorId`.
 */
export function moveActorWithTower(
	actors: readonly PetActorState[],
	actorId: string,
	nextX: number,
	nextY: number,
	vx = 0,
): PetActorState[] {
	const moved = actors.map(a =>
		a.id === actorId
			? {
					...a,
					x: nextX,
					yOffset: nextY,
					vx,
					vy: 0,
					stackedOn: null,
					mode: hasRider(actors, actorId) ? ("carried" as PetActorMode) : ("idle" as PetActorMode),
				}
			: a,
	);
	return syncStackPositions(moved);
}

/**
 * Find the closest eligible tower top (ground pet or stacked top) within snap
 * range so calm drops latch smoothly onto any stack column.
 */
export function findStackSnapTarget(
	actors: readonly PetActorState[],
	actorId: string,
	dropX: number,
	dropY: number,
): PetActorState | null {
	const draggedIds = new Set(getTowerMemberIds(actors, actorId));
	const riderHeight = draggedIds.size - 1;
	let best: PetActorState | null = null;
	let bestDist = Number.POSITIVE_INFINITY;

	for (const candidate of actors) {
		if (draggedIds.has(candidate.id)) continue;
		// Only evaluate column tops (nothing already riding on this pet).
		if (hasRider(actors, candidate.id)) continue;
		if (stackDepthOf(actors, candidate.id) + 1 + riderHeight >= PET_STAGE_MAX_STACK) continue;

		const expectedY = candidate.yOffset - PET_STAGE_STACK_OFFSET_Y;
		const dx = Math.abs(candidate.x - dropX);
		const dy = Math.abs(expectedY - dropY);
		if (dx > PET_SNAP_DIST_X || dy > PET_SNAP_DIST_Y) continue;
		const dist = Math.hypot(dx, dy);
		if (dist < bestDist) {
			bestDist = dist;
			best = candidate;
		}
	}
	return best;
}

export type DragEncounterResult =
	| { kind: "none"; actors: PetActorState[] }
	| { kind: "bump"; hitId: string; actors: PetActorState[] }
	| { kind: "pass"; hitId: string; actors: PetActorState[] };

/**
 * Resolve low-altitude drag interactions when a dragged pet sweeps past a
 * free ground companion: fast swipes knock the passerby aside, slow passes
 * turn it to greet.
 */
export function resolveDragEncounter(
	actors: readonly PetActorState[],
	draggedId: string,
	dragVxPxPerSec: number,
): DragEncounterResult {
	const dragged = actors.find(a => a.id === draggedId);
	if (!dragged || dragged.yOffset < -26) return { kind: "none", actors: [...actors] };
	const towerIds = new Set(getTowerMemberIds(actors, draggedId));
	const hit = actors.find(
		other =>
			!towerIds.has(other.id) &&
			!other.stackedOn &&
			other.mode !== "thrown" &&
			Math.abs(other.yOffset) <= 8 &&
			Math.abs(other.x - dragged.x) <= PET_DRAG_PASS_DIST_X,
	);
	if (!hit) return { kind: "none", actors: [...actors] };

	const speed = Math.abs(dragVxPxPerSec);
	if (speed >= PET_DRAG_BUMP_SPEED) {
		const dir: 1 | -1 = dragVxPxPerSec >= 0 ? 1 : -1;
		const knockVx = dir * Math.min(340, Math.max(150, speed * 0.58));
		const next = launchActorThrow(actors, hit.id, knockVx, -210, hit.x, hit.yOffset);
		return { kind: "bump", hitId: hit.id, actors: next };
	}
	const faceDir: 1 | -1 = dragged.x < hit.x ? -1 : 1;
	const next = actors.map(a =>
		a.id === hit.id
			? {
					...a,
					dir: faceDir,
					mode: hasRider(actors, hit.id) ? ("carried" as PetActorMode) : ("idle" as PetActorMode),
					poseTimerMs: 1200,
					idleMs: 0,
				}
			: a,
	);
	return { kind: "pass", hitId: hit.id, actors: next };
}

/** Stack `actorId` onto the top of `targetId`'s column (up to PET_STAGE_MAX_STACK). */
export function stackActorOnto(
	actors: readonly PetActorState[],
	actorId: string,
	targetId: string,
): { actors: PetActorState[]; stacked: boolean } {
	if (actorId === targetId) return { actors: [...actors], stacked: false };
	if (isDescendant(actors, targetId, actorId)) return { actors: [...actors], stacked: false };
	const topId = stackTopOf(actors, targetId);
	if (topId === actorId) return { actors: [...actors], stacked: false };
	const nextDepth = stackDepthOf(actors, topId) + 1;
	if (nextDepth >= PET_STAGE_MAX_STACK) return { actors: [...actors], stacked: false };
	const topActor = actors.find(a => a.id === topId);
	if (!topActor) return { actors: [...actors], stacked: false };
	const next = actors.map(a => {
		if (a.id === actorId) {
			return {
				...a,
				stackedOn: topId,
				x: topActor.x,
				vx: 0,
				yOffset: 0,
				vy: 0,
				mode: "idle" as PetActorMode,
				idleMs: 0,
				poseTimerMs: 2400,
			};
		}
		if (a.id === topId) {
			return { ...a, mode: "carried" as PetActorMode, vx: 0, idleMs: 0 };
		}
		return a;
	});
	return { actors: syncStackPositions(next), stacked: true };
}

export function unstackActor(actors: readonly PetActorState[], actorId: string, dropX?: number): PetActorState[] {
	const next = actors.map(a =>
		a.id === actorId
			? {
					...a,
					stackedOn: null,
					x: dropX !== undefined ? dropX : a.x,
					yOffset: 0,
					vy: 0,
					mode: a.mode === "carried" ? "carried" : ("idle" as PetActorMode),
					idleMs: 0,
					poseTimerMs: 1400,
				}
			: a,
	);
	return syncStackPositions(next);
}

/** Release a pet calmly in mid-air so gravity pulls it smoothly to the ground. */
export function dropActorFromAir(
	actors: readonly PetActorState[],
	actorId: string,
	dropX: number,
	dropY: number,
): PetActorState[] {
	const safeY = Math.min(0, dropY);
	const unstacked = unstackActor(actors, actorId, dropX);
	return unstacked.map(a =>
		a.id === actorId
			? {
					...a,
					stackedOn: null,
					x: dropX,
					yOffset: safeY,
					vx: 0,
					vy: 0,
					mode: safeY < -4 ? ("thrown" as PetActorMode) : ("idle" as PetActorMode),
					softDrop: safeY < -4,
					idleMs: 0,
					poseTimerMs: 1400,
					leapProgress: 0,
				}
			: a,
	);
}

/** Launch an actor on a ballistic fling arc (unstacking cleanly first). */
export function launchActorThrow(
	actors: readonly PetActorState[],
	actorId: string,
	vx: number,
	vy: number,
	originX?: number,
	originY?: number,
	opts?: { allowDownward?: boolean },
): PetActorState[] {
	const safeVx = Math.max(-PET_STAGE_THROW_MAX_VX, Math.min(PET_STAGE_THROW_MAX_VX, Number.isFinite(vx) ? vx : 0));
	const rawVy = Number.isFinite(vy) ? vy : 0;
	// Slingshot bank-shots preserve downward angles; casual sideways flicks get a gentle lift.
	const targetVy = opts?.allowDownward ? rawVy : Math.min(rawVy, -190);
	const safeVy = Math.max(PET_STAGE_THROW_MAX_VY, Math.min(PET_STAGE_THROW_MAX_VY_DOWN, targetVy));
	const unstacked = unstackActor(actors, actorId, originX);
	return unstacked.map(a =>
		a.id === actorId
			? {
					...a,
					stackedOn: null,
					x: originX !== undefined ? originX : a.x,
					yOffset: originY !== undefined ? Math.min(0, originY) : a.yOffset,
					vx: safeVx,
					vy: safeVy,
					dir: safeVx < 0 ? -1 : safeVx > 0 ? 1 : a.dir,
					mode: "thrown" as PetActorMode,
					softDrop: false,
					idleMs: 0,
					poseTimerMs: 0,
					leapProgress: 0,
				}
			: a,
	);
}

export function triggerActorAngry(actors: readonly PetActorState[], actorId: string): PetActorState[] {
	return actors.map(a =>
		a.id === actorId
			? {
					...a,
					stackedOn: null,
					mode: "angry",
					poseTimerMs: 1500,
					vx: 0,
					yOffset: -6,
					idleMs: 0,
				}
			: a,
	);
}

export function wakeActor(actors: readonly PetActorState[], actorId: string): PetActorState[] {
	return actors.map(a =>
		a.id === actorId
			? {
					...a,
					mode: hasRider(actors, a.id) ? "carried" : "idle",
					idleMs: 0,
					poseTimerMs: 1600,
				}
			: a,
	);
}

export function syncStackPositions(actors: readonly PetActorState[]): PetActorState[] {
	const byId = new Map<string, PetActorState>();
	const next = actors.map(a => {
		const copy = { ...a };
		byId.set(copy.id, copy);
		return copy;
	});
	for (let pass = 0; pass < PET_STAGE_MAX_STACK; pass++) {
		for (const actor of next) {
			if (!actor.stackedOn) continue;
			const base = byId.get(actor.stackedOn);
			if (!base) {
				actor.stackedOn = null;
				continue;
			}
			actor.x = base.x;
			actor.dir = base.dir;
			actor.yOffset = base.yOffset - PET_STAGE_STACK_OFFSET_Y;
		}
	}
	for (const actor of next) {
		const carrying = next.some(other => other.stackedOn === actor.id);
		// Preserve airborne/thrown towers so riders follow gravity instead of freezing in mid-air.
		if (actor.mode === "thrown") continue;
		if (carrying && actor.mode !== "sleep") {
			actor.mode = "carried";
			actor.vx = 0;
		} else if (!carrying && actor.mode === "carried") {
			actor.mode = "idle";
		}
	}
	return next;
}

export function stepPetStage(
	actors: readonly PetActorState[],
	dtMs: number,
	opts: PetStageStepOptions,
): PetActorState[] {
	const dt = Math.min(80, Math.max(0, dtMs));
	if (dt === 0) return [...actors];
	const rng = opts.rng ?? Math.random;
	const sleepThreshold = opts.isNight ? PET_STAGE_NIGHT_SLEEP_MS : PET_STAGE_DAY_SLEEP_MS;
	const minX = 6;
	const maxX = Math.max(minX + 4, opts.stageWidth - PET_STAGE_SLOT_WIDTH - 4);
	const dtSec = dt / 1000;

	const next = actors.map(a => ({ ...a }));
	for (const actor of next) {
		if (actor.id === opts.draggedId || actor.stackedOn) continue;
		const carrying = hasRider(next, actor.id);
		if (opts.working) {
			actor.idleMs = 0;
			if (actor.mode === "sleep") actor.mode = carrying ? "carried" : "idle";
		} else {
			actor.idleMs += dt;
		}

		if (actor.mode === "thrown") {
			const thrownMinX = opts.thrownMinX ?? minX - 180;
			const prevY = actor.yOffset;
			actor.x += actor.vx * dtSec;
			actor.yOffset += actor.vy * dtSec;
			actor.vy += PET_STAGE_GRAVITY * dtSec;
			actor.vx *= Math.exp(-0.45 * dtSec);
			if (actor.x < thrownMinX) {
				actor.x = thrownMinX;
				actor.vx = Math.abs(actor.vx) * PET_STAGE_THROW_RESTITUTION_X;
				actor.dir = 1;
			} else if (actor.x > maxX) {
				actor.x = maxX;
				actor.vx = -Math.abs(actor.vx) * PET_STAGE_THROW_RESTITUTION_X;
				actor.dir = -1;
			}
			// Soft-dropped pets land directly on eligible tower tops mid-air without passing through them.
			if (actor.softDrop && actor.vy > 0) {
				const towerIds = new Set(getTowerMemberIds(next, actor.id));
				const riderHeight = towerIds.size - 1;
				const midAirTarget = next.find(other => {
					if (towerIds.has(other.id) || other.mode === "thrown") return false;
					if (hasRider(next, other.id)) return false;
					if (stackDepthOf(next, other.id) + 1 + riderHeight >= PET_STAGE_MAX_STACK) return false;
					if (Math.abs(other.x - actor.x) > 30) return false;
					const expectedY = other.yOffset - PET_STAGE_STACK_OFFSET_Y;
					return expectedY < -4 && prevY <= expectedY + 6 && actor.yOffset >= expectedY - 4;
				});
				if (midAirTarget) {
					actor.softDrop = false;
					const stacked = stackActorOnto(next, actor.id, midAirTarget.id);
					if (stacked.stacked) {
						opts.onCollide?.(actor.id, midAirTarget.id);
						return syncStackPositions(stacked.actors);
					}
				}
			}
			if (actor.yOffset >= 0 && actor.vy > 0) {
				actor.yOffset = 0;
				const towerIds = new Set(getTowerMemberIds(next, actor.id));
				const landingTarget = next.find(
					other =>
						!towerIds.has(other.id) &&
						!other.stackedOn &&
						other.mode !== "thrown" &&
						Math.abs(other.x - actor.x) < 28,
				);
				if (landingTarget) {
					if (actor.softDrop) {
						actor.softDrop = false;
						const stacked = stackActorOnto(next, actor.id, landingTarget.id);
						if (stacked.stacked) {
							opts.onCollide?.(actor.id, landingTarget.id);
							return syncStackPositions(stacked.actors);
						}
					} else if (actor.vy > 110) {
						// Fast throw impact: nudge the struck pet gently away and ricochet.
						const knockDir = actor.x <= landingTarget.x ? 1 : -1;
						landingTarget.dir = knockDir === 1 ? 1 : -1;
						landingTarget.x = Math.max(minX, Math.min(maxX, landingTarget.x + knockDir * 14));
						landingTarget.mode = "idle";
						landingTarget.poseTimerMs = 900;
						actor.vx = -knockDir * Math.max(85, Math.abs(actor.vx) * 0.45);
						actor.vy = -Math.max(115, actor.vy * 0.42);
						opts.onCollide?.(actor.id, landingTarget.id);
						continue;
					}
				}
				if (actor.vy > 130) {
					actor.vy = -actor.vy * (actor.softDrop ? 0.28 : PET_STAGE_THROW_RESTITUTION_Y);
					actor.vx *= 0.72;
				} else {
					actor.vy = 0;
					actor.vx = 0;
					if (actor.softDrop) {
						actor.softDrop = false;
						actor.mode = carrying ? "carried" : "idle";
						actor.poseTimerMs = 1400;
					} else {
						actor.mode = "angry";
						actor.poseTimerMs = 1500;
					}
				}
			}
			continue;
		}

		// Smoothly push pets inward when the composer shrinks (resize / fold transition),
		// remembering their original spot so they hop back when it widens again.
		if (actor.x > maxX) {
			if (actor.preferredX === undefined || actor.x > actor.preferredX) {
				actor.preferredX = actor.x;
			}
			actor.x += (maxX - actor.x) * Math.min(1, dtSec * 8);
			if (Math.abs(maxX - actor.x) < 0.5) actor.x = maxX;
		} else if (actor.preferredX !== undefined && actor.preferredX > actor.x + 8 && maxX > actor.x + 8) {
			const targetX = Math.min(actor.preferredX, maxX);
			if (actor.mode !== "walk" && actor.mode !== "leap" && actor.mode !== "angry") {
				// Trigger a playful hop back toward the remembered perch once space reopens.
				actor.dir = 1;
				actor.mode = "leap";
				actor.leapProgress = 0;
			}
			if (targetX - actor.x < 6) {
				actor.x = targetX;
				actor.preferredX = undefined;
			}
		} else if (actor.preferredX !== undefined && Math.abs(actor.x - actor.preferredX) < 6) {
			actor.preferredX = undefined;
		}

		if (actor.mode === "angry") {
			actor.poseTimerMs -= dt;
			actor.yOffset = actor.poseTimerMs > 750 ? -6 * Math.sin(((actor.poseTimerMs - 750) / 750) * Math.PI) : 0;
			if (actor.poseTimerMs <= 0) {
				actor.mode = carrying ? "carried" : "idle";
				actor.yOffset = 0;
				actor.poseTimerMs = 1800;
			}
			continue;
		}

		if (actor.mode === "leap") {
			actor.leapProgress += dtSec * 1.9;
			actor.x = Math.max(minX, Math.min(maxX, actor.x + actor.dir * 52 * dtSec));
			actor.yOffset = -26 * Math.sin(Math.min(1, actor.leapProgress) * Math.PI);
			if (actor.leapProgress >= 1) {
				actor.leapProgress = 0;
				actor.yOffset = 0;
				actor.mode = "idle";
				actor.poseTimerMs = 1600 + rng() * 1800;
			}
			continue;
		}

		if (carrying) {
			actor.mode = "carried";
			actor.vx = 0;
			actor.yOffset = 0;
			continue;
		}

		if (!opts.working && actor.idleMs >= sleepThreshold) {
			actor.mode = "sleep";
			actor.vx = 0;
			actor.yOffset = 0;
			continue;
		}

		actor.poseTimerMs -= dt;
		if (actor.mode === "walk") {
			actor.x += actor.dir * 20 * dtSec;
			if (actor.x < minX - 2) {
				// Let pets that landed left of the roam band walk home smoothly instead of snapping.
				actor.dir = 1;
			} else if (actor.x <= minX && actor.dir === -1) {
				actor.x = minX;
				actor.dir = 1;
			} else if (actor.x >= maxX) {
				actor.x = maxX;
				actor.dir = -1;
			}
			// Check neighbor encounter for greet turn or leapfrog hop.
			const neighbor = next.find(
				other =>
					other.id !== actor.id &&
					!other.stackedOn &&
					other.id !== opts.draggedId &&
					Math.abs(other.x - actor.x) < 28 &&
					(other.x - actor.x) * actor.dir > 0,
			);
			if (neighbor) {
				if (rng() < 0.45 && otherCanBeLeapt(neighbor)) {
					actor.mode = "leap";
					actor.leapProgress = 0;
				} else {
					actor.dir = actor.dir === 1 ? -1 : 1;
					actor.mode = "idle";
					actor.poseTimerMs = 1200 + rng() * 1200;
				}
				continue;
			}
			if (actor.poseTimerMs <= 0) {
				actor.mode = "idle";
				actor.vx = 0;
				actor.poseTimerMs = 2000 + rng() * 3000;
			}
		} else {
			actor.mode = "idle";
			actor.vx = 0;
			if (actor.poseTimerMs <= 0) {
				actor.mode = rng() < 0.62 ? "walk" : "idle";
				if (actor.mode === "walk") {
					actor.dir = actor.x < minX + 18 ? 1 : actor.x > maxX - 18 ? -1 : rng() < 0.5 ? 1 : -1;
					actor.poseTimerMs = 1600 + rng() * 2400;
				} else {
					actor.poseTimerMs = 2200 + rng() * 2800;
				}
			}
		}
	}

	resolveThrownCollisions(next, opts);
	return syncStackPositions(next);
}

function resolveThrownCollisions(next: PetActorState[], opts: PetStageStepOptions): void {
	for (const attacker of next) {
		if (attacker.mode !== "thrown" || attacker.softDrop) continue;
		const speed = Math.hypot(attacker.vx, attacker.vy);
		if (speed < 110) continue;
		const attackerTower = new Set(getTowerMemberIds(next, attacker.id));
		for (const target of next) {
			if (attackerTower.has(target.id) || target.id === opts.draggedId || target.mode === "thrown") continue;
			const dist = Math.hypot(attacker.x - target.x, attacker.yOffset - target.yOffset);
			if (dist >= 26) continue;
			const hitDir: 1 | -1 = target.x - attacker.x >= 0 ? (attacker.vx < -40 ? -1 : 1) : attacker.vx > 40 ? 1 : -1;
			target.stackedOn = null;
			target.mode = "thrown";
			target.dir = hitDir;
			target.vx = hitDir * Math.min(360, Math.max(170, Math.abs(attacker.vx) * 0.62));
			target.vy = -Math.min(320, Math.max(190, Math.abs(attacker.vy) * 0.42 + 150));
			target.idleMs = 0;
			for (const rider of next) {
				if (rider.stackedOn === target.id) {
					rider.stackedOn = null;
					rider.mode = "thrown";
					rider.vx = hitDir * 140;
					rider.vy = -240;
				}
			}
			attacker.vx *= 0.68;
			opts.onCollide?.(attacker.id, target.id);
		}
	}
}

function otherCanBeLeapt(neighbor: PetActorState): boolean {
	return neighbor.mode !== "leap" && !neighbor.stackedOn;
}

export interface HabitatPropDef {
	id: ConcretePetHabitatId;
	glowColor: string;
	palette: Record<string, string>;
	rows: readonly string[];
}

/** Clean-room 10x10 pixel habitat props placed at the stage edge. */
export const HABITAT_PROPS: Readonly<Record<ConcretePetHabitatId, HabitatPropDef>> = {
	blossom: {
		id: "blossom",
		glowColor: "#f472b6",
		palette: { p: "#f9a8d4", r: "#ec4899", y: "#fde68a", g: "#22c55e", d: "#15803d", t: "#b45309", c: "#d97706" },
		rows: [
			"..pp.pp...",
			".prpyprp..",
			"..ppppp...",
			"....g..p..",
			"..g.gd....",
			"...ggg....",
			"..ccccc...",
			"..tccct...",
			"...ttt....",
			"..........",
		],
	},
	campfire: {
		id: "campfire",
		glowColor: "#f59e0b",
		palette: { y: "#fde68a", o: "#f97316", r: "#dc2626", b: "#78350f", d: "#451a03" },
		rows: [
			"....y.....",
			"...yo.....",
			"..yoyo....",
			"..ooro....",
			".ooyroo...",
			".rroorr...",
			"..oooo....",
			".bbddbb...",
			"dbbbbbbd..",
			".d....d...",
		],
	},
	coffee: {
		id: "coffee",
		glowColor: "#d6a47a",
		palette: { s: "#e5e7eb", c: "#f5f0e6", h: "#d6cfc2", t: "#6b3e26" },
		rows: [
			"..s..s....",
			"...s..s...",
			"..s..s....",
			".cccccc...",
			".cttttc.c.",
			".cccccchc.",
			".cccccc.c.",
			".cccccch..",
			"..hhhhh...",
			"..........",
		],
	},
	crystal: {
		id: "crystal",
		glowColor: "#818cf8",
		palette: { w: "#eef2ff", a: "#a5b4fc", b: "#6366f1", d: "#312e81" },
		rows: [
			"....w.....",
			"...awa....",
			"...aba.a..",
			"..aabawba.",
			".aababbbd.",
			".wbbdbbbd.",
			"..dbddbd..",
			"..dddddd..",
			".dddddddd.",
			"..........",
		],
	},
	lantern: {
		id: "lantern",
		glowColor: "#fbbf24",
		palette: { k: "#3f3f46", y: "#fef08a", o: "#f59e0b", r: "#b45309" },
		rows: [
			"....kk....",
			"...kkkk...",
			"..krrrrk..",
			"..kyyyyk..",
			"..kyoyyk..",
			"..kyyyyk..",
			"..krrrrk..",
			"...kkkk...",
			"....kk....",
			"...kkkk...",
		],
	},
	books: {
		id: "books",
		glowColor: "#93c5fd",
		palette: { r: "#dc2626", p: "#fef3c7", b: "#2563eb", g: "#059669", y: "#f59e0b" },
		rows: [
			"..........",
			"..........",
			"..rrrrr...",
			".rpppppr..",
			"..bbbbb...",
			".bpppbb...",
			".bbybbb...",
			".gggggg...",
			"gppppppg..",
			"gggggggg..",
		],
	},
	cactus: {
		id: "cactus",
		glowColor: "#34d399",
		palette: { g: "#22c55e", d: "#15803d", f: "#f472b6", t: "#b45309", p: "#d97706" },
		rows: [
			"....f.....",
			"...ggg....",
			".g.gdg.g..",
			".g.ggg.g..",
			".ggggggg..",
			"..dgggd...",
			"..ppppp...",
			"..tpppt...",
			"...ttt....",
			"..........",
		],
	},
	hourglass: {
		id: "hourglass",
		glowColor: "#f59e0b",
		palette: { w: "#92400e", g: "#e0f2fe", s: "#fbbf24" },
		rows: [
			".wwwwwwww.",
			"..gggggg..",
			"..gssssg..",
			"...gssg...",
			"....sg....",
			"....sg....",
			"...g..g...",
			"..ggssgg..",
			"..gssssg..",
			".wwwwwwww.",
		],
	},
};

/** Clean-room seasonal headwear pixel overlays (10x4) for all four seasons. */
export const SPRING_BLOSSOM_PROP = {
	palette: { p: "#f9a8d4", r: "#ec4899", y: "#fef08a", g: "#22c55e" } as Record<string, string>,
	rows: ["...pp.pp..", "..prpyprp.", "...pp.pp..", "....ggg..."],
};

export const SUMMER_HAT_PROP = {
	palette: { s: "#fde68a", a: "#f59e0b", c: "#fb7185", d: "#b45309" } as Record<string, string>,
	rows: ["...ssss...", "..saaaas..", "..cccccc..", ".dddddddd."],
};

export const AUTUMN_LEAF_PROP = {
	palette: { r: "#dc2626", o: "#ea580c", y: "#fbbf24", b: "#78350f" } as Record<string, string>,
	rows: ["...oyro...", "..rooyro..", "...rory...", "....bb...."],
};

export const WINTER_HAT_PROP = {
	palette: { r: "#dc2626", d: "#991b1b", w: "#f8fafc" } as Record<string, string>,
	rows: ["...rrr..w.", "..rrrrrw..", ".rrrrrrd..", ".wwwwwwww."],
};

export const WINTER_SCARF_PROP = {
	palette: { r: "#dc2626", g: "#f59e0b", d: "#991b1b" } as Record<string, string>,
	rows: [".rrgrrgrr.", "..dddd..r."],
};

export const SEASON_ACCESSORY_PROPS: Readonly<
	Record<PetStageSeasonId, { palette: Record<string, string>; rows: readonly string[] }>
> = {
	spring: SPRING_BLOSSOM_PROP,
	summer: SUMMER_HAT_PROP,
	autumn: AUTUMN_LEAF_PROP,
	winter: WINTER_HAT_PROP,
};
