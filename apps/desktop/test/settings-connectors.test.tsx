import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { dismissActionToast, getToasts, setLocale, t } from "@musepi/client-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient, StreamEvent } from "../src/lib/rpc";
import ConnectorsSettingsPage from "../src/plugins/connectors-settings/page";
import { externalUrlsOpened } from "./happy-dom-shim";

/**
 * Settings → 连接器: catalog rows and the connect/OAuth hand-off.
 *
 * Pinned contracts:
 *  1. `connectors.catalog.list` drives one row per connector with auth and
 *     live status, and the search box filters locally.
 *  2. Connecting calls `connectors.connect`; when the result asks for auth the
 *     same `mcp.oauth.start`/`status` flow the MCP page uses is started with
 *     the returned `connector:<id>` server name.
 *  3. A connector with `authMode: "none"` connects without starting OAuth.
 *  4. Disconnecting calls `connectors.disconnect`.
 *  5. Testing releases nothing into a session: it calls `mcp.servers.probe`
 *     (never `connectors.connect`), disables the button while the handshake
 *     runs, and reports the server name/tool count or the failure reason on
 *     the row. Every MCP row — stdio, token, and OAuth — is probed by name,
 *     because the daemon resolves the installed config and injects its
 *     credentials; managed CLI rows have no MCP server to probe.
 */

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});
afterEach(() => {
	for (const toast of getToasts()) dismissActionToast(toast.id);
});

/** The toast body texts currently on the shared stack. */
function toastMessages(): string[] {
	return getToasts().map(toast => toast.message);
}
interface CannedRequest {
	method: string;
	params: unknown;
}

class FakeRpc {
	requests: CannedRequest[] = [];
	handlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>();

	request<T>(method: string, params?: unknown): Promise<T> {
		this.requests.push({ method, params: params ?? {} });
		const handler = this.handlers.get(method);
		if (!handler) return Promise.resolve(undefined as T);
		try {
			return Promise.resolve(handler(params) as T);
		} catch (error) {
			return Promise.reject(error);
		}
	}

	addEventListener(_handler: (event: StreamEvent) => void): () => void {
		return () => {};
	}

	calls(method: string): unknown[] {
		return this.requests.filter(request => request.method === method).map(request => request.params);
	}
}

const asRpc = (fake: FakeRpc): RpcClient => fake as unknown as RpcClient;

function catalogResponse(): Record<string, unknown> {
	return {
		connectors: [
			{
				id: "alpha",
				name: "Alpha Meetings",
				description: "Schedule meetings",
				category: "dev",
				server: { transport: "http", url: "https://alpha.example/mcp" },
				authMode: "oauth",
				enabled: false,
				status: "disconnected",
				examples: ["Summarize the pull requests waiting on my review"],
				examplesZh: ["汇总等着我审的拉取请求"],
			},
			{
				id: "beta",
				name: "Beta Docs",
				description: "Search documents",
				category: "docs",
				server: { transport: "http", url: "https://beta.example/mcp" },
				authMode: "none",
				enabled: true,
				status: "connected",
			},
			{
				id: "echo-cli",
				name: "Echo CLI",
				description: "Managed CLI",
				category: "dev",
				kind: "cli",
				cliAuth: true,
				authMode: "none",
				tokenSet: true,
				enabled: false,
				status: "disconnected",
			},
			{
				id: "delta",
				name: "Delta Stdio",
				description: "Local process",
				category: "dev",
				server: { transport: "stdio", command: "node" },
				authMode: "none",
				tokenSet: true,
				enabled: false,
				status: "disconnected",
			},
			{
				id: "gamma",
				name: "Gamma API",
				description: "Token protected",
				category: "dev",
				server: { transport: "http", url: "https://gamma.example/mcp" },
				authMode: "token",
				tokenSet: false,
				tokenSchema: {
					fields: [{ key: "API_KEY", label: "API key", type: "password", required: true }],
				},
				enabled: false,
				status: "disconnected",
			},
			{
				id: "device-only",
				name: "Device Only",
				description: "Device sign-in",
				category: "dev",
				deviceAuth: true,
				server: { transport: "http", url: "https://device.example/mcp" },
				authMode: "oauth",
				enabled: false,
				status: "disconnected",
			},
		],
	};
}

const mounted = new Set<Root>();

async function mount(fake: FakeRpc, props: { onApplyPrompt?: (text: string) => void } = {}): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(createElement(ConnectorsSettingsPage, { rpc: asRpc(fake), ...props })));
	await flush();
	return host;
}

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

function searchInput(host: HTMLElement): HTMLInputElement {
	const found = [...host.querySelectorAll<HTMLInputElement>("input")].find(
		input => input.placeholder === t("settings.connectorsSearch"),
	);
	if (!found) throw new Error("catalog search input not found");
	return found;
}

