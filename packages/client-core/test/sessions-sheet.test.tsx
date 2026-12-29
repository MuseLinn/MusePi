import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
	bodyNames,
	buildSessionTree,
	filterSessions,
	formatMemberList,
	orphanIdentities,
	SessionContextMenu,
	SessionsSheet,
	suggestedBotName,
} from "../src/components/shell/SessionsSheet";
import { setLocale, t } from "../src/i18n/index.js";
import type { SessionClient } from "../src/lib/client";

// The closing-stage assertions below need a real effect-driven render
// (bun:test has no DOM), so register happy-dom globally for this file.
GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

const SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "s1",
		title: "Session one",
		cwd: "/work",
		messageCount: 3,
		working: false,
		paused: false,
		live: true,
		updatedAt: 1_751_791_200_000,
	},
];

function render(open: boolean): string {
	return renderToStaticMarkup(
		<SessionsSheet
			client={fakeClient()}
			sessions={SESSIONS}
			currentId="s1"
			onSelect={() => {}}
			open={open}
			onClose={() => {}}
		/>,
	);
}

/** Minimal SessionClient stand-in — swipe actions only ever call `rpc`. */
function fakeClient(): SessionClient {
	return {
		rpc: async () => ({ ok: true }),
	} as unknown as SessionClient;
}

