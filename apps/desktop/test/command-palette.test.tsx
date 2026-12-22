import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { CommandPalette } from "../src/plugins/settings-shell/CommandPalette";
import { setFieldValue } from "./input-driver";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
const rpc = { request: () => Promise.resolve({ matches: [], sessions: [] }) } as unknown as RpcClient;

function props(open: boolean, onClose = () => {}) {
	return {
		open,
		onClose,
		rpc,
		sessions: [{ id: "session-a", label: "Session A" }],
		onNewSession: () => {},
		onOpenWorkspace: () => {},
		onSettings: () => {},
		onToggleSidebar: () => {},
		onToggleTerminal: () => {},
		onTogglePreview: () => {},
		onSelectSession: () => {},
	};
}

function mount(open = true): { root: Root; opener: HTMLButtonElement } {
	const opener = document.createElement("button");
	opener.textContent = "Open palette";
	document.body.appendChild(opener);
	opener.focus();
	const host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	hosts.push(host, opener);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(<CommandPalette {...props(open)} />));
	return { root, opener };
}

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	setLocale("en-US");
});

describe("CommandPalette keyboard contract", () => {
	test("links the combobox to the active option and wraps arrow navigation", () => {
		mount();
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		expect(document.activeElement).toBe(input);
		expect(input.getAttribute("aria-controls")).toBe("gui-palette-listbox");
		expect(input.getAttribute("aria-activedescendant")).toBe("gui-palette-option-0");
		expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.getAttribute("role")).toBe(
			"option",
		);

		act(() =>
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })),
		);
		const activeId = input.getAttribute("aria-activedescendant")!;
		expect(activeId).not.toBe("gui-palette-option-0");
		expect(document.getElementById(activeId)?.getAttribute("aria-selected")).toBe("true");
	});

	test("initializes focus when a persistently mounted palette opens", () => {
		const { root } = mount(false);
		expect(document.querySelector('[role="combobox"]') === null).toBe(true);

		act(() => root.render(<CommandPalette {...props(true)} />));
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		expect(document.activeElement).toBe(input);
	});

	test("traps Tab and restores the opener on close", () => {
		const { root, opener } = mount();
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		const last = document.querySelector<HTMLButtonElement>(".gui-palette-config")!;
		act(() => last.focus());
		act(() => last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
		expect(document.activeElement).toBe(input);

		act(() => input.focus());
		act(() =>
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, shiftKey: true }),
			),
		);
		expect(document.activeElement).toBe(last);

		act(() => root.render(<CommandPalette {...props(false)} />));
		expect(document.activeElement).toBe(opener);
	});
});

describe("CommandPalette capsule morph close", () => {
	test("hides the mounted exit copy while a view transition owns the close", () => {
		// Regression: the closing palette stayed mounted for its own exit
		// animation and was captured, unnamed, in the view transition's new
		// state — a second full-size palette behind the shrinking morph
		// snapshot. The marker class keeps that copy out of the snapshot.
		const { root } = mount();
		document.documentElement.classList.add("gui-view-transition");
		try {
			act(() => root.render(<CommandPalette {...props(false)} />));
			expect(document.querySelector(".gui-palette")?.classList.contains("gui-palette--vt-leaving")).toBe(true);
		} finally {
			document.documentElement.classList.remove("gui-view-transition");
		}
	});

	test("keeps the ordinary closing path when no morph is running", () => {
		const { root } = mount();
		act(() => root.render(<CommandPalette {...props(false)} />));
		const palette = document.querySelector(".gui-palette");
		expect(palette?.classList.contains("gui-palette--vt-leaving")).toBe(false);
	});
});

describe("CommandPalette settings search", () => {
	test("offers settings pages and schema rows, and opens the row it names", async () => {
		const opened: [string, string][] = [];
		const rpc = {
			request: (method: string) => {
				if (method === "settings.schema") {
					return Promise.resolve({
						appearance: [{ key: "ui.accent", ui: { label: "Accent color", description: "Theme accent" } }],
					});
				}
				return Promise.resolve({ matches: [], sessions: [] });
			},
		} as unknown as RpcClient;
		const host = document.createElement("div");
		host.id = "root";
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);
		hosts.push(host);
		act(() =>
			root.render(
				<CommandPalette {...props(true)} rpc={rpc} onOpenSetting={(section, key) => opened.push([section, key])} />,
			),
		);
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			setFieldValue(input, "accent");
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});

		const row = [...document.querySelectorAll<HTMLButtonElement>("[data-palette-row]")].find(button =>
			button.textContent?.includes("Accent color"),
		);
		expect(row === null).toBe(false);
		// The page label rides the row's hint so the target page is named.
		expect(row!.textContent).toContain(t("settings.appearance"));
		act(() => row!.click());
		expect(opened).toEqual([["appearance", "ui.accent"]]);
	});
});

