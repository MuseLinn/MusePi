/**
 * Layered declarative theme wallpaper & atmospheric glow surface.
 *
 * Renders ONLY through `<img src="data:..." />` (never `dangerouslySetInnerHTML`
 * or CSS `url(...)`), so SVG animations (`@keyframes` + `prefers-reduced-motion`)
 * run natively in browser secure image mode with scripts and external fetches
 * blocked.
 *
 * Surfaces:
 * - `"home"`: radial `--theme-home-glow` halo + `home` wallpaper with a vertical
 *   fade mask into `--bg`, plus optional event-driven (zero-rAF) interaction
 *   effects declared via `wallpapers.home.interaction`.
 * - `"chat"`: full-pane `chat` wallpaper + reading-column-anchored `chatColumn`
 *   layer + readability veil driven by `--theme-wallpaper-veil` (`55%` in
 *   Strong Contrast).
 */
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { useActiveThemeWallpapers } from "../../lib/theme";

export interface ThemeWallpaperLayerProps {
	surface: "home" | "chat";
	/** Called on `"home"` when a custom/plugin wallpaper successfully loads or fails/clears. */
	onPluginHomeLoadedChange?: (loaded: boolean) => void;
}

const ASCII_SPARK_GLYPHS = ["·", "⊹", "✦", "✧", "+", "∘", "░"] as const;
const RIPPLE_GLYPHS = ["·", "∘", "○", "✧"] as const;
const INTERACTION_IGNORE_SELECTOR =
	'button, a, input, textarea, select, [contenteditable="true"], .gui-composer-shell, .gui-welcome-dock, [role="button"]';
const SPARK_GRID_PX = 16;
const SPARK_MIN_INTERVAL_MS = 48;
const SPARK_MIN_MOVE_PX = 18;
const MAX_SPARKS = 14;
const SPARK_TTL_MS = 680;
const MAX_RIPPLES = 4;
const RIPPLE_TTL_MS = 740;

