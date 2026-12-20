/**
 * Interactive 3D Achievement Badge Gallery (0.8.4 visual preview).
 *
 * Uses locally vendored `badgecraft@0.3.2` (MIT) with dual back-to-back
 * instances on the closeup stage for synchronized drag-to-flip, non-mirrored
 * embossed back engraving, clockwise two-turn spring unlock replay, glint
 * sweep, environment switching, locked preview with progress ring, and PNG
 * export of whichever face is turned toward the viewer.
 */

import { motionDisabled, Segmented } from "@musepi/client-core";
import {
	ACHIEVEMENT_BADGES,
	type AchievementBadgeDef,
	BADGE_ENVIRONMENTS,
	BADGE_POSE_BACK,
	BADGE_POSE_FRONT,
	buildBadgeOptions,
} from "@musepi/client-core/src/lib/achievement-badges";
import {
	type BadgecraftElement,
	type BadgecraftEnvironment,
	type BadgecraftOptions,
	type BadgecraftShape,
	ensureBadgecraftDefined,
} from "@musepi/client-core/src/vendor/badgecraft";
import { DialogFrame, GuiSelect } from "@musepi/client-ui-primitives";
import { Download, Lock, Repeat2, RotateCw, Sparkles, Unlock, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

type ShapeFilter = "all" | BadgecraftShape;

const FILTER_OPTIONS: Array<{ value: ShapeFilter; label: string }> = [
	{ value: "all", label: "全部 12" },
	{ value: "hexagon", label: "连续" },
	{ value: "circle", label: "里程碑" },
	{ value: "shield", label: "高难" },
];

const wrap180 = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
const easeOutBack = (t: number): number => {
	const c1 = 1.70158;
	const c3 = c1 + 1;
	return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};

function isReducedMotionOrPerf(): boolean {
	if (typeof document === "undefined") return true;
	if (motionDisabled()) return true;
	return document.documentElement.dataset.perfTier === "performance";
}

function assignOptions(el: BadgecraftElement | null, opts: BadgecraftOptions): void {
	if (!el) return;
	el.options = opts;
}

function BadgeTile({
	badge,
	selected,
	locked,
	environment,
	index,
	ready,
	onSelect,
}: {
	badge: AchievementBadgeDef;
	selected: boolean;
	locked: boolean;
	environment: BadgecraftEnvironment;
	index: number;
	ready: boolean;
	onSelect(): void;
}): ReactNode {
	const elRef = useRef<BadgecraftElement | null>(null);
	const optsRef = useRef<BadgecraftOptions | null>(null);

	useEffect(() => {
		if (!ready || !elRef.current) return;
		const opts = buildBadgeOptions(badge, "front", {
			variant: "grid",
			environment,
			locked,
			interaction: "tilt",
		});
		optsRef.current = opts;
		assignOptions(elRef.current, opts);
	}, [ready, badge, environment, locked]);

	// Staggered 6s periodic glint sweep via badgecraft's built-in glint().
	useEffect(() => {
		if (!ready || locked || isReducedMotionOrPerf()) return;
		let interval = 0;
		const start = window.setTimeout(
			() => {
				elRef.current?.glint?.();
				interval = window.setInterval(() => {
					if (!isReducedMotionOrPerf()) elRef.current?.glint?.();
				}, 6000);
			},
			900 + index * 460,
		);
		return () => {
			window.clearTimeout(start);
			if (interval) window.clearInterval(interval);
		};
	}, [ready, locked, index]);

	return (
		<button
			type="button"
			className={`gui-ach-tile${selected ? " is-selected" : ""}${locked ? " is-locked" : ""}`}
			data-badge-id={badge.id}
			data-badge-shape={badge.shape}
			aria-pressed={selected}
			onClick={onSelect}
		>
			<div className="gui-ach-tile__stage">
				{/* @ts-expect-error custom element registered by vendored badgecraft-element.js */}
				<badge-craft ref={elRef} class="gui-ach-tile__el" alt={badge.titleZh} />
				{locked && (
					<svg className="gui-ach-tile__ring" viewBox="0 0 48 48" aria-hidden="true">
						<circle cx="24" cy="24" r="22" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.24" />
						<circle
							cx="24"
							cy="24"
							r="22"
							fill="none"
							stroke="var(--color-accent)"
							strokeWidth="2"
							strokeDasharray="138.23"
							strokeDashoffset="138.23"
							strokeLinecap="round"
							transform="rotate(-90 24 24)"
						/>
					</svg>
				)}
			</div>
			<div className="gui-ach-tile__meta">
				<span className="gui-ach-tile__title truncate">{badge.titleZh}</span>
				<span className="gui-ach-tile__sub tabular-nums">
					{locked ? `0 / ${badge.target} ${badge.unitZh}` : `${badge.shapeLabelZh} · ${badge.tierLabelZh}`}
				</span>
			</div>
		</button>
	);
}

export function AchievementBadgeGallery({
	open,
	onClose,
	initialBadgeId,
	initialPose,
}: {
	open: boolean;
	onClose(): void;
	initialBadgeId?: string;
	/** Optional deterministic initial pose for probe verification (front / side / back). */
	initialPose?: { pitch: number; yaw: number };
}): ReactNode {
	const [bcReady, setBcReady] = useState(false);
	const [filter, setFilter] = useState<ShapeFilter>("all");
	const [selectedId, setSelectedId] = useState<string>(initialBadgeId ?? "night_owl");
	const [environment, setEnvironment] = useState<BadgecraftEnvironment>("studio");
	const [previewLocked, setPreviewLocked] = useState(false);
	const [activeFace, setActiveFace] = useState<"front" | "back">("front");
	const [burstTick, setBurstTick] = useState(0);
	const [bakePending, setBakePending] = useState(false);

	const frontRef = useRef<BadgecraftElement | null>(null);
	const backRef = useRef<BadgecraftElement | null>(null);
	const frontOptsRef = useRef<BadgecraftOptions | null>(null);
	const backOptsRef = useRef<BadgecraftOptions | null>(null);
	const poseRef = useRef<{ pitch: number; yaw: number }>(
		initialPose ? { ...initialPose } : { pitch: BADGE_POSE_FRONT.pitch, yaw: BADGE_POSE_FRONT.yaw },
	);
	const dragRef = useRef<{ id: number; lastX: number; lastY: number; lastT: number; vx: number } | null>(null);
	const animRef = useRef<number>(0);
	const busyRef = useRef(false);

	const badge = useMemo(
		() => ACHIEVEMENT_BADGES.find(item => item.id === selectedId) ?? ACHIEVEMENT_BADGES[0]!,
		[selectedId],
	);

	const visibleBadges = useMemo(
		() => (filter === "all" ? ACHIEVEMENT_BADGES : ACHIEVEMENT_BADGES.filter(item => item.shape === filter)),
		[filter],
	);

	// Load vendored badgecraft only when the gallery opens.
	useEffect(() => {
		if (!open) return;
		let alive = true;
		void ensureBadgecraftDefined().then(ok => {
			if (alive && ok) setBcReady(true);
		});
		return () => {
			alive = false;
		};
	}, [open]);

	const applyDualPose = useCallback((pitch: number, yaw: number) => {
		const normYaw = wrap180(yaw);
		const showBack = Math.cos((normYaw * Math.PI) / 180) < 0;
		poseRef.current = { pitch, yaw: normYaw };

		const frontEl = frontRef.current;
		const backEl = backRef.current;
		if (frontEl && frontOptsRef.current) {
			frontOptsRef.current = { ...frontOptsRef.current, pose: { pitch, yaw: normYaw } };
			frontEl.options = frontOptsRef.current;
			frontEl.style.visibility = showBack ? "hidden" : "visible";
		}
		if (backEl && backOptsRef.current) {
			backOptsRef.current = { ...backOptsRef.current, pose: { pitch: -pitch, yaw: wrap180(normYaw + 180) } };
			backEl.options = backOptsRef.current;
			backEl.style.visibility = showBack ? "visible" : "hidden";
		}
		setActiveFace(prev => (prev === (showBack ? "back" : "front") ? prev : showBack ? "back" : "front"));
	}, []);

	// Mount / rebake dual front+back instances when badge, environment, or lock changes.
	useEffect(() => {
		if (!open || !bcReady) return;
		const frontEl = frontRef.current;
		const backEl = backRef.current;
		if (!frontEl || !backEl) return;

		setBakePending(true);
		let pending = 2;
		const markReady = (): void => {
			pending -= 1;
			if (pending <= 0) setBakePending(false);
		};

		const frontOpts = buildBadgeOptions(badge, "front", {
			variant: "closeup",
			environment,
			locked: previewLocked,
			interaction: "none",
		});
		const backOpts = buildBadgeOptions(badge, "back", {
			variant: "closeup",
			environment,
			locked: previewLocked,
			interaction: "none",
		});

		frontOptsRef.current = { ...frontOpts, pose: { ...poseRef.current }, onReady: markReady, onError: markReady };
		backOptsRef.current = {
			...backOpts,
			pose: { pitch: -poseRef.current.pitch, yaw: wrap180(poseRef.current.yaw + 180) },
			onReady: markReady,
			onError: markReady,
		};

		assignOptions(frontEl, frontOptsRef.current);
		assignOptions(backEl, backOptsRef.current);
		applyDualPose(poseRef.current.pitch, poseRef.current.yaw);
	}, [open, bcReady, badge, environment, previewLocked, applyDualPose]);

	// Gentle idle float when stationary (paused during drag/flip/reduced motion/perf mode).
	useEffect(() => {
		if (!open || !bcReady || initialPose || isReducedMotionOrPerf()) return;
		let raf = 0;
		const t0 = performance.now();
		const tick = (now: number): void => {
			if (!busyRef.current && !dragRef.current) {
				const s = (now - t0) / 1000;
				const baseYaw = activeFace === "back" ? BADGE_POSE_BACK.yaw : BADGE_POSE_FRONT.yaw;
				const basePitch = BADGE_POSE_FRONT.pitch;
				applyDualPose(basePitch + Math.sin(s * 0.9) * 2.2, baseYaw + Math.sin(s * 0.65) * 4.5);
			}
			raf = window.requestAnimationFrame(tick);
		};
		raf = window.requestAnimationFrame(tick);
		return () => window.cancelAnimationFrame(raf);
	}, [open, bcReady, activeFace, initialPose, applyDualPose]);

	useEffect(() => () => window.cancelAnimationFrame(animRef.current), []);

	const animateSnapTo = useCallback(
		(targetFace: "front" | "back") => {
			window.cancelAnimationFrame(animRef.current);
			busyRef.current = true;
			const startYaw = poseRef.current.yaw;
			const startPitch = poseRef.current.pitch;
			const targetYaw = targetFace === "back" ? BADGE_POSE_BACK.yaw : BADGE_POSE_FRONT.yaw;
			const deltaYaw = wrap180(targetYaw - startYaw);
			const duration = isReducedMotionOrPerf() ? 0 : 460;
			if (duration === 0) {
				applyDualPose(BADGE_POSE_FRONT.pitch, targetYaw);
				busyRef.current = false;
				return;
			}
			const t0 = performance.now();
			const step = (now: number): void => {
				const p = Math.min(1, (now - t0) / duration);
				const e = easeOutBack(p);
				applyDualPose(startPitch + (BADGE_POSE_FRONT.pitch - startPitch) * p, startYaw + deltaYaw * e);
				if (p < 1) animRef.current = window.requestAnimationFrame(step);
				else {
					applyDualPose(BADGE_POSE_FRONT.pitch, targetYaw);
					busyRef.current = false;
				}
			};
			animRef.current = window.requestAnimationFrame(step);
		},
		[applyDualPose],
	);

	// Clockwise 2-turn underdamped spring replay (k=26, zeta=0.82 matching spec).
	const replayUnlock = useCallback(() => {
		window.cancelAnimationFrame(animRef.current);
		if (previewLocked) setPreviewLocked(false);
		setBurstTick(v => v + 1);
		if (isReducedMotionOrPerf()) {
			applyDualPose(BADGE_POSE_FRONT.pitch, BADGE_POSE_FRONT.yaw);
			return;
		}
		busyRef.current = true;
		let x = 0;
		let v = 0;
		const target = 720;
		const k = 26;
		const c = 2 * 0.82 * Math.sqrt(k);
		let last = performance.now();
		let firedGlint = false;
		const step = (now: number): void => {
			const dt = Math.min(0.033, Math.max(0.001, (now - last) / 1000));
			last = now;
			const a = k * (target - x) - c * v;
			v += a * dt;
			x += v * dt;
			// Negated spin rotates clockwise (right rim turns toward viewer first).
			applyDualPose(BADGE_POSE_FRONT.pitch, BADGE_POSE_FRONT.yaw - x);
			if (!firedGlint && x >= 680) {
				firedGlint = true;
				frontRef.current?.glint?.();
			}
			if (Math.abs(target - x) < 0.35 && Math.abs(v) < 0.5) {
				applyDualPose(BADGE_POSE_FRONT.pitch, BADGE_POSE_FRONT.yaw);
				frontRef.current?.glint?.();
				busyRef.current = false;
				return;
			}
			animRef.current = window.requestAnimationFrame(step);
		};
		animRef.current = window.requestAnimationFrame(step);
	}, [applyDualPose, previewLocked]);

	const exportPng = useCallback(async () => {
		const targetEl = activeFace === "back" ? backRef.current : frontRef.current;
		if (!targetEl) return;
		const blob = await targetEl.toBlob("image/png");
		if (!blob) return;
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `musepi-badge-${badge.id}-${activeFace}.png`;
		document.body.appendChild(a);
		a.click();
		a.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	}, [activeFace, badge.id]);

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label="成就徽章图鉴（预览）"
			className="gui-ach-dialog gui-liquid-glass gui-pane-thick"
		>
			<div className="gui-ach-head">
				<div className="min-w-0 flex-1">
					<div className="gui-ach-head__title">成就徽章图鉴</div>
					<div className="gui-ach-head__sub">
						基于 badgecraft 0.3.2 真 3D 掐丝珐琅与背面阴刻 · 0.8.4 正式接入真实成就判定
					</div>
				</div>
				<button type="button" className="gui-ach-icon-btn" aria-label="关闭" onClick={onClose}>
					<X size={16} />
				</button>
			</div>

			<div className="gui-ach-body">
				<section className="gui-ach-stage-col">
					<div
						className="gui-ach-stage"
						data-active-face={activeFace}
						data-bake-pending={bakePending ? "true" : "false"}
						onPointerDown={ev => {
							if (ev.button !== 0) return;
							window.cancelAnimationFrame(animRef.current);
							busyRef.current = true;
							dragRef.current = {
								id: ev.pointerId,
								lastX: ev.clientX,
								lastY: ev.clientY,
								lastT: performance.now(),
								vx: 0,
							};
							ev.currentTarget.setPointerCapture(ev.pointerId);
						}}
						onPointerMove={ev => {
							const d = dragRef.current;
							if (!d || d.id !== ev.pointerId) return;
							const now = performance.now();
							const dt = Math.max(1, now - d.lastT);
							const dx = ev.clientX - d.lastX;
							const dy = ev.clientY - d.lastY;
							d.vx = (dx / dt) * 1000;
							d.lastX = ev.clientX;
							d.lastY = ev.clientY;
							d.lastT = now;
							const nextYaw = poseRef.current.yaw + dx * 0.65;
							const nextPitch = Math.max(-34, Math.min(34, poseRef.current.pitch - dy * 0.38));
							applyDualPose(nextPitch, nextYaw);
						}}
						onPointerUp={ev => {
							const d = dragRef.current;
							if (!d || d.id !== ev.pointerId) return;
							dragRef.current = null;
							const projected = wrap180(poseRef.current.yaw + Math.max(-160, Math.min(160, d.vx * 0.12)));
							animateSnapTo(Math.cos((projected * Math.PI) / 180) < 0 ? "back" : "front");
						}}
						onPointerCancel={() => {
							dragRef.current = null;
							busyRef.current = false;
						}}
					>
						{burstTick > 0 && <div key={burstTick} className="gui-ach-halo" aria-hidden="true" />}
						<div className="gui-ach-dual">
							{/* @ts-expect-error custom element registered by vendored badgecraft-element.js */}
							<badge-craft ref={frontRef} class="gui-ach-dual__el" alt={`${badge.titleZh} 正面`} />
							{/* @ts-expect-error custom element registered by vendored badgecraft-element.js */}
							<badge-craft ref={backRef} class="gui-ach-dual__el" alt={`${badge.titleZh} 背面阴刻`} />
						</div>
						<div className="gui-ach-stage__hint">
							拖拽旋转翻面 · {activeFace === "back" ? "背面阴刻" : "正面珐琅"}
						</div>
					</div>

					<div className="gui-ach-info">
						<div className="gui-ach-info__row">
							<span className="gui-ach-info__title">{badge.titleZh}</span>
							<span className="gui-ach-info__tag">
								{badge.shapeLabelZh} · {badge.tierLabelZh}
							</span>
						</div>
						<div className="gui-ach-info__desc">{badge.descZh}</div>
						<div className="gui-ach-info__source">{badge.dataSourceNoteZh}</div>
					</div>

					<div className="gui-ach-controls">
						<button
							type="button"
							className="gui-btn"
							onClick={() => animateSnapTo(activeFace === "back" ? "front" : "back")}
						>
							<Repeat2 size={13} />
							<span>{activeFace === "back" ? "翻回正面" : "翻到背面"}</span>
						</button>
						<button type="button" className="gui-btn" onClick={replayUnlock}>
							<RotateCw size={13} />
							<span>重播解锁</span>
						</button>
						<button
							type="button"
							className="gui-btn"
							onClick={() => (activeFace === "back" ? backRef.current : frontRef.current)?.glint?.()}
						>
							<Sparkles size={13} />
							<span>扫光</span>
						</button>
						<button type="button" className="gui-btn" onClick={() => void exportPng()}>
							<Download size={13} />
							<span>导出 PNG</span>
						</button>
						<button
							type="button"
							className="gui-btn"
							aria-pressed={previewLocked}
							onClick={() => setPreviewLocked(v => !v)}
						>
							{previewLocked ? <Unlock size={13} /> : <Lock size={13} />}
							<span>{previewLocked ? "看已获得" : "预览未获得"}</span>
						</button>
						<div className="gui-ach-env">
							<GuiSelect<BadgecraftEnvironment>
								ariaLabel="徽章环境光"
								value={environment}
								options={[...BADGE_ENVIRONMENTS]}
								onChange={setEnvironment}
							/>
						</div>
					</div>
				</section>

				<section className="gui-ach-wall-col">
					<div className="gui-ach-wall-head">
						<Segmented<ShapeFilter>
							ariaLabel="筛选徽章形状"
							value={filter}
							options={FILTER_OPTIONS}
							onChange={setFilter}
						/>
						<span className="gui-ach-wall-count tabular-nums">{visibleBadges.length} 枚</span>
					</div>
					<div className="gui-ach-grid">
						{visibleBadges.map((item, idx) => (
							<BadgeTile
								key={item.id}
								badge={item}
								index={idx}
								selected={item.id === badge.id}
								locked={previewLocked}
								environment={environment}
								ready={bcReady}
								onSelect={() => {
									setSelectedId(item.id);
									if (activeFace === "back") animateSnapTo("front");
								}}
							/>
						))}
					</div>
				</section>
			</div>
		</DialogFrame>
	);
}
