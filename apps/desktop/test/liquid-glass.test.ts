import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The liquid-glass warp's wiring, as opposed to its look.
 *
 * Each rule here was proven by rendering the material in the GUI probe and
 * comparing pixels against a `scale="0"` control; every one of them silently
 * produced a flat pane when it was wrong, so they are pinned:
 *
 *  · the displacement belongs to `backdrop-filter` (declared as `filter` it
 *    bends the layer's own empty paint, so every pixel stayed identical);
 *  · `feImage` needs a `data:` URL with the pane's pixel size (percentages read
 *    as an empty map and shift the whole backdrop by `scale / 2`, a fragment
 *    reference renders nothing);
 *  · the map must be SQUARE (Chromium drops a non-square `feImage` here);
 *  · the map is decoded before it is handed to CSS (a filter that starts with
 *    an undecoded map never repaints).
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const BASE = "packages/client-core/src/styles/liquid-glass.css";
const LIB = "packages/client-core/src/lib/liquid-glass.ts";

describe("liquid-glass warp wiring", () => {
	test("the displacement rides backdrop-filter, gated per pane", () => {
		const css = read(BASE);
		const frost = css.match(/\.gui-liquid-glass-frost \{([^}]*)\}/)?.[1] ?? "";
		expect(frost, "frost layer rule missing").not.toBe("");
		// Plain frost is the base state, so a pane whose filter has not been
		// built yet still blurs; an empty `var()` substitution inside the chain
		// would invalidate the whole declaration and lose the blur too.
		expect(frost).toContain("backdrop-filter:");
		expect(frost).not.toContain('var(--gui-liquid-glass-filter, "")');
		const displaced =
			css.match(/\.gui-liquid-glass\[data-lg-filter\] \.gui-liquid-glass-frost \{([^}]*)\}/)?.[1] ?? "";
		expect(displaced, "per-pane displacement rule missing").not.toBe("");
		expect(displaced).toContain("var(--gui-liquid-glass-filter)");
		// The retired declaration: `filter` filters the layer's own paint.
		expect(css.includes("filter: url(#musepi-liquid-glass-displace)")).toBe(false);
	});

	test("every pane gets its own filter, sized to the pane", () => {
		const src = read(LIB);
		expect(src).toContain("function watchPane");
		expect(src).toContain("--gui-liquid-glass-filter");
		expect(src).toContain("pane.dataset.lgFilter");
		// feImage: data URL, explicit pixel size, stretched onto the pane.
		expect(src).toContain('image.setAttribute("href", url)');
		expect(src).toContain('image.setAttribute("preserveAspectRatio", "none")');
		// Sized to the warp layer (pane + the oversampling inset on each side).
		expect(src).toContain('image.setAttribute("width", String(width + inset * 2))');
		expect(src).toContain('image.setAttribute("height", String(height + inset * 2))');
		// The filter region is the pane, not an overscan of it.
		expect(src).toContain('filter.setAttribute("width", "100%")');
		// Decode before the filter is handed to CSS.
		expect(src).toContain("await image.decode()");
	});

	test("the map is rasterised square, in pixel space", () => {
		const src = read(LIB);
		// A non-square feImage is dropped by Chromium, so the canvas is square
		// and the pane's pixel space is sampled into it.
		expect(src).toContain("const w = MAP_SIZE;");
		expect(src).toContain("const h = MAP_SIZE;");
		// The map spans the oversampled blur box; the pane's rounded rect sits
		// centred inside it, so the rim lands on the pane's own outline.
		expect(src).toContain("const boxW = width + inset * 2;");
		expect(src).toContain("const scaleX = boxW / (MAP_SIZE - 1);");
		expect(src).toContain("const scaleY = boxH / (MAP_SIZE - 1);");
		// One map per shape, cached.
		expect(src).toContain("const mapCache = new Map");
	});

	test("the blur box is oversampled and clipped by a real layer", () => {
		const css = read(BASE);
		const warp = css.match(/\.gui-liquid-glass-warp \{([^}]*)\}/)?.[1] ?? "";
		// `clip-path` does not clip a backdrop-filter's output, so the clip is an
		// ancestor's `overflow: hidden` + the pane's measured radius.
		expect(warp).toContain("overflow: hidden;");
		// Inherits the pane's own radius, so the clip follows the real corners.
		expect(warp).toContain("border-radius: inherit;");
		expect(warp).toContain("z-index: -1;");
		const frost = css.match(/\.gui-liquid-glass-frost \{([^}]*)\}/)?.[1] ?? "";
		// The frost box stays flush with the pane (`inset: 0`): oversampling it
		// outward tripped a Chromium/Electron compositor bug that clipped the
		// SVG-filtered backdrop to the axis-aligned rect instead of the pill's
		// rounded corners. The oversampling inset now only sizes the warp map
		// in the runtime (asserted on LIB below), and the frost radius stays
		// concentric with the pane.
		expect(frost).toContain("inset: 0;");
		expect(frost).toContain("border-radius: inherit;");
		const src = read(LIB);
		expect(src).toContain("--gui-liquid-glass-inset");
		expect(src).toContain('document.createElement("span")');
	});

	test("a hidden pane is filtered once it has a size", () => {
		const src = read(LIB);
		// The filter is created lazily inside the resize path, not at attach.
		expect(src).toContain("if (width < 2 || height < 2) return;");
		expect(src).toContain("observeResize(");
		expect(read("packages/client/ui-primitives/src/client/shared-resize.ts")).toContain("new ResizeObserver");
	});
});