describe("CommandPalette search language and fuzziness", () => {
	async function type(input: HTMLInputElement, text: string, settleMs = 40): Promise<void> {
		act(() => {
			setFieldValue(input, text);
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, settleMs));
		});
	}

	test("finds a command by a word-start subsequence of its name", async () => {
		mount();
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		await type(input, "nwt");
		const rows = [...document.querySelectorAll<HTMLElement>("[data-palette-row]")];
		expect(rows[0]?.textContent).toContain(t("settings.newTask"));
	});

	test("finds a command by its English name while the UI is Chinese", async () => {
		setLocale("zh-CN");
		try {
			mount();
			const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
			await type(input, "new task");
			const rows = [...document.querySelectorAll<HTMLElement>("[data-palette-row]")];
			expect(rows[0]?.textContent).toContain(t("settings.newTask"));
			expect(rows[0]?.textContent).toContain("新建任务");
		} finally {
			setLocale("en-US");
		}
	});

	test("finds a session by a fuzzy title, not only a substring", async () => {
		const emptyRpc = { request: () => Promise.resolve({ matches: [], sessions: [] }) } as unknown as RpcClient;
		const host = document.createElement("div");
		host.id = "root";
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);
		hosts.push(host);
		act(() =>
			root.render(
				<CommandPalette
					{...props(true)}
					rpc={emptyRpc}
					sessions={[{ id: "layout-session", label: "Global layout review" }]}
				/>,
			),
		);
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		await type(input, "glb", 320);
		const rows = [...document.querySelectorAll<HTMLElement>("[data-palette-row]")];
		expect(rows.some(row => row.textContent?.includes("Global layout review"))).toBe(true);
	});

	test("finds a settings page by a word-start subsequence", async () => {
		const host = document.createElement("div");
		host.id = "root";
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);
		hosts.push(host);
		act(() => root.render(<CommandPalette {...props(true)} onOpenSetting={() => {}} />));
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		await type(input, "apr");
		const rows = [...document.querySelectorAll<HTMLElement>("[data-palette-row]")];
		expect(rows.some(row => row.textContent?.includes(t("settings.appearance")))).toBe(true);
	});
});

describe("CommandPalette result ordering", () => {
	test("ranks a title hit ahead of body matches and filters commands by the query", async () => {
		const searchRpc = {
			request: () =>
				Promise.resolve({
					matches: [
						{ sessionId: "body-only", content: "鹅鹅 出现在这条消息里", timestamp: "" },
						{ sessionId: "body-heavy", content: "鹅鹅", timestamp: "" },
					],
					sessions: [
						{ sessionId: "body-only", messageCount: 1 },
						{ sessionId: "body-heavy", messageCount: 9 },
					],
				}),
		} as unknown as RpcClient;
		const host = document.createElement("div");
		host.id = "root";
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);
		hosts.push(host);
		act(() =>
			root.render(
				<CommandPalette
					{...props(true)}
					rpc={searchRpc}
					sessions={[
						{ id: "body-only", label: "无关会话" },
						{ id: "body-heavy", label: "另一条无关会话" },
						{ id: "title-hit", label: "鹅鹅 与伙伴的自行车小游戏" },
					]}
				/>,
			),
		);
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			setFieldValue(input, "鹅鹅");
		});
		// The daemon search is debounced; wait past the 250ms window.
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 320));
		});

		const rows = [...document.querySelectorAll<HTMLElement>("[data-palette-row]")];
		const labels = rows.map(row => row.textContent ?? "");
		// Every command row disappeared: none of their labels contain 鹅鹅.
		expect(labels[0]).toContain("鹅鹅");
		expect(labels[0]).toContain("自行车");
		// Body-heavy (9 matches) outranks body-only (1) after the title hit.
		expect(labels[1]).toContain("另一条无关会话");
		expect(labels[2]).toContain("无关会话");
	});
});

describe("CommandPalette interaction safeguards", () => {
	test("ignores Enter while IME composition is active or when focus is on a non-input button", () => {
		let ran = 0;
		const host = document.createElement("div");
		host.id = "root";
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);
		hosts.push(host);
		act(() => root.render(<CommandPalette {...props(true)} onNewSession={() => ran++} />));

		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			input.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
			);
		});
		expect(ran).toBe(0);

		const configBtn = document.querySelector<HTMLButtonElement>(".gui-palette-config")!;
		act(() => {
			configBtn.focus();
			configBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
		expect(ran).toBe(0);

		act(() => {
			input.focus();
			input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
		expect(ran).toBe(1);
	});

	test("highlights fuzzy subsequence matches and switches tabs with Ctrl+1/2/3", async () => {
		mount();
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			setFieldValue(input, "nwt");
		});
		const marks = [...document.querySelectorAll<HTMLElement>("[data-palette-row='0'] mark.gui-palette-mark")];
		expect(marks.map(m => m.textContent?.toLowerCase()).join("")).toBe("nwt");

		act(() => {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "3", ctrlKey: true, bubbles: true, cancelable: true }),
			);
		});
		const sessionsBtn = document.querySelector<HTMLButtonElement>('.gui-palette-seg [aria-checked="true"]');
		expect(sessionsBtn?.textContent).toContain(t("general.sessions"));
		expect(document.activeElement).toBe(input);
	});
});
