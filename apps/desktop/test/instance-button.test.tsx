import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import type { RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { InstanceButton } from "@musepi/client-ui-connection/src/client/InstanceButton";
import { InstanceManagerDialog } from "@musepi/client-ui-connection/src/client/InstanceManagerDialog";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { SettingsView } from "../src/plugins/settings-shell/SettingsView";

/**
 * Instance pill contract — the header's leading seat.
 *
 * The instance entry used to live two clicks deep: folded into the rail
 * account menu as a section whose open-state belonged to another menu, so
 * its meta refresh and reachability probes never ran there, and its
 * trigger named every daemon 「本地」. These assertions pin the pill that
 * replaced it:
 *  * the trigger names the CURRENT instance (token-free endpoint match:
 *    the live URL may carry `?token=`, the stored row never does);
 *  * opening the menu re-probes `system.meta` (version + latency show);
 *  * a host row is a real button (wash == target), its remove control a
 *    sibling that never triggers a switch, hover-revealed by hover +
 *    `:focus-visible` only;
 *  * the active host cannot be "switched to", the empty list says so;
 *  * 添加远程实例 leaves the popover (shell-level dialog stays interactive),
 *    设置 opens app settings;
 *  * in the header the pill seats in the fixed leading cluster, the
 *    history arrows disable at the stack ends, and the command capsule
 *    sits beside them in the leading cluster (W438), opening the palette.
 */

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const HOSTS: RemoteHost[] = [
	{ id: "h1", label: "build-box", url: "ws://192.168.1.20:8300", token: "secret-1" },
	{ id: "h2", label: "laptop", url: "ws://127.0.0.1:9400" },
];

const mounted: Root[] = [];
const realFetch = globalThis.fetch;
let closeCalls = 0;

beforeEach(() => {
	// The reachability probe fetches each host's /healthz on open; a stub
	// keeps the test off the real network (and lets the dot mean "answered").
	globalThis.fetch = (async () => ({ ok: true })) as unknown as typeof fetch;
	closeCalls = 0;
	(window as unknown as { close: () => void }).close = () => {
		closeCalls += 1;
	};
	(window as unknown as { electronAPI: unknown }).electronAPI = {
		checkUpdates: async () => null,
		getAppVersion: async () => "1.2.3",
	};
});

afterEach(async () => {
	globalThis.fetch = realFetch;
	delete (window as unknown as Record<string, unknown>).electronAPI;
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 160));
	});
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

interface Calls {
	meta: number;
	switchHost: Array<RemoteHost | null>;
	remove: string[];
	reconnect: number;
	manager: number;
	disclaimer: number;
	settings: number;
}

function makeRpc(calls: Calls): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "system.meta") {
				calls.meta += 1;
				return { version: "1.2.3", musepiVersion: "1.2.3" };
			}
			if (method === "remote.hosts") return { hosts: [], sshfs: true };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function makeCalls(): Calls {
	return { meta: 0, switchHost: [], remove: [], reconnect: 0, manager: 0, disclaimer: 0, settings: 0 };
}

function renderPill(
	overrides: {
		connected?: boolean;
		connecting?: boolean;
		daemonUrl?: string;
		hosts?: RemoteHost[];
		activeTargetId?: string | null;
		switchingTargetId?: string | null;
		summaryLabel?: string | null;
		calls?: Calls;
	} = {},
): {
	host: HTMLElement;
	calls: Calls;
	trigger: () => HTMLButtonElement;
} {
	const calls = overrides.calls ?? makeCalls();
	const rpc = makeRpc(calls);
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push(root);
	act(() => {
		root.render(
			<InstanceButton
				rpc={rpc}
				connected={overrides.connected ?? true}
				connecting={overrides.connecting}
				daemonUrl={overrides.daemonUrl ?? "ws://127.0.0.1:8300"}
				hosts={overrides.hosts ?? HOSTS}
				activeTargetId={overrides.activeTargetId}
				switchingTargetId={overrides.switchingTargetId}
				summaryLabel={overrides.summaryLabel}
				onSwitchHost={h => calls.switchHost.push(h)}
				onRemoveHost={id => calls.remove.push(id)}
				onReconnect={() => {
					calls.reconnect += 1;
				}}
				onOpenManager={() => {
					calls.manager += 1;
				}}
				onOpenDisclaimer={() => {
					calls.disclaimer += 1;
				}}
				onOpenSettings={() => {
					calls.settings += 1;
				}}
			/>,
		);
	});
	const trigger = (): HTMLButtonElement => {
		const el = host.querySelector<HTMLButtonElement>(".gui-instance-btn");
		if (!el) throw new Error("no instance pill");
		return el;
	};
	return { host, calls, trigger };
}

