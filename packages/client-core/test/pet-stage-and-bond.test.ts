import { describe, expect, it } from "bun:test";
import { dispatchPetInteraction } from "../src/lib/companion-events";
import { resolvePerfTier } from "../src/lib/perf-tier";
import {
	PET_BOND_UNLOCK_EVENT,
	PET_INTERACTION_CATALOG,
	type PetBondUnlockDetail,
	readPetBondState,
	recordPetInteraction,
	resolvePetBondLevel,
} from "../src/lib/pet-bond";
import {
	computeDragTiltDeg,
	computePetReleaseVelocity,
	computeSlingshotLaunch,
	createInitialPetActors,
	dropActorFromAir,
	findStackSnapTarget,
	getTowerMemberIds,
	hasRider,
	launchActorThrow,
	moveActorWithTower,
	PET_SLINGSHOT_MAX_PULL,
	PET_STAGE_DAY_SLEEP_MS,
	PET_STAGE_MAX_STACK,
	PET_STAGE_NIGHT_SLEEP_MS,
	resolveDragEncounter,
	resolveHabitatForSeason,
	sampleSlingshotTrajectory,
	SEASON_ACCESSORY_PROPS,
	stackActorOnto,
	stackDepthOf,
	stepPetStage,
	triggerActorAngry,
	unstackActor,
	wakeActor,
} from "../src/lib/pet-stage";

function memoryStorage(): Storage {
	const data = new Map<string, string>();
	return {
		get length() {
			return data.size;
		},
		clear: () => data.clear(),
		getItem: (k: string) => data.get(k) ?? null,
		key: (i: number) => [...data.keys()][i] ?? null,
		removeItem: (k: string) => {
			data.delete(k);
		},
		setItem: (k: string, v: string) => {
			data.set(k, v);
		},
	};
}

