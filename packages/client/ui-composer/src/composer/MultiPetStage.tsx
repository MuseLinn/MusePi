/**
 * Interactive multi-pet stage perched along the composer top rim (clean-room
 * Apache-2.0 implementation).
 *
 * Supports autonomous roaming, parabolic leapfrog hops, pointer drag-and-drop
 * tower stacking (up to 5 high with squished `> <` carrier expressions),
 * velocity-based ballistic fling-toss with gravity and elastic wall/floor
 * bounce, day/night idle sleep with pixel `z Z`, habitat props with subtle
 * warm/prism backlighting, seasonal winter cap overlay, right-click treat rail
 * (`ContextMenu`), and bond XP tracking (`pet-bond.ts`).
 */

import { PET_INTERACTION_EVENT, type PetInteractionKind } from "@musepi/client-core/src/lib/companion-events";
import { readPetBondState, recordPetInteraction, resolvePetBondLevel } from "@musepi/client-core/src/lib/pet-bond";
import {
	applyPrismSpectrumAttributes,
	createInitialPetActors,
	HABITAT_PROPS,
	isNightHour,
	launchActorThrow,
	PET_STAGE_CHANGED_EVENT,
	PET_STAGE_THROW_SPEED_THRESHOLD,
	type PetActorState,
	type PetHabitatId,
	type PetStageConfig,
	readPetStageConfig,
	stackActorOnto,
	stepPetStage,
	unstackActor,
	wakeActor,
	WINTER_HAT_PROP,
} from "@musepi/client-core/src/lib/pet-stage";
import {
	BUILTIN_PIXEL_PETS,
	compilePixelFrameToSvg,
	loadCustomPixelPets,
	type PixelPetDefinition,
	svgTextToDataUrl,
} from "@musepi/client-core/src/lib/pixel-pets";
import { ContextMenu, type ContextMenuItem } from "@musepi/client-ui-conversation/src/client/ContextMenu";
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

interface PointerSample {
	x: number;
	y: number;
	t: number;
}

function computeReleaseVelocity(samples: readonly PointerSample[], now: number): { vx: number; vy: number } {
	if (samples.length < 2) return { vx: 0, vy: 0 };
	const last = samples[samples.length - 1]!;
	// If the pointer stopped for >110ms before release, treat it as a calm drop (allows stacking).
	if (now - last.t > 110) return { vx: 0, vy: 0 };
	const windowStart = Math.max(0, last.t - 120);
	let first = samples[0]!;
	for (let i = 0; i < samples.length - 1; i++) {
		if (samples[i]!.t >= windowStart) {
			first = samples[i]!;
			break;
		}
	}
	const dtSec = Math.max(0.012, (last.t - first.t) / 1000);
	return {
		vx: (last.x - first.x) / dtSec,
		vy: (last.y - first.y) / dtSec,
	};
}

