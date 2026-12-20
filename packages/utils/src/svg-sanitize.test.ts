import { describe, expect, test } from "bun:test";
import {
	SVG_MAX_BYTES_SINGLE,
	SVG_MAX_DIMENSION,
	type SvgSanitizeError,
	sanitizeSvg,
	sanitizeWallpaperSvg,
	svgDataUrl,
	svgSanitizeMessage,
} from "./svg-sanitize";

const VALID = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#88cc99"/><stop offset="1" stop-color="#224433"/></linearGradient></defs>
  <g id="body"><circle cx="128" cy="128" r="96" fill="url(#g)"/><path d="M70 160 Q128 190 186 160" fill="none" stroke="#111" stroke-width="8" stroke-linecap="round"/></g>
  <text x="128" y="230" text-anchor="middle" font-size="18">&lt;Moss&gt;</text>
</svg>`;

function sanitizeError(svg: string, options?: Parameters<typeof sanitizeSvg>[1]): string | null {
	const res = sanitizeSvg(svg, options);
	return res.ok ? null : res.error;
}

describe("sanitizeSvg", () => {
	test("accepts a normal SVG and preserves its geometry", () => {
		const res = sanitizeSvg(VALID);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.width).toBe(256);
		expect(res.height).toBe(256);
		expect(res.viewBox).toEqual({ x: 0, y: 0, width: 256, height: 256 });
		expect(res.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
		expect(res.svg).toContain("<linearGradient");
		expect(res.svg).toContain('fill="url(#g)"');
		expect(res.svg).toContain("&lt;Moss&gt;");
		expect(res.svg).not.toContain("<?xml");
		expect(res.elements).toBeGreaterThanOrEqual(7);
	});

	test("derives size from viewBox when width/height are absent", () => {
		const res = sanitizeSvg(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 256"><rect width="512" height="256"/></svg>',
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.width).toBe(512);
		expect(res.height).toBe(256);
		expect(res.svg).toContain('width="512"');
		expect(res.svg).toContain('height="256"');
	});

	test("rejects scripts, event handlers, foreignObject, iframes and style elements", () => {
		const cases: Array<[string, SvgSanitizeError]> = [
			['<svg width="10" height="10"><script>alert(1)</script></svg>', "forbidden-element"],
			['<svg width="10" height="10" onload="alert(1)"></svg>', "forbidden-attribute"],
			['<svg width="10" height="10"><rect width="5" height="5" onmouseover="x()"/></svg>', "forbidden-attribute"],
			['<svg width="10" height="10"><foreignObject><div>hi</div></foreignObject></svg>', "forbidden-element"],
			['<svg width="10" height="10"><iframe src="https://x.test"/></svg>', "forbidden-element"],
			['<svg width="10" height="10"><style>circle{fill:red}</style><circle r="2"/></svg>', "forbidden-element"],
			['<svg width="10" height="10"><image href="https://x.test/a.png"/></svg>', "forbidden-element"],
		];
		for (const [svg, error] of cases) {
			const res = sanitizeSvg(svg);
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.error).toBe(error);
		}
	});

	test("rejects external references, javascript: and CSS url()/@import", () => {
		const cases: Array<[string, SvgSanitizeError]> = [
			['<svg width="10" height="10"><use href="https://evil.test/a.svg#x"/></svg>', "external-reference"],
			['<svg width="10" height="10"><use xlink:href="//evil.test/a.svg#x"/></svg>', "external-reference"],
			['<svg width="10" height="10"><rect fill="url(https://evil.test/a.svg#g)"/></svg>', "external-reference"],
			['<svg width="10" height="10"><rect style="fill:url(#g)"/></svg>', "external-reference"],
			[
				'<svg width="10" height="10"><rect style="background:url(https://evil.test/a)"/></svg>',
				"external-reference",
			],
			['<svg width="10" height="10"><text style="color:expression(alert(1))">x</text></svg>', "forbidden-attribute"],
			['<svg width="10" height="10"><a href="javascript:alert(1)"/></svg>', "forbidden-element"],
			['<svg width="10" height="10"><rect fill="javascript:alert(1)"/></svg>', "external-reference"],
		];
		for (const [svg, error] of cases) {
			const res = sanitizeSvg(svg);
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.error).toBe(error);
		}
		// Same-document use is preserved (with a namespace declaration added).
		const local = sanitizeSvg(
			'<svg width="10" height="10"><defs><circle id="c" r="2"/></defs><use href="#c"/></svg>',
		);
		expect(local.ok).toBe(true);
		if (local.ok) expect(local.svg).toContain('href="#c"');
	});

	test("rejects DOCTYPE/entity declarations, non-SVG files and malformed XML", () => {
		expect(
			sanitizeSvg('<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg width="10" height="10"/>'),
		).toMatchObject({
			ok: false,
			error: "invalid-xml",
		});
		expect(sanitizeError("not an svg at all")).toBe("not-svg");
		expect(sanitizeError("<html><body>hi</body></html>")).toBe("not-svg");
		expect(sanitizeError('<svg width="10" height="10"><rect></svg>')).toBe("invalid-xml");
		expect(sanitizeError('<svg width="10" height="10"></svg><svg width="10" height="10"/>')).toBe("invalid-xml");
	});

	test("enforces 512KB input cap, 2048 dimension cap, element and path budgets", () => {
		const huge = `<svg width="10" height="10">${" ".repeat(SVG_MAX_BYTES_SINGLE + 1)}</svg>`;
		expect(sanitizeError(huge)).toBe("too-large");
		expect(sanitizeError(`<svg width="${SVG_MAX_DIMENSION + 1}" height="10"/>`)).toBe("invalid-dimensions");
		expect(sanitizeError('<svg width="10" height="10" viewBox="0 0 4096 10"/>')).toBe("invalid-dimensions");
		expect(sanitizeSvg('<svg width="10" height="10"/>').ok).toBe(true);
		expect(sanitizeSvg('<svg viewBox="0 0 10 10"/>').ok).toBe(true);
		expect(sanitizeError("<svg><rect/></svg>")).toBe("invalid-dimensions");
		const many = `<svg width="10" height="10">${"<rect/>".repeat(20)}</svg>`;
		expect(sanitizeError(many, { maxElements: 10 })).toBe("too-many-elements");
		expect(
			sanitizeError('<svg width="10" height="10"><path d="M0 0 L1 1 L2 2 L3 3"/></svg>', { maxPathCommands: 3 }),
		).toBe("too-many-path-commands");
	});

	test("strips unknown attributes but keeps safe presentation attributes", () => {
		const res = sanitizeSvg(
			'<svg width="10" height="10" data-foo="bar" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:label="x" fill="#fff"><rect width="5" height="5" rx="1"/></svg>',
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.svg).not.toContain("data-foo");
		expect(res.svg).not.toContain("inkscape");
		expect(res.svg).toContain('fill="#fff"');
		expect(res.svg).toContain('rx="1"');
	});

	test("svgDataUrl produces a decodable base64 data URL and error messages are stable", () => {
		const url = svgDataUrl('<svg width="1" height="1"/>');
		expect(url).toStartWith("data:image/svg+xml;base64,");
		expect(atob(url.slice(url.indexOf(",") + 1))).toBe('<svg width="1" height="1"/>');
		expect(svgSanitizeMessage("forbidden-element")).toContain("forbidden");
	});
});

describe("sanitizeWallpaperSvg", () => {
	test("accepts SVG with CSS @keyframes and prefers-reduced-motion media query", () => {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800">
			<style>
				@keyframes drift { 0% { opacity: 0.4; } 100% { opacity: 0.8; } }
				.glow { animation: drift 8s ease-in-out infinite alternate; }
				@media (prefers-reduced-motion: reduce) { .glow { animation: none; } }
			</style>
			<circle class="glow" cx="600" cy="400" r="200" fill="#d9a441"/>
		</svg>`;
		const res = sanitizeWallpaperSvg(svg);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.svg).toContain("@keyframes drift");
		expect(res.svg).toContain("prefers-reduced-motion: reduce");
	});

	test("rejects unsafe CSS inside <style> and active SVG constructs", () => {
		const cases: Array<[string, SvgSanitizeError]> = [
			[
				'<svg viewBox="0 0 100 100"><style>rect{fill:url(https://evil.test/x.svg)}</style></svg>',
				"forbidden-element",
			],
			['<svg viewBox="0 0 100 100"><style>@import "https://evil.test/x.css";</style></svg>', "forbidden-element"],
			['<svg viewBox="0 0 100 100"><style>/* comment */@import url(x);</style></svg>', "forbidden-element"],
			['<svg viewBox="0 0 100 100"><style>rect{x:expression(alert(1))}</style></svg>', "forbidden-element"],
			['<svg viewBox="0 0 100 100"><style>rect{fill:javascript:alert(1)}</style></svg>', "forbidden-element"],
			['<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>', "forbidden-element"],
			['<svg viewBox="0 0 100 100"><foreignObject><div/></foreignObject></svg>', "forbidden-element"],
			['<svg viewBox="0 0 100 100" onload="alert(1)"></svg>', "forbidden-attribute"],
			['<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 100 100"/>', "invalid-xml"],
		];
		for (const [svg, expected] of cases) {
			const res = sanitizeWallpaperSvg(svg);
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.error).toBe(expected);
		}
		// Default sanitizer still rejects <style>.
		expect(sanitizeSvg('<svg viewBox="0 0 100 100"><style>.a{opacity:1}</style></svg>').ok).toBe(false);
	});
});
