import anime from "animejs";

/**
 * The "turns to dust" exit for destructive actions.
 *
 * Ported from the notification centre's own delete affordance, which is why it
 * lives here rather than in one component: an element that is removed for good
 * is the same event everywhere, and the effect only needs its box and its
 * colours. No pixel capture, no canvas — an animated mask erodes the element
 * while a layer of tinted particles lifts off it.
 *
 * Call it BEFORE the state mutation, then remove the item when it resolves:
 *
 *   const row = target.closest(".gui-notification-item");
 *   if (row) await disintegrate(row);
 *   removeNotificationHistoryEntry(id);
 *
 * The promise resolves when the element has finished eroding (~duration). The
 * dust finishes on its own and removes its layer, so a caller that unmounts the
 * element immediately after the promise still sees the particles fly.
 *
 * Restraint is part of the contract: the colours are sampled from the element
 * (its own text and background) plus two neutral greys, so it reads as the row
 * turning to ash rather than as a branded confetti burst. `gui-motion-off` and
 * `prefers-reduced-motion` collapse the whole thing to a short fade — the
 * element still leaves, it just does not perform.
 */

export interface DisintegrateOptions {
	/** Base duration of the erosion, ms. */
	duration?: number;
	/** Which way the dust blows and the mask front sweeps. */
	direction?: "right" | "up";
	/** Force one particle colour instead of sampling the element. */
	particleColor?: string;
}

/** Opacity test for a computed colour: `transparent` and `rgba(…, 0)` cannot
 *  be dust, so they are filtered before a colour is picked. */
function opaque(color: string): boolean {
	if (!color || color === "transparent") return false;
	return !/rgba?\([^)]*,\s*0(\.0+)?\s*\)/.test(color);
}

