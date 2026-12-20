/**
 * Interactive multi-pet stage perched along the composer top rim (clean-room
 * Apache-2.0 implementation).
 *
 * Supports autonomous roaming, parabolic leapfrog hops, pointer drag-and-drop
 * tower stacking (up to 5 high with squished `> <` carrier expressions),
 * playful fling-anger, day/night idle sleep with pixel `z Z`, habitat props
 * with subtle warm/prism backlighting, seasonal winter cap overlay, and
 * bond XP tracking (`pet-bond.ts`).
 */

import {
	BUILTIN_PIXEL_PETS,
	compilePixelFrameToSvg,
	loadCustomPixelPets,
	type PixelPetDefinition,
	svgTextToDataUrl,
} from "@musepi/client-core/src/lib/pixel-pets";
import {
	applyPrismSpectrumAttributes,
	createInitialPetActors,
	HABITAT_PROPS,
	isNightHour,
	PET_STAGE_CHANGED_EVENT,
	type PetActorState,
	type PetHabitatId,
	type PetStageConfig,
	readPetStageConfig,
	stackActorOnto,
	stepPetStage,
	triggerActorAngry,
	unstackActor,
	wakeActor,
	WINTER_HAT_PROP,
} from "@musepi/client-core/src/lib/pet-stage";
import { recordPetInteraction } from "@musepi/client-core/src/lib/pet-bond";
import { useSeasonalTouches } from "@musepi/client-ui-primitives";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AnimatedPixelPet } from "./AnimatedPixelPet";

function resolvePetMap(): Map<string, PixelPetDefinition> {
	const map = new Map<string, PixelPetDefinition>();
	for (const pet of BUILTIN_PIXEL_PETS) map.set(pet.id, pet);
	for (const custom of loadCustomPixelPets()) map.set(custom.id, custom);
	return map;
}