function isMotionAllowed(): boolean {
	if (typeof document === "undefined" || typeof window === "undefined") return false;
	if (document.documentElement.classList.contains("gui-motion-off")) return false;
	return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function ThemeWallpaperLayer({ surface, onPluginHomeLoadedChange }: ThemeWallpaperLayerProps): ReactNode {
	const state = useActiveThemeWallpapers();
	const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());
	const containerRef = useRef<HTMLDivElement | null>(null);
	const particlesRef = useRef<HTMLDivElement | null>(null);
	const nextIdRef = useRef(0);

	const markFailed = (url: string): void => {
		setFailedUrls(prev => {
			if (prev.has(url)) return prev;
			const next = new Set(prev);
			next.add(url);
			return next;
		});
	};

	const homeLayer = state.home && !failedUrls.has(state.home.dataUrl) ? state.home : undefined;
	const chatLayer = state.chat && !failedUrls.has(state.chat.dataUrl) ? state.chat : undefined;
	const columnLayer = state.chatColumn && !failedUrls.has(state.chatColumn.dataUrl) ? state.chatColumn : undefined;

	const rawInteraction = surface === "home" ? homeLayer?.interaction : undefined;
	const parallaxPx =
		typeof rawInteraction?.parallax === "number" &&
		Number.isFinite(rawInteraction.parallax) &&
		rawInteraction.parallax > 0
			? Math.min(24, rawInteraction.parallax)
			: 0;
	const spotlight = rawInteraction?.spotlight === true;
	const asciiField = rawInteraction?.asciiField === true;
	const rippleOnClick = rawInteraction?.rippleOnClick === true;
	const hasInteraction = surface === "home" && (parallaxPx > 0 || spotlight || asciiField || rippleOnClick);

	useEffect(() => {
		if (surface !== "home" || !onPluginHomeLoadedChange) return;
		onPluginHomeLoadedChange(Boolean(homeLayer));
	}, [surface, homeLayer, onPluginHomeLoadedChange]);

	useEffect(() => {
		const el = containerRef.current;
		const host = el?.parentElement;
		const particleHost = particlesRef.current ?? el;
		const clearParticles = (): void => {
			if (!particleHost) return;
			for (const node of Array.from(
				particleHost.querySelectorAll(".gui-theme-wallpaper-spark, .gui-theme-wallpaper-ripple"),
			)) {
				node.remove();
			}
		};
		if (!hasInteraction || !el || !host || !isMotionAllowed()) {
			if (el) {
				el.style.removeProperty("--wp-px");
				el.style.removeProperty("--wp-py");
				el.style.removeProperty("--wp-mx");
				el.style.removeProperty("--wp-my");
				delete el.dataset.wpHover;
			}
			clearParticles();
			return;
		}

		const timers = new Set<number>();
		const sparks: HTMLSpanElement[] = [];
		const ripples: HTMLSpanElement[] = [];
		let cachedRect: DOMRect | null = null;
		let rectDirty = true;
		let lastSparkAt = 0;
		let lastSparkX = Number.NEGATIVE_INFINITY;
		let lastSparkY = Number.NEGATIVE_INFINITY;

		const getHostRect = (): DOMRect => {
			if (rectDirty || !cachedRect) {
				cachedRect = host.getBoundingClientRect();
				rectDirty = false;
			}
			return cachedRect;
		};
		const markRectDirty = (): void => {
			rectDirty = true;
		};
		const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(markRectDirty) : null;
		resizeObserver?.observe(host);
		window.addEventListener("resize", markRectDirty, { passive: true });
		window.addEventListener("scroll", markRectDirty, { capture: true, passive: true });

		const schedulePrune = (delayMs: number, fn: () => void): void => {
			const timer = window.setTimeout(() => {
				timers.delete(timer);
				fn();
			}, delayMs);
			timers.add(timer);
		};

		const removeParticle = (list: HTMLSpanElement[], node: HTMLSpanElement): void => {
			const idx = list.indexOf(node);
			if (idx >= 0) list.splice(idx, 1);
			node.remove();
		};

		const spawnParticle = (
			list: HTMLSpanElement[],
			maxCount: number,
			ttlMs: number,
			className: string,
			x: number,
			y: number,
			glyph: string,
		): void => {
			if (!particleHost) return;
			while (list.length >= maxCount) {
				const oldest = list.shift();
				oldest?.remove();
			}
			const node = document.createElement("span");
			node.className = className;
			node.style.left = `${x}px`;
			node.style.top = `${y}px`;
			node.textContent = glyph;
			node.addEventListener("animationend", () => removeParticle(list, node), { once: true });
			particleHost.appendChild(node);
			list.push(node);
			schedulePrune(ttlMs, () => removeParticle(list, node));
		};

		const resetPointer = (): void => {
			if (parallaxPx > 0) {
				el.style.setProperty("--wp-px", "0");
				el.style.setProperty("--wp-py", "0");
			}
			delete el.dataset.wpHover;
		};

		const onPointerMove = (event: PointerEvent): void => {
			if (!isMotionAllowed()) {
				resetPointer();
				clearParticles();
				sparks.length = 0;
				ripples.length = 0;
				return;
			}
			const rect = getHostRect();
			const localX = event.clientX - rect.left;
			const localY = event.clientY - rect.top;

			if (parallaxPx > 0 && rect.width > 0 && rect.height > 0) {
				const nx = Math.max(-1, Math.min(1, (localX / rect.width) * 2 - 1));
				const ny = Math.max(-1, Math.min(1, (localY / rect.height) * 2 - 1));
				el.style.setProperty("--wp-px", nx.toFixed(4));
				el.style.setProperty("--wp-py", ny.toFixed(4));
			}

			if (spotlight) {
				el.style.setProperty("--wp-mx", `${Math.round(localX)}px`);
				el.style.setProperty("--wp-my", `${Math.round(localY)}px`);
				el.dataset.wpHover = "1";
			}

			if (asciiField) {
				const now = Date.now();
				if (
					now - lastSparkAt >= SPARK_MIN_INTERVAL_MS &&
					Math.hypot(localX - lastSparkX, localY - lastSparkY) >= SPARK_MIN_MOVE_PX
				) {
					lastSparkAt = now;
					lastSparkX = localX;
					lastSparkY = localY;
					const id = ++nextIdRef.current;
					const x = Math.round(localX / SPARK_GRID_PX) * SPARK_GRID_PX;
					const y = Math.round(localY / SPARK_GRID_PX) * SPARK_GRID_PX;
					const glyph = ASCII_SPARK_GLYPHS[id % ASCII_SPARK_GLYPHS.length]!;
					spawnParticle(sparks, MAX_SPARKS, SPARK_TTL_MS, "gui-theme-wallpaper-spark", x, y, glyph);
				}
			}
		};

		const onPointerLeave = (): void => {
			resetPointer();
		};

		const onPointerDown = (event: PointerEvent): void => {
			if (!rippleOnClick || !isMotionAllowed()) return;
			const target = event.target;
			if (target instanceof Element && target.closest(INTERACTION_IGNORE_SELECTOR)) return;
			const rect = getHostRect();
			const id = ++nextIdRef.current;
			const x = Math.round(event.clientX - rect.left);
			const y = Math.round(event.clientY - rect.top);
			const glyph = RIPPLE_GLYPHS[id % RIPPLE_GLYPHS.length]!;
			spawnParticle(ripples, MAX_RIPPLES, RIPPLE_TTL_MS, "gui-theme-wallpaper-ripple", x, y, glyph);
		};

		host.addEventListener("pointermove", onPointerMove, { passive: true });
		host.addEventListener("pointerleave", onPointerLeave, { passive: true });
		host.addEventListener("pointerdown", onPointerDown, { passive: true });

		return () => {
			host.removeEventListener("pointermove", onPointerMove);
			host.removeEventListener("pointerleave", onPointerLeave);
			host.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("resize", markRectDirty);
			window.removeEventListener("scroll", markRectDirty, true);
			resizeObserver?.disconnect();
			for (const timer of timers) window.clearTimeout(timer);
			timers.clear();
			sparks.length = 0;
			ripples.length = 0;
			clearParticles();
			el.style.removeProperty("--wp-px");
			el.style.removeProperty("--wp-py");
			el.style.removeProperty("--wp-mx");
			el.style.removeProperty("--wp-my");
			delete el.dataset.wpHover;
		};
	}, [hasInteraction, parallaxPx, spotlight, asciiField, rippleOnClick]);

	if (surface === "home") {
		const rootStyle = parallaxPx > 0 ? ({ "--wp-parallax": `${parallaxPx}px` } as CSSProperties) : undefined;
		return (
			<div
				ref={containerRef}
				className="gui-theme-wallpaper gui-theme-wallpaper--home"
				data-wallpaper-surface="home"
				data-wp-parallax={parallaxPx > 0 ? "1" : undefined}
				style={rootStyle}
				aria-hidden="true"
			>
				<div className="gui-theme-home-glow" />
				{homeLayer ? (
					<img
						className={`gui-theme-wallpaper-img gui-theme-wallpaper-img--home${
							homeLayer.rendering === "pixelated" ? " gui-theme-wallpaper-img--pixelated" : ""
						}`}
						src={homeLayer.dataUrl}
						alt=""
						draggable={false}
						style={{ opacity: homeLayer.opacity }}
						onError={() => markFailed(homeLayer.dataUrl)}
					/>
				) : null}
				{spotlight ? <div className="gui-theme-wallpaper-spotlight" /> : null}
				{asciiField || rippleOnClick ? <div ref={particlesRef} className="gui-theme-wallpaper-particles" /> : null}
			</div>
		);
	}

	if (!chatLayer && !columnLayer) return null;

	return (
		<div className="gui-theme-wallpaper gui-theme-wallpaper--chat" data-wallpaper-surface="chat" aria-hidden="true">
			{chatLayer ? (
				<img
					className={`gui-theme-wallpaper-img gui-theme-wallpaper-img--chat${
						chatLayer.rendering === "pixelated" ? " gui-theme-wallpaper-img--pixelated" : ""
					}`}
					src={chatLayer.dataUrl}
					alt=""
					draggable={false}
					style={{ "--gui-wallpaper-opacity": String(chatLayer.opacity) } as CSSProperties}
					onError={() => markFailed(chatLayer.dataUrl)}
				/>
			) : null}
			{columnLayer ? (
				<div className="gui-theme-wallpaper-column">
					<img
						className={`gui-theme-wallpaper-img gui-theme-wallpaper-img--column${
							columnLayer.kind === "svg" ? " gui-theme-wallpaper-img--fill" : " gui-theme-wallpaper-img--cover"
						}${columnLayer.rendering === "pixelated" ? " gui-theme-wallpaper-img--pixelated" : ""}`}
						src={columnLayer.dataUrl}
						alt=""
						draggable={false}
						style={{ opacity: columnLayer.opacity }}
						onError={() => markFailed(columnLayer.dataUrl)}
					/>
				</div>
			) : null}
			<div className="gui-theme-wallpaper-veil" />
		</div>
	);
}
