/**
 * Settings search: cross-page results in the nav. Clicking one must hand the
 * page id and the setting key to SettingsView (which opens the page and
 * scrolls to `[data-setting-key]`).
 */
import "./happy-dom-shim"; // MUST be first: installs the DOM globals.
import { afterEach, describe, expect, it, vi } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { STATS_MODE_KEY } from "@musepi/client-ui-composer/src/composer/stats-pills";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { CommandPalette } from "../src/plugins/settings-shell/CommandPalette";
import { SettingsNav } from "../src/plugins/settings-shell/SettingsNav";
import { setFieldValue } from "./input-driver";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
	if (root) act(() => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	setLocale("en-US");
	vi.restoreAllMocks();
});

function mount(query: string, onSelectRow: (section: string, key: string) => void): HTMLDivElement {
	setLocale("en-US");
	const element = document.createElement("div");
	document.body.appendChild(element);
	root = createRoot(element);
	act(() => {
		root?.render(
			createElement(SettingsNav, {
				extTabs: [],
				activeSection: "appearance",
				onSelect: () => {},
				onBack: () => {},
				query,
				onQueryChange: () => {},
				settingsRows: [
					{
						key: "compaction.thresholdPercent",
						section: "context",
						tab: "context",
						group: "Compaction",
						label: "Compaction Threshold",
					},
				],
				onSelectRow,
			}),
		);
	});
	host = element;
	return element;
}

describe("settings search results", () => {
	it("lists a matching setting above the page rows", () => {
		const scope = mount("compaction", () => {});
		const rows = scope.querySelectorAll<HTMLButtonElement>(".gui-settings-nav--setting");
		expect(rows.length).toBe(1);
		expect(rows[0]?.textContent).toContain("Compaction Threshold");
	});

	it("finds a setting by a word-start subsequence", () => {
		const scope = mount("cmpct", () => {});
		const rows = scope.querySelectorAll<HTMLButtonElement>(".gui-settings-nav--setting");
		expect(rows.length).toBe(1);
		expect(rows[0]?.textContent).toContain("Compaction Threshold");
	});

	it("hands the owning page and the row key to the view", () => {
		const selections: [string, string][] = [];
		const scope = mount("threshold", (section, key) => selections.push([section, key]));
		act(() => scope.querySelector<HTMLButtonElement>(".gui-settings-nav--setting")?.click());
		expect(selections).toEqual([["context", "compaction.thresholdPercent"]]);
	});

	it("shows no setting results when nothing matches", () => {
		const scope = mount("zzzz-no-such-setting", () => {});
		expect(scope.querySelector(".gui-settings-nav--setting") === null).toBe(true);
	});
});

describe("collapsed settings search", () => {
	function mountCollapsed(query: string, onSelectRow: (section: string, key: string) => void): void {
		vi.spyOn(window, "matchMedia").mockReturnValue({
			matches: true,
			media: "(max-width: 900px)",
			addEventListener: () => {},
			removeEventListener: () => {},
		} as unknown as MediaQueryList);
		setLocale("en-US");
		const element = document.createElement("div");
		document.body.appendChild(element);
		root = createRoot(element);
		act(() => {
			root?.render(
				createElement(SettingsNav, {
					extTabs: [],
					activeSection: "appearance",
					onSelect: () => {},
					onBack: () => {},
					query,
					onQueryChange: () => {},
					settingsRows: [
						{
							key: "compaction.thresholdPercent",
							section: "context",
							tab: "context",
							group: "Compaction",
							label: "Compaction Threshold",
						},
					],
					onSelectRow,
				}),
			);
		});
		host = element;
		act(() => element.querySelector<HTMLButtonElement>(".gui-settings-search-fab")?.click());
	}

	it("lists a matching schema row in the collapsed popup", () => {
		mountCollapsed("compaction", () => {});
		const popup = document.body.querySelector(".gui-settings-search-pop");
		const rows = popup?.querySelectorAll<HTMLButtonElement>(".gui-settings-nav--setting") ?? [];
		expect(rows.length).toBe(1);
		expect(rows[0]?.textContent).toContain("Compaction Threshold");
	});

	it("hands the owning page and the row key from the collapsed popup", () => {
		const selections: [string, string][] = [];
		mountCollapsed("threshold", (section, key) => selections.push([section, key]));
		act(() =>
			document.body.querySelector<HTMLButtonElement>(".gui-settings-search-pop .gui-settings-nav--setting")?.click(),
		);
		expect(selections).toEqual([["context", "compaction.thresholdPercent"]]);
	});

	it("does not claim no results when only a schema row matches", () => {
		mountCollapsed("threshold", () => {});
		const popup = document.body.querySelector(".gui-settings-search-pop");
		expect(popup?.querySelector(".gui-settings-search-pop-empty") === null).toBe(true);
		expect(popup?.textContent).toContain("Compaction Threshold");
	});
});

