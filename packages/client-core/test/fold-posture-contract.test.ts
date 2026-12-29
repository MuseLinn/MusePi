import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const foldCssPath = resolve(import.meta.dir, "../src/styles/fold-posture.css");
const css = readFileSync(foldCssPath, "utf8");

describe("fold-posture.css contract", () => {
	test("anchors pending approval cards clear of horizontal and vertical hinges", () => {
		expect(css).toContain('[data-harmony-fold="half"] .sh-app .sh-approval');
		expect(css).toContain("bottom: 12px;");
		expect(css).toContain("top: auto;");
		expect(css).toContain('[data-harmony-fold="half"][data-harmony-crease="vertical"] .sh-app .sh-approval');
		expect(css).toContain("right: 12px;");
	});

	test("uses shared spatial motion token without raw cubic-bezier or transition: all", () => {
		expect(css).toContain("var(--motion-spatial-default)");
		expect(css).not.toMatch(/cubic-bezier\s*\(/);
		expect(css).not.toMatch(/transition\s*:\s*all\b/);
	});

	test("disables posture transitions for both reduced motion and gui-motion-off", () => {
		expect(css).toContain("@media (prefers-reduced-motion: reduce)");
		expect(css).toContain(":root.gui-motion-off");
		expect(css.match(/transition:\s*none;/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
	});
});
