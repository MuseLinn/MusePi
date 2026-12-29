/**
 * Classic OS, game, and desktop micro-effects library.
 *
 * Zero external dependencies — pure DOM/WAAPI/SVG, strictly honoring
 * `motionDisabled()` (`gui-motion-off` + `prefers-reduced-motion`).
 */

import { motionDisabled } from "../motion-tokens";
import { createFxOverlay, type EffectHandle, finalizeEffect, noopEffectHandle, resolveTargetRect } from "./poof";

type RectLike = { left: number; top: number; width: number; height: number };

/** 1. macOS Dock Genie / Suck-in: pinches toward `anchor` while shrinking cleanly. */
export function playGenie(
	el: HTMLElement | null,
	anchor: Element | RectLike,
	options: { durationMs?: number; playbackRate?: number } = {},
): EffectHandle {
	if (!el || typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const from = el.getBoundingClientRect();
	const to = resolveTargetRect(anchor);
	if (from.width < 2 || from.height < 2) return noopEffectHandle();

	const durationMs = Math.max(200, Math.min(900, options.durationMs ?? 380));
	const dx = to.left + to.width / 2 - (from.left + from.width / 2);
	const dy = to.top + to.height / 2 - (from.top + from.height / 2);
	const sx = Math.max(0.08, Math.min(0.4, to.width / from.width));
	const sy = Math.max(0.08, Math.min(0.4, to.height / from.height));

	const anim = el.animate(
		[
			{
				transform: "translate3d(0, 0, 0) scale(1, 1)",
				clipPath: "polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)",
				opacity: 1,
			},
			{
				transform: `translate3d(${(dx * 0.28).toFixed(1)}px, ${(dy * 0.34).toFixed(1)}px, 0) scale(0.76, 0.82)`,
				clipPath: "polygon(0% 0%, 100% 0%, 74% 100%, 26% 100%)",
				opacity: 0.96,
				offset: 0.42,
			},
			{
				transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`,
				clipPath: "polygon(18% 0%, 82% 0%, 58% 100%, 42% 100%)",
				opacity: 0,
			},
		],
		{ duration: durationMs, easing: "cubic-bezier(0.32, 0.04, 0.72, 0.96)", fill: "both" },
	);
	if (options.playbackRate) {
		try {
			anim.playbackRate = options.playbackRate;
		} catch {
			// ignore unsupported playbackRate
		}
	}
	let done = false;
	const finished = new Promise<void>(resolve => {
		const settle = (): void => {
			if (done) return;
			done = true;
			resolve();
		};
		anim.finished.then(settle, settle);
		window.setTimeout(settle, durationMs + 140);
	});
	return {
		cancel: () => {
			try {
				anim.cancel();
			} catch {
				// already finished
			}
		},
		finished,
	};
}

/** 2. macOS Dock Attention Bounce: gravity-accelerated hops with landing squash. */
export function playAttentionBounce(
	el: HTMLElement | null,
	options: { heightPx?: number; hops?: number; durationMs?: number } = {},
): EffectHandle {
	if (!el || typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const h = Math.max(6, Math.min(36, options.heightPx ?? 16));
	const hops = Math.max(1, Math.min(3, Math.round(options.hops ?? 2)));
	const perHopMs = Math.max(260, Math.min(600, options.durationMs ?? 420));
	const totalMs = perHopMs * hops;

	const frames: Keyframe[] = [];
	for (let i = 0; i < hops; i += 1) {
		const base = i / hops;
		const span = 1 / hops;
		const peak = h * 0.65 ** i;
		frames.push({ transform: "translate3d(0, 0, 0) scale(1.06, 0.92)", offset: base });
		frames.push({
			transform: `translate3d(0, ${(-peak).toFixed(1)}px, 0) scale(0.96, 1.05)`,
			offset: base + span * 0.42,
		});
		frames.push({ transform: "translate3d(0, 0, 0) scale(1.05, 0.93)", offset: base + span * 0.85 });
	}
	frames.push({ transform: "translate3d(0, 0, 0) scale(1, 1)", offset: 1 });

	const anim = el.animate(frames, { duration: totalMs, easing: "cubic-bezier(0.28, 0.84, 0.42, 1)", fill: "none" });
	return {
		cancel: () => {
			try {
				anim.cancel();
			} catch {
				// already finished
			}
		},
		finished: anim.finished.then(
			() => undefined,
			() => undefined,
		),
	};
}

/** 3. iMessage Invisible Ink: shimmering dust mask; click/Enter/Space reveals. */
export interface InvisibleInkController {
	reveal(): void;
	conceal(): void;
	destroy(): void;
}

export function attachInvisibleInk(
	el: HTMLElement | null,
	options: { speckCount?: number; onReveal?: () => void } = {},
): InvisibleInkController {
	if (!el || typeof document === "undefined") {
		return { reveal: () => {}, conceal: () => {}, destroy: () => {} };
	}
	el.classList.add("mp-ink-host");
	const veil = document.createElement("button");
	veil.type = "button";
	veil.className = "mp-ink-veil";
	veil.setAttribute("aria-label", "Reveal hidden content");
	veil.dataset.revealed = "false";

	const count = Math.max(12, Math.min(48, options.speckCount ?? 26));
	for (let i = 0; i < count; i += 1) {
		const speck = document.createElement("span");
		speck.className = "mp-ink-speck";
		const size = 2 + (i % 3) * 1.1;
		speck.style.width = `${size}px`;
		speck.style.height = `${size}px`;
		speck.style.left = `${(Math.random() * 96 + 2).toFixed(1)}%`;
		speck.style.top = `${(Math.random() * 88 + 6).toFixed(1)}%`;
		speck.style.setProperty("--mp-ink-dur", `${1200 + Math.round(Math.random() * 900)}ms`);
		speck.style.setProperty("--mp-ink-delay", `${Math.round(Math.random() * 800)}ms`);
		speck.style.setProperty("--mp-ink-dx", `${(Math.random() - 0.5) * 8}px`);
		speck.style.setProperty("--mp-ink-dy", `${(Math.random() - 0.5) * 8}px`);
		veil.appendChild(speck);
	}
	el.appendChild(veil);

	const reveal = (): void => {
		if (veil.dataset.revealed === "true") return;
		veil.dataset.revealed = "true";
		if (!motionDisabled()) {
			const specks = veil.querySelectorAll<HTMLElement>(".mp-ink-speck");
			specks.forEach(s => {
				const dx = (Math.random() - 0.5) * 44;
				const dy = (Math.random() - 0.5) * 34;
				s.animate(
					[
						{ transform: "translate3d(0, 0, 0) scale(1)", opacity: 0.9 },
						{ transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.2)`, opacity: 0 },
					],
					{ duration: 360, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
				);
			});
		}
		options.onReveal?.();
	};
	const conceal = (): void => {
		veil.dataset.revealed = "false";
		veil.querySelectorAll<HTMLElement>(".mp-ink-speck").forEach(s => {
			s.getAnimations().forEach(a => a.cancel());
		});
	};
	const onClick = (): void => reveal();
	const onKey = (ev: KeyboardEvent): void => {
		if (ev.key === "Enter" || ev.key === " ") {
			ev.preventDefault();
			reveal();
		}
	};
	veil.addEventListener("click", onClick);
	veil.addEventListener("keydown", onKey);
	return {
		reveal,
		conceal,
		destroy: () => {
			veil.removeEventListener("click", onClick);
			veil.removeEventListener("keydown", onKey);
			veil.remove();
			el.classList.remove("mp-ink-host");
		},
	};
}

