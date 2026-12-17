import "./happy-dom-shim"; // MUST be first: the layout graph touches DOM globals at evaluation time.
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import type { SessionTabRow } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * W438 — topbar destination contract.
 *
 * The recent-sessions switcher / session title / session tab strip are the
 * Sessions destination's chrome. The bot lane keeps only its bot strip (no
 * workbench switcher); a page destination (board, task center, capability,
 * PR board, artifacts, notifications, plugin pages) leaves the centre bare
 * because its own workspace header lives in the page card. The command
 * capsule seats in the leading window cluster beside the history arrows.
 */

const rpc = {
	request: async () => ({}),
	addEventListener: () => () => {},
} as never;

const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "C:/Projects/MusePi Projects");

const plainTabs = (): SessionTabRow[] => [
	{ id: "s1", label: "会话甲", working: false, unread: false },
	{ id: "s2", label: "会话乙", working: false, unread: false },
];

const botTabs = (): SessionTabRow[] => [
	{
		id: "b1",
		label: "鲸娘",
		working: false,
		unread: false,
		bot: { tint: "#4c8dff", face: <span className="stub-face" /> },
	},
	{
		id: "b2",
		label: "砥柱",
		working: false,
		unread: false,
		bot: { tint: "#e0688a", face: <span className="stub-face" /> },
	},
];

const roots: Root[] = [];

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.length = 0;
	document.body.innerHTML = "";
});

async function mountHeader(overrides: Record<string, unknown> = {}, searches = { count: 0 }): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(
			<GuiHeader
				store={store}
				rpc={rpc}
				sideCollapsed={false}
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				onOpenSearch={() => {
					searches.count += 1;
				}}
				onGoBack={() => {}}
				onGoForward={() => {}}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project={null}
				onAddProject={() => {}}
				sessions={[{ id: "s0", label: "早前会话", timestamp: 1 }]}
				onSelectSession={() => {}}
				onRenameSession={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				tabs={plainTabs()}
				onSelectTab={() => {}}
				onKeepOpenTab={() => {}}
				onCloseTab={() => {}}
				onCloseOtherTabs={() => {}}
				onArchiveTab={() => {}}
				onExportSession={async () => true}
				onOpenMiniChat={() => {}}
				onReorderTabs={() => {}}
				instanceControl={<button type="button" data-header-trigger="instance" />}
				{...overrides}
			/>,
		);
	});
	return host;
}

const count = (host: ParentNode, selector: string): number => host.querySelectorAll(selector).length;