function button(host: HTMLElement, label: string): HTMLButtonElement {
	const found = [...host.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
	if (!found) throw new Error(`button not found: ${label}`);
	return found as HTMLButtonElement;
}

function rowFor(host: HTMLElement, name: string): HTMLElement {
	const found = [...host.querySelectorAll<HTMLElement>(".gui-connector-card")].find(row =>
		row.textContent?.includes(name),
	);
	if (!found) throw new Error(`connector row not found: ${name}`);
	return found;
}

/** The detail dialog is portaled to `document.body`, outside the settings host. */
function detailDialog(): HTMLElement {
	const found = document.querySelector<HTMLElement>(".gui-dialog--connector");
	if (!found) throw new Error("connector detail dialog not open");
	return found;
}

async function openDetail(host: HTMLElement, name: string): Promise<HTMLElement> {
	const opener = rowFor(host, name).querySelector<HTMLButtonElement>(".gui-connector-main");
	if (!opener) throw new Error(`row has no detail opener: ${name}`);
	await act(async () => opener.dispatchEvent(new MouseEvent("click", { bubbles: true })));
	await flush(2);
	return detailDialog();
}

function typeInto(input: HTMLInputElement, value: string): void {
	// The DOM suites drive the React onChange through the props key; native
	// "input" events are ignored by this harness.
	const key = Object.keys(input).find(name => name.startsWith("__reactProps$"));
	const props = key ? (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[key] : undefined;
	if (!props?.onChange) throw new Error("no React onChange handler");
	input.value = value;
	props.onChange({ target: input, currentTarget: input });
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

describe("connector settings", () => {
	test("lists catalog rows and filters by query", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		const host = await mount(fake);

		expect(host.textContent).toContain("Alpha Meetings");
		expect(host.textContent).toContain("Beta Docs");
		expect(rowFor(host, "Beta Docs").textContent).toContain("已连接");
		expect(rowFor(host, "Beta Docs").textContent).toContain("管理");
		expect(rowFor(host, "Alpha Meetings").textContent).toContain("连接");

		const input = searchInput(host);
		await act(async () => typeInto(input, "beta"));
		await flush(2);
		expect(host.textContent).toContain("Beta Docs");
		expect(host.textContent).not.toContain("Alpha Meetings");
	});

	test("applies the localized example to the composer", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		const applied: string[] = [];
		const host = await mount(fake, { onApplyPrompt: text => applied.push(text) });

		const detail = await openDetail(host, "Alpha Meetings");
		expect(detail.textContent).toContain("汇总等着我审的拉取请求");
		const use = [...detail.querySelectorAll("button")].find(
			candidate => candidate.getAttribute("aria-label") === "写入输入框",
		);
		expect(use === undefined).toBe(false);
		await act(async () => use!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		expect(applied).toEqual(["汇总等着我审的拉取请求"]);
	});

	test("filters the catalog by category chip", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		const host = await mount(fake);

		await act(async () => button(host, "文档与知识").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(2);
		expect(host.textContent).toContain("Beta Docs");
		expect(host.textContent).not.toContain("Alpha Meetings");

		await act(async () => button(host, "全部").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(2);
		expect(host.textContent).toContain("Alpha Meetings");
	});

	test("connect starts the shared OAuth flow with the connector server name", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		fake.handlers.set("connectors.connect", () => ({
			ok: true,
			id: "alpha",
			name: "Alpha Meetings",
			serverName: "connector:alpha",
			needsAuth: true,
			status: "connecting",
		}));
		fake.handlers.set("mcp.oauth.start", () => ({
			flowId: "flow-1",
			authorizationUrl: "https://auth.example/authorize",
		}));
		fake.handlers.set("mcp.oauth.status", () => ({ flowId: "flow-1", server: "connector:alpha", status: "success" }));

		const host = await mount(fake);
		const connect = button(rowFor(host, "Alpha Meetings"), "连接");
		await act(async () => connect.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		expect(fake.calls("connectors.connect")).toEqual([{ id: "alpha" }]);
		expect(fake.calls("mcp.oauth.start")).toEqual([{ name: "connector:alpha" }]);
		expect(externalUrlsOpened()).toContain("https://auth.example/authorize");

		await Bun.sleep(1100);
		await flush(4);
		expect(fake.calls("connectors.catalog.list").length).toBeGreaterThan(1);
	});

	test("connect uses the device grant when the row has no browser exchange", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		fake.handlers.set("connectors.connect", () => ({
			ok: false,
			id: "device-only",
			name: "Device Only",
			serverName: "connector:device-only",
			needsAuth: true,
			needsDeviceAuth: true,
			status: "connecting",
		}));
		fake.handlers.set("mcp.oauth.device.start", () => ({
			flowId: "device-1",
			userCode: "WXYZ-9876",
			verificationUri: "https://example.com/device",
			interval: 1,
		}));
		fake.handlers.set("mcp.oauth.device.poll", () => ({ status: "success" }));

		const host = await mount(fake);
		const row = rowFor(host, "Device Only");
		await act(async () => button(row, "连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		// The browser exchange cannot finish for this row, so it is never started.
		expect(fake.calls("mcp.oauth.start")).toEqual([]);
		expect(fake.calls("mcp.oauth.device.start")).toEqual([{ name: "connector:device-only" }]);
		expect(document.body.textContent).toContain("WXYZ-9876");
		expect(host.querySelector(".gui-dialog--connector") === null).toBe(true);
	});

	test("skips OAuth for an open connector and disconnects an enabled one", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		fake.handlers.set("connectors.connect", () => ({
			ok: true,
			id: "beta",
			name: "Beta Docs",
			serverName: "connector:beta",
			needsAuth: false,
			status: "connected",
		}));
		fake.handlers.set("connectors.disconnect", () => ({ ok: true, id: "beta" }));

		const host = await mount(fake);
		// `beta` is already enabled, so its row shows 断开; connecting it is not
		// the path under test here. `alpha` is disabled and open-auth in this
		// fake, so it exercises the no-OAuth connect path.
		fake.handlers.set("connectors.connect", () => ({
			ok: true,
			id: "alpha",
			name: "Alpha Meetings",
			serverName: "connector:alpha",
			needsAuth: false,
			status: "connected",
		}));
		const connect = button(rowFor(host, "Alpha Meetings"), "连接");
		await act(async () => connect.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);
		expect(fake.calls("mcp.oauth.start")).toEqual([]);
		// The row is somewhere in a long list, so the result has to be visible
		// away from it.
		expect(toastMessages()).toContain("已连接 Alpha Meetings");

		const detail = await openDetail(host, "Beta Docs");
		await act(async () => button(detail, "断开").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);
		expect(fake.calls("connectors.disconnect")).toEqual([{ id: "beta" }]);
		expect(toastMessages()).toContain("已断开 Beta Docs");
	});

	test("shows the token form when connect reports needsTokenConfig", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		let connects = 0;
		fake.handlers.set("connectors.connect", () => {
			connects += 1;
			return connects === 1
				? {
						ok: false,
						id: "gamma",
						name: "Gamma API",
						serverName: "connector:gamma",
						needsAuth: false,
						needsTokenConfig: true,
						status: "disconnected",
					}
				: {
						ok: true,
						id: "gamma",
						name: "Gamma API",
						serverName: "connector:gamma",
						needsAuth: false,
						status: "connected",
					};
		});
		fake.handlers.set("connectors.token.save", () => ({ ok: true, id: "gamma", tokenSet: true }));

		const host = await mount(fake);
		const initialRow = rowFor(host, "Gamma API");
		await act(async () => button(initialRow, "连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		// Connect reported `needsTokenConfig`, so the dialog carrying the form is
		// open rather than an inline expansion under the row.
		const detail = detailDialog();
		const input = detail.querySelector("input") as HTMLInputElement;
		expect(input === undefined).toBe(false);
		await act(async () => typeInto(input, "secret"));
		await act(async () => button(detail, "保存并连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		expect(fake.calls("connectors.token.save")).toEqual([{ id: "gamma", values: { API_KEY: "secret" } }]);
		expect(fake.calls("connectors.connect")).toHaveLength(2);
	});
	test("asks for explicit approval before enabling a stdio connector", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		const calls: unknown[] = [];
		fake.handlers.set("connectors.connect", params => {
			calls.push(params);
			const id = (params as { id?: string }).id;
			if (id !== "delta") return { ok: true, id, needsAuth: false, status: "connected" };
			return (params as { approve?: boolean }).approve
				? {
						ok: true,
						id,
						name: "Delta Stdio",
						serverName: "connector:delta",
						needsAuth: false,
						status: "connected",
					}
				: {
						ok: false,
						id,
						name: "Delta Stdio",
						serverName: "connector:delta",
						needsAuth: false,
						needsApproval: true,
						command: "node",
						args: ["server.js"],
						status: "disconnected",
					};
		});

		const host = await mount(fake);
		const row = rowFor(host, "Delta Stdio");
		await act(async () => button(row, "连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		const approval = detailDialog();
		expect(approval.textContent).toContain("node server.js");
		const approveButton = button(approval, "允许并连接");
		await act(async () => approveButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		expect(calls).toEqual([{ id: "delta" }, { id: "delta", approve: true }]);
	});
	test("runs a CLI connector through approval and device-code authorization", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		const calls: unknown[] = [];
		fake.handlers.set("connectors.connect", params => {
			calls.push(params);
			const input = params as { id?: string; approve?: boolean };
			if (input.id !== "echo-cli") return { ok: true, id: input.id, needsAuth: false, status: "connected" };
			if (!input.approve) {
				return {
					ok: false,
					id: input.id,
					name: "Echo CLI",
					serverName: "connector:echo-cli",
					needsAuth: false,
					needsApproval: true,
					installCommand: "npm install -g echo-cli",
					authCommand: "echo-cli auth login",
					status: "disconnected",
				};
			}
			return {
				ok: false,
				id: input.id,
				name: "Echo CLI",
				serverName: "connector:echo-cli",
				needsAuth: false,
				needsCliAuth: true,
				flowId: "cli-flow-1",
				authorizationUrl: "https://example.com/device",
				userCode: "ABCD-1234",
				status: "connecting",
			};
		});
		fake.handlers.set("connectors.cli.status", () => ({
			flowId: "cli-flow-1",
			connectorId: "echo-cli",
			status: "success",
		}));
		fake.handlers.set("connectors.cli.cancel", () => ({ ok: true }));

		const host = await mount(fake);
		const row = rowFor(host, "Echo CLI");
		await act(async () => button(row, "连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		const approval = detailDialog();
		expect(approval.textContent).toContain("CLI 授权");
		expect(approval.textContent).not.toContain("无需授权");
		expect(approval.textContent).toContain("允许安装或授权 CLI");
		expect(approval.textContent).toContain("npm install -g echo-cli");
		await act(async () => button(approval, "允许并连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		const auth = detailDialog();
		expect(auth.textContent).toContain("ABCD-1234");
		expect(auth.textContent).toContain("https://example.com/device");
		expect(calls).toEqual([{ id: "echo-cli" }, { id: "echo-cli", approve: true }]);

		await Bun.sleep(1100);
		await flush(4);
		expect(fake.calls("connectors.cli.status").length).toBeGreaterThan(0);
	});

	test("tests a stdio connector by name and reports the server's tools", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		let resolveProbe: ((value: unknown) => void) | null = null;
		fake.handlers.set(
			"mcp.servers.probe",
			() =>
				new Promise(resolve => {
					resolveProbe = resolve;
				}),
		);

		const host = await mount(fake);
		const detail = await openDetail(host, "Delta Stdio");
		await act(async () => button(detail, "测试连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(2);

		// Only the server name crosses the wire: the daemon reads `command`/`args`
		// from the installed config, so a stdio row is testable at all.
		expect(fake.calls("mcp.servers.probe")).toEqual([{ name: "connector:delta" }]);
		// The handshake can take seconds: the button is disabled and named for
		// the pending state so a second click cannot start another probe.
		expect(button(detailDialog(), "测试中").disabled).toBe(true);

		await act(async () => {
			resolveProbe?.({
				name: "connector:delta",
				ok: true,
				serverInfo: { name: "probe-fixture", version: "1.0.0" },
				toolNames: ["echo"],
			});
		});
		await flush(4);

		expect(detailDialog().textContent).toContain("probe-fixture · 1 个工具");
		// A probe must never mount the server: connect/disconnect stay untouched.
		expect(fake.calls("connectors.connect")).toEqual([]);
		expect(fake.calls("connectors.disconnect")).toEqual([]);
	});

	test("shows the probe failure reason in the detail dialog", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		fake.handlers.set("mcp.servers.probe", () => ({
			name: "connector:gamma",
			ok: false,
			error: "HTTP 401 Unauthorized",
		}));

		const host = await mount(fake);
		const detail = await openDetail(host, "Gamma API");
		await act(async () => button(detail, "测试连接").dispatchEvent(new MouseEvent("click", { bubbles: true })));
		await flush(4);

		expect(detailDialog().textContent).toContain("HTTP 401 Unauthorized");
		// The token row is probed by name too — its header never rides the wire.
		expect(fake.calls("mcp.servers.probe")).toEqual([{ name: "connector:gamma" }]);
		expect(fake.calls("connectors.connect")).toEqual([]);
	});

	test("offers the by-name probe on stdio, token, and OAuth rows", async () => {
		const fake = new FakeRpc();
		fake.handlers.set("connectors.catalog.list", () => catalogResponse());
		const host = await mount(fake);

		const offersProbe = async (name: string): Promise<boolean> => {
			const detail = await openDetail(host, name);
			return [...detail.querySelectorAll("button")].some(candidate => candidate.textContent?.trim() === "测试连接");
		};

		expect(await offersProbe("Beta Docs")).toBe(true);
		// The daemon resolves each installed config and injects its credentials,
		// so stdio `args`, token headers, and OAuth grants no longer block testing.
		expect(await offersProbe("Delta Stdio")).toBe(true);
		expect(await offersProbe("Gamma API")).toBe(true);
		expect(await offersProbe("Alpha Meetings")).toBe(true);
		// A managed CLI connector has no MCP server behind it.
		expect(await offersProbe("Echo CLI")).toBe(false);
	});
});