describe("pet-stage physics", () => {
	it("stacks actors up to 5 high, marks carrier squished, and blocks cycles", () => {
		const actors = createInitialPetActors(["pixel:cat", "pixel:crab", "pixel:deepy", "pixel:fox"], 240);
		const step1 = stackActorOnto(actors, actors[0]!.id, actors[1]!.id);
		expect(step1.stacked).toBe(true);
		expect(hasRider(step1.actors, actors[1]!.id)).toBe(true);
		expect(step1.actors.find(a => a.id === actors[1]!.id)?.mode).toBe("carried");
		expect(stackDepthOf(step1.actors, actors[0]!.id)).toBe(1);

		// Cycle rejected: base cannot stack onto its own rider.
		const cycle = stackActorOnto(step1.actors, actors[1]!.id, actors[0]!.id);
		expect(cycle.stacked).toBe(false);

		// Unstack restores carrier to idle.
		const unstacked = unstackActor(step1.actors, actors[0]!.id, 80);
		expect(hasRider(unstacked, actors[1]!.id)).toBe(false);
		expect(unstacked.find(a => a.id === actors[1]!.id)?.mode).toBe("idle");
		expect(PET_STAGE_MAX_STACK).toBe(5);
	});

	it("transitions idle pets to sleep faster at night and wakes cleanly", () => {
		let actors = createInitialPetActors(["pixel:deepy"], 200);
		for (let elapsed = 0; elapsed < PET_STAGE_NIGHT_SLEEP_MS + 1000; elapsed += 80) {
			actors = stepPetStage(actors, 80, { stageWidth: 200, working: false, isNight: true, rng: () => 0.99 });
		}
		expect(actors[0]!.mode).toBe("sleep");
		actors = wakeActor(actors, actors[0]!.id);
		expect(actors[0]!.mode).toBe("idle");

		// Daytime threshold is longer than night threshold.
		expect(PET_STAGE_DAY_SLEEP_MS).toBeGreaterThan(PET_STAGE_NIGHT_SLEEP_MS);
	});

	it("triggers playful angry hop on toss and recovers after timer", () => {
		let actors = createInitialPetActors(["pixel:crab"], 200);
		actors = triggerActorAngry(actors, actors[0]!.id);
		expect(actors[0]!.mode).toBe("angry");
		for (let elapsed = 0; elapsed < 2000; elapsed += 80) {
			actors = stepPetStage(actors, 80, { stageWidth: 200, working: false, rng: () => 0.99 });
		}
		expect(actors[0]!.mode).not.toBe("angry");
	});

	it("launches thrown pets on a ballistic arc with wall bounce, landing, and unstacking", () => {
		const initial = createInitialPetActors(["pixel:cat", "pixel:crab"], 220);
		const stacked = stackActorOnto(initial, initial[0]!.id, initial[1]!.id);
		expect(stacked.stacked).toBe(true);

		let actors = launchActorThrow(stacked.actors, initial[0]!.id, -520, -380, 120, -20);
		const thrown = actors.find(a => a.id === initial[0]!.id)!;
		expect(thrown.mode).toBe("thrown");
		expect(thrown.stackedOn).toBeNull();
		expect(actors.find(a => a.id === initial[1]!.id)?.mode).toBe("idle");

		let minY = thrown.yOffset;
		let hitLeftWall = false;
		let sawAngryAfterLanding = false;
		for (let elapsed = 0; elapsed < 4500; elapsed += 16) {
			actors = stepPetStage(actors, 16, { stageWidth: 220, thrownMinX: -60, working: false, rng: () => 0.99 });
			const cur = actors.find(a => a.id === initial[0]!.id)!;
			minY = Math.min(minY, cur.yOffset);
			if (cur.x <= -59) hitLeftWall = true;
			if (cur.mode === "angry") sawAngryAfterLanding = true;
		}
		const settled = actors.find(a => a.id === initial[0]!.id)!;
		expect(minY).toBeLessThan(-50);
		expect(hitLeftWall).toBe(true);
		expect(sawAngryAfterLanding).toBe(true);
		expect(settled.yOffset).toBe(0);
		expect(settled.mode).not.toBe("thrown");
	});

	it("clamps slingshot pullback, samples matching trajectory, and topples target stacks on collision", () => {
		const clamped = computeSlingshotLaunch(-200, 120);
		expect(Math.hypot(clamped.dx, clamped.dy)).toBeCloseTo(PET_SLINGSHOT_MAX_PULL, 3);
		expect(clamped.vx).toBeGreaterThan(0);
		expect(clamped.vy).toBeLessThan(0);
		expect(clamped.power).toBeCloseTo(1, 3);

		const arc = sampleSlingshotTrajectory(40, 0, 320, -380, { thrownMinX: -120, maxX: 280, count: 9 });
		expect(arc.length).toBeGreaterThanOrEqual(4);
		expect(Math.min(...arc.map(p => p.y))).toBeLessThan(-35);

		// Build a 2-pet stack at x=120 and fire a third pet straight into it.
		const cast = createInitialPetActors(["pixel:cat", "pixel:crab", "pixel:deepy"], 240);
		const cat = cast[0]!;
		const crab = cast[1]!;
		const whale = cast[2]!;
		const arranged: typeof cast = [
			{ ...cat, x: 40, yOffset: 0 },
			{ ...crab, x: 120, yOffset: 0 },
			{ ...whale, x: 120, yOffset: 0 },
		];
		const stacked = stackActorOnto(arranged, whale.id, crab.id);
		expect(stacked.stacked).toBe(true);

		let actors = launchActorThrow(stacked.actors, cat.id, 420, -240, 96, -8);
		const hits: Array<[string, string]> = [];
		for (let elapsed = 0; elapsed < 600; elapsed += 16) {
			actors = stepPetStage(actors, 16, {
				stageWidth: 240,
				thrownMinX: -100,
				working: false,
				rng: () => 0.99,
				onCollide: (a, b) => hits.push([a, b]),
			});
		}
		expect(hits.length).toBeGreaterThanOrEqual(1);
		expect(actors.find(a => a.id === crab.id)?.mode).toBe("thrown");
		expect(actors.find(a => a.id === whale.id)?.stackedOn).toBeNull();
	});

	it("preserves downward slingshot aim with bank-shot bounce and maps auto habitat by season", () => {
		// Pulling up-left (dx < 0, dy < 0) shoots down-right (vx > 0, vy > 0).
		const downShot = computeSlingshotLaunch(-42, -38);
		expect(downShot.vx).toBeGreaterThan(0);
		expect(downShot.vy).toBeGreaterThan(0);

		const init = createInitialPetActors(["pixel:cat"], 240);
		const launched = launchActorThrow(init, init[0]!.id, downShot.vx, downShot.vy, 60, -34, { allowDownward: true });
		expect(launched[0]!.vy).toBeGreaterThan(0);

		// Downward trajectory hits ground y=0 then bounces upward (negative y after bounce).
		const bank = sampleSlingshotTrajectory(60, -34, downShot.vx, downShot.vy, {
			thrownMinX: -120,
			maxX: 280,
			count: 10,
		});
		const groundIdx = bank.findIndex(p => p.y === 0);
		expect(groundIdx).toBeGreaterThanOrEqual(0);
		expect(bank.slice(groundIdx + 1).some(p => p.y < 0)).toBe(true);

		// Auto habitat prop tracks all 4 seasons and falls back to coffee when seasonal touches are off.
		expect(resolveHabitatForSeason("auto", "spring")).toBe("blossom");
		expect(resolveHabitatForSeason("auto", "summer")).toBe("cactus");
		expect(resolveHabitatForSeason("auto", "autumn")).toBe("lantern");
		expect(resolveHabitatForSeason("auto", "winter")).toBe("campfire");
		expect(resolveHabitatForSeason("auto", null)).toBe("coffee");
		expect(resolveHabitatForSeason("none", "winter")).toBeNull();
		expect(Object.keys(SEASON_ACCESSORY_PROPS).sort()).toEqual(["autumn", "spring", "summer", "winter"]);
	});

	it("returns zero release velocity after pausing mid-air and free-falls softly to idle", () => {
		// Fast upward drag ending at t=1000, held still until t=1400 → zero throw velocity.
		const held = computePetReleaseVelocity(
			[
				{ x: 100, y: 200, t: 950 },
				{ x: 100, y: 120, t: 1000 },
			],
			1400,
		);
		expect(held).toEqual({ vx: 0, vy: 0 });

		// Fresh quick flick ending at t=1000, released at t=1015 → high upward velocity preserved.
		const flick = computePetReleaseVelocity(
			[
				{ x: 100, y: 200, t: 960 },
				{ x: 140, y: 140, t: 1000 },
			],
			1015,
		);
		expect(flick.vy).toBeLessThan(-1000);
		expect(flick.vx).toBeGreaterThan(500);

		// Free-fall from mid-air starts at release height (no teleport), falls under gravity,
		// does not knock over a nearby pet, and settles gently into idle (not angry).
		const cast = createInitialPetActors(["pixel:cat", "pixel:crab"], 240);
		const cat = cast[0]!;
		const crab = cast[1]!;
		const arranged: typeof cast = [
			{ ...cat, x: 90, yOffset: 0 },
			{ ...crab, x: 90, yOffset: 0 },
		];
		let actors = dropActorFromAir(arranged, cat.id, 90, -110);
		expect(actors.find(a => a.id === cat.id)?.yOffset).toBe(-110);
		expect(actors.find(a => a.id === cat.id)?.softDrop).toBe(true);

		let sawMidAir = false;
		let sawAngry = false;
		for (let elapsed = 0; elapsed < 2500; elapsed += 16) {
			actors = stepPetStage(actors, 16, { stageWidth: 240, working: false, rng: () => 0.99 });
			const cur = actors.find(a => a.id === cat.id)!;
			if (elapsed === 64 && cur.yOffset < -20 && cur.yOffset > -110) sawMidAir = true;
			if (cur.mode === "angry") sawAngry = true;
		}
		expect(sawMidAir).toBe(true);
		expect(sawAngry).toBe(false);
		// The crab sits on the same perch, so the calm drop lands on it and stacks (stacked height -25).
		expect(actors.find(a => a.id === cat.id)?.stackedOn).toBe(crab.id);
		expect(actors.find(a => a.id === cat.id)?.yOffset).toBe(-25);
		expect(actors.find(a => a.id === cat.id)?.mode).toBe("idle");
		expect(actors.find(a => a.id === crab.id)?.mode).not.toBe("thrown");
	});
});