describe("topbar session chrome by destination", () => {
	it("shows the recent-sessions switcher and tab strip on the Sessions destination", async () => {
		const host = await mountHeader();
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(1);
		expect(count(host, ".gui-session-tabs")).toBe(1);
		expect(count(host, ".gui-session-tabs--bot")).toBe(0);
		expect(count(host, ".gui-session-tab")).toBe(2);
		expect(count(host, '[data-header-trigger="titleMenu"]')).toBe(1);
		// The switcher trigger is the chat-thread button outside the strip.
		expect(host.querySelector(".gui-session-tabs [data-header-trigger='switcher']") === null).toBe(true);
	});

	it("shows the title switcher when the Sessions destination has no tabs", async () => {
		const host = await mountHeader({ tabs: [] });
		expect(count(host, ".gui-header-title-btn")).toBe(1);
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(1);
		expect(host.querySelector(".gui-header-title-btn")?.getAttribute("aria-label")).toBe(t("general.recentSessions"));
	});

	it("bot lane with tabs renders only the bot strip — no recent-sessions switcher", async () => {
		const host = await mountHeader({ botLane: true, tabs: botTabs() });
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(0);
		expect(count(host, ".gui-session-tabs")).toBe(1);
		expect(count(host, ".gui-session-tabs--bot")).toBe(1);
		expect(count(host, ".gui-session-tab")).toBe(2);
		// Each bot tab row carries the bot's face and name (not a title).
		const rows = [...host.querySelectorAll<HTMLElement>(".gui-session-tab")];
		expect(rows.map(row => row.querySelector(".gui-session-tab-label")?.textContent)).toEqual(["鲸娘", "砥柱"]);
		expect(rows.every(row => row.querySelector(".gui-session-tab-face .stub-face") !== null)).toBe(true);
		expect(rows.every(row => row.hasAttribute("data-bot-tab"))).toBe(true);
		// Bot lane keeps its read-only title menu.
		expect(count(host, '[data-header-trigger="titleMenu"]')).toBe(1);
		// The switcher popup itself is not mounted either.
		expect(host.querySelector(".gui-header-title-menu") === null).toBe(true);
	});

	it("a bot chat outside the bot lane still renders its avatar+name identity, not the title", async () => {
		const identity: ReactNode = (
			<span className="gui-header-bot-id">
				<span className="stub-avatar" />
				<span>鲸娘</span>
			</span>
		);
		const host = await mountHeader({ tabs: [], sessionLabel: "帮我清理缓存", botIdentity: identity });
		expect(host.querySelector(".gui-header-bot-id")?.textContent).toContain("鲸娘");
		expect(host.querySelector(".stub-avatar") !== null).toBe(true);
		expect(host.querySelector(".gui-header-title-btn")?.textContent ?? "").not.toContain("帮我清理缓存");
	});

	it("bot lane without tabs shows the minimal identity with no switcher", async () => {
		const identity: ReactNode = (
			<span className="gui-header-bot-id">
				<span className="stub-avatar" />
				<span>鲸娘</span>
			</span>
		);
		const host = await mountHeader({ botLane: true, tabs: [], botIdentity: identity });
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(0);
		expect(count(host, ".gui-session-tabs")).toBe(0);
		expect(count(host, '[data-header-trigger="titleMenu"]')).toBe(0);
		expect(host.querySelector(".gui-header-bot-id")?.textContent).toContain("鲸娘");
	});

	it("page destinations render no session title, switcher, tabs or title menu", async () => {
		const host = await mountHeader({ pageDestination: true, tabs: plainTabs() });
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(0);
		expect(count(host, ".gui-header-title-btn")).toBe(0);
		expect(count(host, ".gui-session-tabs")).toBe(0);
		expect(count(host, ".gui-session-tab")).toBe(0);
		expect(count(host, '[data-header-trigger="titleMenu"]')).toBe(0);
		expect(host.querySelector(".gui-header-title")?.textContent?.trim() ?? "").toBe("");
		// Window-level controls stay.
		expect(count(host, ".gui-header-menu")).toBe(1);
		expect(count(host, ".ml-auto")).toBe(1);
	});

	it("page destinations also hide the no-tab title switcher", async () => {
		const host = await mountHeader({ pageDestination: true, tabs: [] });
		expect(count(host, ".gui-header-title")).toBe(0);
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(0);
	});

	it("settings keeps its section slot and hides session chrome", async () => {
		const host = await mountHeader({ settingsActive: true, tabs: plainTabs() });
		expect(count(host, "#gui-settings-header-title-slot")).toBe(1);
		expect(count(host, '[data-header-trigger="switcher"]')).toBe(0);
		expect(count(host, ".gui-session-tabs")).toBe(0);
	});
});

describe("leading cluster spacer state", () => {
	const sideVar = (host: ParentNode): string =>
		host.querySelector<HTMLElement>(".gui-header")?.style.getPropertyValue("--gui-side-w-visible") ?? "";

	it("subtracts the open sidebar slot from the spacer only when it is docked in flow", async () => {
		const open = await mountHeader();
		expect(sideVar(open)).toBe("var(--gui-side-w)");
	});

	it("treats the narrow drawer and a folded sidebar as out of flow", async () => {
		const drawer = await mountHeader({ sidebarDocked: false });
		expect(sideVar(drawer)).toBe("0px");
	});

	it("defaults to no sidebar slot when the destination has no panel", async () => {
		const noPanel = await mountHeader({ panelAvailable: false });
		expect(sideVar(noPanel)).toBe("0px");
	});
});

describe("leading cluster carries the command capsule", () => {
	it("seats the capsule in the fixed leading cluster after the instance pill and opens search", async () => {
		const searches = { count: 0 };
		const host = await mountHeader({}, searches);
		const cluster = host.querySelector<HTMLElement>(".gui-header-menu");
		const instance = host.querySelector<HTMLElement>('[data-header-trigger="instance"]');
		const capsule = host.querySelector<HTMLButtonElement>('[data-header-trigger="command"]');
		expect(capsule).toBeTruthy();
		expect(cluster?.contains(capsule)).toBe(true);
		expect(
			instance && capsule && (instance.compareDocumentPosition(capsule) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
		).toBe(true);
		// Exactly one capsule in the header; the centre row no longer carries it.
		expect(count(host, '[data-header-trigger="command"]')).toBe(1);
		expect(host.querySelector(".gui-header > [data-header-trigger='command']") === null).toBe(true);
		await act(async () => capsule?.click());
		expect(searches.count).toBe(1);
	});

	it("keeps the capsule on a page destination where the centre row is bare", async () => {
		const host = await mountHeader({ pageDestination: true, tabs: plainTabs() });
		expect(count(host, ".gui-header-menu [data-header-trigger='command']")).toBe(1);
		expect(count(host, ".gui-session-tabs")).toBe(0);
		expect(count(host, ".gui-header-title")).toBe(0);
	});
});