function reducedMotionOrLowPerf(): boolean {
	if (typeof window === "undefined") return false;
	const html = document.documentElement;
	if (html.classList.contains("gui-motion-off")) return true;
	if (html.dataset.perfTier === "performance") return true;
	try {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

export function usePetStageConfig(): PetStageConfig {
	const [config, setConfig] = useState<PetStageConfig>(() => readPetStageConfig());
	useEffect(() => {
		applyPrismSpectrumAttributes(config);
		const sync = (): void => {
			const next = readPetStageConfig();
			setConfig(next);
			applyPrismSpectrumAttributes(next);
		};
		window.addEventListener(PET_STAGE_CHANGED_EVENT, sync);
		return () => window.removeEventListener(PET_STAGE_CHANGED_EVENT, sync);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	return config;
}

function renderPropDataUrl(rows: readonly string[], palette: Record<string, string>): string {
	return svgTextToDataUrl(compilePixelFrameToSvg({ width: rows[0]?.length ?? 10, height: rows.length, palette }, rows));
}

const WINTER_HAT_URL = renderPropDataUrl(WINTER_HAT_PROP.rows, WINTER_HAT_PROP.palette);

function HabitatProp({ habitat }: { habitat: PetHabitatId }): ReactNode {
	const def = habitat === "none" ? null : HABITAT_PROPS[habitat];
	const src = useMemo(() => (def ? renderPropDataUrl(def.rows, def.palette) : ""), [def]);
	if (!def) return null;
	return (
		<span
			className="gui-pet-stage__prop"
			data-habitat={def.id}
			aria-hidden="true"
			style={{ "--gui-habitat-glow": def.glowColor } as CSSProperties}
		>
			<img src={src} alt="" width={28} height={28} draggable={false} />
		</span>
	);
}

export interface MultiPetStageProps {
	working?: boolean;
	petSize?: number;
	habitatOverride?: PetHabitatId;
	initialActors?: PetActorState[];
	forceAnimate?: boolean;
	winterOverride?: boolean;
	auroraActorId?: string | null;
}

export function MultiPetStage({
	working = false,
	petSize = 36,
	habitatOverride,
	initialActors,
	forceAnimate = false,
	winterOverride,
	auroraActorId = null,
}: MultiPetStageProps): ReactNode {
	const config = usePetStageConfig();
	const seasonal = useSeasonalTouches();
	const showWinter = winterOverride ?? (seasonal.enabled && seasonal.activeSeason === "winter");
	const habitat = habitatOverride ?? config.habitat;
	const stageRef = useRef<HTMLDivElement>(null);
	const stageWidthRef = useRef(260);
	const petMap = useMemo(() => resolvePetMap(), []);

	const [actors, setActors] = useState<PetActorState[]>(() =>
		initialActors ? initialActors.map(a => ({ ...a })) : createInitialPetActors(config.cast, 240),
	);
	const [auroraId, setAuroraId] = useState<string | null>(auroraActorId);
	const [dragging, setDragging] = useState<{
		id: string;
		pointerId: number;
		startX: number;
		startY: number;
		origX: number;
		moved: boolean;
		lastX: number;
		lastY: number;
		lastTime: number;
	} | null>(null);
	const dragRef = useRef(dragging);
	dragRef.current = dragging;
	const tapTimesRef = useRef<Map<string, number[]>>(new Map());

	// Rebuild cast when settings change (skip when caller pinned initialActors for preview/probe).
	const castKey = config.cast.join(",");
	useEffect(() => {
		if (initialActors) return;
		setActors(createInitialPetActors(config.cast, stageWidthRef.current));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [castKey]);

	useEffect(() => {
		const el = stageRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const update = (): void => {
			stageWidthRef.current = Math.max(140, el.clientWidth - (habitat === "none" ? 8 : 34));
		};
		update();
		const ro = new ResizeObserver(update);
		ro.observe(el);
		return () => ro.disconnect();
	}, [habitat]);

	useEffect(() => {
		if (initialActors && !forceAnimate) return;
		if (typeof window === "undefined" || reducedMotionOrLowPerf()) return;
		let raf = 0;
		let lastTs = performance.now();
		let accum = 0;
		const TICK_MS = 48;
		const loop = (ts: number): void => {
			const dt = Math.min(80, Math.max(0, ts - lastTs));
			lastTs = ts;
			accum += dt;
			if (!document.hidden && !reducedMotionOrLowPerf() && accum >= TICK_MS) {
				const stepDt = accum;
				accum = 0;
				const night = isNightHour(new Date().getHours());
				setActors(prev =>
					stepPetStage(prev, stepDt, {
						stageWidth: stageWidthRef.current,
						working,
						isNight: night,
						draggedId: dragRef.current?.id ?? null,
					}),
				);
			}
			raf = window.requestAnimationFrame(loop);
		};
		raf = window.requestAnimationFrame(loop);
		return () => window.cancelAnimationFrame(raf);
	}, [working, initialActors, forceAnimate]);

	const onActorPointerDown = (actor: PetActorState, e: ReactPointerEvent<HTMLButtonElement>): void => {
		// Preserve composer editor focus while poking or dragging pets.
		e.preventDefault();
		e.stopPropagation();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic test events may lack pointer capture support.
		}
		setDragging({
			id: actor.id,
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			origX: actor.x,
			moved: false,
			lastX: e.clientX,
			lastY: e.clientY,
			lastTime: performance.now(),
		});
	};

	const onActorPointerMove = (actor: PetActorState, e: ReactPointerEvent<HTMLButtonElement>): void => {
		const cur = dragRef.current;
		if (!cur || cur.id !== actor.id || cur.pointerId !== e.pointerId) return;
		const dx = e.clientX - cur.startX;
		const dy = e.clientY - cur.startY;
		const moved = cur.moved || Math.hypot(dx, dy) > 5;
		const maxX = Math.max(20, stageWidthRef.current - petSize);
		const nextX = Math.max(0, Math.min(maxX, cur.origX + dx));
		const nextY = Math.max(-110, Math.min(0, dy));
		cur.moved = moved;
		cur.lastX = e.clientX;
		cur.lastY = e.clientY;
		cur.lastTime = performance.now();
		if (moved) {
			setActors(prev =>
				prev.map(a => (a.id === actor.id ? { ...a, x: nextX, yOffset: nextY, stackedOn: null, mode: "idle" } : a)),
			);
		}
	};

	const onActorPointerUp = (actor: PetActorState, e: ReactPointerEvent<HTMLButtonElement>): void => {
		const cur = dragRef.current;
		if (!cur || cur.id !== actor.id || cur.pointerId !== e.pointerId) return;
		setDragging(null);
		if (!cur.moved) {
			// Tap / wake / triple-tap secret aurora aura.
			const now = Date.now();
			const taps = (tapTimesRef.current.get(actor.id) ?? []).filter(ts => now - ts < 900);
			taps.push(now);
			tapTimesRef.current.set(actor.id, taps);
			if (taps.length >= 3) {
				setAuroraId(prev => (prev === actor.id ? null : actor.id));
				recordPetInteraction("aurora_secret", now);
				tapTimesRef.current.delete(actor.id);
				return;
			}
			if (actor.mode === "sleep") {
				setActors(prev => wakeActor(prev, actor.id));
				recordPetInteraction("wake", now);
			} else {
				recordPetInteraction("poke", now);
			}
			return;
		}
		const dx = e.clientX - cur.startX;
		const dy = e.clientY - cur.startY;
		const maxX = Math.max(20, stageWidthRef.current - petSize);
		const dropX = Math.max(0, Math.min(maxX, cur.origX + dx));
		// Check fast upward fling → playful angry hop.
		if (dy < -44 && Math.abs(dx) > 65) {
			setActors(prev => triggerActorAngry(unstackActor(prev, actor.id, dropX), actor.id));
			recordPetInteraction("toss");
			return;
		}
		// Check drop over another pet → tower stack (max 5 high).
		setActors(prev => {
			const target = prev.find(other => other.id !== actor.id && !other.stackedOn && Math.abs(other.x - dropX) < 30);
			if (target) {
				const stacked = stackActorOnto(prev, actor.id, target.id);
				if (stacked.stacked) {
					recordPetInteraction("stack");
					return stacked.actors;
				}
			}
			return unstackActor(prev, actor.id, dropX);
		});
	};

	const actorsWithHat = useMemo(() => {
		let best: PetActorState | null = null;
		let bestDepth = -1;
		for (const actor of actors) {
			if (actor.mode === "carried") continue;
			const depth = actor.stackedOn ? 1 : 0;
			if (depth > bestDepth) {
				bestDepth = depth;
				best = actor;
			}
		}
		return best?.id ?? null;
	}, [actors]);

	return (
		<div
			ref={stageRef}
			className="gui-pet-stage"
			data-pet-stage="multi"
			data-pet-count={actors.length}
			aria-label="Composer companions"
		>
			{actors.map((actor, idx) => {
				const pet = petMap.get(actor.petId) ?? BUILTIN_PIXEL_PETS[idx % BUILTIN_PIXEL_PETS.length]!;
				const animState =
					actor.mode === "sleep"
						? "sleep"
						: working
							? "working"
							: actor.mode === "angry"
								? "happy"
								: "idle";
				const isCarried = actor.mode === "carried";
				const isAurora = auroraId === actor.id;
				const scaleX = actor.dir === -1 ? -1 : 1;
				const sx = isCarried ? scaleX * 1.12 : scaleX;
				const sy = isCarried ? 0.84 : 1;
				const isHatWearer = actor.id === actorsWithHat;
				return (
					<button
						key={actor.id}
						type="button"
						className={`gui-pet-stage__actor${dragging?.id === actor.id ? " is-dragging" : ""}${isCarried ? " is-carried" : ""}${isAurora ? " is-aurora" : ""}`}
						data-actor-id={actor.id}
						data-actor-mode={actor.mode}
						data-stacked-on={actor.stackedOn ?? undefined}
						title={pet.name}
						aria-label={pet.name}
						style={{
							transform: `translate3d(${actor.x}px, ${actor.yOffset}px, 0) scale(${sx}, ${sy})`,
							width: petSize,
							height: petSize,
							zIndex: actor.stackedOn ? 8 : dragging?.id === actor.id ? 12 : 5,
						}}
						onPointerDown={e => onActorPointerDown(actor, e)}
						onPointerMove={e => onActorPointerMove(actor, e)}
						onPointerUp={e => onActorPointerUp(actor, e)}
						onPointerCancel={e => onActorPointerUp(actor, e)}
					>
						{actor.mode === "sleep" && (
							<span className="gui-pet-stage__zzz" aria-hidden="true">
								<span>z</span>
								<span>Z</span>
							</span>
						)}
						{showWinter && isHatWearer && !isCarried && (
							<img
								src={WINTER_HAT_URL}
								alt=""
								className="gui-pet-stage__hat"
								width={22}
								height={9}
								draggable={false}
							/>
						)}
						<AnimatedPixelPet pet={pet} state={animState} size={petSize} paused={actor.mode === "sleep"} />
						{isCarried && (
							<span className="gui-pet-stage__squish" aria-hidden="true">
								&gt;&nbsp;&lt;
							</span>
						)}
					</button>
				);
			})}
			<HabitatProp habitat={habitat} />
		</div>
	);
}
