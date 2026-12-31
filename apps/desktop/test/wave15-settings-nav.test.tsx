import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resolveActiveSection, SECTION_ALIAS } from "../src/lib/settings-nav";
import { searchBilingualSettings } from "../src/plugins/settings-shell/search-agent";
import { navGroups, SettingsNav } from "../src/plugins/settings-shell/SettingsNav";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
});

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	localStorage.clear();
	setLocale(previousLocale);
});

function mount(node: React.ReactNode): { root: Root; host: HTMLDivElement } {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
	return { root, host };
}

describe("Wave-15 Stream 15C: 4-group consolidated SettingsNav", () => {
	it("organizes all 30 built-in routes into 4 bilingual cross-platform groups with zero lost routes", () => {
		setLocale("zh-CN");
		const zhGroups = navGroups([], { contributionsKnown: false });
		expect(zhGroups.map(g => g.id)).toEqual(["basic", "conversation", "workspace", "system"]);
		expect(zhGroups.map(g => g.title)).toEqual(["基础与外观", "对话与模型", "工作区与能力", "账户与系统"]);

		setLocale("en-US");
		const enGroups = navGroups([], { contributionsKnown: false });
		expect(enGroups.map(g => g.title)).toEqual([
			"Basics & Appearance",
			"Chat & Models",
			"Workspace & Capabilities",
			"Account & System",
		]);

		const allItems = enGroups.flatMap(g => g.items);
		const allIds = new Set(allItems.map(i => i.id));
		expect(allIds.size).toBe(29);
		expect(allItems.length).toBe(29);

		// Every live capability alias resolves to a live page in the 4-group nav.
		// `mcp` aliases to retired `connectors`, which `app.tsx` redirects to Capability Center → Plugins.
		for (const [alias, target] of Object.entries(SECTION_ALIAS)) {
			if (target === "connectors") continue;
			expect(resolveActiveSection(alias, allIds)).toBe(target);
		}

		// Extension pages append into Workspace & Capabilities.
		const withExt = navGroups([{ id: "custom.panel", label: "Custom Panel" }], { contributionsKnown: false });
		expect(withExt.find(g => g.id === "workspace")?.items.some(i => i.id === "ext:custom.panel")).toBe(true);
	});

	it("renders 4 rounded group cards, folds low-frequency pages behind collapsible disclosure, and auto-expands on deep link", () => {
		const selected: string[] = [];
		const { root, host } = mount(
			<SettingsNav
				extTabs={[]}
				contributionsKnown={false}
				activeSection="overview"
				onSelect={id => selected.push(String(id))}
				onBack={() => {}}
				query=""
				onQueryChange={() => {}}
			/>,
		);

		const groupSections = host.querySelectorAll("[data-settings-nav-group]");
		expect(groupSections.length).toBe(4);
		expect(host.querySelectorAll("[data-settings-nav-group] .gui-settings-nav-card").length).toBe(4);
		expect(host.querySelectorAll("[data-settings-nav-group] .gui-settings-nav").length).toBe(21);

		const disclosureBtn = host.querySelector<HTMLButtonElement>(".gui-settings-nav-disclosure-btn");
		expect(disclosureBtn !== null).toBe(true);
		expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(disclosureBtn?.textContent).toContain("更多高级设置");
		expect(disclosureBtn?.textContent).toContain("8");
		const reveal = host.querySelector<HTMLDivElement>("#gui-settings-advanced-list > .gui-collapse");
		expect(reveal !== null).toBe(true);
		expect(reveal?.classList.contains("gui-collapse--open")).toBe(false);
		expect(reveal?.getAttribute("aria-hidden")).toBe("true");
		expect(reveal?.hasAttribute("inert")).toBe(true);

		// Expand disclosure -> opens the shared Reveal track and exposes all 8 advanced routes.
		act(() => disclosureBtn?.click());
		expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(reveal?.classList.contains("gui-collapse--open")).toBe(true);
		expect(reveal?.getAttribute("aria-hidden")).toBe("false");
		expect(reveal?.hasAttribute("inert")).toBe(false);
		const hooksBtn = host.querySelector<HTMLButtonElement>('[data-settings-nav-id="hooks"]');
		expect(hooksBtn !== null).toBe(true);
		act(() => hooksBtn?.click());
		expect(selected).toContain("hooks");

		// Collapse again and deep-link directly to an advanced section (`migration`): auto-expands & highlights!
		act(() => disclosureBtn?.click());
		expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(reveal?.classList.contains("gui-collapse--open")).toBe(false);
		expect(reveal?.getAttribute("aria-hidden")).toBe("true");
		act(() => {
			root.render(
				<SettingsNav
					extTabs={[]}
					contributionsKnown={false}
					activeSection="migration"
					onSelect={id => selected.push(String(id))}
					onBack={() => {}}
					query=""
					onQueryChange={() => {}}
				/>,
			);
		});
		expect(disclosureBtn?.getAttribute("aria-expanded")).toBe("true");
		const activeMigration = host.querySelector<HTMLButtonElement>('[data-settings-nav-id="migration"]');
		expect(activeMigration !== null).toBe(true);
		expect(activeMigration?.classList.contains("gui-settings-nav--active")).toBe(true);
		expect(activeMigration?.getAttribute("data-thumb-active")).toBe("");
	});

	it("surfaces advanced routes directly during live search and preserves bilingual search-agent rankings", () => {
		const { host } = mount(
			<SettingsNav
				extTabs={[]}
				contributionsKnown={false}
				activeSection="overview"
				onSelect={() => {}}
				onBack={() => {}}
				query="数据迁移"
				onQueryChange={() => {}}
			/>,
		);

		// Disclosure folds away during active search while the matching advanced item surfaces inside its owning group.
		expect(host.querySelector("[data-settings-advanced-group]") === null).toBe(true);
		const migrationRow = host.querySelector<HTMLButtonElement>('[data-settings-nav-id="migration"]');
		expect(migrationRow !== null).toBe(true);
		expect(migrationRow?.closest('[data-settings-nav-group="system"]') !== null).toBe(true);

		// Cross-platform bilingual terms remain discoverable in search-agent.ts.
		expect(searchBilingualSettings("服务商管理")[0]?.section).toBe("model");
		expect(searchBilingualSettings("账户与系统").some(hit => hit.section === "git" || hit.section === "usage")).toBe(
			true,
		);
	});

	it("toggles the inline AI assistant card via the compact search capsule AI trigger and supports quick prompt chips", () => {
		function Harness() {
			const [query, setQuery] = useState("");
			return (
				<SettingsNav
					extTabs={[]}
					contributionsKnown={false}
					activeSection="overview"
					onSelect={() => {}}
					onBack={() => {}}
					query={query}
					onQueryChange={setQuery}
				/>
			);
		}
		const { host } = mount(<Harness />);

		const aiTrigger = host.querySelector<HTMLButtonElement>("[data-settings-ai-trigger]");
		expect(aiTrigger !== null).toBe(true);
		expect(aiTrigger?.getAttribute("aria-pressed")).toBe("false");
		expect(host.querySelector("[data-settings-ai-hint]") === null).toBe(true);

		act(() => aiTrigger?.click());
		expect(aiTrigger?.getAttribute("aria-pressed")).toBe("true");
		expect(host.querySelector("[data-settings-ai-hint]") !== null).toBe(true);
		expect(host.querySelector("[data-settings-agent-model-trigger]") !== null).toBe(true);

		const chips = host.querySelectorAll<HTMLButtonElement>("[data-settings-ai-chips] button");
		expect(chips.length).toBe(3);
		act(() => chips[0]?.click());
		const input = host.querySelector<HTMLInputElement>(".gui-settings-search input");
		expect(input?.value).toBe("切换深色模式");
	});

	it("docks onboarding, getting started, and what's new in a compact footer strip without breaking events", () => {
		const fired: string[] = [];
		const onOnboarding = (): void => {
			fired.push("onboarding");
		};
		const onGettingStarted = (): void => {
			fired.push("getting-started");
		};
		const onAnnouncement = (): void => {
			fired.push("announcement");
		};
		window.addEventListener("musepi-open-onboarding", onOnboarding);
		window.addEventListener("musepi-getting-started-show", onGettingStarted);
		window.addEventListener("musepi-open-announcement", onAnnouncement);
		try {
			const { host } = mount(
				<SettingsNav
					extTabs={[]}
					contributionsKnown={false}
					activeSection="overview"
					onSelect={() => {}}
					onBack={() => {}}
					query=""
					onQueryChange={() => {}}
				/>,
			);
			const footer = host.querySelector("[data-settings-footer-strip]");
			expect(footer !== null).toBe(true);
			const btns = [...(footer?.querySelectorAll<HTMLButtonElement>(".gui-settings-footer-btn") ?? [])];
			expect(btns.length).toBe(3);
			for (const btn of btns) act(() => btn.click());
			expect(fired).toEqual(["onboarding", "getting-started", "announcement"]);
		} finally {
			window.removeEventListener("musepi-open-onboarding", onOnboarding);
			window.removeEventListener("musepi-getting-started-show", onGettingStarted);
			window.removeEventListener("musepi-open-announcement", onAnnouncement);
		}
	});

	it("keeps gui-settings.css dieted, token-compliant, and safe for useSlidingThumb geometry", () => {
		const cssPath = path.resolve(import.meta.dir, "../src/styles/gui-settings.css");
		const css = fs.readFileSync(cssPath, "utf8");
		// Dead legacy blocks removed.
		expect(css).not.toContain(".gui-login-panel");
		expect(css).not.toContain(".gui-model-picker-head");
		expect(css).not.toContain(".gui-kbd-table");
		expect(css).not.toContain(".gui-toolbar-drag");
		// New Wave-15 nav card & compact footer rules present with focus-visible support.
		expect(css).toContain(".gui-settings-nav-card");
		expect(css).toContain(".gui-settings-ai-trigger:focus-visible");
		expect(css).toContain(".gui-settings-footer-strip");
		expect(css).toContain(".gui-settings-nav-disclosure-body");
		expect(css).not.toContain(".gui-settings-nav-disclosure-panel");
	});
});
