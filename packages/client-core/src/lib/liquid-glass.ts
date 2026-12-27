// Liquid-glass edge refraction (settings → 外观 glass pipeline companion).
//
// Frosted glass blurs whatever sits behind a pane; it never bends light at the
// pane's rim, which is what reads as 磨砂毛玻璃 instead of liquid glass. The
// recipe ported here (no runtime dependency):
//
//   1. A dedicated `.gui-liquid-glass-warp` child (see styles/liquid-glass.css)
//      carries the backdrop-filter chain, ending in an SVG displacement filter. The element's own content (text, controls) sits on
//      the normal layer and stays sharp; only the backdrop sample gets bent.
//   2. feDisplacementMap needs a displacement map: R = 128 + dx,
//      B = 128 + dy, neutral grey (128) = no displacement. A map is rasterised
//      per pane shape (size, radius) in pixel space on a square 256×256
//      canvas — a rounded-rect field that is zero across the interior and
//      bends along the true surface normal inside the rim band.
//   3. The warp layer sits under the pane's `isolation: isolate`. The
//      isolation is load-bearing: a negative-z layer without it paints behind
//      the page's own backdrop and the whole material disappears.
//
// THREE wiring rules are load-bearing, each proven by rendering the material in
// the GUI probe and comparing pixels against a `scale="0"` control:
//
//   · The displacement must be part of `backdrop-filter`, not `filter`. `filter`
//     transforms the element's OWN paint; this layer paints no background, so
//     the warp was a no-op (identical pixels with the map removed).
//   · `feImage` needs the map's pixel size and a `data:` URL. With
//     `width="100%"` Chromium does not resolve the reference and `in2` reads as
//     transparent, so the whole backdrop shifts by a constant `scale / 2`
//     instead of bending; a fragment reference to an `<image>` element renders
//     nothing at all. Each pane therefore gets its OWN filter whose feImage is
//     sized to that pane and refreshed from a ResizeObserver — which is also
//     what keeps the bend on a pane whose box changes (the composer growing a
//     line).
//   · The filter region is the pane's border box. Overscanning it made the
//     map's rim land outside the pane, so the visible edge got a fraction of
//     the bend while the CSS rim was drawn exactly on the boundary.
//   · The map is SQUARE and decoded before use. Chromium drops a non-square
//     feImage in this path, and a filter that starts with an undecoded map
//     never repaints — either one leaves the pane perfectly flat.

const FILTER_PREFIX = "musepi-lg-";
const PANE_SELECTOR = ".gui-liquid-glass";
/** Repeating dense surfaces keep pure CSS frosted glass without allocating
 *  per-row 256×256 SDF canvases, SVG displacement graphs, or ResizeObservers. */
const FROST_ONLY_SELECTOR = ".gui-notification-row-open, .gui-notification-stack-shell, .sh-toast-stack-shelf";
const MAP_SIZE = 256;

/** Largest displacement the rim may bend by, in px. The per-size band below
 *  is usually smaller; this is the ceiling for very tall panes. */
const MAX_BEND_PX = 18;
/** How far the bend spreads inward, as a share of the pane's smaller side. */
const BAND_SHARE = 0.45;
/** Cap on the band's share of the smaller side, so a tall panel keeps a rim
 *  instead of turning into one big lens. */
const BAND_MAX_PX = 26;
/** Smallest band, so a 24px chip still has a visible (not aliased) edge. */
const BAND_MIN_PX = 2;
/** Distinct (size, radius) maps kept; panes share one map per shape. */
const MAP_CACHE_MAX = 64;
/** Minimum interval between map rebuilds for one pane. A width drag or fold
 *  animation changes every glass pane's shape per frame, and each rebuild is
 *  a 256×256 per-pixel SDF rasterisation — at 60fps that is several full
 *  canvas builds per frame across the panes inside the resizing panel,
 *  which is what made panel drags stutter. The bend is an edge effect: a
 *  map up to 120ms stale drags one frame behind the rim, invisible next to
 *  the alternative. The trailing retry at the interval end lands the final
 *  size, so a settled pane always ends exact. */