/** 4. Dynamic Island Gooey Pill Morph: temporary SVG metaball filter during morph window. */
let gooSeq = 0;

export function playGooeyMorph(
	container: HTMLElement | null,
	options: { durationMs?: number; blurPx?: number } = {},
): EffectHandle {
	if (!container || typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const durationMs = Math.max(220, Math.min(900, options.durationMs ?? 440));
	const blurPx = Math.max(3, Math.min(10, options.blurPx ?? 6));
	gooSeq += 1;
	const filterId = `mp-goo-filter-${gooSeq}`;

	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("width", "0");
	svg.setAttribute("height", "0");
	svg.style.position = "absolute";
	svg.style.pointerEvents = "none";
	svg.innerHTML = `<defs><filter id="${filterId}"><feGaussianBlur in="SourceGraphic" stdDeviation="${blurPx}" result="blur"/><feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 19 -8" result="goo"/><feComposite in="SourceGraphic" in2="goo" operator="atop"/></filter></defs>`;
	document.body.appendChild(svg);

	const prevFilter = container.style.filter;
	container.style.filter = `url(#${filterId})`;

	let done = false;
	let timer = 0;
	let resolveFinished: () => void = () => {};
	const finished = new Promise<void>(resolve => {
		resolveFinished = resolve;
	});
	const cleanup = (): void => {
		if (done) return;
		done = true;
		window.clearTimeout(timer);
		container.style.filter = prevFilter;
		svg.remove();
		resolveFinished();
	};
	timer = window.setTimeout(cleanup, durationMs);
	return { cancel: cleanup, finished };
}

/** 5. Nintendo Switch Magnetic Focus + Specular Sheen (hover + :focus-visible). */
export function attachMagneticSheen(el: HTMLElement | null, options: { strengthPx?: number } = {}): () => void {
	if (!el || typeof document === "undefined") return () => {};
	const strength = Math.max(0, Math.min(10, options.strengthPx ?? 4));
	el.classList.add("mp-magnetic-host");
	const sheen = document.createElement("span");
	sheen.className = "mp-magnetic-sheen";
	sheen.setAttribute("aria-hidden", "true");
	el.appendChild(sheen);

	const onMove = (ev: PointerEvent): void => {
		if (motionDisabled()) return;
		const r = el.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) return;
		const nx = (ev.clientX - r.left) / r.width;
		const ny = (ev.clientY - r.top) / r.height;
		el.style.setProperty("--mp-sheen-x", `${(nx * 100).toFixed(1)}%`);
		el.style.setProperty("--mp-sheen-y", `${(ny * 100).toFixed(1)}%`);
		if (strength > 0) {
			const tx = (nx - 0.5) * 2 * strength;
			const ty = (ny - 0.5) * 2 * strength;
			el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
		}
	};
	const onLeave = (): void => {
		el.style.removeProperty("transform");
	};
	el.addEventListener("pointermove", onMove, { passive: true });
	el.addEventListener("pointerleave", onLeave);
	return () => {
		el.removeEventListener("pointermove", onMove);
		el.removeEventListener("pointerleave", onLeave);
		el.style.removeProperty("transform");
		sheen.remove();
		el.classList.remove("mp-magnetic-host");
	};
}