describe("SessionsSheet always-mounted close path", () => {
	it("renders the open frosted card and backdrop without a closing marker", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={SESSIONS}
						currentId="s1"
						onSelect={() => {}}
						open
						onClose={() => {}}
					/>,
				);
			});
			expect(document.querySelector(".ss-backdrop")).not.toBeNull();
			expect(document.querySelector(".ss-card")?.className).not.toContain("ss-closing");
			expect(document.querySelector(".ss-card")?.textContent).toContain("Session one");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("portals the fixed sheet out of a filtered header so it uses viewport geometry", async () => {
		const header = document.createElement("header");
		header.style.backdropFilter = "blur(1px)";
		document.body.appendChild(header);
		const root = createRoot(header);
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={SESSIONS}
						currentId="s1"
						onSelect={() => {}}
						open
						onClose={() => {}}
					/>,
				);
			});
			const backdrop = document.querySelector(".ss-backdrop");
			expect(backdrop?.parentElement === document.body).toBe(true);
			expect(header.querySelector(".ss-backdrop")).toBeNull();
		} finally {
			await act(async () => root.unmount());
			header.remove();
		}
	});

	it("closing stage puts ss-closing on the card itself (exit animation wired)", async () => {
		// Regression: the card's className was static, so `.ss-card.ss-closing`
		// never matched and the 280ms ss-card-out animation never ran — the
		// card sat frozen until the fallback timer hid it. The closing class
		// must reach the card element when the open prop flips false.
		const div = document.createElement("div");
		document.body.appendChild(div);
		let root: ReturnType<typeof createRoot> | null = null;
		const renderWith = async (open: boolean): Promise<void> => {
			await act(async () => {
				root?.render(
					createElement(SessionsSheet, {
						client: fakeClient(),
						sessions: SESSIONS,
						currentId: "s1",
						onSelect: () => {},
						open,
						onClose: () => {},
					}),
				);
			});
		};
		try {
			await act(async () => {
				root = createRoot(div);
			});
			await renderWith(true);
			expect(document.querySelector(".ss-card")?.className).not.toContain("ss-closing");
			await renderWith(false);
			const card = document.querySelector(".ss-card");
			expect(card).not.toBeNull();
			expect(card?.className).toContain("ss-closing");
		} finally {
			await act(async () => {
				root?.unmount();
			});
			div.remove();
		}
	});

	it("unmounts fully once closed (hidden stage) — no card in the DOM", () => {
		const html = render(false);
		expect(html).not.toContain("ss-card");
	});

	it("restores focus to the opener after the exit animation", async () => {
		const opener = document.createElement("button");
		document.body.appendChild(opener);
		opener.focus();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const renderWith = async (open: boolean): Promise<void> => {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={SESSIONS}
						currentId="s1"
						onSelect={() => {}}
						open={open}
						onClose={() => {}}
					/>,
				);
			});
		};
		try {
			await renderWith(true);
			expect(document.activeElement).not.toBe(opener);
			await renderWith(false);
			await act(async () => Bun.sleep(320));
			expect(document.activeElement).toBe(opener);
		} finally {
			await act(async () => root.unmount());
			host.remove();
			opener.remove();
		}
	});

	it("claims Escape in capture without notifying keyboard handlers behind the sheet", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		let closeCount = 0;
		let backgroundCount = 0;
		const onBackgroundKey = (): void => {
			backgroundCount++;
		};
		window.addEventListener("keydown", onBackgroundKey);
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={SESSIONS}
						currentId="s1"
						onSelect={() => {}}
						open
						onClose={() => closeCount++}
					/>,
				);
			});
			const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
			await act(async () => {
				document.dispatchEvent(event);
			});

			expect(closeCount).toBe(1);
			expect(backgroundCount).toBe(0);
			expect(event.defaultPrevented).toBe(true);
		} finally {
			window.removeEventListener("keydown", onBackgroundKey);
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("leads a lane row with the bot's name, not the transcript's first line", async () => {
		// A phone has no bot.list: the card is all it gets. Two bots would both
		// read 新会话 if the row only showed the auto title, and the reader could
		// not tell which one they are about to open.
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const sessions: WorkspaceSessionInfo[] = [
			{
				id: "b1",
				title: "整理一下调研结论",
				cwd: "/Users/me/.musepi/agent/bots/marvin",
				messageCount: 4,
				working: false,
				paused: false,
				live: true,
				kind: "bot",
				owner: { kind: "bot", id: "marvin" },
				ownerName: "Marvin",
				updatedAt: 1_751_791_200_000,
			},
		];
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={sessions}
						currentId="b1"
						onSelect={() => {}}
						open
						onClose={() => {}}
					/>,
				);
			});
			const title = document.querySelector(".ss-item-title")?.textContent ?? "";
			const second = document.querySelector(".ss-item-cwd")?.textContent ?? "";
			expect(title).toBe("Marvin");
			// The transcript's own title moves to the second line, where a
			// project row keeps its path — a bot's folder path says nothing.
			expect(second).toBe("整理一下调研结论");
			expect(second.includes("/bots/")).toBe(false);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("keeps draft, host management and settings reachable from an empty mobile directory", async () => {
		window.Capacitor = { isNativePlatform: () => true };
		const actions: string[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={[]}
						currentId={null}
						onSelect={() => {}}
						open
						onClose={() => {}}
						onNewSession={() => actions.push("new")}
						onOpenHosts={() => actions.push("hosts")}
						onOpenSettings={() => actions.push("settings")}
					/>,
				);
			});
			const buttons = [...document.querySelectorAll<HTMLButtonElement>(".ss-footer-action")];
			expect(buttons).toHaveLength(3);
			for (const button of buttons) {
				await act(async () => button.click());
			}
			expect(actions).toEqual(["new", "hosts", "settings"]);
		} finally {
			await act(async () => root.unmount());
			host.remove();
			delete window.Capacitor;
		}
	});

	it("keeps concealed swipe actions inert and out of the Tab order", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={fakeClient()}
						sessions={SESSIONS}
						currentId="s1"
						onSelect={() => {}}
						open
						onClose={() => {}}
					/>,
				);
			});
			const actions = document.querySelector<HTMLElement>(".ss-swipe-actions");
			if (!actions) throw new Error("swipe actions did not render");

			expect(actions.getAttribute("aria-hidden")).toBe("true");
			expect(actions.inert).toBe(true);
			for (const button of Array.from(actions.querySelectorAll("button"))) {
				expect(button.tabIndex).toBe(-1);
			}
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

/**
 * A bot nobody has talked to still has to appear.
 *
 * The directory frame carries sessions, not identities, so a phone cannot see a
 * bot until it speaks — and on a phone the sheet is the only place to find one.
 * The orphan rows fill exactly that gap; a bot that already has a session must
 * not be listed twice.
 */