describe("pet-bond badges", () => {
	it("enforces cooldowns, tracks XP, and computes levels", () => {
		const storage = memoryStorage();
		const first = recordPetInteraction("stack", 10_000, storage);
		expect(first.xpAdded).toBe(10);
		expect(first.newlyUnlocked).toBe(true);

		const cooled = recordPetInteraction("stack", 11_000, storage);
		expect(cooled.xpAdded).toBe(0);

		const afterCd = recordPetInteraction("stack", 20_000, storage);
		expect(afterCd.xpAdded).toBe(10);
		expect(afterCd.newlyUnlocked).toBe(false);
		expect(readPetBondState(storage).xp).toBe(20);
		expect(resolvePetBondLevel(30).level).toBe(2);
		expect(resolvePetBondLevel(360).level).toBe(5);
	});

	it("unlocks all workflow bond entries when companion interaction events fire", () => {
		const storage = memoryStorage();
		const prevWindow = (globalThis as { window?: unknown }).window;
		const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
		const target = new EventTarget();
		(globalThis as { window?: unknown }).window = target;
		(globalThis as { localStorage?: unknown }).localStorage = storage;
		try {
			dispatchPetInteraction("punct");
			dispatchPetInteraction("send");
			dispatchPetInteraction("slash");
			dispatchPetInteraction("copy");
			dispatchPetInteraction("complete");
			const state = readPetBondState(storage);
			expect(Object.keys(state.unlocked).sort()).toEqual([
				"code_copied",
				"send_salute",
				"slash_command",
				"task_complete",
				"typing_punct",
			]);
		} finally {
			(globalThis as { window?: unknown }).window = prevWindow;
			(globalThis as { localStorage?: unknown }).localStorage = prevStorage;
		}
	});

	it("defines valid 10x10 pixel badge icons, rarities, and hints for all 14 badges and emits unlock events", () => {
		expect(PET_INTERACTION_CATALOG).toHaveLength(14);
		for (const def of PET_INTERACTION_CATALOG) {
			expect(def.hintZh.length).toBeGreaterThan(0);
			expect(def.hintEn.length).toBeGreaterThan(0);
			expect(["common", "rare", "epic", "secret"]).toContain(def.rarity);
			expect(def.icon.rows).toHaveLength(10);
			for (const row of def.icon.rows) {
				expect(row).toHaveLength(10);
				for (const ch of row) {
					if (ch !== ".") {
						expect(def.icon.palette[ch]).toBeTruthy();
					}
				}
			}
		}

		const storage = memoryStorage();
		const prevWindow = (globalThis as { window?: unknown }).window;
		const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
		const target = new EventTarget();
		const events: PetBondUnlockDetail[] = [];
		target.addEventListener(PET_BOND_UNLOCK_EVENT, ev => {
			events.push((ev as CustomEvent<PetBondUnlockDetail>).detail);
		});
		(globalThis as { window?: unknown }).window = target;
		(globalThis as { localStorage?: unknown }).localStorage = storage;
		try {
			// aurora_secret gives 15 XP (first unlock), then stack gives 10 XP (first unlock),
			// then feed_coffee gives 12 XP (total 37 XP → level up from 1 to 2!).
			recordPetInteraction("aurora_secret", 10_000);
			recordPetInteraction("stack", 10_000);
			recordPetInteraction("feed_coffee", 10_000);
			expect(events).toHaveLength(3);
			expect(events[0]?.newlyUnlocked).toBe(true);
			expect(events[0]?.rarity).toBe("secret");
			expect(events[2]?.leveledUp).toBe(true);
			expect(events[2]?.level).toBe(2);
			// Repeat within cooldown emits nothing.
			recordPetInteraction("stack", 11_000);
			expect(events).toHaveLength(3);
		} finally {
			(globalThis as { window?: unknown }).window = prevWindow;
			(globalThis as { localStorage?: unknown }).localStorage = prevStorage;
		}
	});
});