describe("Wave-20A agent-first settings search lifecycle", () => {
	it("never disguises local matches as AI results while typing and shows explicit send button", () => {
		setLocale("zh-CN");
		const element = document.createElement("div");
		document.body.appendChild(element);
		root = createRoot(element);
		act(() => {
			root?.render(
				createElement(SettingsNav, {
					extTabs: [{ slot: "settings.section", id: "usage" } as never],
					activeSection: "appearance",
					onSelect: () => {},
					onBack: () => {},
					query: "使用统计",
					onQueryChange: () => {},
					rpc: null,
				}),
			);
		});
		host = element;

		expect(element.textContent).not.toContain("定位至「");
		expect(element.querySelector("[data-settings-agent-send]") !== null).toBe(true);
		expect(element.querySelector('[data-search-agent-state="thinking"]') === null).toBe(true);
	});

	it("transitions to honest offline card with clearly badged local fallback on explicit send", async () => {
		setLocale("zh-CN");
		const element = document.createElement("div");
		document.body.appendChild(element);
		root = createRoot(element);
		act(() => {
			root?.render(
				createElement(SettingsNav, {
					extTabs: [{ slot: "settings.section", id: "appearance" } as never],
					activeSection: "overview",
					onSelect: () => {},
					onBack: () => {},
					query: "切换深色模式",
					onQueryChange: () => {},
					rpc: null,
				}),
			);
		});
		host = element;

		await act(async () => {
			element.querySelector<HTMLButtonElement>("[data-settings-agent-send]")?.click();
			await Promise.resolve();
		});

		const card = element.querySelector('[data-search-agent-state="offline"]');
		expect(card !== null).toBe(true);
		expect(card?.textContent).toContain("未连接守护进程");
		expect(card?.querySelector("[data-search-agent-local-fallback]")?.textContent).toContain("本地匹配");
	});

	it("renders thinking -> interactive proposal card with 现在：<current> and persists on Apply", async () => {
		localStorage.setItem(STATS_MODE_KEY, "detailed");
		setLocale("zh-CN");
		const listeners = new Set<(event: { kind: string; seq: number; sessionId?: string; payload: unknown }) => void>();
		let resolveSend!: () => void;
		const rpc = {
			addEventListener: (
				fn: (event: { kind: string; seq: number; sessionId?: string; payload: unknown }) => void,
			) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
			request: (method: string) => {
				if (method === "models.listAvailable") {
					return Promise.resolve([{ provider: "openai", id: "gpt-4o-mini", name: "GPT-4o mini" }]);
				}
				if (method === "settings.get") {
					return Promise.resolve({ modelRoles: { smol: "openai/gpt-4o-mini" } });
				}
				if (method === "session.create") return Promise.resolve({ sessionId: "sess-prop-1" });
				if (method === "session.send") {
					return new Promise(resolve => {
						resolveSend = () => {
							resolve({ ok: true });
							for (const fn of listeners) {
								fn({
									kind: "event",
									seq: 1,
									sessionId: "sess-prop-1",
									payload: {
										type: "message_end",
										message: {
											role: "assistant",
											content: JSON.stringify({
												kind: "proposal",
												reply: "可以把性能与用量胶囊改为简洁模式。",
												proposals: [{ key: "composerStats", value: "compact" }],
											}),
										},
									},
								});
							}
						};
					});
				}
				return Promise.resolve({ ok: true });
			},
		} as unknown as RpcClient;

		const element = document.createElement("div");
		document.body.appendChild(element);
		root = createRoot(element);
		act(() => {
			root?.render(
				createElement(SettingsNav, {
					extTabs: [{ slot: "settings.section", id: "appearance" } as never],
					activeSection: "appearance",
					onSelect: () => {},
					onBack: () => {},
					query: "把性能与用量胶囊改简洁",
					onQueryChange: () => {},
					rpc,
				}),
			);
		});
		host = element;
		await act(async () => {
			await new Promise(r => setTimeout(r, 15));
		});

		await act(async () => {
			element.querySelector<HTMLButtonElement>("[data-settings-agent-send]")?.click();
			await new Promise(r => setTimeout(r, 15));
		});
		expect(element.querySelector('[data-search-agent-state="thinking"]') !== null).toBe(true);
		expect(element.textContent).toContain("gpt-4o-mini");

		await act(async () => {
			resolveSend();
			await new Promise(r => setTimeout(r, 20));
		});

		const proposal = element.querySelector('[data-search-agent-state="proposal"]');
		expect(proposal !== null).toBe(true);
		expect(proposal?.textContent).toContain("AI 建议 · gpt-4o-mini");
		expect(proposal?.textContent).toContain("现在：");

		await act(async () => {
			proposal?.querySelector<HTMLButtonElement>("[data-search-agent-apply]")?.click();
			await Promise.resolve();
		});
		expect(localStorage.getItem(STATS_MODE_KEY)).toBe("compact");
	});

	it("CommandPalette separates local typing from explicit ↑ AI trigger and renders answer card", async () => {
		setLocale("zh-CN");
		const listeners = new Set<(event: { kind: string; seq: number; sessionId?: string; payload: unknown }) => void>();
		const rpc = {
			addEventListener: (
				fn: (event: { kind: string; seq: number; sessionId?: string; payload: unknown }) => void,
			) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
			request: (method: string) => {
				if (method === "models.listAvailable") {
					return Promise.resolve([{ provider: "openai", id: "gpt-4o-mini", name: "GPT-4o mini" }]);
				}
				if (method === "settings.get") return Promise.resolve({ modelRoles: { smol: "openai/gpt-4o-mini" } });
				if (method === "settings.schema") return Promise.resolve({});
				if (method === "session.create") return Promise.resolve({ sessionId: "sess-pal-1" });
				if (method === "session.send") {
					setTimeout(() => {
						for (const fn of listeners) {
							fn({
								kind: "event",
								seq: 1,
								sessionId: "sess-pal-1",
								payload: {
									type: "message_end",
									message: {
										role: "assistant",
										content: JSON.stringify({
											kind: "answer",
											reply: "这里可以搜索命令、会话或让 AI 修改设置。",
										}),
									},
								},
							});
						}
					}, 10);
					return Promise.resolve({ ok: true });
				}
				return Promise.resolve({ matches: [], sessions: [] });
			},
		} as unknown as RpcClient;

		const element = document.createElement("div");
		element.id = "root";
		document.body.appendChild(element);
		root = createRoot(element);
		act(() => {
			root?.render(
				createElement(CommandPalette, {
					open: true,
					onClose: () => {},
					rpc,
					sessions: [],
					onNewSession: () => {},
					onOpenWorkspace: () => {},
					onSettings: () => {},
					onToggleSidebar: () => {},
					onToggleTerminal: () => {},
					onTogglePreview: () => {},
					onSelectSession: () => {},
				}),
			);
		});
		host = element;

		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			setFieldValue(input, "这里能做什么？");
		});
		await act(async () => {
			await new Promise(r => setTimeout(r, 20));
		});

		expect(document.querySelector('[data-search-agent-state="proposal"]') === null).toBe(true);
		expect(document.querySelector("[data-palette-agent-send]") !== null).toBe(true);
		expect(document.body.textContent).not.toContain("定位至「");

		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-palette-agent-send]")?.click();
			await new Promise(r => setTimeout(r, 35));
		});

		const answer = document.querySelector('[data-search-agent-state="answer"]');
		expect(answer !== null).toBe(true);
		expect(answer?.textContent).toContain("AI 回复 · gpt-4o-mini");
		expect(answer?.textContent).toContain("这里可以搜索命令、会话或让 AI 修改设置。");
	});
});
