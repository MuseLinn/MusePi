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

import { playComicPuff } from "@musepi/client-core";
import { PET_INTERACTION_EVENT, type PetInteractionKind } from "@musepi/client-core/src/lib/companion-events";
import {
	PET_BOND_UNLOCK_EVENT,
	PET_INTERACTION_CATALOG,
	type PetBondUnlockDetail,
	readPetBondState,
	recordPetInteraction,
	resolvePetBondLevel,
} from "@musepi/client-core/src/lib/pet-bond";
import {
	applyPrismSpectrumAttributes,
	computeDragTiltDeg,
	computePetReleaseVelocity,
	computeSlingshotLaunch,
	type ConcretePetHabitatId,
	createInitialPetActors,
	dropActorFromAir,
	findStackSnapTarget,
	getTowerMemberIds,
	HABITAT_PROPS,
	isNightHour,
	launchActorThrow,
	moveActorWithTower,
	PET_STAGE_CHANGED_EVENT,
	PET_STAGE_THROW_SPEED_THRESHOLD,
	type PetActorState,
	type PetHabitatId,
	type PetPointerSample,
	type PetStageConfig,
	type PetStageSeasonId,
	readPetStageConfig,
	resolveDragEncounter,
	resolveHabitatForSeason,
	sampleSlingshotTrajectory,
	SEASON_ACCESSORY_PROPS,
	stackActorOnto,
	stepPetStage,
	unstackActor,
	wakeActor,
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
import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";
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
	return svgTextToDataUrl(
		compilePixelFrameToSvg({ width: rows[0]?.length ?? 10, height: rows.length, palette }, rows),
	);
}

const SEASON_ACCESSORY_URLS: Readonly<Record<PetStageSeasonId, string>> = {
	spring: renderPropDataUrl(SEASON_ACCESSORY_PROPS.spring.rows, SEASON_ACCESSORY_PROPS.spring.palette),
	summer: renderPropDataUrl(SEASON_ACCESSORY_PROPS.summer.rows, SEASON_ACCESSORY_PROPS.summer.palette),
	autumn: renderPropDataUrl(SEASON_ACCESSORY_PROPS.autumn.rows, SEASON_ACCESSORY_PROPS.autumn.palette),
	winter: renderPropDataUrl(SEASON_ACCESSORY_PROPS.winter.rows, SEASON_ACCESSORY_PROPS.winter.palette),
};

function HabitatProp({ habitat }: { habitat: ConcretePetHabitatId | null }): ReactNode {
	const def = habitat ? HABITAT_PROPS[habitat] : null;
	const src = useMemo(() => (def ? renderPropDataUrl(def.rows, def.palette) : ""), [def]);
	if (!def) return null;
	return (
		<span
			className="gui-pet-stage__prop"
			data-habitat={def.id}
			aria-hidden="true"
			style={{ "--gui-habitat-glow": def.glowColor } as CSSProperties}
		>
			<img src={src} alt="" width={32} height={32} draggable={false} />
		</span>
	);
}

const INTERACTION_EMOTES: Record<PetInteractionKind, string> = {
	punct: "♪",
	send: "✦",
	slash: "★",
	copy: "✓",
	complete: "🎉",
};

function actorTransformString(
	actor: PetActorState,
	isCarried: boolean,
	isThrown: boolean,
	isSlingTarget: boolean,
	slingPulled: boolean,
	slingDx: number,
	slingDy: number,
	dragTiltDeg = 0,
): string {
	const scaleX = actor.dir === -1 ? -1 : 1;
	const sx = isCarried ? scaleX * 1.12 : isSlingTarget && slingPulled ? scaleX * 0.94 : scaleX;
	const sy = isCarried ? 0.84 : isSlingTarget && slingPulled ? 1.08 : 1;
	const rotDeg = isThrown
		? Math.max(-32, Math.min(32, actor.vx * 0.055))
		: isSlingTarget && slingPulled
			? Math.max(-24, Math.min(24, ((Math.atan2(slingDy, slingDx) * 180) / Math.PI) * 0.25))
			: dragTiltDeg;
	return `translate3d(${actor.x.toFixed(2)}px, ${actor.yOffset.toFixed(2)}px, 0) rotate(${rotDeg.toFixed(1)}deg) scale(${sx}, ${sy})`;
}

function actorDiscreteSig(list: readonly PetActorState[]): string {
	let sig = "";
	for (const a of list) {
		sig += `${a.id}|${a.mode}|${a.dir}|${a.stackedOn ?? ""}|${a.petId}|${a.softDrop ? 1 : 0};`;
	}
	return sig;
}

export interface MultiPetStageProps {
	working?: boolean;
	petSize?: number;
	habitatOverride?: PetHabitatId;
	initialActors?: PetActorState[];
	forceAnimate?: boolean;
	winterOverride?: boolean;
	/** Optional explicit season (`null` forces neutral non-seasonal appearance). */
	seasonOverride?: PetStageSeasonId | null;
	auroraActorId?: string | null;
	/** Optional pinned slingshot state for visual probe / preview rendering. */
	slingshotPreview?: { actorId: string; pullDx: number; pullDy: number } | null;
}