function motionOff(): boolean {
	if (typeof window === "undefined") return true;
	if (document.documentElement.classList.contains("gui-motion-off")) return true;
	return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * Dust many cards in ONE sweep: a single dust layer, one erosion tween and
 * one particle tween for the whole set, with a hard particle budget shared
 * across cards and a short per-card stagger so the sweep cascades top-down.
 *
 * The naive form — one `disintegrate()` per card — spawns a layer, an anime
 * instance and up to ~300 particles PER card: a 25-note expanded stack
 * produced thousands of DOM nodes and dozens of concurrent tweens, and the
 * clear visibly janked. Bulk clearing is one destructive act, so it gets one
 * effect system. Erosion here is mask+opacity only (no per-card blur filter:
 * filtering 25 large glass panes per frame is the expensive part).
 */
async function disintegrateCards(cards: HTMLElement[]): Promise<void> {
	if (cards.length === 0) return;
	if (motionOff()) {
		await new Promise<void>(resolve =>
			anime({ targets: cards, opacity: [1, 0], duration: 180, easing: "easeOutQuad", complete: () => resolve() }),
		);
		return;
	}
	const DURATION = 520;
	const STAGGER_MS = 18;
	const layer = document.createElement("div");
	layer.className = "gui-disintegrate-layer";
	document.body.appendChild(layer);

	interface Erosion {
		card: HTMLElement;
		progress: number;
		cardIndex: number;
	}
	const erosions: Erosion[] = [];
	const particles: HTMLElement[] = [];
	const perCard = Math.max(6, Math.min(36, Math.floor(900 / cards.length)));
	cards.forEach((card, cardIndex) => {
		const rect = card.getBoundingClientRect();
		if (rect.width < 2 || rect.height < 2) return;
		const style = getComputedStyle(card);
		const palette = [style.color, style.backgroundColor, "rgb(190,190,196)", "rgb(224,224,228)"].filter(opaque);
		const colors = palette.length > 0 ? palette : ["rgb(200,200,205)"];
		const columns = Math.max(12, Math.round(rect.width / 9));
		for (let index = 0; index < perCard; index++) {
			const column = index % columns;
			const particle = document.createElement("span");
			particle.className = "gui-disintegrate-dust";
			particle.style.left = `${rect.left + (column + 0.5) * (rect.width / columns) + (Math.random() - 0.5) * 6}px`;
			particle.style.top = `${rect.top + Math.random() * rect.height}px`;
			const size = 1.5 + Math.random() * 2.5;
			particle.style.width = `${size}px`;
			particle.style.height = `${size}px`;
			particle.style.background = colors[index % colors.length] as string;
			particle.dataset.cardIndex = String(cardIndex);
			particle.dataset.column = String(column);
			particle.dataset.columns = String(columns);
			layer.appendChild(particle);
			particles.push(particle);
		}
		erosions.push({ card, progress: 0, cardIndex });
	});
	if (erosions.length === 0) {
		layer.remove();
		return;
	}
	await new Promise<void>(resolve => {
		let pending = 2;
		const done = (): void => {
			pending -= 1;
			if (pending === 0) resolve();
		};
		anime({
			// anime.js tweens own numeric props on plain objects; the card
			// element rides along untouched (read back in `update`).
			targets: erosions as unknown as Record<string, number>[],
			progress: [0, 1],
			duration: DURATION,
			easing: "easeInOutQuad",
			delay: (_target: unknown, index: number) => index * STAGGER_MS,
			update: () => {
				for (const erosion of erosions) {
					const progress = erosion.progress;
					const mask = `linear-gradient(to right, transparent ${progress * 100}%, #000 ${progress * 100 + 12}%)`;
					erosion.card.style.maskImage = mask;
					(erosion.card.style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage = mask;
					erosion.card.style.opacity = String(1 - progress);
				}
			},
			complete: done,
		});
		anime({
			targets: particles,
			translateX: () => (Math.random() - 0.4) * 28,
			translateY: () => -22 - Math.random() * 52,
			rotate: () => (Math.random() - 0.5) * 70,
			scale: [
				{ value: 1, duration: 80 },
				{ value: 0, duration: DURATION },
			],
			opacity: [
				{ value: () => 0.6 + Math.random() * 0.4, duration: 60 },
				{ value: 0, duration: DURATION },
			],
			duration: DURATION,
			easing: "easeOutQuad",
			delay: (target: unknown) => {
				const el = target as HTMLElement;
				const cardIndex = Number(el.dataset.cardIndex ?? 0);
				const column = Number(el.dataset.column ?? 0);
				const columns = Math.max(1, Number(el.dataset.columns ?? 1));
				return cardIndex * STAGGER_MS + column * ((DURATION * 0.5) / columns) + Math.random() * 40;
			},
			complete: () => {
				layer.remove();
				done();
			},
		});
	});
}

/**
 * Dust every notification card under `root`, then resolve. Clear-all is a
 * destructive act on the whole visible list, so it plays the same exit a
 * single row's dismiss does — only cards actually on screen erode (a 100-note
 * history's off-screen rows would spawn thousands of particles for nobody);
 * the caller clears the store when this resolves, and off-screen rows leave
 * with it.
 */
export async function disintegrateAllNotificationCards(root: ParentNode): Promise<void> {
	const cards = [...root.querySelectorAll<HTMLElement>(".gui-notification-card")].filter(card => {
		const rect = card.getBoundingClientRect();
		return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
	});
	await disintegrateCards(cards);
}

/** Dust the feed cards for `ids` (a stack clear, a detail-panel delete). */
export async function disintegrateNotificationCards(ids: readonly number[]): Promise<void> {
	const cards: HTMLElement[] = [];
	for (const id of ids) {
		const item = document.querySelector<HTMLElement>(`[data-flip-key="${id}"]`);
		const card = item?.querySelector<HTMLElement>(".gui-notification-card");
		if (card) cards.push(card);
	}
	await disintegrateCards(cards);
}

export function disintegrate(el: HTMLElement | null, options: DisintegrateOptions = {}): Promise<void> {
	return new Promise<void>(resolve => {
		if (!el) {
			resolve();
			return;
		}
		const rect = el.getBoundingClientRect();
		const duration = options.duration ?? 520;
		const direction = options.direction ?? "right";

		// Nothing worth animating: an off switch, or a box too small to erode.
		if (motionOff() || rect.width < 2 || rect.height < 2) {
			anime({
				targets: el,
				opacity: [1, 0],
				duration: 180,
				easing: "easeOutQuad",
				complete: () => resolve(),
			});
			return;
		}

		const style = getComputedStyle(el);
		const palette = (
			options.particleColor
				? [options.particleColor]
				: [style.color, style.backgroundColor, "rgb(190,190,196)", "rgb(224,224,228)"]
		).filter(opaque);
		const colors = palette.length > 0 ? palette : ["rgb(200,200,205)"];

		// The dust layer is viewport-anchored and above everything, so it is not
		// clipped by whichever scroll container the element happens to sit in.
		const layer = document.createElement("div");
		layer.className = "gui-disintegrate-layer";
		document.body.appendChild(layer);

		const columns = Math.max(12, Math.round(rect.width / 9));
		const count = Math.max(80, Math.min(320, Math.round((rect.width * rect.height) / 110)));
		const particles: HTMLElement[] = [];
		for (let index = 0; index < count; index++) {
			const column = index % columns;
			const x = rect.left + (column + 0.5) * (rect.width / columns) + (Math.random() - 0.5) * 6;
			const y = rect.top + Math.random() * rect.height;
			const size = 1.5 + Math.random() * 2.5;
			const particle = document.createElement("span");
			particle.className = "gui-disintegrate-dust";
			particle.style.left = `${x}px`;
			particle.style.top = `${y}px`;
			particle.style.width = `${size}px`;
			particle.style.height = `${size}px`;
			particle.style.background = colors[index % colors.length] as string;
			layer.appendChild(particle);
			particles.push(particle);
		}

		// The erosion front grows from the sweep side; the soft 12% band is what
		// feathers the boundary so it reads as dust coming off, not as a wipe.
		const setMask = (progress: number): void => {
			const side = direction === "up" ? "to top" : "to right";
			const mask = `linear-gradient(${side}, transparent ${progress * 100}%, #000 ${progress * 100 + 12}%)`;
			el.style.maskImage = mask;
			(el.style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage = mask;
		};
		el.style.willChange = "mask, filter, opacity";

		const erosion = { progress: 0 };
		anime({
			targets: erosion,
			progress: [0, 1],
			duration,
			easing: "easeInOutQuad",
			update: () => {
				setMask(erosion.progress);
				el.style.filter = `blur(${erosion.progress * 1.6}px)`;
				el.style.opacity = String(1 - erosion.progress);
			},
			complete: () => resolve(),
		});

		// The dust lifts, drifts, shrinks and fades, staggered by column so the
		// wave tracks the erosion front instead of puffing all at once.
		anime({
			targets: particles,
			translateX: () => (Math.random() - 0.4) * 28,
			translateY: () => -22 - Math.random() * 52,
			rotate: () => (Math.random() - 0.5) * 70,
			scale: [
				{ value: 1, duration: 80 },
				{ value: 0, duration },
			],
			opacity: [
				{ value: () => 0.6 + Math.random() * 0.4, duration: 60 },
				{ value: 0, duration },
			],
			duration,
			easing: "easeOutQuad",
			delay: (target, index) => {
				if (direction === "up") {
					// The front sweeps bottom-to-top, so the bottom lifts first.
					const relativeY = (Number.parseFloat((target as HTMLElement).style.top) - rect.top) / rect.height;
					return (1 - relativeY) * (duration * 0.5) + Math.random() * 40;
				}
				return (index % columns) * ((duration * 0.5) / columns) + Math.random() * 40;
			},
			complete: () => layer.remove(),
		});
	});
}
