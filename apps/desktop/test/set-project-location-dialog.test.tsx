import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import type { SecondaryHostSection } from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
import { SetProjectLocationDialog } from "@musepi/client-ui-layout/src/client/SetProjectLocationDialog";
import { SessionSidebar } from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

async function mount(ui: React.ReactNode): Promise<{ container: HTMLElement; root: Root }> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return { container, root };
}

function setInputValue(input: HTMLInputElement, value: string): void {
	Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	(
		input[propsKey as keyof HTMLInputElement] as unknown as { onChange(e: { target: HTMLInputElement }): void }
	).onChange({ target: input });
}

describe("SetProjectLocationDialog", () => {
	it("maps Windows paths for WSL, browses target host RPC, and registers workspace on target", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const saved: Array<{ hostId: string; path: string }> = [];
		let closed = 0;
		const targetRpc = {
			async request<T>(method: string, params?: unknown): Promise<T> {
				calls.push({ method, params });
				if (method === "fs.list") {
					return {
						path: "/home/linn",
						parent: "/home",
						entries: [{ name: "MusePi", path: "/home/linn/MusePi", isDir: true }],
					} as T;
				}
				if (method === "workspace.create") {
					const input = params as { root: string; name?: string };
					return {
						workspace: {
							id: "ws-wsl-1",
							name: input.name ?? "MusePi",
							root: input.root,
							kind: "managed",
							additionalDirs: [],
							createdAt: 1,
							lastOpenedAt: 1,
						},
						duplicates: [],
					} as T;
				}
				throw new Error(`unexpected ${method}`);
			},
		} as unknown as RpcClient;

		await mount(
			<SetProjectLocationDialog
				open
				projectName="MusePi"
				host={{ id: "wsl-u26", label: "WSL-Ubuntu26", kind: "wsl", distro: "Ubuntu-26.04" }}
				resolveHostRpc={async () => targetRpc}
				onClose={() => {
					closed += 1;
				}}
				onSaved={result => saved.push({ hostId: result.hostId, path: result.path })}
			/>,
		);

		// Step 1 -> Existing folder
		const existingBtn = document.querySelector("[data-location-choice='existing']") as HTMLButtonElement;
		expect(existingBtn).toBeTruthy();
		await act(async () => existingBtn.click());
		await flush();

		const input = document.querySelector("[data-location-path-input]") as HTMLInputElement;
		await act(async () => setInputValue(input, "D:\\Projects\\Agents\\MusePi"));
		await flush();
		expect(document.querySelector("[data-location-wsl-preview]")?.textContent).toContain(
			"/mnt/d/Projects/Agents/MusePi",
		);

		// Browse host filesystem hits targetRpc.fs.list
		const browseBtn = document.querySelector("[data-location-browse]") as HTMLButtonElement;
		await act(async () => browseBtn.click());
		await flush();
		expect(calls.some(c => c.method === "fs.list")).toBe(true);
		const closePicker = document.querySelector(".gui-path-picker .gui-btn") as HTMLButtonElement;
		await act(async () => closePicker.click());
		await flush();

		// Submit maps D:\... -> /mnt/d/... on the WSL daemon
		const submitBtn = document.querySelector("[data-location-submit]") as HTMLButtonElement;
		await act(async () => submitBtn.click());
		await flush();
		expect(calls.find(c => c.method === "workspace.create")?.params).toEqual({
			root: "/mnt/d/Projects/Agents/MusePi",
			name: "MusePi",
		});
		expect(saved).toEqual([{ hostId: "wsl-u26", path: "/mnt/d/Projects/Agents/MusePi" }]);
		expect(closed).toBe(1);
	});

	it("validates folder name and auto-creates on target host via workspace.create", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const targetRpc = {
			async request<T>(method: string, params?: unknown): Promise<T> {
				calls.push({ method, params });
				return {
					workspace: {
						id: "ws-auto",
						name: "demo",
						root: "/home/linn/Projects/demo",
						kind: "managed",
						additionalDirs: [],
						createdAt: 1,
						lastOpenedAt: 1,
					},
					duplicates: [],
				} as T;
			},
		} as unknown as RpcClient;

		await mount(
			<SetProjectLocationDialog
				open
				projectName="demo"
				host={{ id: "ssh-dev", label: "devbox", kind: "ssh" }}
				resolveHostRpc={async () => targetRpc}
				onClose={() => {}}
				onSaved={() => {}}
			/>,
		);

		await act(async () =>
			(document.querySelector("[data-location-choice='create-folder']") as HTMLButtonElement).click(),
		);
		await flush();
		const nameInput = document.querySelector("[data-location-folder-name]") as HTMLInputElement;
		await act(async () => setInputValue(nameInput, "../bad"));
		await flush();
		await act(async () => (document.querySelector("[data-location-submit]") as HTMLButtonElement).click());
		await flush();
		expect(document.querySelector("[data-location-error]")).toBeTruthy();
		expect(calls).toHaveLength(0);

		await act(async () => setInputValue(nameInput, "demo"));
		await flush();
		await act(async () => (document.querySelector("[data-location-submit]") as HTMLButtonElement).click());
		await flush();
		expect(calls[0]).toEqual({ method: "workspace.create", params: { root: "", name: "demo" } });
	});
});