async function openMenu(trigger: () => HTMLButtonElement): Promise<HTMLElement> {
	await act(async () => trigger().click());
	const menu = document.querySelector<HTMLElement>(".gui-instance-menu");
	if (!menu) throw new Error("instance menu did not open");
	return menu;
}

async function settleMenuExit(): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 200));
	});
}

describe("the instance pill names the current instance", () => {
	test("no stored row matches → 本地, as a header menu trigger", () => {
		const { trigger } = renderPill({ hosts: [] });
		const pill = trigger();
		expect(pill.textContent).toContain(t("general.local"));
		expect(pill.getAttribute("data-header-trigger")).toBe("instance");
		expect(pill.getAttribute("aria-haspopup")).toBe("menu");
		expect(pill.getAttribute("aria-expanded")).toBe("false");
		expect(pill.classList.contains("gui-instance-btn--offline")).toBe(false);
	});

	test("a token-bearing live URL still matches its stored row by name", () => {
		// daemonUrl is the CONNECTED endpoint (`?token=` included); the
		// stored row keeps the secret out of its own url. Raw equality
		// named this daemon 「本地」 — the token-free compare must not.
		const { trigger } = renderPill({ daemonUrl: "ws://192.168.1.20:8300?token=secret-1" });
		expect(trigger().textContent).toContain("build-box");
		expect(trigger().textContent).not.toContain("secret-1");
	});

	test("a stored row without a token still matches a token-bearing live URL", () => {
		const rows: RemoteHost[] = [{ id: "hx", label: "plain-box", url: "ws://10.0.0.9:8300" }];
		const { trigger } = renderPill({ hosts: rows, daemonUrl: "ws://10.0.0.9:8300?token=whatever" });
		expect(trigger().textContent).toContain("plain-box");
	});

	test("disconnected paints the offline tint, not just a dot colour", () => {
		const { trigger } = renderPill({ connected: false });
		expect(trigger().classList.contains("gui-instance-btn--offline")).toBe(true);
	});
});

