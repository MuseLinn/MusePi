import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import { collectCoreClassTokens, splitDesktopCss } from "../scripts/split-desktop-css";

const tokens = {
	exact: new Set(["gui-chat-head", "gui-shell", "gui-main", "gui-motion-off", "gui-btn"]),
	prefixes: ["gui-pane-", "tr-"],
};

describe("splitDesktopCss", () => {
	it("keeps global rules, @keyframes, @property, and core selectors in coreCss", () => {
		const css = [
			":root{--a:1}",
			'@property --x{syntax:"<angle>";initial-value:0deg;inherits:false}',
			"@keyframes spin{to{transform:rotate(360deg)}}",
			".gui-chat-head{display:flex}",
			".gui-pane-side{width:240px}",
			".tr-row{display:grid}",
			".gui-plugin-card{padding:8px}",
			".sh-connect-hero{gap:12px}",
		].join("");
		const res = splitDesktopCss(css, tokens);
		expect(res.coreCss).toContain(":root{--a:1}");
		expect(res.coreCss).toContain("@property --x");
		expect(res.coreCss).toContain("@keyframes spin");
		expect(res.coreCss).toContain(".gui-chat-head{display:flex}");
		expect(res.coreCss).toContain(".gui-pane-side{width:240px}");
		expect(res.coreCss).toContain(".tr-row{display:grid}");
		expect(res.coreCss).not.toContain(".gui-plugin-card");
		expect(res.coreCss).not.toContain(".sh-connect-hero");
		expect(res.deferredCss).toContain(".gui-plugin-card{padding:8px}");
		expect(res.deferredCss).toContain(".sh-connect-hero{gap:12px}");
	});

	it("keeps comma-separated rules in core if any selector matches core", () => {
		const css = ".gui-plugin-card,.gui-chat-head{border:0}.gui-plugin-a,.gui-plugin-b{margin:0}";
		const res = splitDesktopCss(css, tokens);
		expect(res.coreCss).toContain(".gui-plugin-card,.gui-chat-head{border:0}");
		expect(res.deferredCss).toContain(".gui-plugin-a,.gui-plugin-b{margin:0}");
	});

	it("splits @media blocks cleanly without dropping responsive rules", () => {
		const css = "@media (max-width:720px){.gui-chat-head{padding:4px}.gui-settings-grid{grid-template-columns:1fr}}";
		const res = splitDesktopCss(css, tokens);
		expect(res.coreCss).toBe("@media (max-width:720px){.gui-chat-head{padding:4px}}");
		expect(res.deferredCss).toBe("@media (max-width:720px){.gui-settings-grid{grid-template-columns:1fr}}");
	});

	it("retains cold-boot ConnectionManager classes in core tokens", () => {
		const repoRoot = path.resolve(import.meta.dir, "../../..");
		const collected = collectCoreClassTokens(repoRoot);
		for (const cls of ["gui-conn", "gui-conn-head", "gui-conn-list", "gui-conn-row", "gui-error"]) {
			expect(collected.exact.has(cls)).toBe(true);
		}
		expect(collected.exact.has("gui-plugin-card")).toBe(false);
	});
});
