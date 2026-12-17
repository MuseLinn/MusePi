import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	addWorkspacePicks,
	normalizeWorkspaceSelection,
	WorkspacePicker,
	type WorkspaceSelection,
} from "@musepi/client-core/src/components/bot-manage/WorkspacePicker";
import { setLocale } from "@musepi/client-core/src/i18n/index.js";
import { pickDirectories } from "@musepi/client-core/src/lib/electron";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const roots = new Set<Root>();

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	delete (window as unknown as Record<string, unknown>).electronAPI;
	setLocale("en-US");
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => root.render(ui));
	return host;
}

async function click(el: HTMLElement | null): Promise<void> {
	expect(el).not.toBeNull();
	await act(async () => el?.click());
}

describe("WorkspacePicker helpers", () => {
	it("normalizes and dedupes with the primary folder winning", () => {
		expect(normalizeWorkspaceSelection(" /a ", [" /b ", "/a", "/b", " "])).toEqual({
			workspace: "/a",
			extraWorkspaces: ["/b"],
		});
		expect(normalizeWorkspaceSelection("", [])).toEqual({});
	});

	it("fills an empty primary first, then appends unique extras", () => {
		expect(addWorkspacePicks("", [], ["/one", "/two", "/one"])).toEqual({
			workspace: "/one",
			extraWorkspaces: ["/two"],
		});
		expect(addWorkspacePicks("/one", ["/two"], ["/three", "/two"])).toEqual({
			workspace: "/one",
			extraWorkspaces: ["/two", "/three"],
		});
	});
});

describe("WorkspacePicker", () => {
	it("renders selected folders as chips with primary / extra marks", async () => {
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/app",
				extra: ["/work/docs"],
				onChange: () => {},
			}),
		);
		expect(host.querySelectorAll("[data-workspace-row]").length).toBe(2);
		expect(host.querySelector("[data-workspace-primary]")?.textContent).toContain("/work/app");
		expect(host.querySelector("[data-workspace-primary]")?.textContent).toContain("Primary");
		expect(host.querySelector("[data-workspace-extra='/work/docs']")?.textContent).toContain("Extra");
		expect(host.textContent).not.toContain("Empty:");
	});

	it("adds multiple picked folders in one go through the Electron multi-select bridge", async () => {
		let selection: WorkspaceSelection | undefined;
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			openDirectories: async () => ["/work/extra-a", "/work/extra-b", "/work/app", "/work/extra-a"],
		};
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/app",
				extra: ["/work/docs"],
				onChange: (next: WorkspaceSelection) => {
					selection = next;
				},
			}),
		);
		await click(host.querySelector("[data-workspace-add]"));
		expect(selection).toEqual({
			workspace: "/work/app",
			extraWorkspaces: ["/work/docs", "/work/extra-a", "/work/extra-b"],
		});
	});

	it("removes an extra folder and keeps the primary", async () => {
		const changes: WorkspaceSelection[] = [];
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/app",
				extra: ["/work/docs", "/work/notes"],
				onChange: (next: WorkspaceSelection) => changes.push(next),
			}),
		);
		await click(host.querySelector("[data-workspace-extra='/work/docs'] [data-workspace-remove]"));
		expect(changes.at(-1)).toEqual({
			workspace: "/work/app",
			extraWorkspaces: ["/work/notes"],
		});
	});

	it("promotes an extra folder to primary and swaps the old primary into extras", async () => {
		const changes: WorkspaceSelection[] = [];
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/app",
				extra: ["/work/docs", "/work/notes"],
				onChange: (next: WorkspaceSelection) => changes.push(next),
			}),
		);
		await click(host.querySelector("[data-workspace-extra='/work/docs'] [data-workspace-make-primary]"));
		expect(changes.at(-1)).toEqual({
			workspace: "/work/docs",
			extraWorkspaces: ["/work/app", "/work/notes"],
		});
	});

	it("removing the primary promotes the first remaining extra", async () => {
		const changes: WorkspaceSelection[] = [];
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/app",
				extra: ["/work/docs", "/work/notes"],
				onChange: (next: WorkspaceSelection) => changes.push(next),
			}),
		);
		await click(host.querySelector("[data-workspace-primary] [data-workspace-remove]"));
		expect(changes.at(-1)).toEqual({
			workspace: "/work/docs",
			extraWorkspaces: ["/work/notes"],
		});
	});

	it("clears a lone primary folder back to own-folder mode", async () => {
		const changes: WorkspaceSelection[] = [];
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/only",
				extra: [],
				onChange: (next: WorkspaceSelection) => changes.push(next),
			}),
		);
		await click(host.querySelector("[data-workspace-primary] [data-workspace-remove]"));
		expect(changes.at(-1)).toEqual({});
	});

	it("starts empty with the own-folder hint and uses the first pick as primary", async () => {
		let selection: WorkspaceSelection | undefined;
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			openDirectories: async () => ["/picked/a", "/picked/b"],
		};
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "",
				extra: [],
				onChange: (next: WorkspaceSelection) => {
					selection = next;
				},
			}),
		);
		expect(host.querySelector("[data-workspace-empty]") !== null).toBe(true);
		await click(host.querySelector("[data-workspace-add]"));
		expect(selection).toEqual({ workspace: "/picked/a", extraWorkspaces: ["/picked/b"] });
	});

	it("read-only mode shows the folders without add/remove controls", async () => {
		const host = await mount(
			createElement(WorkspacePicker, {
				primary: "/work/app",
				extra: ["/work/docs"],
				readOnly: true,
				onChange: () => {},
			}),
		);
		expect(host.querySelectorAll("[data-workspace-row]").length).toBe(2);
		expect(host.querySelector("[data-workspace-add]") === null).toBe(true);
		expect(host.querySelector("[data-workspace-remove]") === null).toBe(true);
	});
});

describe("pickDirectories bridge helper", () => {
	it("uses openDirectories, filters invalid entries and dedupes", async () => {
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			openDirectory: async () => null,
			openDirectories: async () => ["/a", "/a", "", 42 as unknown as string, "/b"],
		};
		expect(await pickDirectories()).toEqual(["/a", "/b"]);
	});

	it("falls back to the single-folder bridge on an older shell", async () => {
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			openDirectory: async () => "/single",
		};
		expect(await pickDirectories()).toEqual(["/single"]);
	});

	it("returns [] outside Electron or when the dialog rejects", async () => {
		expect(await pickDirectories()).toEqual([]);
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			openDirectory: async () => null,
			openDirectories: async () => {
				throw new Error("dialog failed");
			},
		};
		expect(await pickDirectories()).toEqual([]);
	});
});
