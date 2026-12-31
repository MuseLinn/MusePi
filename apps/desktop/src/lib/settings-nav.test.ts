// SettingsNav imports icon components that build DOM nodes at module scope, so
// the shim must precede it (same reason the other component tests do this).
import "../../test/happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { navGroups } from "../plugins/settings-shell/SettingsNav";
import { DEFAULT_SECTION, resolveActiveSection, SECTION_ALIAS, splitSettingsTarget } from "./settings-nav";

/** The nav ids the pane really exposes, read from the same `navGroups` the
 *  sidebar renders. A hand-copied list drifted from the real nav — it still
 *  carried ids that had become aliases (sessions / memory / suggestions / mcp)
 *  — so the "every alias lands on a real page" check was testing a fiction.
 *
 *  `navGroups` takes extension tabs, which need a daemon; none is registered
 *  here, so this reflects the built-in rows. */
function navIds(): Set<string> {
	const ids = new Set<string>();
	for (const group of navGroups([], { contributionsKnown: false })) {
		for (const item of group.items) ids.add(item.id);
	}
	return ids;
}

const NAV_IDS = navIds();

describe("resolveActiveSection", () => {
	it("passes through a nav id unchanged", () => {
		for (const id of NAV_IDS) {
			expect(resolveActiveSection(id, NAV_IDS)).toBe(id);
		}
	});

	it("resolves capability aliases to the page that renders them", () => {
		// Regression: 添加供应商 opened settings on `providers`, which has no
		// content branch → blank pane until the user clicked a nav row.
		expect(resolveActiveSection("providers", NAV_IDS)).toBe("model");
		// 0.5.1: 设置侧「插件」独立 tab 已摘除（插件列表归一级能力中心），
		// "plugins" 成为能力别名，存量深链落到「扩展与诊断」控制中心。
		expect(resolveActiveSection("plugins", NAV_IDS)).toBe("skills");
		// MCP servers and connectors were unified into the Extensions & Plugins
		// hub (`skills`): the retired page id must land there rather than
		// falling back to the default.
		expect(resolveActiveSection("mcp", NAV_IDS)).toBe("skills");
		// Every alias must land on a real page.
		for (const target of Object.values(SECTION_ALIAS)) {
			expect(NAV_IDS.has(target)).toBe(true);
		}
	});

	it("falls back to the default for a DOM event handed in by an event prop", () => {
		// Regression: `onSettings={openSettings}` / `onClick={onOpenSettings}`
		// passed a MouseEvent, which was stored as the section verbatim and
		// matched no render branch.
		const fakeEvent = { type: "click", target: null, nativeEvent: {} };
		expect(resolveActiveSection(fakeEvent, NAV_IDS)).toBe(DEFAULT_SECTION);
		expect(resolveActiveSection(new Event("click"), NAV_IDS)).toBe(DEFAULT_SECTION);
	});

	it("falls back to the default for non-strings and empty input", () => {
		expect(resolveActiveSection(undefined, NAV_IDS)).toBe(DEFAULT_SECTION);
		expect(resolveActiveSection(null, NAV_IDS)).toBe(DEFAULT_SECTION);
		expect(resolveActiveSection(42, NAV_IDS)).toBe(DEFAULT_SECTION);
		expect(resolveActiveSection("", NAV_IDS)).toBe(DEFAULT_SECTION);
	});

	it("falls back to the default for a retired or unknown section id", () => {
		expect(resolveActiveSection("no-such-section", NAV_IDS)).toBe(DEFAULT_SECTION);
		// An id that exists in the type union but was removed from the nav.
		expect(resolveActiveSection("voice", new Set(["appearance"]))).toBe(DEFAULT_SECTION);
	});

	it("accepts extension tab ids on the prefix, even before they resolve", () => {
		// Extension tabs are mounted by the daemon asynchronously; an `ext:` id
		// must survive the round trip that happens before navGroups sees it.
		expect(resolveActiveSection("ext:demo.page", NAV_IDS)).toBe("ext:demo.page");
		expect(resolveActiveSection("ext:demo.page", new Set())).toBe("ext:demo.page");
	});
});

describe("navGroups", () => {
	it("keeps every built-in page in exactly one of the four consolidated groups", () => {
		const groups = navGroups([], { contributionsKnown: false });
		expect(groups.map(group => group.id)).toEqual(["basic", "conversation", "workspace", "system"]);
		const ids = groups.flatMap(group => group.items.map(item => item.id));
		expect(new Set(ids).size).toBe(ids.length);
		expect(groups.find(group => group.id === "basic")?.items.map(item => item.id)).toEqual([
			"overview",
			"general",
			"appearance",
			"notifications",
			"pet",
			"shortcuts",
		]);
		expect(groups.find(group => group.id === "conversation")?.items.map(item => item.id)).toContain("model");
		expect(groups.find(group => group.id === "conversation")?.items.map(item => item.id)).toContain("session-memory");
		expect(groups.find(group => group.id === "basic")?.items.map(item => item.id)).not.toContain("model");
		expect(groups.find(group => group.id === "workspace")?.items.map(item => item.id)).toContain("skills");
		expect(groups.find(group => group.id === "system")?.items.map(item => item.id)).toContain("git");
		expect(groups.find(group => group.id === "system")?.items.map(item => item.id)).toContain("usage");
	});

	it("appends a new extension page to Workspace & Capabilities, not the second group", () => {
		const groups = navGroups([{ id: "widgets", label: "Widgets" }], { contributionsKnown: false });
		expect(groups.find(group => group.id === "conversation")?.items.some(item => item.id === "ext:widgets")).toBe(
			false,
		);
		expect(groups.find(group => group.id === "workspace")?.items.some(item => item.id === "ext:widgets")).toBe(true);
	});
});

describe("splitSettingsTarget", () => {
	it("passes plain section ids through unchanged", () => {
		expect(splitSettingsTarget("session-memory")).toEqual({ section: "session-memory" });
		expect(splitSettingsTarget("model")).toEqual({ section: "model" });
		expect(splitSettingsTarget("")).toEqual({});
		expect(splitSettingsTarget(undefined)).toEqual({});
	});

	it("splits an optional in-page group after the colon", () => {
		expect(splitSettingsTarget("session-memory:memory")).toEqual({
			section: "session-memory",
			group: "memory",
		});
		expect(splitSettingsTarget("session-memory:prompts")).toEqual({
			section: "session-memory",
			group: "prompts",
		});
		expect(splitSettingsTarget("session-memory:")).toEqual({ section: "session-memory" });
	});

	it("preserves extension section ids whose colon is part of the id", () => {
		expect(splitSettingsTarget("ext:demo.page")).toEqual({ section: "ext:demo.page" });
	});
});