const MAP_MIN_INTERVAL_MS = 120;
/** Grazing incidence deviation normalised to 0–1 (Snell, crown glass). */
const MAX_DEVIATION = Math.tan(Math.PI / 2 - Math.asin(1 / 1.46));

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Signed distance to a rounded rectangle centred on the origin, negative
 *  inside — the field's shape, so the bend follows the pane's outline instead
 *  of a circle inscribed in it. */
function sdRoundRect(px: number, py: number, halfW: number, halfH: number, r: number): number {
	const qx = Math.abs(px) - halfW + r;
	const qy = Math.abs(py) - halfH + r;
	return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** The refracting band for a pane: a slice of its smaller side, capped both
 *  ways. This is also the peak displacement, in px. */
function bandFor(width: number, height: number): number {
	const side = Math.min(width, height);
	return Math.max(BAND_MIN_PX, BAND_SHARE * Math.min(side * 0.18, BAND_MAX_PX));
}

const mapCache = new Map<string, string>();
const mapPending = new Map<string, Promise<string | null>>();

/**
 * Render the displacement map for one pane shape to a data URL. Neutral grey
 * everywhere except inside the rim band, where the value bends outward along
 * the true surface normal of the box's rounded outline (feDisplacementMap maps
 * R/B − 128 onto ±scale).
 *
 * Built in PIXEL space for the pane's real width, height and radius, so the
 * band is the same thickness on every edge and the corner follows the actual
 * radius. A single normalized map was stretched onto the pane instead, which
 * made a wide composer's horizontal band many times thicker than its vertical
 * one. Maps are cached per shape: a row of equal chips rasterises once.
 */
function mapFor(width: number, height: number, radius: number, inset: number): Promise<string | null> {
	if (typeof document === "undefined") return Promise.resolve(null);
	const key = `${width}x${height}r${radius}i${inset}`;
	const hit = mapCache.get(key);
	if (hit !== undefined) return Promise.resolve(hit);
	const pending = mapPending.get(key);
	if (pending) return pending;
	// The feImage's image is decoded BEFORE the filter is handed to CSS: a
	// filter that starts with an undecoded map renders one empty frame and
	// Chromium does not repaint it when the image arrives, so the pane stayed
	// perfectly flat.
	const task = buildMapUrl(width, height, radius, inset, key).then(async url => {
		if (!url) return null;
		const image = new Image();
		image.src = url;
		try {
			await image.decode();
		} catch {
			// A decode failure still leaves a usable data URL for the filter.
		}
		mapCache.set(key, url);
		mapPending.delete(key);
		return url;
	});
	mapPending.set(key, task);
	return task;
}

/** Rasterise one shape's map. Callers go through `mapFor` for the decode. */
function buildMapUrl(
	width: number,
	height: number,
	radius: number,
	inset: number,
	key: string,
): Promise<string | null> {
	// A SQUARE map, whatever the pane's aspect. Chromium drops a non-square
	// feImage in this backdrop-filter path (a 256×45 map bent nothing, a
	// 256×256 map bent correctly), so the pane's pixel space is sampled into a
	// square and stretched back by `preserveAspectRatio="none"`. Sampling in
	// pixels keeps the band the same thickness on every edge.
	const w = MAP_SIZE;
	const h = MAP_SIZE;
	// Sample the pane's OUTER edges at the map's first and last row/column, so
	// the rim pixel really is at the rim: sampling pixel centres left the first
	// map column a few pane pixels inside, and the bend there was a tenth of
	// the band's strength.
	// The map covers the OVERSAMPLED blur box: the warp layer is larger than
	// the pane by `inset` on every side (see liquid-glass.css), and the pane's
	// rounded rect sits centred inside it, so the rim still lands on the pane's
	// outline rather than on the enlarged box.
	const boxW = width + inset * 2;
	const boxH = height + inset * 2;
	const scaleX = boxW / (MAP_SIZE - 1);
	const scaleY = boxH / (MAP_SIZE - 1);
	const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
	const band = bandFor(width, height);

	const canvas = document.createElement("canvas");
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext("2d");
	if (!ctx) return Promise.resolve(null);
	const img = ctx.createImageData(w, h);
	const halfW = width / 2;
	const halfH = height / 2;
	const boxHalfW = boxW / 2;
	const boxHalfH = boxH / 2;
	const eps = Math.max(0.75, Math.min(scaleX, scaleY));
	for (let y = 0; y < h; y++) {
		const py = y * scaleY - boxHalfH;
		for (let x = 0; x < w; x++) {
			const px = x * scaleX - boxHalfW;
			const dist = sdRoundRect(px, py, halfW, halfH, r);
			let bend = 0;
			let ux = 0;
			let uy = 0;
			if (dist > -band && dist < 0.5) {
				// Outward normal by central difference on the SDF.
				const gx = sdRoundRect(px + eps, py, halfW, halfH, r) - sdRoundRect(px - eps, py, halfW, halfH, r);
				const gy = sdRoundRect(px, py + eps, halfW, halfH, r) - sdRoundRect(px, py - eps, halfW, halfH, r);
				const glen = Math.hypot(gx, gy) || 1;
				// u = 0 at the rim, 1 at the band's inner edge.
				const u = clamp01(-dist / band);
				const tilt = Math.asin(clamp01(1 - u));
				const deviation = Math.tan(tilt - Math.asin(Math.sin(tilt) / 1.46)) / MAX_DEVIATION;
				// Smooth the inner third so the band meets the flat interior
				// without a crease.
				const k = clamp01((1 - u) / 0.35);
				bend = deviation * k * k * (3 - 2 * k);
				ux = gx / glen;
				uy = gy / glen;
			}
			const i = (y * w + x) * 4;
			img.data[i] = 128 + Math.round(ux * bend * 127);
			img.data[i + 1] = 128;
			img.data[i + 2] = 128 + Math.round(uy * bend * 127);
			img.data[i + 3] = 255;
		}
	}
	ctx.putImageData(img, 0, 0);
	const url = canvas.toDataURL("image/png");
	if (mapCache.size >= MAP_CACHE_MAX) {
		const oldest = mapCache.keys().next().value;
		if (oldest !== undefined) mapCache.delete(oldest);
	}
	void key;
	return Promise.resolve(url);
}

let injected: boolean | null = null;
let seq = 0;

interface PaneEntry {
	id: string;
	filter: SVGFilterElement | null;
	image: SVGFEImageElement | null;
	displace: SVGFEDisplacementMapElement | null;
	warp: HTMLElement | null;
	frost: HTMLElement | null;
	observer: ResizeObserver | null;
	cancelRetry?: () => void;
}

const panes = new Map<HTMLElement, PaneEntry>();

/**
 * Give one pane its own filter, sized to the pane's padding box (the box its
 * `inset: 0` warp layer spans). The filter is created lazily on the first
 * measurable size and refreshed on resize: a pane mounted inside `display:none`
 * reports zero and must still get its filter when it is shown.
 */
function mountFrostLayers(pane: HTMLElement, entry: PaneEntry): void {
	if (entry.warp) return;
	const warp = document.createElement("span");
	warp.className = "gui-liquid-glass-warp";
	warp.setAttribute("aria-hidden", "true");
	const frost = document.createElement("span");
	frost.className = "gui-liquid-glass-frost";
	warp.appendChild(frost);
	pane.insertBefore(warp, pane.firstChild);
	entry.warp = warp;
	entry.frost = frost;
}

function watchPane(pane: HTMLElement, root: SVGElement | null): PaneEntry {
	const entry: PaneEntry = {
		id: "",
		filter: null,
		image: null,
		displace: null,
		warp: null,
		frost: null,
		observer: null,
	};
	// Mobile/WebView fast-path, dense repeating stack rows, and software/low-end
	// performance tier: mount only the lightweight CSS frost layer without
	// per-pane 256×256 SDF canvas rasterization, SVG feDisplacementMap filters,
	// or ResizeObservers.
	const isPerfTier = typeof document !== "undefined" && document.documentElement?.dataset?.perfTier === "performance";
	if (!root || isPerfTier || pane.matches(FROST_ONLY_SELECTOR)) {
		mountFrostLayers(pane, entry);
		return entry;
	}
	const svgNS = "http://www.w3.org/2000/svg";

	let lastW = 0;
	let lastH = 0;
	let lastInset = -1;
	let lastSyncAt = -MAP_MIN_INTERVAL_MS;
	let retryTimer = 0;

	const sync = (): void => {
		const width = Math.round(pane.clientWidth);
		const height = Math.round(pane.clientHeight);
		if (width < 2 || height < 2) return;
		const style = getComputedStyle(pane);
		const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
		// Keep the frost box flush with the pane (`inset = 0`) so Chromium/Electron
		// never drops the rounded corner clip on an oversampled SVG-filtered
		// `backdrop-filter` child inside `.gui-liquid-glass-warp`.
		const inset = 0;

		if (!entry.warp) {
			mountFrostLayers(pane, entry);

			const id = `${FILTER_PREFIX}${++seq}`;
			const filter = document.createElementNS(svgNS, "filter");
			filter.setAttribute("id", id);
			// The region is the frost box (pane + 2×blur per side); the map puts
			// the pane's rounded rect in the middle of it.
			filter.setAttribute("x", "0");
			filter.setAttribute("y", "0");
			filter.setAttribute("width", "100%");
			filter.setAttribute("height", "100%");
			filter.setAttribute("color-interpolation-filters", "sRGB");

			const image = document.createElementNS(svgNS, "feImage");
			image.setAttribute("x", "0");
			image.setAttribute("y", "0");
			image.setAttribute("preserveAspectRatio", "none");
			image.setAttribute("result", "map");

			const displace = document.createElementNS(svgNS, "feDisplacementMap");
			displace.setAttribute("in", "SourceGraphic");
			displace.setAttribute("in2", "map");
			displace.setAttribute("xChannelSelector", "R");
			displace.setAttribute("yChannelSelector", "B");

			filter.append(image, displace);
			// Direct child of the root <svg>, not inside <defs>: the reference
			// has to resolve from CSS for every pane's own filter.
			root.appendChild(filter);
			// The dataset/var are set only once the map has decoded (in
			// sync's mapFor.then below): pointing the frost at a filter
			// whose feImage has no href yet renders the empty-map frame
			// Chromium never repaints — the "flat until it settles" pane
			// (#W308). Plain frost (no url) is the correct interim.
			entry.id = id;
			entry.filter = filter;
			entry.image = image;
			entry.displace = displace;
		}

		// Only the oversampling inset is handed to CSS: the warp inherits the
		// pane's own border-radius, so the clip already follows the real corners.
		pane.style.setProperty("--gui-liquid-glass-inset", `${inset}px`);

		const image = entry.image;
		const displace = entry.displace;
		if (!image || !displace) return;
		if (width === lastW && height === lastH && inset === lastInset) return;

		// Keep the SVG feImage bounds synced cheaply so the current map stretches
		// smoothly via preserveAspectRatio="none" even while raster rebuilds wait
		// for an active drag or window resize to settle.
		image.setAttribute("width", String(width + inset * 2));
		image.setAttribute("height", String(height + inset * 2));

		const isInitial = lastW === 0;
		const isDragging =
			typeof document !== "undefined" &&
			Boolean(
				document.body?.classList.contains("gui-resizing") ||
					document.body?.classList.contains("gui-window-resizing"),
			);
		const now = performance.now();
		if (!isInitial && (isDragging || now - lastSyncAt < MAP_MIN_INTERVAL_MS)) {
			if (retryTimer) window.clearTimeout(retryTimer);
			retryTimer = window.setTimeout(() => {
				retryTimer = 0;
				sync();
			}, MAP_MIN_INTERVAL_MS);
			return;
		}
		if (retryTimer) {
			window.clearTimeout(retryTimer);
			retryTimer = 0;
		}
		lastSyncAt = now;
		lastW = width;
		lastH = height;
		lastInset = inset;
		// The map's channel delta tops out at 127/255, so feDisplacementMap
		// needs twice the intended pixel offset. The band IS the peak offset.
		displace.setAttribute("scale", String(Number((bandFor(width, height) * 2).toFixed(2))));
		void mapFor(width, height, radius, inset).then(url => {
			// A resize during decode queued a newer map; the stale one must
			// not stamp its href over it when it lands last.
			if (!url || width !== lastW || height !== lastH) return;
			image.setAttribute("href", url);
			pane.style.setProperty("--gui-liquid-glass-filter", `url(#${entry.id})`);
			pane.dataset.lgFilter = "";
		});
	};

	let frame = 0;
	const observer = new ResizeObserver(() => {
		if (frame) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			sync();
		});
	});
	observer.observe(pane);
	entry.observer = observer;
	entry.cancelRetry = () => {
		if (frame) {
			cancelAnimationFrame(frame);
			frame = 0;
		}
		if (retryTimer) {
			window.clearTimeout(retryTimer);
			retryTimer = 0;
		}
	};
	sync();
	return entry;
}