describe("lane identities without a session", () => {
	const identity = (id: string, kind: "bot" | "group" = "bot") => ({ id, name: id, kind });

	it("keeps only the identities no session row already stands for", () => {
		const sessions: WorkspaceSessionInfo[] = [
			{
				id: "s1",
				title: null,
				cwd: null,
				messageCount: 1,
				working: false,
				paused: false,
				live: true,
				kind: "bot",
				owner: { kind: "bot", id: "spoken" },
				updatedAt: 1,
			},
		];
		expect(orphanIdentities([identity("spoken"), identity("quiet")], sessions)).toEqual([identity("quiet")]);
	});

	it("shows every identity when nothing has run yet", () => {
		expect(orphanIdentities([identity("a"), identity("g", "group")], [])).toEqual([
			identity("a"),
			identity("g", "group"),
		]);
	});

	it("says nothing when the host offers no lane", () => {
		// An older host has no bot.list: an empty list is the honest answer, not
		// a row that would fail when pressed.
		expect(orphanIdentities(undefined, [])).toEqual([]);
		expect(orphanIdentities([], [])).toEqual([]);
	});
});

/**
 * Making a bot from the phone.
 *
 * The reference's app can do it; a peer could otherwise only work with bots
 * that already existed on the desktop. The name is pre-filled so one press is
 * enough — an empty dialog turns a tap into a typing task.
 */
describe("creating a bot from the sheet", () => {
	it("picks a free default name", () => {
		expect(suggestedBotName([])).toBe(t("agents.botsDefaultName"));
		expect(suggestedBotName([t("agents.botsDefaultName")])).toBe(`${t("agents.botsDefaultName")} 2`);
		expect(suggestedBotName([t("agents.botsDefaultName"), `${t("agents.botsDefaultName")} 2`])).toBe(
			`${t("agents.botsDefaultName")} 3`,
		);
	});

	it("names the new bot from the lane's own list", () => {
		// Two bots already called "Bot": the new one must not collide.
		expect(bodyNames([{ id: "a", name: t("agents.botsDefaultName"), kind: "bot" }])).toEqual([
			t("agents.botsDefaultName"),
		]);
		expect(bodyNames(undefined)).toEqual([]);
	});
});

describe("Wave 2 SessionsSheet contracts", () => {
	it("filters sessions by ownerName and avoids hardcoded CJK separators in en-US", () => {
		const botRow: WorkspaceSessionInfo = {
			id: "bot-1",
			title: "Morning check",
			cwd: "/work",
			messageCount: 2,
			working: false,
			paused: false,
			live: true,
			kind: "bot",
			owner: { kind: "bot", id: "marvin" },
			ownerName: "Marvin",
			updatedAt: 1,
		};
		expect(filterSessions([botRow], "marv").map(s => s.id)).toEqual(["bot-1"]);
		setLocale("en-US");
		const enList = formatMemberList(["Alice", "Bob"]);
		expect(enList).not.toContain("、");
		expect(enList).toContain("Alice");
		expect(enList).toContain("Bob");
	});

	it("builds collapsible parent/child trees without hiding orphan parents", () => {
		const parent: WorkspaceSessionInfo = { ...SESSIONS[0]!, id: "parent-1" };
		const child: WorkspaceSessionInfo & { parentId: string } = {
			...SESSIONS[0]!,
			id: "child-1",
			parentId: "parent-1",
		};
		const stray: WorkspaceSessionInfo & { parentId: string } = {
			...SESSIONS[0]!,
			id: "stray-1",
			parentId: "missing-parent",
		};
		const tree = buildSessionTree([parent, child, stray]);
		expect(tree.roots.map(r => r.id)).toEqual(["parent-1", "stray-1"]);
		expect(tree.childrenByParent.get("parent-1")?.map(c => c.id)).toEqual(["child-1"]);
	});

	it("renders identity-aware SessionContextMenu entries for bot, group, and workbench rows", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			const groupSession: WorkspaceSessionInfo = {
				...SESSIONS[0]!,
				id: "grp-1",
				kind: "group",
				owner: { kind: "group", id: "design" },
				ownerName: "Design Room",
			};
			await act(async () => {
				root.render(
					<SessionContextMenu
						session={groupSession}
						pinned={false}
						onClose={() => {}}
						onTogglePin={() => {}}
						onRename={() => {}}
						onFork={() => {}}
						onOpenRoomSettings={() => {}}
						onNewPart={() => {}}
						onDelete={() => {}}
						onDeleteIdentity={() => {}}
					/>,
				);
			});
			expect(document.querySelector('[data-context-action="room-settings"]') === null).toBe(false);
			expect(document.querySelector('[data-context-action="new-part"]') === null).toBe(false);
			expect(document.querySelector('[data-context-action="rename"]') === null).toBe(true);
			expect(document.querySelector('[data-context-action="fork"]') === null).toBe(true);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