describe("the instance menu", () => {
	test("opening re-probes system.meta and keeps diagnostics behind the disclosure", async () => {
		const { calls, trigger } = renderPill();
		expect(calls.meta).toBe(0);
		const menu = await openMenu(trigger);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 30));
		});
		expect(calls.meta).toBeGreaterThanOrEqual(1);
		const text = menu.textContent ?? "";
		// The first screen names this computer and the remote section; the
		// diagnostics (endpoint, latency, version, browser bridge) start folded.
		expect(text).toContain(t("settings.thisComputer"));
		expect(text).toContain(t("settings.remoteInstances"));
		expect(text).toContain(t("settings.localDaemon"));
		expect(text).toContain(t("transcript.connected"));
		const toggle = menu.querySelector<HTMLButtonElement>(".gui-instance-diag-summary");
		expect(toggle === null).toBe(false);
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");
		const diag = menu.querySelector<HTMLElement>("[data-instance-diagnostics]");
		const collapse = diag?.closest(".gui-collapse");
		expect(collapse?.getAttribute("aria-hidden")).toBe("true");
		await act(async () => toggle?.click());
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");
		expect(collapse?.getAttribute("aria-hidden")).toBe("false");
		const details = diag?.textContent ?? "";
		expect(details).toContain("127.0.0.1:8300");
		expect(details).toContain("1.2.3");
		expect(details).toContain("ms");
		expect(details).toContain(t("tools.browserBridge"));
		// Tokens never render, on any row.
		expect(text).not.toContain("secret-1");
		expect(trigger().getAttribute("aria-expanded")).toBe("true");
	});

	test("switch list stays on the first screen; process actions sit in a separate trailing group", async () => {
		const { trigger } = renderPill();
		const menu = await openMenu(trigger);
		const local = menu.querySelector<HTMLElement>("[data-instance-local]");
		const diag = menu.querySelector<HTMLElement>(".gui-instance-diag");
		const hosts = menu.querySelector<HTMLElement>(".gui-instance-hosts");
		const add = menu.querySelector<HTMLElement>("[data-instance-add]");
		const danger = menu.querySelector<HTMLElement>("[data-instance-danger]");
		expect(Boolean(local && diag && hosts && add && danger)).toBe(true);
		const precedes = (a: Element | null, b: Element | null): boolean =>
			Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
		expect(precedes(local, diag)).toBe(true);
		expect(precedes(diag, hosts)).toBe(true);
		expect(precedes(hosts, add)).toBe(true);
		expect(precedes(add, danger)).toBe(true);
		expect(add?.textContent).toContain(t("settings.addRemoteInstance"));
		expect(danger?.textContent).toContain(t("settings.instanceProcessActions"));
		expect(danger?.querySelectorAll("[data-instance-process-action]")).toHaveLength(2);
		expect(danger?.querySelector('[data-instance-process-action="restart-daemon"]')?.textContent).toContain(
			t("general.restartDaemon"),
		);
		expect(danger?.querySelector('[data-instance-process-action="quit-app"]')?.textContent).toContain(
			t("general.quitApp"),
		);
		const disclaimer = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(b =>
			(b.textContent ?? "").includes(t("settings.viewRemoteDisclaimer")),
		);
		expect(disclaimer === undefined).toBe(false);
		expect(hosts?.contains(disclaimer ?? null)).toBe(false);
		expect(danger?.contains(disclaimer ?? null)).toBe(false);
	});

	test("a browser tab hides daemon restart and quit actions", async () => {
		delete (window as unknown as Record<string, unknown>).electronAPI;
		const { trigger } = renderPill();
		const menu = await openMenu(trigger);
		expect(menu.querySelector("[data-instance-danger]") === null).toBe(true);
		expect(menu.textContent ?? "").not.toContain(t("general.restartDaemon"));
		expect(menu.textContent ?? "").not.toContain(t("general.quitApp"));
		expect(menu.textContent ?? "").toContain(t("general.reconnect"));
	});

	test("an empty host list says so instead of vanishing", async () => {
		const { trigger } = renderPill({ hosts: [] });
		const menu = await openMenu(trigger);
		expect(menu.textContent ?? "").toContain(t("settings.instanceListEmpty"));
		expect(menu.querySelectorAll("[data-instance-host]")).toHaveLength(0);
	});

	test("switching hosts goes through the row button and closes the menu", async () => {
		const { calls, trigger } = renderPill();
		const menu = await openMenu(trigger);
		const row = menu.querySelector<HTMLButtonElement>('[data-instance-host="h1"]');
		expect(row === null).toBe(false);
		expect(row?.tagName).toBe("BUTTON");
		await act(async () => row?.click());
		expect(calls.switchHost).toEqual([HOSTS[0]]);
		await settleMenuExit();
		expect(document.querySelector(".gui-instance-menu") === null).toBe(true);
	});

	test("the active host row is disabled — you are already there", async () => {
		const { calls, trigger } = renderPill({ daemonUrl: "ws://127.0.0.1:9400" });
		const menu = await openMenu(trigger);
		const active = menu.querySelector<HTMLButtonElement>('[data-instance-host="h2"]');
		expect(active?.disabled).toBe(true);
		await act(async () => active?.click());
		expect(calls.switchHost).toEqual([]);
		const other = menu.querySelector<HTMLButtonElement>('[data-instance-host="h1"]');
		expect(other?.disabled).toBe(false);
	});

	test("remove is a sibling of the row button, never nested in it, and never switches", async () => {
		const { calls, trigger } = renderPill();
		const menu = await openMenu(trigger);
		const remove = menu.querySelector<HTMLButtonElement>('[data-instance-remove="h2"]');
		expect(remove === null).toBe(false);
		expect(remove?.tagName).toBe("BUTTON");
		expect(remove?.closest("[data-instance-host]") === null).toBe(true);
		await act(async () => remove?.click());
		expect(calls.remove).toEqual(["h2"]);
		expect(calls.switchHost).toEqual([]);
	});

	test("the remove reveal is hover + :focus-visible — never :focus-within", async () => {
		const raw = await Bun.file(new URL("../src/styles/gui-chat.css", import.meta.url)).text();
		// Comments may name the forbidden pattern; judge selectors only.
		const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");
		expect(css).toContain(".gui-instance-host:hover .gui-instance-host-remove");
		expect(css).toContain(".gui-instance-host-remove:focus-visible");
		expect(/:focus-within[^{]*gui-instance-host-remove/.test(css)).toBe(false);
		expect(/\.gui-instance-host[^{]*:focus-within/.test(css)).toBe(false);
	});

	test("add-remote and settings rows fire their callbacks", async () => {
		const { calls, trigger } = renderPill();
		const menu = await openMenu(trigger);
		const addRemote = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(b =>
			(b.textContent ?? "").includes(t("settings.addRemoteInstance")),
		);
		expect(addRemote === undefined).toBe(false);
		await act(async () => addRemote?.click());
		expect(calls.manager).toBe(1);
		await settleMenuExit();

		const menu2 = await openMenu(trigger);
		const settings = [...menu2.querySelectorAll<HTMLButtonElement>("button")].find(
			b => (b.textContent ?? "").trim() === t("settings.settings"),
		);
		expect(settings === undefined).toBe(false);
		await act(async () => settings?.click());
		expect(calls.settings).toBe(1);
		await settleMenuExit();
		expect(document.querySelector(".gui-instance-menu") === null).toBe(true);
	});

	test("manager, disclaimer, reconnect and quit rows fire their callbacks", async () => {
		const { calls, trigger } = renderPill();
		const menu = await openMenu(trigger);
		const byText = (needle: string): HTMLButtonElement => {
			const el = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(b =>
				(b.textContent ?? "").includes(needle),
			);
			if (!el) throw new Error(`no menu row ${needle}`);
			return el;
		};
		await act(async () => byText(t("settings.viewRemoteDisclaimer")).click());
		expect(calls.disclaimer).toBe(1);
		await settleMenuExit();

		const menu2 = await openMenu(trigger);
		await act(async () =>
			[...menu2.querySelectorAll<HTMLButtonElement>("button")]
				.find(b => (b.textContent ?? "").includes(t("general.reconnect")))
				?.click(),
		);
		expect(calls.reconnect).toBe(1);
		await settleMenuExit();

		const menu3 = await openMenu(trigger);
		await act(async () =>
			[...menu3.querySelectorAll<HTMLButtonElement>("button")]
				.find(b => (b.textContent ?? "").includes(t("general.quitApp")))
				?.click(),
		);
		expect(closeCalls).toBe(1);
	});

	test("instance management closes the menu and the shell dialog stays interactive", async () => {
		function Fixture({ rpc }: { rpc: RpcClient }) {
			const [managerOpen, setManagerOpen] = useState(false);
			return (
				<>
					<InstanceButton
						rpc={rpc}
						connected
						daemonUrl="ws://127.0.0.1:8300"
						hosts={HOSTS}
						onSwitchHost={() => {}}
						onRemoveHost={() => {}}
						onReconnect={() => {}}
						onOpenManager={() => setManagerOpen(true)}
						onOpenDisclaimer={() => {}}
					/>
					<InstanceManagerDialog
						open={managerOpen}
						onClose={() => setManagerOpen(false)}
						rpc={rpc}
						connected
						daemonUrl="ws://127.0.0.1:8300"
						hosts={HOSTS}
						onSwitchHost={() => {}}
						onAddTarget={() => {}}
						onRemoveHost={() => {}}
						onDisconnect={() => {}}
						onOpenDisclaimer={() => {}}
					/>
				</>
			);
		}
		const rpc = makeRpc(makeCalls());
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.push(root);
		await act(async () => root.render(<Fixture rpc={rpc} />));
		const pill = host.querySelector<HTMLButtonElement>(".gui-instance-btn")!;
		const menu = await openMenu(() => pill);
		const manage = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(b =>
			(b.textContent ?? "").includes(t("settings.addRemoteInstance")),
		);
		expect(manage === undefined).toBe(false);
		await act(async () => manage?.click());
		await settleMenuExit();
		// The popover that owned the click is gone; the dialog it opened is
		// a shell sibling, so its inner clicks do not unmount with the menu.
		expect(document.querySelector(".gui-instance-menu") === null).toBe(true);
		const dialog = document.querySelector<HTMLElement>(".gui-dialog--instance-manager");
		expect(dialog === null).toBe(false);
		const add = dialog?.querySelector<HTMLButtonElement>(".gui-loc-add");
		await act(async () => add?.click());
		expect(dialog?.querySelector(".gui-conn-form") === null).toBe(false);
	});
});