function detachPane(pane: HTMLElement, entry: PaneEntry): void {
	entry.cancelRetry?.();
	entry.observer?.disconnect();
	entry.filter?.remove();
	entry.warp?.remove();
	pane.style.removeProperty("--gui-liquid-glass-filter");
	delete pane.dataset.lgFilter;
}

/** Attach every pane under `root`, and keep the set current as panes mount and
 *  unmount (surfaces, chips, cards and the composer all come and go). */
function watch(root: SVGElement | null): void {
	const attach = (node: ParentNode): void => {
		if (node instanceof HTMLElement && node.matches(PANE_SELECTOR) && !panes.has(node)) {
			panes.set(node, watchPane(node, root));
		}
		if (!(node instanceof Document) && node.firstElementChild === null) return;
		for (const pane of node.querySelectorAll<HTMLElement>(PANE_SELECTOR)) {
			if (panes.has(pane)) continue;
			panes.set(pane, watchPane(pane, root));
		}
	};
	attach(document);
	const observer = new MutationObserver(records => {
		let sawRemoval = false;
		for (const record of records) {
			if (record.type === "attributes") {
				const target = record.target;
				if (target instanceof HTMLElement && target.matches(PANE_SELECTOR) && !panes.has(target)) {
					panes.set(target, watchPane(target, root));
				}
				continue;
			}
			if (record.removedNodes.length > 0) sawRemoval = true;
			for (const node of record.addedNodes) {
				if (node instanceof Element) attach(node);
			}
		}
		// A pane that left the document keeps its filter forever otherwise.
		if (sawRemoval) {
			for (const [pane, entry] of panes) {
				if (!pane.isConnected) {
					detachPane(pane, entry);
					panes.delete(pane);
				}
			}
		}
	});
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		// A pane that gains the glass class AFTER mount (class toggled onto
		// an existing element) never arrives via addedNodes — without this
		// it stayed plain frost forever (#W308). Attribute records only
		// ever check the target itself, never a subtree scan.
		attributes: true,
		attributeFilter: ["class"],
	});
}

/** Arm the material: one shared SVG root for the per-pane filters, plus the
 *  observer that attaches them. Idempotent; returns false outside a document.
 *  A pane whose map cannot be rasterised stays plain frosted glass.
 *
 *  Pass `{ frostOnly: true }` on mobile WebViews (Android/HarmonyOS) to skip
 *  256×256 SDF canvas rasterization, SVG feDisplacementMap filters, and
 *  per-pane ResizeObservers while preserving the pure-CSS frost layer. */
export function ensureLiquidGlass(options?: { frostOnly?: boolean }): boolean {
	if (injected !== null) return injected;
	injected = false;
	if (typeof document === "undefined") return false;
	let svg: SVGElement | null = null;
	if (!options?.frostOnly) {
		const svgNS = "http://www.w3.org/2000/svg";
		svg = document.createElementNS(svgNS, "svg");
		svg.setAttribute("width", "0");
		svg.setAttribute("height", "0");
		svg.setAttribute("aria-hidden", "true");
		svg.style.position = "absolute";
		document.body.appendChild(svg);
	}

	watch(svg);
	injected = true;
	return true;
}