export function MultiPetStage({
	working = false,
	petSize = 44,
	habitatOverride,
	initialActors,
	forceAnimate = false,
	winterOverride,
	seasonOverride,
	auroraActorId = null,
	slingshotPreview = null,
}: MultiPetStageProps): ReactNode {
	const config = usePetStageConfig();
	const seasonal = useSeasonalTouches();
	const activeSeason: PetStageSeasonId | null =
		seasonOverride !== undefined
			? seasonOverride
			: winterOverride !== undefined
				? winterOverride
					? "winter"
					: null
				: seasonal.enabled
					? seasonal.activeSeason
					: null;
	const resolvedHabitat = resolveHabitatForSeason(habitatOverride ?? config.habitat, activeSeason);
	const stageRef = useRef<HTMLDivElement>(null);
	const stageWidthRef = useRef(260);
	const thrownMinXRef = useRef(-180);
	const petMap = useMemo(() => resolvePetMap(), []);

	const [actors, setActors] = useState<PetActorState[]>(() => {
		const base = initialActors ? initialActors.map(a => ({ ...a })) : createInitialPetActors(config.cast, 240);
		if (slingshotPreview) {
			const launch = computeSlingshotLaunch(slingshotPreview.pullDx, slingshotPreview.pullDy);
			return base.map(a =>
				a.id === slingshotPreview.actorId
					? {
							...a,
							x: a.x + launch.dx,
							yOffset: Math.min(18, a.yOffset + launch.dy),
							stackedOn: null,
							mode: "idle",
						}
					: a,
			);
		}
		return base;
	});
	const [auroraId, setAuroraId] = useState<string | null>(auroraActorId);
	const [petMenu, setPetMenu] = useState<{ actorId: string; x: number; y: number } | null>(null);
	const [slingshot, setSlingshot] = useState<{
		actorId: string;
		anchorX: number;
		anchorY: number;
		pullDx: number;
		pullDy: number;
		pulling: boolean;
		pointerId: number | null;
	} | null>(() => {
		if (!slingshotPreview) return null;
		const actor = initialActors?.find(a => a.id === slingshotPreview.actorId);
		return {
			actorId: slingshotPreview.actorId,
			anchorX: actor?.x ?? 120,
			anchorY: actor?.yOffset ?? 0,
			pullDx: slingshotPreview.pullDx,
			pullDy: slingshotPreview.pullDy,
			pulling: true,
			pointerId: null,
		};
	});
	const slingRef = useRef(slingshot);
	slingRef.current = slingshot;
	const [emote, setEmote] = useState<{ actorId: string; text: string; key: number } | null>(null);
	const [unlockToast, setUnlockToast] = useState<{ detail: PetBondUnlockDetail; iconUrl: string; key: number } | null>(
		null,
	);
	const unlockTimerRef = useRef<number | null>(null);
	const unlockSeqRef = useRef(0);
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
			if (unlockTimerRef.current !== null) window.clearTimeout(unlockTimerRef.current);
		};
	}, []);

	// Celebrate first-time badge unlocks and bond level-ups briefly above the stage.
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onUnlock = (ev: Event): void => {
			const detail = (ev as CustomEvent<PetBondUnlockDetail>).detail;
			if (!detail) return;
			const def = PET_INTERACTION_CATALOG.find(item => item.id === detail.interactionId);
			const iconUrl = def ? renderPropDataUrl(def.icon.rows, def.icon.palette) : "";
			unlockSeqRef.current += 1;
			setUnlockToast({ detail, iconUrl, key: unlockSeqRef.current });
			if (unlockTimerRef.current !== null) window.clearTimeout(unlockTimerRef.current);
			unlockTimerRef.current = window.setTimeout(() => {
				setUnlockToast(null);
				unlockTimerRef.current = null;
			}, 2800);
		};
		window.addEventListener(PET_BOND_UNLOCK_EVENT, onUnlock);
		return () => window.removeEventListener(PET_BOND_UNLOCK_EVENT, onUnlock);
	}, []);

	// Cancel armed slingshot cleanly with Esc (leaves zero resident overlay).
	useEffect(() => {
		if (!slingshot || slingshotPreview) return;
		const onKey = (ev: KeyboardEvent): void => {
			if (ev.key === "Escape") {
				ev.preventDefault();
				setSlingshot(null);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [slingshot, slingshotPreview]);

	const [dragging, setDragging] = useState<{
		id: string;
		pointerId: number;
		startX: number;
		startY: number;
		origX: number;
		origY: number;
		moved: boolean;
		sawPressedButton: boolean;
		samples: PetPointerSample[];
	} | null>(null);
	const dragRef = useRef(dragging);
	dragRef.current = dragging;
	const dragSmoothVxRef = useRef(0);
	const dragLastBumpAtRef = useRef(0);
	const dragLastPassAtRef = useRef(0);
	const actorsRef = useRef<PetActorState[]>(actors);
	// Never overwrite actorsRef from stale React state on unrelated re-renders
	// (e.g. emote auto-clear at 1050ms or composer keystrokes): rAF and
	// commitActors are the sole writers to live coordinates.
	const actorElsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
	const tapTimesRef = useRef<Map<string, number[]>>(new Map());
	const slingRearLineRef = useRef<SVGLineElement | null>(null);
	const slingFrontLineRef = useRef<SVGLineElement | null>(null);
	const slingPocketRef = useRef<SVGRectElement | null>(null);
	const slingDotRefs = useRef<Array<SVGCircleElement | null>>([]);
	const moveRafRef = useRef(0);
	const pendingMoveRef = useRef<{ actorId: string; clientX: number; clientY: number; pointerId: number } | null>(null);

	useEffect(
		() => () => {
			if (moveRafRef.current) {
				window.cancelAnimationFrame(moveRafRef.current);
				moveRafRef.current = 0;
			}
		},
		[],
	);

	const applySlingshotToDom = (sling: typeof slingRef.current): void => {
		if (!sling) return;
		const launch = computeSlingshotLaunch(sling.pullDx, sling.pullDy);
		const baseY = 48;
		const petCx = sling.anchorX + launch.dx + petSize / 2;
		const petCy = baseY + Math.min(18, sling.anchorY + launch.dy) - petSize * 0.42;
		const bandColor = launch.power > 0.72 ? "#ea580c" : launch.power > 0.4 ? "#d97706" : "#8b5cf6";
		const rear = slingRearLineRef.current;
		if (rear) {
			rear.setAttribute("x2", String(petCx));
			rear.setAttribute("y2", String(petCy));
			rear.setAttribute("stroke", bandColor);
		}
		const front = slingFrontLineRef.current;
		if (front) {
			front.setAttribute("x2", String(petCx));
			front.setAttribute("y2", String(petCy));
			front.setAttribute("stroke", bandColor);
		}
		const pocket = slingPocketRef.current;
		if (pocket) {
			pocket.setAttribute("x", String(petCx - 4));
			pocket.setAttribute("y", String(petCy - 4));
		}
		if (slingDotRefs.current.length > 0 && Math.hypot(launch.dx, launch.dy) >= 10) {
			const dots = sampleSlingshotTrajectory(
				sling.anchorX + launch.dx,
				Math.min(0, sling.anchorY + launch.dy),
				launch.vx,
				launch.vy,
				{
					thrownMinX: thrownMinXRef.current,
					maxX: Math.max(20, stageWidthRef.current - petSize),
					count: 10,
					sampleEvery: 3,
				},
			);
			for (let di = 0; di < slingDotRefs.current.length; di++) {
				const circle = slingDotRefs.current[di];
				const pt = dots[di];
				if (!circle || !pt) continue;
				circle.setAttribute("cx", String(pt.x + petSize / 2));
				circle.setAttribute("cy", String(baseY + pt.y - petSize * 0.42));
				circle.setAttribute("fill", bandColor);
			}
		}
	};

	const applyActorsToDom = (list: readonly PetActorState[]): void => {
		const sling = slingRef.current;
		const slingLaunch = sling ? computeSlingshotLaunch(sling.pullDx, sling.pullDy) : null;
		const slingPulled = slingLaunch ? Math.hypot(slingLaunch.dx, slingLaunch.dy) >= 10 : false;
		const activeDrag = dragRef.current;
		const draggedTower =
			activeDrag && activeDrag.moved && !sling?.pulling
				? new Set(getTowerMemberIds(list, activeDrag.id))
				: null;
		const baseTilt = draggedTower ? computeDragTiltDeg(dragSmoothVxRef.current) : 0;
		for (const actor of list) {
			const el = actorElsRef.current.get(actor.id);
			if (!el) continue;
			const isSlingTarget = Boolean(sling && sling.actorId === actor.id);
			const tiltDeg = draggedTower?.has(actor.id)
				? actor.id === activeDrag?.id
					? baseTilt
					: baseTilt * 0.65
				: 0;
			el.style.transform = actorTransformString(
				actor,
				actor.mode === "carried",
				actor.mode === "thrown",
				isSlingTarget,
				slingPulled,
				slingLaunch?.dx ?? 0,
				slingLaunch?.dy ?? 0,
				tiltDeg,
			);
		}
	};

	const commitActors = (nextOrFn: PetActorState[] | ((prev: PetActorState[]) => PetActorState[])): void => {
		const next = typeof nextOrFn === "function" ? nextOrFn(actorsRef.current) : nextOrFn;
		actorsRef.current = next;
		applyActorsToDom(next);
		setActors(next);
	};

	const hasActivePhysics = actors.some(a => a.mode === "thrown" || a.mode === "angry");

	// Rebuild cast when settings change (skip when caller pinned initialActors for preview/probe).
	const castKey = config.cast.join(",");
	useEffect(() => {
		if (initialActors) return;
		commitActors(createInitialPetActors(config.cast, stageWidthRef.current));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [castKey]);

	const visibleRef = useRef<boolean>(true);
	const wakeLoopRef = useRef<() => void>(() => {});

	useEffect(() => {
		const el = stageRef.current;
		if (!el) return;
		const update = (): void => {
			if (el.clientWidth === 0 && !forceAnimate) {
				// Hidden inside a `display: none` keeper — pause pet rAF loop.
				visibleRef.current = false;
				return;
			}
			const wasHidden = !visibleRef.current;
			visibleRef.current = true;
			stageWidthRef.current = Math.max(160, el.clientWidth - (resolvedHabitat ? 38 : 8));
			const frame = el.closest<HTMLElement>(".gui-composer-pet-anchor, .gui-composer-frame, .sh-composer-inner");
			const extraLeft = frame
				? Math.max(0, el.getBoundingClientRect().left - frame.getBoundingClientRect().left)
				: 180;
			thrownMinXRef.current = -Math.max(120, Math.round(extraLeft - 8));
			if (wasHidden) wakeLoopRef.current();
		};
		update();
		return observeResize(el, update);
	}, [resolvedHabitat, forceAnimate]);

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

	// Main simulation loop: runs at native display refresh rate (60/120/144Hz+)
	// by writing CSS `transform` directly to DOM refs — zero React re-renders
	// per frame during continuous motion; React updates only on discrete state
	// transitions (mode, facing dir, stacking).
	useEffect(() => {
		const allowAmbient = (!initialActors || forceAnimate) && !reducedMotionOrLowPerf();
		if (typeof window === "undefined" || (!allowAmbient && !hasActivePhysics)) return;
		let raf = 0;
		let lastTs = performance.now();
		let cachedNight = isNightHour(new Date().getHours());
		let lastNightCheckAt = lastTs;
		const loop = (ts: number): void => {
			raf = 0;
			if (!visibleRef.current || document.hidden) return;
			const dt = Math.min(50, Math.max(0, ts - lastTs));
			lastTs = ts;
			if (dt > 0) {
				if (ts - lastNightCheckAt >= 60_000) {
					cachedNight = isNightHour(new Date().getHours());
					lastNightCheckAt = ts;
				}
				const prev = actorsRef.current;
				const next = stepPetStage(prev, dt, {
					stageWidth: stageWidthRef.current,
					thrownMinX: thrownMinXRef.current,
					working,
					isNight: cachedNight,
					draggedId: dragRef.current?.id ?? slingRef.current?.actorId ?? null,
					onCollide: (_attackerId, hitId) => {
						showEmote(hitId, "✦");
						recordPetInteraction("toss");
					},
				});
				actorsRef.current = next;
				applyActorsToDom(next);
				if (actorDiscreteSig(next) !== actorDiscreteSig(prev)) {
					setActors(next);
				}
			}
			raf = window.requestAnimationFrame(loop);
		};
		const wake = (): void => {
			if (raf || !visibleRef.current || document.hidden) return;
			lastTs = performance.now();
			raf = window.requestAnimationFrame(loop);
		};
		const onVisibilityChange = (): void => {
			if (document.hidden) {
				if (raf) {
					window.cancelAnimationFrame(raf);
					raf = 0;
				}
				return;
			}
			wake();
		};
		wakeLoopRef.current = wake;
		document.addEventListener("visibilitychange", onVisibilityChange);
		if (visibleRef.current && !document.hidden) {
			raf = window.requestAnimationFrame(loop);
		}
		return () => {
			wakeLoopRef.current = () => {};
			document.removeEventListener("visibilitychange", onVisibilityChange);
			if (raf) window.cancelAnimationFrame(raf);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [working, initialActors, forceAnimate, hasActivePhysics]);

	const onActorPointerDown = (actorId: string, e: ReactPointerEvent<HTMLButtonElement>): void => {
		if (e.button !== 0) return;
		const actor = actorsRef.current.find(a => a.id === actorId);
		if (!actor) return;
		// Preserve composer editor focus while poking, dragging, or pulling the slingshot.
		e.preventDefault();
		e.stopPropagation();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic test events may lack pointer capture support.
		}
		// Enter slingshot pullback if armed on this actor OR user holds Shift while grabbing.
		const armed = slingRef.current;
		if ((armed && armed.actorId === actor.id) || e.shiftKey) {
			const anchorX = armed && armed.actorId === actor.id ? armed.anchorX : actor.x;
			const anchorY = armed && armed.actorId === actor.id ? armed.anchorY : actor.yOffset;
			setSlingshot({
				actorId: actor.id,
				anchorX,
				anchorY,
				pullDx: 0,
				pullDy: 0,
				pulling: true,
				pointerId: e.pointerId,
			});
			setDragging({
				id: actor.id,
				pointerId: e.pointerId,
				startX: e.clientX,
				startY: e.clientY,
				origX: anchorX,
				origY: anchorY,
				moved: true,
				sawPressedButton: typeof e.buttons === "number" && (e.buttons & 1) === 1,
				samples: [{ x: e.clientX, y: e.clientY, t: performance.now() }],
			});
			return;
		}
		if (armed && armed.actorId !== actor.id) setSlingshot(null);
		dragSmoothVxRef.current = 0;
		const now = performance.now();
		setDragging({
			id: actor.id,
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			origX: actor.x,
			origY: actor.yOffset,
			moved: false,
			sawPressedButton: typeof e.buttons === "number" && (e.buttons & 1) === 1,
			samples: [{ x: e.clientX, y: e.clientY, t: now }],
		});
	};

	const flushPointerMove = (): void => {
		moveRafRef.current = 0;
		const pending = pendingMoveRef.current;
		pendingMoveRef.current = null;
		if (!pending) return;
		const { actorId, clientX, clientY, pointerId } = pending;
		const sling = slingRef.current;
		if (sling && sling.actorId === actorId && sling.pulling && sling.pointerId === pointerId) {
			const cur = dragRef.current;
			if (!cur) return;
			const launch = computeSlingshotLaunch(clientX - cur.startX, clientY - cur.startY);
			const nextSling = { ...sling, pullDx: launch.dx, pullDy: launch.dy };
			slingRef.current = nextSling;
			const prev = actorsRef.current;
			const next = prev.map(a =>
				a.id === actorId
					? {
							...a,
							x: sling.anchorX + launch.dx,
							yOffset: Math.min(20, sling.anchorY + launch.dy),
							vx: 0,
							vy: 0,
							stackedOn: null,
							mode: "idle" as const,
						}
					: a,
			);
			actorsRef.current = next;
			applyActorsToDom(next);
			applySlingshotToDom(nextSling);
			if (actorDiscreteSig(next) !== actorDiscreteSig(prev)) {
				setActors(next);
			}
			// Sync React slingshot arc only across the pulled threshold (<10 <-> >=10).
			const wasPulled = Math.hypot(sling.pullDx, sling.pullDy) >= 10;
			const isPulled = Math.hypot(launch.dx, launch.dy) >= 10;
			if (wasPulled !== isPulled) setSlingshot(nextSling);
			return;
		}
		const cur = dragRef.current;
		if (!cur || cur.id !== actorId || cur.pointerId !== pointerId) return;
		const dx = clientX - cur.startX;
		const dy = clientY - cur.startY;
		const maxX = Math.max(20, stageWidthRef.current - petSize);
		const nextX = Math.max(thrownMinXRef.current, Math.min(maxX, cur.origX + dx));
		const nextY = Math.max(-220, Math.min(0, cur.origY + dy));
		if (cur.moved) {
			const prev = actorsRef.current;
			const samples = cur.samples;
			const sTail = samples[samples.length - 1];
			const sPrev = samples[samples.length - 2];
			const instantVx =
				sTail && sPrev && sTail.t > sPrev.t ? ((sTail.x - sPrev.x) / (sTail.t - sPrev.t)) * 1000 : 0;
			const smoothVx = dragSmoothVxRef.current * 0.4 + instantVx * 0.6;
			dragSmoothVxRef.current = Math.max(-900, Math.min(900, smoothVx));

			// Move the dragged pet AND keep any riders stacked above it in formation.
			let next = moveActorWithTower(prev, actorId, nextX, nextY, dragSmoothVxRef.current);

			// Low-altitude drag encounter: fast swipes bump passersby aside; slow passes greet.
			const nowMs = performance.now();
			const encounter = resolveDragEncounter(next, actorId, dragSmoothVxRef.current);
			if (encounter.kind === "bump" && nowMs - dragLastBumpAtRef.current > 750) {
				dragLastBumpAtRef.current = nowMs;
				next = encounter.actors;
				showEmote(encounter.hitId, "!");
			} else if (encounter.kind === "pass" && nowMs - dragLastPassAtRef.current > 1400) {
				dragLastPassAtRef.current = nowMs;
				next = encounter.actors;
				showEmote(encounter.hitId, "♪");
			}

			actorsRef.current = next;
			applyActorsToDom(next);
			if (actorDiscreteSig(next) !== actorDiscreteSig(prev)) {
				setActors(next);
			}
		}
	};

	const onActorPointerMove = (actorId: string, e: ReactPointerEvent<HTMLButtonElement>): void => {
		const sling = slingRef.current;
		const cur = dragRef.current;
		const isSlingMove = Boolean(
			sling && sling.actorId === actorId && sling.pulling && sling.pointerId === e.pointerId,
		);
		const isDragMove = Boolean(cur && cur.id === actorId && cur.pointerId === e.pointerId);
		if (!isSlingMove && !isDragMove) return;
		// Primary button released outside the window / over system chrome -> settle safely.
		// Gate on `sawPressedButton` so real drags cancel immediately while synthetic
		// test events that omit `buttons` continue working.
		if (cur && typeof e.buttons === "number") {
			if ((e.buttons & 1) === 1) cur.sawPressedButton = true;
			else if (cur.sawPressedButton) {
				cancelActiveDrag();
				return;
			}
		}
		// Record pointer samples synchronously so fast flings keep exact velocity,
		// while coalescing simulation & DOM writes to 1 update per display frame.
		if (cur) {
			const dx = e.clientX - cur.startX;
			const dy = e.clientY - cur.startY;
			if (!cur.moved && Math.hypot(dx, dy) > 3) cur.moved = true;
			cur.samples.push({ x: e.clientX, y: e.clientY, t: performance.now() });
			if (cur.samples.length > 10) cur.samples.splice(0, cur.samples.length - 10);
		}
		pendingMoveRef.current = { actorId, clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId };
		if (!moveRafRef.current) {
			moveRafRef.current = window.requestAnimationFrame(flushPointerMove);
		}
	};

	const cancelActiveDrag = (): void => {
		if (moveRafRef.current) {
			window.cancelAnimationFrame(moveRafRef.current);
			moveRafRef.current = 0;
		}
		pendingMoveRef.current = null;
		const sling = slingRef.current;
		const cur = dragRef.current;
		dragSmoothVxRef.current = 0;
		if (!cur && !sling?.pulling) return;
		dragRef.current = null;
		if (sling?.pulling) {
			slingRef.current = null;
			setDragging(null);
			setSlingshot(null);
			commitActors(prev =>
				prev.map(a =>
					a.id === sling.actorId
						? { ...a, x: sling.anchorX, yOffset: sling.anchorY, vx: 0, vy: 0 }
						: a,
				),
			);
			return;
		}
		if (!cur || !cur.moved) return;
		// Cancelled gesture (blur / lostpointercapture / pointercancel / outside release):
		// NEVER fling — settle calmly downward from the current live coordinates.
		commitActors(prev => {
			const live = prev.find(a => a.id === cur.id);
			if (!live) return prev;
			return live.yOffset < -4 ? dropActorFromAir(prev, cur.id, live.x, live.yOffset) : prev;
		});
	};

	// Keep active drags resilient when pointer capture drops, user releases outside the
	// button/window, or the tab loses focus while a pet is floating mid-air.
	const cancelActiveDragRef = useRef(cancelActiveDrag);
	cancelActiveDragRef.current = cancelActiveDrag;
	useEffect(() => {
		if (!dragging || typeof window === "undefined") return;
		const onWinBlur = (): void => cancelActiveDragRef.current();
		const onWinCancel = (ev: PointerEvent): void => {
			if (ev.pointerId === dragRef.current?.pointerId) cancelActiveDragRef.current();
		};
		const onWinMove = (ev: PointerEvent): void => {
			const cur = dragRef.current;
			if (!cur || ev.pointerId !== cur.pointerId || typeof ev.buttons !== "number") return;
			if ((ev.buttons & 1) === 1) cur.sawPressedButton = true;
			else if (cur.sawPressedButton) cancelActiveDragRef.current();
		};
		const onVis = (): void => {
			if (document.hidden) cancelActiveDragRef.current();
		};
		window.addEventListener("blur", onWinBlur);
		window.addEventListener("pointercancel", onWinCancel);
		window.addEventListener("pointermove", onWinMove);
		document.addEventListener("visibilitychange", onVis);
		return () => {
			window.removeEventListener("blur", onWinBlur);
			window.removeEventListener("pointercancel", onWinCancel);
			window.removeEventListener("pointermove", onWinMove);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [dragging]);

	const onActorPointerUp = (actorId: string, e: ReactPointerEvent<HTMLButtonElement>): void => {
		if (moveRafRef.current) {
			window.cancelAnimationFrame(moveRafRef.current);
			moveRafRef.current = 0;
		}
		flushPointerMove();
		const actor = actorsRef.current.find(a => a.id === actorId);
		if (!actor) return;
		const sling = slingRef.current;
		if (sling && sling.actorId === actorId && sling.pulling && sling.pointerId === e.pointerId) {
			const cur = dragRef.current;
			dragRef.current = null;
			slingRef.current = null;
			setDragging(null);
			setSlingshot(null);
			if (!cur) return;
			const pull = computeSlingshotLaunch(e.clientX - cur.startX, e.clientY - cur.startY);
			if (Math.hypot(pull.dx, pull.dy) < 12) {
				// Released without pulling back → restore perch cleanly.
				commitActors(prev =>
					prev.map(a => (a.id === actorId ? { ...a, x: sling.anchorX, yOffset: sling.anchorY } : a)),
				);
				return;
			}
			commitActors(prev =>
				launchActorThrow(
					prev,
					actorId,
					pull.vx,
					pull.vy,
					sling.anchorX + pull.dx,
					Math.min(0, sling.anchorY + pull.dy),
					{ allowDownward: true },
				),
			);
			recordPetInteraction("toss");
			showEmote(actorId, "↗");
			return;
		}
		const cur = dragRef.current;
		if (!cur || cur.id !== actorId || cur.pointerId !== e.pointerId) return;
		const now = performance.now();
		dragSmoothVxRef.current = 0;
		// Clear dragRef synchronously so the trailing `lostpointercapture` event fired
		// right after `pointerup` cannot cancel a committed fling or stack.
		dragRef.current = null;
		// Do NOT push a synthetic pointerup sample: holding still in mid-air
		// after a fast drag must decay to zero velocity, not bridge the pause.
		setDragging(null);

		if (!cur.moved) {
			const tsNow = Date.now();
			const taps = (tapTimesRef.current.get(actorId) ?? []).filter(ts => tsNow - ts < 900);
			taps.push(tsNow);
			tapTimesRef.current.set(actorId, taps);
			if (taps.length >= 3) {
				setAuroraId(prev => (prev === actorId ? null : actorId));
				recordPetInteraction("aurora_secret", tsNow);
				showEmote(actorId, "✦");
				tapTimesRef.current.delete(actorId);
				return;
			}
			if (actor.mode === "sleep") {
				commitActors(prev => wakeActor(prev, actorId));
				recordPetInteraction("wake", tsNow);
				showEmote(actorId, "!");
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
		const { vx, vy } = computePetReleaseVelocity(cur.samples, now);
		const speed = Math.hypot(vx, vy);

		// Ballistic fling-toss triggers strictly from recent release velocity.
		if (speed >= PET_STAGE_THROW_SPEED_THRESHOLD || vy <= -220) {
			commitActors(prev => launchActorThrow(prev, actorId, vx, Math.min(vy, -220), dropX, dropY));
			recordPetInteraction("toss");
			showEmote(actorId, "↗");
			return;
		}

		// Calm drop: snap onto the nearest eligible column top (ground pet OR tower top);
		// otherwise free-fall under gravity from mid-air or settle cleanly on the rim.
		commitActors(prev => {
			const target = findStackSnapTarget(prev, actorId, dropX, dropY);
			if (target) {
				const stacked = stackActorOnto(prev, actorId, target.id);
				if (stacked.stacked) {
					recordPetInteraction("stack");
					showEmote(actorId, "★");
					return stacked.actors;
				}
			}
			return dropY < -4 ? dropActorFromAir(prev, actorId, dropX, dropY) : unstackActor(prev, actorId, dropX);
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

	const menuActor = petMenu ? (actors.find(a => a.id === petMenu.actorId) ?? null) : null;
	const menuPet = menuActor ? (petMap.get(menuActor.petId) ?? BUILTIN_PIXEL_PETS[0]!) : null;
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
					label: "弹弓发射",
					icon: "star",
					description: "拉动蓄力并瞄准（也可按住 Shift 直接拖拽）",
					onSelect: () => {
						setSlingshot({
							actorId: menuActor.id,
							anchorX: menuActor.x,
							anchorY: 0,
							pullDx: 0,
							pullDy: 0,
							pulling: false,
							pointerId: null,
						});
						showEmote(menuActor.id, "◎");
					},
				},
				{
					label: "抛飞一下",
					icon: "arrow-go-forward",
					onSelect: () => {
						const live = actorsRef.current.find(a => a.id === menuActor.id) ?? menuActor;
						const dir = live.x > stageWidthRef.current * 0.45 ? -1 : 1;
						commitActors(prev => launchActorThrow(prev, menuActor.id, dir * 340, -390, live.x, live.yOffset));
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
									commitActors(prev => wakeActor(prev, menuActor.id));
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
					onSelect: () => commitActors(createInitialPetActors(config.cast, stageWidthRef.current)),
				},
			]
		: [];

	const activeSling = slingshot
		? (() => {
				const launch = computeSlingshotLaunch(slingshot.pullDx, slingshot.pullDy);
				const pulled = Math.hypot(launch.dx, launch.dy) >= 10;
				const forkCx = slingshot.anchorX + petSize / 2;
				// Seat wooden fork base flush on the composer top rim (4px above stage bottom).
				const baseY = 48;
				const prongY = baseY - 32;
				const petCx = slingshot.anchorX + launch.dx + petSize / 2;
				const petCy = baseY + Math.min(18, slingshot.anchorY + launch.dy) - petSize * 0.42;
				const dots = pulled
					? sampleSlingshotTrajectory(
							slingshot.anchorX + launch.dx,
							Math.min(0, slingshot.anchorY + launch.dy),
							launch.vx,
							launch.vy,
							{
								thrownMinX: thrownMinXRef.current,
								maxX: Math.max(20, stageWidthRef.current - petSize),
								count: 10,
								sampleEvery: 3,
							},
						)
					: [];
				const bandColor = launch.power > 0.72 ? "#ea580c" : launch.power > 0.4 ? "#d97706" : "#8b5cf6";
				return {
					forkCx,
					baseY,
					prongY,
					petCx,
					petCy,
					dots,
					bandColor,
					pulled,
					power: launch.power,
					actorId: slingshot.actorId,
					dx: launch.dx,
					dy: launch.dy,
				};
			})()
		: null;

	return (
		<div
			ref={stageRef}
			className="gui-pet-stage"
			data-pet-stage="multi"
			data-pet-count={actors.length}
			aria-label="Composer companions"
		>
			{activeSling && (
				<>
					<svg className="gui-pet-slingshot" aria-hidden="true" data-slingshot="active">
						{/* Rear elastic band (behind pet) */}
						<line
							ref={slingRearLineRef}
							x1={activeSling.forkCx - 7}
							y1={activeSling.prongY}
							x2={activeSling.petCx}
							y2={activeSling.petCy}
							stroke={activeSling.bandColor}
							strokeWidth={2.2}
							strokeLinecap="round"
							opacity={0.78}
						/>
						{/* Pixel wooden slingshot fork (seated flush on the rim) */}
						<g shapeRendering="crispEdges">
							<rect x={activeSling.forkCx - 3} y={activeSling.baseY - 18} width={6} height={18} fill="#78350f" />
							<rect x={activeSling.forkCx - 1} y={activeSling.baseY - 18} width={2} height={18} fill="#a16207" />
							<rect
								x={activeSling.forkCx - 10}
								y={activeSling.prongY - 2}
								width={5}
								height={14}
								fill="#78350f"
							/>
							<rect x={activeSling.forkCx - 9} y={activeSling.prongY - 1} width={2} height={12} fill="#b45309" />
							<rect x={activeSling.forkCx + 5} y={activeSling.prongY - 2} width={5} height={14} fill="#78350f" />
							<rect x={activeSling.forkCx + 6} y={activeSling.prongY - 1} width={2} height={12} fill="#b45309" />
							<rect x={activeSling.forkCx - 7} y={activeSling.baseY - 20} width={14} height={4} fill="#5c2d0c" />
						</g>
						{/* Elastic band behind pulled pet pouch */}
						<line
							ref={slingFrontLineRef}
							x1={activeSling.forkCx + 7}
							y1={activeSling.prongY}
							x2={activeSling.petCx}
							y2={activeSling.petCy}
							stroke={activeSling.bandColor}
							strokeWidth={2.4}
							strokeLinecap="round"
							opacity={0.92}
						/>
						{/* Leather pocket notch behind the pet */}
						<rect
							ref={slingPocketRef}
							x={activeSling.petCx - 4}
							y={activeSling.petCy - 4}
							width={8}
							height={8}
							rx={2}
							fill="#5c2d0c"
							opacity={0.9}
						/>
						{/* Dotted ballistic preview sampled from real drag/gravity */}
						{activeSling.dots.map((pt, di) => (
							<circle
								key={di}
								ref={el => {
									slingDotRefs.current[di] = el;
								}}
								cx={pt.x + petSize / 2}
								cy={activeSling.baseY + pt.y - petSize * 0.42}
								r={Math.max(1.8, 3.2 - di * 0.14)}
								fill={activeSling.bandColor}
								opacity={Math.max(0.24, 0.9 - di * 0.07)}
							/>
						))}
					</svg>
					{!activeSling.pulled && (
						<span className="gui-pet-slingshot__hint" style={{ left: activeSling.forkCx }}>
							拉动发射 · Esc 取消
						</span>
					)}
				</>
			)}
			{actors.map((actor, idx) => {
				const pet = petMap.get(actor.petId) ?? BUILTIN_PIXEL_PETS[idx % BUILTIN_PIXEL_PETS.length]!;
				const isSlingTarget = activeSling?.actorId === actor.id;
				const animState =
					actor.mode === "sleep"
						? "sleep"
						: working
							? "working"
							: actor.mode === "angry" || actor.mode === "thrown" || isSlingTarget
								? "happy"
								: "idle";
				const isCarried = actor.mode === "carried";
				const isThrown = actor.mode === "thrown";
				const isAurora = auroraId === actor.id;
				const liveActor = actorsRef.current.find(a => a.id === actor.id) ?? actor;
				const initialTransform = actorTransformString(
					liveActor,
					isCarried,
					isThrown,
					isSlingTarget,
					Boolean(activeSling?.pulled),
					activeSling?.dx ?? 0,
					activeSling?.dy ?? 0,
				);
				const isHatWearer = actor.id === actorsWithHat;
				return (
					<button
						key={actor.id}
						ref={el => {
							if (el) actorElsRef.current.set(actor.id, el);
							else actorElsRef.current.delete(actor.id);
						}}
						type="button"
						className={`gui-pet-stage__actor${dragging?.id === actor.id ? " is-dragging" : ""}${isCarried ? " is-carried" : ""}${isThrown ? " is-thrown" : ""}${isAurora ? " is-aurora" : ""}`}
						data-actor-id={actor.id}
						data-actor-mode={actor.mode}
						data-stacked-on={actor.stackedOn ?? undefined}
						title={`${pet.name}（拖拽叠罗汉 · 轻甩抛飞 · 右键互动）`}
						aria-label={pet.name}
						style={{
							transform: initialTransform,
							width: petSize,
							height: petSize,
							zIndex: isSlingTarget || isThrown || dragging?.id === actor.id ? 14 : actor.stackedOn ? 8 : 5,
						}}
						onPointerDown={e => onActorPointerDown(actor.id, e)}
						onPointerMove={e => onActorPointerMove(actor.id, e)}
						onPointerUp={e => onActorPointerUp(actor.id, e)}
						onPointerCancel={() => cancelActiveDrag()}
						onLostPointerCapture={() => cancelActiveDrag()}
						onDoubleClick={e => {
							e.stopPropagation();
							recordPetInteraction("pet");
							playComicPuff(e.currentTarget, { durationMs: 380 });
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
						{activeSeason && isHatWearer && !isCarried && (
							<img
								src={SEASON_ACCESSORY_URLS[activeSeason]}
								alt=""
								className="gui-pet-stage__hat"
								data-season-accessory={activeSeason}
								width={26}
								height={11}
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
			<HabitatProp habitat={resolvedHabitat} />
			{unlockToast && (
				<button
					key={unlockToast.key}
					type="button"
					className="gui-pet-unlock-toast"
					onClick={() => setUnlockToast(null)}
				>
					{unlockToast.iconUrl && (
						<img src={unlockToast.iconUrl} alt="" width={18} height={18} draggable={false} />
					)}
					<span>
						{unlockToast.detail.leveledUp
							? `羁绊升级 Lv.${unlockToast.detail.level} ${unlockToast.detail.levelLabelZh}`
							: `解锁徽章 · ${unlockToast.detail.labelZh}`}
					</span>
					<span className="tabular-nums opacity-75">+{unlockToast.detail.xpAdded} XP</span>
				</button>
			)}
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