describe("the pill in the header", () => {
	test("leads the session title row and toggles its menu", async () => {
		const calls = makeCalls();
		const rpc = makeRpc(calls);
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/workspace");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.push(root);
		await act(async () => {
			root.render(
				<GuiHeader
					store={store}
					rpc={rpc}
					sideCollapsed={false}
					onNewSession={() => {}}
					onOpenSettings={() => {}}
					terminalOpen={false}
					onToggleTerminal={() => {}}
					project={null}
					onAddProject={() => {}}
					sessions={[]}
					onSelectSession={() => {}}
					onRenameSession={() => {}}
					onOpenCollab={() => {}}
					onDeleteSession={async () => true}
					instanceControl={
						<InstanceButton
							rpc={rpc}
							connected
							daemonUrl="ws://192.168.1.20:8300?token=secret-1"
							hosts={HOSTS}
							onSwitchHost={h => calls.switchHost.push(h)}
							onRemoveHost={() => {}}
							onReconnect={() => {}}
							onOpenManager={() => {}}
							onOpenDisclaimer={() => {}}
						/>
					}
				/>,
			);
		});
		const pill = host.querySelector<HTMLButtonElement>('[data-header-trigger="instance"]');
		expect(pill === null).toBe(false);
		expect(pill?.textContent).toContain("build-box");
		// The pill seats in the fixed leading cluster (hamburger row), over
		// the shared 48px band — not in the chat column's flow.
		expect(host.querySelector(".gui-header-menu")?.contains(pill)).toBe(true);
		// The pill precedes the session breadcrumb in the header row.
		const title = host.querySelector<HTMLElement>('[data-header-breadcrumb="true"]');
		expect(title === null).toBe(false);
		expect(pill && title && (pill.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(
			true,
		);
		const menu = await openMenu(() => pill!);
		expect(menu.textContent ?? "").toContain("build-box");
		await act(async () => pill?.click());
		await settleMenuExit();
		expect(document.querySelector(".gui-instance-menu") === null).toBe(true);
		expect(pill?.getAttribute("aria-expanded")).toBe("false");
	});

	test("history arrows and the command capsule live in the leading cluster", async () => {
		const calls = { back: 0, forward: 0, search: 0 };
		const rpc = makeRpc(makeCalls());
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.push(root);
		await act(async () => {
			root.render(
				<GuiHeader
					store={null}
					rpc={rpc}
					sideCollapsed={false}
					onNewSession={() => {}}
					onOpenSettings={() => {}}
					terminalOpen={false}
					onToggleTerminal={() => {}}
					project={null}
					onAddProject={() => {}}
					sessions={[]}
					onSelectSession={() => {}}
					onRenameSession={() => {}}
					onOpenCollab={() => {}}
					onDeleteSession={async () => true}
					onOpenSearch={() => {
						calls.search += 1;
					}}
					onGoBack={() => {
						calls.back += 1;
					}}
					onGoForward={() => {
						calls.forward += 1;
					}}
					canGoBack={false}
					canGoForward
				/>,
			);
		});
		const back = host.querySelector<HTMLButtonElement>('[data-header-nav="back"]');
		const forward = host.querySelector<HTMLButtonElement>('[data-header-nav="forward"]');
		expect(back === null).toBe(false);
		expect(forward === null).toBe(false);
		// Both arrows sit in the fixed cluster with the hamburger.
		expect(host.querySelector(".gui-header-menu")?.contains(back)).toBe(true);
		expect(host.querySelector(".gui-header-menu")?.contains(forward)).toBe(true);
		// Stack ends disable instead of leaving dead controls.
		expect(back?.disabled).toBe(true);
		expect(forward?.disabled).toBe(false);
		await act(async () => back?.click());
		expect(calls.back).toBe(0);
		await act(async () => forward?.click());
		expect(calls.forward).toBe(1);
		// The centred command capsule opens the palette.
		const capsule = host.querySelector<HTMLButtonElement>('[data-header-trigger="command"]');
		expect(capsule?.textContent).toContain(t("general.commandCapsule"));
		// W438: the capsule seats in the leading window cluster after the
		// arrows, not between the tab strip and the trailing controls.
		expect(host.querySelector(".gui-header-menu")?.contains(capsule)).toBe(true);
		expect(
			forward && capsule && (forward.compareDocumentPosition(capsule) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
		).toBe(true);
		await act(async () => capsule?.click());
		expect(calls.search).toBe(1);
	});
});

describe("the pill in the settings shell", () => {
	// The GuiHeader is resident above the keeper/settings siblings, so the
	// pill has ONE live mount (the header's leading cluster) in both states:
	// switching daemon from inside settings never means leaving settings
	// first, and no second seat in the settings shell competes with it.
	function settingsRpc(calls: Calls): RpcClient {
		return {
			request: async (method: string) => {
				if (method === "system.meta") {
					calls.meta += 1;
					return { version: "1.2.3", musepiVersion: "1.2.3" };
				}
				if (method === "extensions.list") {
					return {
						extensions: [],
						tabs: [],
						providers: [],
						components: [],
						toolViews: [],
						widgets: [],
						statusBarSegments: [],
						slots: { exact: [], prefixes: [] },
					};
				}
				if (method === "providers.list") return { oauth: [], api: [] };
				if (method === "models.listCustom") return { providers: {} };
				if (method === "session.list") return [];
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
	}

	async function mountSettingsColumn(): Promise<{ container: HTMLElement; calls: Calls }> {
		const calls = makeCalls();
		const rpc = settingsRpc(calls);
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.push(root);
		await act(async () => {
			root.render(
				<div>
					<GuiHeader
						store={null}
						rpc={rpc}
						sideCollapsed={false}
						settingsActive
						onNewSession={() => {}}
						onOpenSettings={() => {}}
						onOpenSearch={() => {}}
						onGoBack={() => {}}
						onGoForward={() => {}}
						terminalOpen={false}
						onToggleTerminal={() => {}}
						project={null}
						onAddProject={() => {}}
						sessions={[]}
						onSelectSession={() => {}}
						onRenameSession={() => {}}
						onOpenCollab={() => {}}
						onDeleteSession={async () => true}
						instanceControl={
							<InstanceButton
								rpc={rpc}
								connected
								daemonUrl="ws://192.168.1.20:8300?token=secret-1"
								hosts={HOSTS}
								onSwitchHost={h => calls.switchHost.push(h)}
								onRemoveHost={() => {}}
								onReconnect={() => {}}
								onOpenManager={() => {}}
								onOpenDisclaimer={() => {}}
							/>
						}
					/>
					<SettingsView rpc={rpc} sessionId={null} settingsShell={{ providerEvent: null, onBack: () => {} }} />
				</div>,
			);
			await new Promise(resolve => setTimeout(resolve, 60));
		});
		return { container, calls };
	}

	test("the pill leads the resident header while settings is up and its menu switches hosts", async () => {
		const { container, calls } = await mountSettingsColumn();
		// No second topbar: the settings view carries no drag strip of its own.
		expect(container.querySelector(".gui-settings-drag") === null).toBe(true);
		const cluster = container.querySelector(".gui-header-menu");
		const pill = cluster?.querySelector<HTMLButtonElement>('[data-header-trigger="instance"]');
		expect(pill === null).toBe(false);
		expect(pill?.textContent).toContain("build-box");
		const menu = await openMenu(() => pill!);
		const row = menu.querySelector<HTMLButtonElement>('[data-instance-host="h2"]');
		await act(async () => row?.click());
		expect(calls.switchHost).toEqual([HOSTS[1]]);
	});

	test("settings mode hides the session switcher (its surface is not on screen)", async () => {
		const { container } = await mountSettingsColumn();
		expect(container.querySelector('[data-header-trigger="switcher"]') === null).toBe(true);
		// The title seat exists for the settings shell's section name portal.
		expect(container.querySelector("#gui-settings-header-title-slot") === null).toBe(false);
	});
});

describe("the manager dialog matches the pill's model", () => {
	async function renderDialog(overrides: { connected?: boolean; daemonUrl?: string } = {}): Promise<HTMLElement> {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.push(root);
		const rpc = makeRpc(makeCalls());
		await act(async () => {
			root.render(
				<InstanceManagerDialog
					open
					onClose={() => {}}
					rpc={rpc}
					connected={overrides.connected ?? true}
					daemonUrl={overrides.daemonUrl ?? "ws://127.0.0.1:8300"}
					hosts={HOSTS}
					onSwitchHost={() => {}}
					onAddTarget={() => {}}
					onRemoveHost={() => {}}
					onDisconnect={() => {}}
					onOpenDisclaimer={() => {}}
				/>,
			);
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		return host;
	}

	test("a token-bearing live URL marks its stored row current (and unswitchable)", async () => {
		await renderDialog({ daemonUrl: "ws://192.168.1.20:8300?token=secret-1" });
		const rows = Array.from(document.body.querySelectorAll<HTMLElement>(".gui-loc-row"));
		const rowFor = (label: string): HTMLElement => {
			const row = rows.find(node => (node.textContent ?? "").includes(label));
			if (!row) throw new Error(`no dialog row ${label}`);
			return row;
		};
		const main = (row: HTMLElement): HTMLButtonElement => row.firstElementChild as HTMLButtonElement;
		expect(main(rowFor("build-box")).disabled).toBe(true);
		expect(main(rowFor(t("general.local"))).disabled).toBe(false);
	});

	test("disconnect is disabled while nothing is connected", async () => {
		await renderDialog({ connected: false });
		const foot = document.body.querySelector<HTMLElement>(".gui-loc-foot");
		const disconnect = Array.from(foot?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(b =>
			(b.textContent ?? "").includes(t("settings.disconnectCurrent")),
		);
		expect(disconnect === undefined).toBe(false);
		expect(disconnect?.disabled).toBe(true);
	});
});

describe("activeTargetId tie-breaking and switching back to local", () => {
	test("local activeTargetId stays 本地 even when a legacy WSL row shares ws://127.0.0.1:8300", () => {
		const wslHosts: RemoteHost[] = [{ id: "wsl-1", label: "WSL-Ubuntu26", url: "ws://127.0.0.1:8300" }];
		const { trigger } = renderPill({
			hosts: wslHosts,
			daemonUrl: "ws://127.0.0.1:8300",
			activeTargetId: "local",
		});
		expect(trigger().textContent).toContain(t("general.local"));
		expect(trigger().textContent).not.toContain("WSL-Ubuntu26");
	});

	test("when on WSL/remote, clicking the local row invokes onSwitchHost(null)", async () => {
		const wslHosts: RemoteHost[] = [{ id: "wsl-1", label: "WSL-Ubuntu26", url: "ws://127.0.0.1:8301" }];
		const { trigger, calls } = renderPill({
			hosts: wslHosts,
			daemonUrl: "ws://127.0.0.1:8301",
			activeTargetId: "wsl-1",
		});
		expect(trigger().textContent).toContain("WSL-Ubuntu26");
		const menu = await openMenu(trigger);
		const localBtn = menu.querySelector<HTMLButtonElement>("[data-instance-switch-local]");
		expect(localBtn !== null).toBe(true);
		await act(async () => localBtn?.click());
		await settleMenuExit();
		expect(calls.switchHost).toEqual([null]);
	});

	test("connecting remote target shows amber pulse in header, spinner in row, no local refresh spinner, and hides local restart", async () => {
		const wslHosts: RemoteHost[] = [{ id: "wsl-1", label: "WSL", url: "ws://127.0.0.1:63527" }];
		const { trigger } = renderPill({
			hosts: wslHosts,
			daemonUrl: "ws://127.0.0.1:63527",
			activeTargetId: "wsl-1",
			connected: false,
			connecting: true,
		});
		// Header pill is NOT marked offline red while connecting.
		expect(trigger().className).not.toContain("gui-instance-btn--offline");
		expect(trigger().innerHTML).toContain("--color-warning");
		const menu = await openMenu(trigger);
		// Local daemon row has no refresh button/spinner while viewing WSL.
		expect(menu.querySelector(".gui-instance-local .gui-instance-refresh") === null).toBe(true);
		// Active remote row shows a spinner instead of a misleading green dot.
		const activeRow = menu.querySelector<HTMLButtonElement>('[data-instance-host="wsl-1"]');
		expect(activeRow?.innerHTML).toContain("animate-spin");
		expect(activeRow?.innerHTML).not.toContain("--color-success");
		// Local restart-daemon action is hidden when viewing a remote instance.
		expect(menu.querySelector('[data-instance-process-action="restart-daemon"]') === null).toBe(true);
	});

	test("offline active remote target shows danger dot in both header and dropdown row", async () => {
		const wslHosts: RemoteHost[] = [{ id: "wsl-1", label: "WSL", url: "ws://127.0.0.1:63527" }];
		const { trigger } = renderPill({
			hosts: wslHosts,
			daemonUrl: "ws://127.0.0.1:63527",
			activeTargetId: "wsl-1",
			connected: false,
			connecting: false,
		});
		expect(trigger().className).toContain("gui-instance-btn--offline");
		expect(trigger().innerHTML).toContain("--color-danger");
		const menu = await openMenu(trigger);
		const activeRow = menu.querySelector<HTMLButtonElement>('[data-instance-host="wsl-1"]');
		expect(activeRow?.innerHTML).toContain("--color-danger");
		expect(activeRow?.innerHTML).not.toContain("--color-success");
	});

	test("summaryLabel overrides the pill label for multi-host empty-state overview without affecting menu rows", async () => {
		const wslHosts: RemoteHost[] = [{ id: "wsl-1", label: "WSL", url: "ws://127.0.0.1:63527" }];
		const { trigger } = renderPill({
			hosts: wslHosts,
			daemonUrl: "ws://127.0.0.1:8300",
			activeTargetId: "local",
			summaryLabel: "2/2 已连接",
		});
		expect(trigger().textContent).toContain("2/2 已连接");
		const menu = await openMenu(trigger);
		expect(menu.textContent ?? "").toContain("WSL");
	});
});