describe("perf-tier detection", () => {
	it("detects software renderers and low memory as performance tier", () => {
		expect(resolvePerfTier({ renderer: "Google SwiftShader" })).toBe("performance");
		expect(resolvePerfTier({ deviceMemory: 4, hardwareConcurrency: 4 })).toBe("performance");
		expect(resolvePerfTier({ deviceMemory: 16, hardwareConcurrency: 16 })).toBe("quality");
		expect(resolvePerfTier({ explicit: "balanced", deviceMemory: 2 })).toBe("balanced");
	});
});

describe("pet-stage drag, tower sync, tilt, encounter, and snap-to-top", () => {
	it("carries riders above a dragged middle/base actor while detaching from below", () => {
		const initial = createInitialPetActors(["pixel:cat", "pixel:crab", "pixel:deepy"], 260);
		const [a, b, c] = initial;
		const s1 = stackActorOnto(initial, b!.id, a!.id).actors;
		const s2 = stackActorOnto(s1, c!.id, b!.id).actors;

		expect(getTowerMemberIds(s2, a!.id)).toEqual([a!.id, b!.id, c!.id]);
		expect(getTowerMemberIds(s2, b!.id)).toEqual([b!.id, c!.id]);

		// Dragging middle pet `b` detaches it from `a`, carries `c` along in formation.
		const moved = moveActorWithTower(s2, b!.id, 180, -30, 120);
		const movedA = moved.find(x => x.id === a!.id)!;
		const movedB = moved.find(x => x.id === b!.id)!;
		const movedC = moved.find(x => x.id === c!.id)!;
		expect(movedA.mode).toBe("idle");
		expect(movedB.stackedOn).toBeNull();
		expect(movedB.x).toBe(180);
		expect(movedB.yOffset).toBe(-30);
		expect(movedC.stackedOn).toBe(b!.id);
		expect(movedC.x).toBe(180);
		expect(movedC.yOffset).toBeLessThan(movedB.yOffset);
	});

	it("computes damped drag tilt clamped to [-14, 14] degrees", () => {
		expect(computeDragTiltDeg(0)).toBe(0);
		expect(computeDragTiltDeg(Number.NaN)).toBe(0);
		expect(computeDragTiltDeg(300)).toBeCloseTo(-6.6, 2);
		expect(computeDragTiltDeg(5000)).toBe(-14);
		expect(computeDragTiltDeg(-5000)).toBe(14);
	});

	it("snaps calm drops onto existing tower tops as well as ground pets", () => {
		const initial = createInitialPetActors(["pixel:cat", "pixel:crab", "pixel:deepy"], 260);
		const [a, b, c] = initial;
		const stacked = stackActorOnto(initial, b!.id, a!.id).actors;
		const topB = stacked.find(x => x.id === b!.id)!;

		// Drop `c` calmly near `topB`'s landing slot -> snaps onto `b` (the tower top), never `a`.
		const target = findStackSnapTarget(stacked, c!.id, topB.x + 8, topB.yOffset - 22);
		expect(target?.id).toBe(b!.id);

		// Dragging the base `a` never snaps onto its own rider `b`.
		const selfSnap = findStackSnapTarget(stacked, a!.id, topB.x, topB.yOffset - 25);
		expect(selfSnap).toBeNull();
	});

	it("bumps passersby on fast low swipes and greets on slow passes", () => {
		const base = createInitialPetActors(["pixel:cat", "pixel:crab"], 220);
		const positioned = base.map((p, i) => ({ ...p, x: i === 0 ? 100 : 120, yOffset: 0 }));
		const [mover, other] = positioned;

		const bump = resolveDragEncounter(positioned, mover!.id, 420);
		expect(bump.kind).toBe("bump");
		if (bump.kind === "bump") {
			expect(bump.hitId).toBe(other!.id);
			expect(bump.actors.find(x => x.id === other!.id)?.mode).toBe("thrown");
		}

		const pass = resolveDragEncounter(positioned, mover!.id, 80);
		expect(pass.kind).toBe("pass");
		if (pass.kind === "pass") {
			expect(pass.hitId).toBe(other!.id);
			expect(pass.actors.find(x => x.id === other!.id)?.dir).toBe(-1);
		}

		const highDrag = positioned.map(p => (p.id === mover!.id ? { ...p, yOffset: -60 } : p));
		expect(resolveDragEncounter(highDrag, mover!.id, 420).kind).toBe("none");
	});

	it("keeps dropped towers falling cleanly to the rim without freezing in mid-air", () => {
		const initial = createInitialPetActors(["pixel:cat", "pixel:crab"], 240);
		const [base, rider] = initial;
		const stacked = stackActorOnto(initial, rider!.id, base!.id).actors;
		const lifted = moveActorWithTower(stacked, base!.id, 140, -90);
		let actors = dropActorFromAir(lifted, base!.id, 140, -90);
		expect(actors.find(a => a.id === base!.id)?.mode).toBe("thrown");

		for (let elapsed = 0; elapsed < 2200; elapsed += 16) {
			actors = stepPetStage(actors, 16, { stageWidth: 240, working: false, rng: () => 0.99 });
		}
		const landedBase = actors.find(a => a.id === base!.id)!;
		const landedRider = actors.find(a => a.id === rider!.id)!;
		expect(landedBase.yOffset).toBe(0);
		expect(landedBase.mode).toBe("carried");
		expect(landedRider.stackedOn).toBe(base!.id);
		expect(landedRider.yOffset).toBe(-25);
	});

	it("lands a high mid-air soft drop directly onto an existing tower top without pass-through", () => {
		const initial = createInitialPetActors(["pixel:cat", "pixel:crab", "pixel:deepy"], 260);
		const [base, mid, dropper] = initial;
		const twoStack = stackActorOnto(
			initial.map((a, i) => ({ ...a, x: i < 2 ? 120 : 122 })),
			mid!.id,
			base!.id,
		).actors;
		let actors = dropActorFromAir(twoStack, dropper!.id, 122, -140);
		let minLandingY = 0;
		for (let elapsed = 0; elapsed < 1200; elapsed += 16) {
			actors = stepPetStage(actors, 16, { stageWidth: 260, working: false, rng: () => 0.99 });
			const cur = actors.find(a => a.id === dropper!.id)!;
			if (cur.stackedOn === mid!.id) {
				minLandingY = cur.yOffset;
				break;
			}
			// Must never pass through `mid`'s top landing slot down to ground before latching.
			expect(cur.yOffset).toBeLessThanOrEqual(-45);
		}
		expect(actors.find(a => a.id === dropper!.id)?.stackedOn).toBe(mid!.id);
		expect(minLandingY).toBe(-50);
	});

	it("never lets a flung tower self-collide with its own riders", () => {
		const initial = createInitialPetActors(["pixel:cat", "pixel:crab"], 240);
		const [base, rider] = initial;
		const stacked = stackActorOnto(initial, rider!.id, base!.id).actors;
		let actors = launchActorThrow(stacked, base!.id, 300, -240, 80, -30);
		const hits: string[] = [];
		for (let elapsed = 0; elapsed < 600; elapsed += 16) {
			actors = stepPetStage(actors, 16, {
				stageWidth: 240,
				working: false,
				rng: () => 0.99,
				onCollide: (_a, hit) => hits.push(hit),
			});
		}
		expect(hits).not.toContain(rider!.id);
		expect(actors.find(a => a.id === rider!.id)?.stackedOn).toBe(base!.id);
	});
});