describe("SessionSidebar unified multi-host sections", () => {
	it("renders secondary hosts side-by-side and routes open/new/refresh actions", async () => {
		localStorage.setItem("musepi-gui-proj-view", "project");
		const opened: Array<[string, string]> = [];
		const created: Array<[string, string]> = [];
		const refreshed: string[] = [];
		const secondaryHosts: SecondaryHostSection[] = [
			{
				hostId: "wsl-u26",
				label: "WSL-Ubuntu26",
				kind: "wsl",
				state: "online",
				error: null,
				updatedAt: 1,
				groups: [
					{
						project: {
							id: "wsl-p1",
							name: "Home",
							root: "/home/linn",
							kind: "managed",
							additionalDirs: [],
							createdAt: 1,
							lastOpenedAt: 1,
						},
						sessions: [{ id: "wsl-s1", label: "Ubuntu chat", cwd: "/home/linn", updatedAt: 10 }],
					},
				],
				orphanSessions: [],
			},
		];
		const rpc = {
			async request<T>(method: string): Promise<T> {
				if (method === "workspace.list") {
					return {
						workspaces: [
							{
								id: "win-p1",
								name: "MusePi",
								root: "D:\\Projects\\MusePi",
								kind: "managed",
								additionalDirs: [],
								createdAt: 1,
								lastOpenedAt: 1,
							},
						],
					} as T;
				}
				return {} as T;
			},
		} as unknown as RpcClient;

		await mount(
			<SessionSidebar
				nodes={[]}
				sessionMeta={
					new Map([
						[
							"win-old",
							{
								title: "Older Windows chat",
								cwd: "D:\\Projects\\MusePi",
								timestamp: new Date(10).toISOString(),
								updatedAt: new Date(10).toISOString(),
							},
						],
					])
				}
				selectedId={null}
				rpc={rpc}
				collapsed={false}
				onSelect={() => {}}
				onNewSession={() => {}}
				onOpenConnect={() => {}}
				onOpenSearch={() => {}}
				onDeleteArchived={async () => false}
				secondaryHosts={secondaryHosts}
				onOpenRemoteSession={(hostId, sessionId) => opened.push([hostId, sessionId])}
				onNewSessionOnHost={(hostId, cwd) => created.push([hostId, cwd])}
				onRefreshHost={hostId => refreshed.push(hostId)}
			/>,
		);

		expect(
			document.querySelector("[data-project-root='D:\\\\Projects\\\\MusePi']") ??
				document.querySelector("[data-project-root]"),
		).toBeTruthy();
		expect(document.querySelector("[data-host-section='wsl-u26']")).toBeTruthy();
		expect(document.querySelector("[data-host-session='wsl-u26:wsl-s1']")?.textContent).toContain("Ubuntu chat");

		await act(async () =>
			(document.querySelector("[data-host-session='wsl-u26:wsl-s1']") as HTMLButtonElement).click(),
		);
		await act(async () => (document.querySelector("[data-host-refresh='wsl-u26']") as HTMLButtonElement).click());
		const newBtn = document.querySelector(
			"[data-host-project='wsl-u26::/home/linn'] .gui-project-action--new",
		) as HTMLButtonElement;
		await act(async () => newBtn.click());

		expect(opened).toEqual([["wsl-u26", "wsl-s1"]]);
		expect(refreshed).toEqual(["wsl-u26"]);
		expect(created).toEqual([["wsl-u26", "/home/linn"]]);
	});

	it("merges matching WSL sessions inline into the local logical project with a host badge", async () => {
		localStorage.setItem("musepi-gui-proj-view", "project");
		const opened: Array<[string, string]> = [];
		const secondaryHosts: SecondaryHostSection[] = [
			{
				hostId: "wsl-u26",
				label: "WSL-Ubuntu26",
				kind: "wsl",
				state: "online",
				error: null,
				updatedAt: 1,
				groups: [
					{
						project: {
							id: "wsl-musepi",
							name: "MusePi",
							root: "/mnt/d/Projects/MusePi",
							kind: "managed",
							additionalDirs: [],
							createdAt: 1,
							lastOpenedAt: 1,
						},
						sessions: [{ id: "wsl-m1", label: "WSL MusePi chat", cwd: "/mnt/d/Projects/MusePi", updatedAt: 20 }],
					},
				],
				orphanSessions: [],
			},
		];
		const rpc = {
			async request<T>(method: string): Promise<T> {
				if (method === "workspace.list") {
					return {
						workspaces: [
							{
								id: "win-p1",
								name: "MusePi",
								root: "D:\\Projects\\MusePi",
								kind: "managed",
								additionalDirs: [],
								createdAt: 1,
								lastOpenedAt: 1,
							},
						],
					} as T;
				}
				return {} as T;
			},
		} as unknown as RpcClient;

		await mount(
			<SessionSidebar
				nodes={[
					{
						entry: {
							type: "session",
							parentId: null,
							id: "win-old",
							label: "Older Windows chat",
							cwd: "D:\\Projects\\MusePi",
							timestamp: new Date(10).toISOString(),
							updatedAt: new Date(10).toISOString(),
						},
						label: "Older Windows chat",
						children: [],
					},
				]}
				sessionMeta={
					new Map([
						[
							"win-old",
							{
								title: "Older Windows chat",
								cwd: "D:\\Projects\\MusePi",
								timestamp: new Date(10).toISOString(),
								updatedAt: new Date(10).toISOString(),
							},
						],
					])
				}
				selectedId={null}
				rpc={rpc}
				collapsed={false}
				onSelect={() => {}}
				onNewSession={() => {}}
				onOpenConnect={() => {}}
				onOpenSearch={() => {}}
				onDeleteArchived={async () => false}
				secondaryHosts={secondaryHosts}
				onOpenRemoteSession={(hostId, sessionId) => opened.push([hostId, sessionId])}
			/>,
		);

		const projectBlock = document.querySelector("[data-project-root]");
		expect(projectBlock).toBeTruthy();
		const mergedRow = projectBlock?.querySelector("[data-host-session='wsl-u26:wsl-m1']") as HTMLButtonElement | null;
		expect(mergedRow).toBeTruthy();
		expect(mergedRow?.closest(".gui-session-row")).toBeTruthy();
		expect(mergedRow?.closest(".gui-session-row")?.querySelector(".gui-session-time")).toBeTruthy();
		expect(mergedRow?.textContent).toContain("WSL MusePi chat");
		expect(mergedRow?.textContent).toContain("WSL-Ubuntu26");
		// Unified single-list sort: newer WSL session (updatedAt: 20) renders above older local row (10).
		const renderedIds = [...(projectBlock?.querySelectorAll(".gui-session-list > li[data-session-id]") ?? [])].map(
			el => el.getAttribute("data-session-id"),
		);
		expect(renderedIds).toEqual(["wsl-m1", "win-old"]);
		// No duplicate MusePi project block or empty online host section in the footer.
		expect(document.querySelector("[data-host-project='wsl-u26::/mnt/d/Projects/MusePi']") === null).toBe(true);
		expect(document.querySelector("[data-host-section='wsl-u26']") === null).toBe(true);
		// Total count reflects local + merged remote sessions.
		expect(projectBlock?.querySelector(".gui-project-count")?.textContent?.trim()).toBe("2");

		await act(async () => mergedRow?.click());
		expect(opened).toEqual([["wsl-u26", "wsl-m1"]]);
	});

	it("opens a context menu on remote session rows and ensures host binding before delete", async () => {
		localStorage.setItem("musepi-gui-proj-view", "project");
		const ensured: Array<[string, string]> = [];
		const deleted: string[] = [];
		const secondaryHosts: SecondaryHostSection[] = [
			{
				hostId: "wsl-u26",
				label: "WSL-Ubuntu26",
				kind: "wsl",
				state: "online",
				error: null,
				updatedAt: 1,
				groups: [
					{
						project: {
							id: "wsl-musepi",
							name: "MusePi",
							root: "/mnt/d/Projects/MusePi",
							kind: "managed",
							additionalDirs: [],
							createdAt: 1,
							lastOpenedAt: 1,
						},
						sessions: [{ id: "wsl-m2", label: "WSL row menu", cwd: "/mnt/d/Projects/MusePi", updatedAt: 20 }],
					},
				],
				orphanSessions: [],
			},
		];
		const rpc = {
			async request<T>(method: string): Promise<T> {
				if (method === "workspace.list") {
					return {
						workspaces: [
							{
								id: "win-p1",
								name: "MusePi",
								root: "D:\\Projects\\MusePi",
								kind: "managed",
								additionalDirs: [],
								createdAt: 1,
								lastOpenedAt: 1,
							},
						],
					} as T;
				}
				return {} as T;
			},
		} as unknown as RpcClient;

		await mount(
			<SessionSidebar
				nodes={[]}
				sessionMeta={
					new Map([
						[
							"win-old",
							{
								title: "Older Windows chat",
								cwd: "D:\\Projects\\MusePi",
								timestamp: new Date(10).toISOString(),
								updatedAt: new Date(10).toISOString(),
							},
						],
					])
				}
				selectedId={null}
				rpc={rpc}
				collapsed={false}
				onSelect={() => {}}
				onNewSession={() => {}}
				onOpenConnect={() => {}}
				onOpenSearch={() => {}}
				onDeleteArchived={async () => false}
				secondaryHosts={secondaryHosts}
				onEnsureRemoteSession={async (hostId, sessionId) => {
					ensured.push([hostId, sessionId]);
					return true;
				}}
				onDeleteSession={async sessionId => {
					deleted.push(sessionId);
					return true;
				}}
			/>,
		);

		const row = document.querySelector("[data-host-session='wsl-u26:wsl-m2']") as HTMLButtonElement;
		await act(async () => {
			row.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }),
			);
		});
		await flush();
		const menuButtons = [...document.querySelectorAll("[role='menuitem']")];
		const deleteBtn = menuButtons.find(
			btn => btn.textContent?.includes("删除") || /delete/i.test(btn.textContent ?? ""),
		);
		expect(deleteBtn).toBeTruthy();
		await act(async () => (deleteBtn as HTMLButtonElement).click());
		await flush();

		expect(ensured).toEqual([["wsl-u26", "wsl-m2"]]);
		expect(deleted).toEqual(["wsl-m2"]);
	});

	it("hides redundant empty footer host section when merged sessions exist until an error occurs", async () => {
		localStorage.setItem("musepi-gui-proj-view", "project");
		const rpc = {
			async request<T>(method: string): Promise<T> {
				if (method === "workspace.list") {
					return {
						workspaces: [
							{
								id: "win-p1",
								name: "MusePi",
								root: "D:\\Projects\\MusePi",
								kind: "managed",
								additionalDirs: [],
								createdAt: 1,
								lastOpenedAt: 1,
							},
						],
					} as T;
				}
				return {} as T;
			},
		} as unknown as RpcClient;
		const makeHost = (state: SecondaryHostSection["state"], error: string | null = null): SecondaryHostSection[] => [
			{
				hostId: "wsl-u26",
				label: "WSL-Ubuntu26",
				kind: "wsl",
				state,
				error,
				updatedAt: 1,
				groups: [
					{
						project: {
							id: "wsl-musepi",
							name: "MusePi",
							root: "/mnt/d/Projects/MusePi",
							kind: "managed",
							additionalDirs: [],
							createdAt: 1,
							lastOpenedAt: 1,
						},
						sessions: [{ id: "wsl-m3", label: "Cached WSL chat", cwd: "/mnt/d/Projects/MusePi", updatedAt: 20 }],
					},
				],
				orphanSessions: [],
			},
		];
		const renderWith = (state: SecondaryHostSection["state"], error: string | null = null) => (
			<SessionSidebar
				nodes={[]}
				sessionMeta={new Map()}
				selectedId={null}
				rpc={rpc}
				collapsed={false}
				onSelect={() => {}}
				onNewSession={() => {}}
				onOpenConnect={() => {}}
				onOpenSearch={() => {}}
				onDeleteArchived={async () => false}
				secondaryHosts={makeHost(state, error)}
			/>
		);

		const { root } = await mount(renderWith("idle"));
		expect(document.querySelector("[data-host-session='wsl-u26:wsl-m3']")).toBeTruthy();
		expect(document.querySelector("[data-host-section='wsl-u26']") === null).toBe(true);

		await act(async () => root.render(renderWith("offline")));
		await flush();
		expect(document.querySelector("[data-host-section='wsl-u26']") === null).toBe(true);

		await act(async () => root.render(renderWith("connecting")));
		await flush();
		expect(document.querySelector("[data-host-section='wsl-u26']") === null).toBe(true);

		await act(async () => root.render(renderWith("online")));
		await flush();
		expect(document.querySelector("[data-host-section='wsl-u26']") === null).toBe(true);

		await act(async () => root.render(renderWith("error")));
		await flush();
		expect(document.querySelector("[data-host-section='wsl-u26']")).toBeTruthy();
	});
});