/** 6. Micro Confetti / Starburst: restrained 14–20 piece celebratory burst. */
export function playConfetti(
	target: Element | RectLike,
	options: { count?: number; durationMs?: number; playbackRate?: number } = {},
): EffectHandle {
	if (typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = resolveTargetRect(target);
	const cx = rect.left + rect.width / 2;
	const cy = rect.top + rect.height / 2;
	const count = Math.max(8, Math.min(28, options.count ?? 18));
	const durationMs = Math.max(320, Math.min(900, options.durationMs ?? 560));

	const palette = [
		"var(--accent, #6366f1)",
		"var(--success, #22c55e)",
		"var(--warning, #f59e0b)",
		"var(--fg, #f4f4f5)",
		"#38bdf8",
		"#fb7185",
	];
	const layer = createFxOverlay();
	const animations: Animation[] = [];

	for (let i = 0; i < count; i += 1) {
		const piece = document.createElement("span");
		piece.className = "mp-confetti-piece";
		const w = 5 + (i % 3) * 2;
		const h = i % 2 === 0 ? 4 : 8;
		piece.style.left = `${cx.toFixed(1)}px`;
		piece.style.top = `${cy.toFixed(1)}px`;
		piece.style.width = `${w}px`;
		piece.style.height = `${h}px`;
		piece.style.background = palette[i % palette.length]!;
		layer.appendChild(piece);

		const angle = ((i / count) * 360 + (Math.random() - 0.5) * 24) * (Math.PI / 180);
		const speed = 38 + Math.random() * 54;
		const peakX = Math.cos(angle) * speed * 0.72;
		const peakY = Math.sin(angle) * speed * 0.65 - 26;
		const endX = Math.cos(angle) * speed * 1.1;
		const endY = Math.sin(angle) * speed * 0.75 + 28;
		const spin = (i % 2 === 0 ? 1 : -1) * (140 + Math.round(Math.random() * 140));
		animations.push(
			piece.animate(
				[
					{ opacity: 0, transform: "translate(-50%, -50%) scale(0.3) rotate(0deg)", offset: 0 },
					{
						opacity: 1,
						transform: `translate(calc(-50% + ${peakX.toFixed(1)}px), calc(-50% + ${peakY.toFixed(1)}px)) scale(1) rotate(${(spin * 0.5).toFixed(0)}deg)`,
						offset: 0.38,
					},
					{
						opacity: 0,
						transform: `translate(calc(-50% + ${endX.toFixed(1)}px), calc(-50% + ${endY.toFixed(1)}px)) scale(0.6) rotate(${spin}deg)`,
						offset: 1,
					},
				],
				{ duration: durationMs, delay: (i % 4) * 16, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
			),
		);
	}

	return finalizeEffect(layer, animations, durationMs + 100, options.playbackRate);
}

/** 7. Stamp Thud: crisp approval/completion stamp settle + subtle accent ring. */
export function playStampThud(
	el: HTMLElement | null,
	options: { color?: string; durationMs?: number; playbackRate?: number } = {},
): EffectHandle {
	if (!el || typeof document === "undefined" || motionDisabled()) return noopEffectHandle();
	const rect = el.getBoundingClientRect();
	const durationMs = Math.max(180, Math.min(600, options.durationMs ?? 300));
	const layer = createFxOverlay();
	const animations: Animation[] = [];

	animations.push(
		el.animate(
			[
				{ transform: "scale(1.32) rotate(-3deg)", opacity: 0.72, offset: 0 },
				{ transform: "scale(0.95) rotate(0.5deg)", opacity: 1, offset: 0.48 },
				{ transform: "scale(1.02) rotate(0deg)", opacity: 1, offset: 0.76 },
				{ transform: "scale(1) rotate(0deg)", opacity: 1, offset: 1 },
			],
			{ duration: durationMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "none" },
		),
	);

	const ring = document.createElement("div");
	ring.className = "mp-stamp-ring";
	ring.style.left = `${rect.left}px`;
	ring.style.top = `${rect.top}px`;
	ring.style.width = `${rect.width}px`;
	ring.style.height = `${rect.height}px`;
	ring.style.borderRadius = getComputedStyle(el).borderRadius || "var(--radius-md)";
	if (options.color) ring.style.setProperty("--mp-stamp-color", options.color);
	layer.appendChild(ring);
	animations.push(
		ring.animate(
			[
				{ opacity: 0.85, transform: "scale(0.96)" },
				{ opacity: 0, transform: "scale(1.22)" },
			],
			{ duration: durationMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
		),
	);

	return finalizeEffect(layer, animations, durationMs + 60, options.playbackRate);
}

/** 8. Zero-dep WAAPI Disintegrate: erodes an element into tinted rising dust. */
export function playDisintegrate(
	el: HTMLElement | null,
	options: { durationMs?: number; direction?: "right" | "up"; particleColor?: string; playbackRate?: number } = {},
): EffectHandle {
	if (!el || typeof document === "undefined") return noopEffectHandle();
	const durationMs = Math.max(200, Math.min(1000, options.durationMs ?? 480));
	if (motionDisabled()) {
		const fade = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" });
		return {
			cancel: () => fade.cancel(),
			finished: fade.finished.then(
				() => undefined,
				() => undefined,
			),
		};
	}
	const rect = el.getBoundingClientRect();
	if (rect.width < 2 || rect.height < 2) return noopEffectHandle();

	const layer = createFxOverlay();
	const animations: Animation[] = [];
	const direction = options.direction ?? "right";
	const cs = getComputedStyle(el);
	const opaqueColor = (raw: string): boolean =>
		Boolean(raw && raw !== "transparent" && !/rgba?\([^)]*,\s*0(\.0+)?\s*\)/.test(raw));
	const palette = (
		options.particleColor
			? [options.particleColor]
			: [cs.color, cs.backgroundColor, "rgb(190,190,196)", "rgb(224,224,228)"]
	).filter(opaqueColor);
	const colors = palette.length > 0 ? palette : ["rgb(200,200,205)"];
	const columns = Math.max(10, Math.round(rect.width / 10));
	const count = Math.max(48, Math.min(180, Math.round((rect.width * rect.height) / 140)));

	for (let i = 0; i < count; i += 1) {
		const col = i % columns;
		const px = rect.left + (col + 0.5) * (rect.width / columns) + (Math.random() - 0.5) * 5;
		const py = rect.top + Math.random() * rect.height;
		const dust = document.createElement("span");
		dust.className = "mp-disintegrate-dust";
		const size = 1.6 + Math.random() * 2.4;
		dust.style.left = `${px.toFixed(1)}px`;
		dust.style.top = `${py.toFixed(1)}px`;
		dust.style.width = `${size.toFixed(1)}px`;
		dust.style.height = `${size.toFixed(1)}px`;
		dust.style.background = colors[i % colors.length]!;
		layer.appendChild(dust);

		const delay =
			direction === "up"
				? (1 - (py - rect.top) / rect.height) * durationMs * 0.45
				: (col / columns) * durationMs * 0.45;
		const dx = (Math.random() - 0.35) * 28;
		const dy = -18 - Math.random() * 44;
		animations.push(
			dust.animate(
				[
					{ opacity: 0.92, transform: "translate3d(0, 0, 0) scale(1)" },
					{ opacity: 0, transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.25)` },
				],
				{ duration: durationMs, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
			),
		);
	}

	const side = direction === "up" ? "to top" : "to right";
	const maskFrame = (pct: number): string => `linear-gradient(${side}, transparent ${pct}%, #000 ${pct + 12}%)`;
	animations.push(
		el.animate(
			[
				{ opacity: 1, transform: "translate3d(0, 0, 0)", maskImage: maskFrame(0) },
				{
					opacity: 0.48,
					transform: direction === "up" ? "translate3d(0, -3px, 0)" : "translate3d(3px, 0, 0)",
					maskImage: maskFrame(52),
					offset: 0.55,
				},
				{
					opacity: 0,
					transform: direction === "up" ? "translate3d(0, -6px, 0)" : "translate3d(6px, 0, 0)",
					maskImage: maskFrame(100),
				},
			],
			{ duration: Math.round(durationMs * 0.72), easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
		),
	);

	return finalizeEffect(layer, animations, durationMs + Math.round(durationMs * 0.45), options.playbackRate);
}