const INTERACTION_EMOTES: Record<PetInteractionKind, string> = {
	punct: "♪",
	send: "✦",
	slash: "★",
	copy: "✓",
	complete: "🎉",
};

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
	const thrownMinXRef = useRef(-180);
	const petMap = useMemo(() => resolvePetMap(), []);

	const [actors, setActors] = useState<PetActorState[]>(() =>
		initialActors ? initialActors.map(a => ({ ...a })) : createInitialPetActors(config.cast, 240),
	);
	const [auroraId, setAuroraId] = useState<string | null>(auroraActorId);
	const [petMenu, setPetMenu] = useState<{ actorId: string; x: number; y: number } | null>(null);
	const [emote, setEmote] = useState<{ actorId: string; text: string; key: number } | null>(null);
	const emoteTimerRef = useRef<number | null>(null);
	const emoteSeqRef = useRef(0);

	const showEmote = (actorId: string, text: string): void => {
		emoteSeqRef.current += 1;
		setEmote({ actorId, text, key: emoteSeqRef.current });
		if (emoteTimerRef.current !== null) window.clearTimeout(emoteTimerRef.current);
		emoteTimerRef.current = window.setTimeout(() => {
			setEmote(null);
			emoteTimerRef.current = null;
		}, 1050);
	};

	useEffect(() => {
		return () => {
			if (emoteTimerRef.current !== null) window.clearTimeout(emoteTimerRef.current);
		};
	}, []);

	const [dragging, setDragging] = useState<{
		id: string;
		pointerId: number;
		startX: number;
		startY: number;
		origX: number;
		origY: number;
		moved: boolean;
		samples: PointerSample[];
	} | null>(null);
	const dragRef = useRef(dragging);
	dragRef.current = dragging;
	const tapTimesRef = useRef<Map<string, number[]>>(new Map());

	const hasActivePhysics = actors.some(a => a.mode === "thrown" || a.mode === "angry");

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
			const frame = el.closest<HTMLElement>(".gui-composer-pet-anchor, .gui-composer-frame");
			const extraLeft = frame ? Math.max(0, el.getBoundingClientRect().left - frame.getBoundingClientRect().left) : 180;
			thrownMinXRef.current = -Math.min(460, Math.max(120, Math.round(extraLeft - 8)));
		};
		update();
		const ro = new ResizeObserver(update);
		ro.observe(el);
		return () => ro.disconnect();
	}, [habitat]);

	// Mirror composer/transcript micro-reactions as subtle emotes on the lead companion.
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onInteraction = (ev: Event): void => {
			const kind = (ev as CustomEvent<{ kind?: PetInteractionKind }>).detail?.kind;
			if (!kind) return;
			const target = actors.find(a => !a.stackedOn) ?? actors[0];
			if (!target) return;
			showEmote(target.id, INTERACTION_EMOTES[kind] ?? "✦");
		};
		window.addEventListener(PET_INTERACTION_EVENT, onInteraction);
		return () => window.removeEventListener(PET_INTERACTION_EVENT, onInteraction);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [actors.length]);

	// Main simulation loop: pauses ambient roaming under reduced-motion/low-perf,
	// yet always finishes active ballistic throws/angry settle so pets never freeze mid-air.
	useEffect(() => {
		const allowAmbient = (!initialActors || forceAnimate) && !reducedMotionOrLowPerf();
		if (typeof window === "undefined" || (!allowAmbient && !hasActivePhysics)) return;
		let raf = 0;
		let lastTs = performance.now();
		let accum = 0;
		const TICK_MS = 16;
		const loop = (ts: number): void => {
			const dt = Math.min(64, Math.max(0, ts - lastTs));
			lastTs = ts;
			accum += dt;
			if (!document.hidden && accum >= TICK_MS) {
				const stepDt = accum;
				accum = 0;
				const night = isNightHour(new Date().getHours());
				setActors(prev =>
					stepPetStage(prev, stepDt, {
						stageWidth: stageWidthRef.current,
						thrownMinX: thrownMinXRef.current,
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
	}, [working, initialActors, forceAnimate, hasActivePhysics]);

	const onActorPointerDown = (actor: PetActorState, e: ReactPointerEvent<HTMLButtonElement>): void => {
		if (e.button !== 0) return;
		// Preserve composer editor focus while poking, dragging, or flinging pets.
		e.preventDefault();
		e.stopPropagation();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic test events may lack pointer capture support.
		}
		const now = performance.now();
		setDragging({
			id: actor.id,
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			origX: actor.x,
			origY: actor.yOffset,
			moved: false,
			samples: [{ x: e.clientX, y: e.clientY, t: now }],
		});
	};

	const onActorPointerMove = (actor: PetActorState, e: ReactPointerEvent<HTMLButtonElement>): void => {
		const cur = dragRef.current;
		if (!cur || cur.id !== actor.id || cur.pointerId !== e.pointerId) return;
		const now = performance.now();
		const dx = e.clientX - cur.startX;
		const dy = e.clientY - cur.startY;
		const moved = cur.moved || Math.hypot(dx, dy) > 5;
		const maxX = Math.max(20, stageWidthRef.current - petSize);
		const nextX = Math.max(thrownMinXRef.current, Math.min(maxX, cur.origX + dx));
		const nextY = Math.max(-220, Math.min(0, cur.origY + dy));
		cur.moved = moved;
		cur.samples.push({ x: e.clientX, y: e.clientY, t: now });
		if (cur.samples.length > 10) cur.samples.splice(0, cur.samples.length - 10);
		if (moved) {
			setActors(prev =>
				prev.map(a =>
					a.id === actor.id
						? { ...a, x: nextX, yOffset: nextY, vx: 0, vy: 0, stackedOn: null, mode: "idle" }
						: a,
				),
			);
		}
	};

	const onActorPointerUp = (actor: PetActorState, e: ReactPointerEvent<HTMLButtonElement>): void => {
		const cur = dragRef.current;
		if (!cur || cur.id !== actor.id || cur.pointerId !== e.pointerId) return;
		const now = performance.now();
		cur.samples.push({ x: e.clientX, y: e.clientY, t: now });
		setDragging(null);

		if (!cur.moved) {
			const tsNow = Date.now();
			const taps = (tapTimesRef.current.get(actor.id) ?? []).filter(ts => tsNow - ts < 900);
			taps.push(tsNow);
			tapTimesRef.current.set(actor.id, taps);
			if (taps.length >= 3) {
				setAuroraId(prev => (prev === actor.id ? null : actor.id));
				recordPetInteraction("aurora_secret", tsNow);
				showEmote(actor.id, "✦");
				tapTimesRef.current.delete(actor.id);
				return;
			}
			if (actor.mode === "sleep") {
				setActors(prev => wakeActor(prev, actor.id));
				recordPetInteraction("wake", tsNow);
				showEmote(actor.id, "!");
			} else {
				recordPetInteraction("poke", tsNow);
			}
			return;
		}

		const dx = e.clientX - cur.startX;
		const dy = e.clientY - cur.startY;
		const maxX = Math.max(20, stageWidthRef.current - petSize);
		const dropX = Math.max(thrownMinXRef.current, Math.min(maxX, cur.origX + dx));
		const dropY = Math.max(-220, Math.min(0, cur.origY + dy));
		const { vx, vy } = computeReleaseVelocity(cur.samples, now);
		const speed = Math.hypot(vx, vy);

		// Ballistic fling-toss: velocity-based flick OR strong upward/sideways drag.
		const legacyFlick = dy < -44 && Math.abs(dx) > 65;
		if (speed >= PET_STAGE_THROW_SPEED_THRESHOLD || vy <= -175 || legacyFlick) {
			const launchVx = legacyFlick && speed < PET_STAGE_THROW_SPEED_THRESHOLD ? Math.sign(dx) * 320 : vx;
			const launchVy = legacyFlick && vy > -240 ? -360 : Math.min(vy, -240);
			setActors(prev => launchActorThrow(prev, actor.id, launchVx, launchVy, dropX, dropY));
			recordPetInteraction("toss");
			showEmote(actor.id, "↗");
			return;
		}

		// Calm drop over another pet → tower stack (max 5 high).
		setActors(prev => {
			const target = prev.find(other => other.id !== actor.id && !other.stackedOn && Math.abs(other.x - dropX) < 30);
			if (target) {
				const stacked = stackActorOnto(prev, actor.id, target.id);
				if (stacked.stacked) {
					recordPetInteraction("stack");
					showEmote(actor.id, "★");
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

	const menuActor = petMenu ? actors.find(a => a.id === petMenu.actorId) ?? null : null;
	const menuPet = menuActor ? petMap.get(menuActor.petId) ?? BUILTIN_PIXEL_PETS[0]! : null;
	const bondLevel = petMenu ? resolvePetBondLevel(readPetBondState().xp) : null;

	const petQuickActions: ContextMenuItem[] = menuActor
		? [
				{
					label: "抚摸",
					icon: "heart",
					onSelect: () => {
						recordPetInteraction("pet");
						showEmote(menuActor.id, "♥");
					},
				},
				{
					label: "咖啡",
					icon: "sparkling",
					onSelect: () => {
						recordPetInteraction("feed_coffee");
						showEmote(menuActor.id, "☕");
					},
				},
				{
					label: "甜甜圈",
					icon: "star-fill",
					onSelect: () => {
						recordPetInteraction("feed_donut");
						showEmote(menuActor.id, "🍩");
					},
				},
			]
		: [];

	const petMenuItems: ContextMenuItem[] = menuActor
		? [
				{
					label: "抛飞一下",
					icon: "arrow-go-forward",
					onSelect: () => {
						const dir = menuActor.x > stageWidthRef.current * 0.45 ? -1 : 1;
						setActors(prev => launchActorThrow(prev, menuActor.id, dir * 340, -390, menuActor.x, menuActor.yOffset));
						recordPetInteraction("toss");
						showEmote(menuActor.id, "↗");
					},
				},
				...(menuActor.mode === "sleep"
					? [
							{
								label: "唤醒伙伴",
								icon: "star",
								onSelect: () => {
									setActors(prev => wakeActor(prev, menuActor.id));
									recordPetInteraction("wake");
									showEmote(menuActor.id, "!");
								},
							},
						]
					: []),
				{
					label: auroraId === menuActor.id ? "收起极光光晕" : "极光彩蛋",
					icon: "sparkling",
					onSelect: () => {
						setAuroraId(prev => (prev === menuActor.id ? null : menuActor.id));
						recordPetInteraction("aurora_secret");
						showEmote(menuActor.id, "✦");
					},
				},
				{
					divider: true,
					label: "重置站位",
					icon: "restart",
					onSelect: () => setActors(createInitialPetActors(config.cast, stageWidthRef.current)),
				},
			]
		: [];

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
							: actor.mode === "angry" || actor.mode === "thrown"
								? "happy"
								: "idle";
				const isCarried = actor.mode === "carried";
				const isThrown = actor.mode === "thrown";
				const isAurora = auroraId === actor.id;
				const scaleX = actor.dir === -1 ? -1 : 1;
				const sx = isCarried ? scaleX * 1.12 : scaleX;
				const sy = isCarried ? 0.84 : 1;
				const rotDeg = isThrown ? Math.max(-32, Math.min(32, actor.vx * 0.055)) : 0;
				const isHatWearer = actor.id === actorsWithHat;
				return (
					<button
						key={actor.id}
						type="button"
						className={`gui-pet-stage__actor${dragging?.id === actor.id ? " is-dragging" : ""}${isCarried ? " is-carried" : ""}${isThrown ? " is-thrown" : ""}${isAurora ? " is-aurora" : ""}`}
						data-actor-id={actor.id}
						data-actor-mode={actor.mode}
						data-stacked-on={actor.stackedOn ?? undefined}
						title={`${pet.name}（拖拽叠罗汉 · 轻甩抛飞 · 右键互动）`}
						aria-label={pet.name}
						style={{
							transform: `translate3d(${actor.x}px, ${actor.yOffset}px, 0) rotate(${rotDeg.toFixed(1)}deg) scale(${sx}, ${sy})`,
							width: petSize,
							height: petSize,
							zIndex: isThrown || dragging?.id === actor.id ? 14 : actor.stackedOn ? 8 : 5,
						}}
						onPointerDown={e => onActorPointerDown(actor, e)}
						onPointerMove={e => onActorPointerMove(actor, e)}
						onPointerUp={e => onActorPointerUp(actor, e)}
						onPointerCancel={e => onActorPointerUp(actor, e)}
						onDoubleClick={e => {
							e.stopPropagation();
							recordPetInteraction("pet");
							showEmote(actor.id, "♥");
						}}
						onContextMenu={e => {
							e.preventDefault();
							e.stopPropagation();
							setPetMenu({ actorId: actor.id, x: e.clientX, y: e.clientY });
						}}
					>
						{emote?.actorId === actor.id && (
							<span key={emote.key} className="gui-pet-stage__emote" aria-hidden="true">
								{emote.text}
							</span>
						)}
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
			{petMenu && menuPet && bondLevel && (
				<ContextMenu
					open
					x={petMenu.x}
					y={petMenu.y}
					onClose={() => setPetMenu(null)}
					quotePreview={`${menuPet.name} · 羁绊 Lv.${bondLevel.level} ${bondLevel.labelZh}`}
					quickActions={petQuickActions}
					items={petMenuItems}
				/>
			)}
		</div>
	);
}
