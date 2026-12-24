import "./happy-dom-shim";
import { afterAll, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { RemoteAccessDialog } from "@musepi/client-ui-connection/src/client/RemoteAccessDialog";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

setLocale("zh-CN");
afterAll(() => setLocale("en-US"));

interface DialogHarness {
	host: HTMLDivElement;
	root: Root;
	dialog(): HTMLElement;
	unmount(): Promise<void>;
}

interface RpcBehaviors {
	status?: unknown;
	exposures?: unknown;
	start?: (params: Record<string, unknown>) => unknown;
	pair?: unknown;
	channelsList?: () => unknown;
	channelsPlugins?: () => unknown;
	channelsPairingList?: () => unknown;
	channelsPairingApprove?: (params: Record<string, unknown>) => unknown;
	channelsAccessList?: (params: Record<string, unknown>) => unknown;
	channelsTestMessage?: (params: Record<string, unknown>) => unknown;
}

interface RpcStub {
	request: RpcClient["request"];
	// The dialog subtree reaches the extension registry, which subscribes to
	// the broadcast stream at mount. A stub without it crashes on mount, so
	// the stub carries the same no-op unsubscribe the other suites use.
	addEventListener: RpcClient["addEventListener"];
	emit(event: Parameters<Parameters<RpcClient["addEventListener"]>[0]>[0]): void;
	calls: { method: string; params: unknown }[];
}

const LAN_READY = {
	id: "lan",
	label: "Local network",
	health: "ready",
	detail: "same network only (192.168.1.7)",
	capabilities: { peerInstall: false, publicExposure: false, stableUrl: false, thirdParty: false },
};

const CLOUDFLARED_MISSING = {
	id: "cloudflared",
	label: "Cloudflare Tunnel",
	health: "unavailable",
	detail: "cloudflared is not installed",
	hint: "Install cloudflared, then check again.",
	install: {
		url: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
		commands: {
			darwin: "brew install cloudflared",
			linux: "curl -L https://pkg.cloudflare.com/cloudflared/install.sh | sudo bash",
			win32: "winget install --id Cloudflare.cloudflared",
		},
		note: "MusePi never installs it for you; quick tunnels need no account.",
	},
	capabilities: { peerInstall: false, publicExposure: true, stableUrl: false, thirdParty: true },
};

const EXPOSURES = {
	default: "lan",
	exposures: [LAN_READY, CLOUDFLARED_MISSING],
};

function rpcStub(behaviors: RpcBehaviors = {}): RpcStub {
	const listeners = new Set<Parameters<RpcClient["addEventListener"]>[0]>();
	const calls: { method: string; params: unknown }[] = [];
	const request = (async (method: string, params?: unknown) => {
		calls.push({ method, params });
		switch (method) {
			case "channels.list":
				return behaviors.channelsList ? await behaviors.channelsList() : [];
			case "channels.plugins":
				return behaviors.channelsPlugins ? await behaviors.channelsPlugins() : [];
			case "channels.pairing.list":
				return behaviors.channelsPairingList ? await behaviors.channelsPairingList() : [];
			case "channels.pairing.approve":
				return behaviors.channelsPairingApprove
					? await behaviors.channelsPairingApprove((params ?? {}) as Record<string, unknown>)
					: { ok: true };
			case "channels.access.list":
				return behaviors.channelsAccessList
					? await behaviors.channelsAccessList((params ?? {}) as Record<string, unknown>)
					: { paired: {}, names: {} };
			case "channels.testMessage":
				return behaviors.channelsTestMessage
					? await behaviors.channelsTestMessage((params ?? {}) as Record<string, unknown>)
					: { ok: true };
			case "collab.exposures":
				return behaviors.exposures ?? EXPOSURES;
			case "remote-access.status":
				return behaviors.status ?? { hosting: false };
			case "remote-access.start":
				return behaviors.start
					? await behaviors.start((params ?? {}) as Record<string, unknown>)
					: { hosting: true };
			case "remote-access.pair.generate":
				return behaviors.pair ?? { code: "123456", expiresInSeconds: 600, lanHost: "192.168.1.7" };
			default:
				throw new Error(`unexpected rpc: ${method}`);
		}
	}) as RpcClient["request"];
	const addEventListener = ((handler: Parameters<RpcClient["addEventListener"]>[0]) => {
		listeners.add(handler);
		return () => {
			listeners.delete(handler);
		};
	}) as RpcClient["addEventListener"];
	const emit = (event: Parameters<Parameters<RpcClient["addEventListener"]>[0]>[0]): void => {
		for (const listener of listeners) listener(event);
	};
	return { request, addEventListener, emit, calls };
}

async function flush(): Promise<void> {
	await act(async () => {
		for (let i = 0; i < 6; i++) await Promise.resolve();
	});
}

async function renderDialog(
	stub: RpcStub,
	props: {
		sessionId?: string | null;
		sessionTitle?: string | null;
		initialScope?: "workspace" | "session";
	} = {},
): Promise<DialogHarness> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			createElement(RemoteAccessDialog, {
				rpc: { request: stub.request, addEventListener: stub.addEventListener } as RpcClient,
				sessionId: props.sessionId === undefined ? "session-1" : props.sessionId,
				sessionTitle: props.sessionTitle === undefined ? "Demo" : props.sessionTitle,
				initialScope: props.initialScope,
				open: true,
				onClose: () => {},
				onOpenDisclaimer: () => {},
			}),
		);
	});
	await flush();
	return {
		host,
		root,
		dialog: () => {
			const dialog = document.querySelector('[role="dialog"]');
			if (!(dialog instanceof HTMLElement)) throw new Error("dialog did not render");
			return dialog;
		},
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

function findButton(dialog: HTMLElement, name: string): HTMLButtonElement {
	const button = Array.from(dialog.querySelectorAll("button")).find(el => el.textContent?.includes(name));
	if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${name}`);
	return button;
}

function clickButton(dialog: HTMLElement, name: string): void {
	act(() => findButton(dialog, name).click());
}

function radioGroup(dialog: HTMLElement, label: string): HTMLElement | null {
	return dialog.querySelector(`[role="radiogroup"][aria-label="${label}"]`);
}

function clickRadio(dialog: HTMLElement, groupLabel: string, name: string): void {
	const group = radioGroup(dialog, groupLabel);
	const radio = Array.from(group?.querySelectorAll('[role="radio"]') ?? []).find(el => el.textContent?.includes(name));
	if (!(radio instanceof HTMLButtonElement)) throw new Error(`radio not found: ${groupLabel}/${name}`);
	act(() => radio.click());
}

function exposureCard(dialog: HTMLElement, name: string): HTMLElement {
	const card = Array.from(dialog.querySelectorAll<HTMLElement>(".gui-collab-exposure")).find(el =>
		el.textContent?.includes(name),
	);
	if (!card) throw new Error(`exposure card not found: ${name}`);
	return card;
}

function buttonLabels(dialog: HTMLElement): string[] {
	return Array.from(dialog.querySelectorAll("button")).map(el => el.textContent?.trim() ?? "");
}

describe("RemoteAccessDialog sharing surface", () => {
	test("an unavailable exposure renders per-platform install guidance without starting", async () => {
		const harness = await renderDialog(rpcStub());
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).toContain("需要先安装 Cloudflare Tunnel");
			expect(dialog.textContent).toContain("brew install cloudflared");
			expect(dialog.textContent).toContain("winget install --id Cloudflare.cloudflared");
			expect(dialog.textContent).toContain("MusePi never installs it for you");
			expect(findButton(dialog, "查看安装指南").disabled).toBe(false);

			clickRadio(dialog, "网络方式", "Cloudflare Tunnel");
			expect(findButton(dialog, "开始共享").disabled).toBe(true);
			clickRadio(dialog, "网络方式", "局域网");
			expect(findButton(dialog, "开始共享").disabled).toBe(false);
		} finally {
			await harness.unmount();
		}
	});

	test("a failed start is one error block with a retry action and technical details", async () => {
		const stub = rpcStub({
			start: () => {
				throw new Error("relay port unavailable");
			},
		});
		const harness = await renderDialog(stub);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "开始共享");
			await flush();
			const alerts = dialog.querySelectorAll<HTMLElement>('.gui-collab-share [role="alert"]');
			expect(alerts).toHaveLength(1);
			const alert = alerts[0];
			const visible = alert?.querySelector("p");
			expect(visible?.textContent).toContain("检查网络方式后重试");
			expect(visible?.textContent).not.toContain("relay port unavailable");
			expect(alert?.querySelector(".gui-collab-technical")?.textContent).toContain("relay port unavailable");
			const retries = Array.from(dialog.querySelectorAll("button")).filter(el => el.textContent?.includes("重试"));
			expect(retries).toHaveLength(1);
			expect(Array.from(dialog.querySelectorAll("button")).some(el => el.textContent?.includes("开始共享"))).toBe(
				false,
			);

			clickRadio(dialog, "网络方式", "Cloudflare Tunnel");
			expect(dialog.querySelector('.gui-collab-share [role="alert"]') === null).toBe(true);
		} finally {
			await harness.unmount();
		}
	});

	test("the environment entrance hides the session scope and never names a session", async () => {
		const stub = rpcStub();
		const harness = await renderDialog(stub, {
			sessionTitle: "Secret Demo",
			initialScope: "workspace",
		});
		try {
			const dialog = harness.dialog();
			expect(radioGroup(dialog, "共享范围") === null).toBe(true);
			expect(dialog.textContent).not.toContain("Secret Demo");
			expect(dialog.textContent).toContain("共享整个工作台");
			// The model line is the dialog's, not this entrance's: it must not
			// name a session either.
			expect(dialog.querySelector(".gui-collab-lede")?.textContent).toContain("工作区与会话");
			expect(dialog.textContent).not.toContain("选择范围");

			clickButton(dialog, "开始共享");
			await flush();
			const start = stub.calls.find(call => call.method === "remote-access.start");
			expect(start?.params).toEqual({ mode: "workspace", exposure: "lan" });
		} finally {
			await harness.unmount();
		}
	});

	test("a session entrance locks its session and never offers the scope switch", async () => {
		const stub = rpcStub();
		const harness = await renderDialog(stub, {
			sessionId: "session-42",
			sessionTitle: "Release notes",
			initialScope: "session",
		});
		try {
			const dialog = harness.dialog();
			expect(radioGroup(dialog, "共享范围") === null).toBe(true);
			expect(dialog.textContent).toContain("访客只能看到「Release notes」这个会话。");

			clickButton(dialog, "开始共享");
			await flush();
			const start = stub.calls.find(call => call.method === "remote-access.start");
			expect(start?.params).toEqual({ mode: "session", exposure: "lan", sessionId: "session-42" });
		} finally {
			await harness.unmount();
		}
	});

	test("a workspace entrance starts with no session open and omits the session id", async () => {
		const stub = rpcStub();
		const harness = await renderDialog(stub, { sessionId: null, sessionTitle: null });
		try {
			const dialog = harness.dialog();
			expect(radioGroup(dialog, "共享范围") === null).toBe(true);
			expect(dialog.textContent).toContain("共享整个工作台");

			clickButton(dialog, "开始共享");
			await flush();
			const start = stub.calls.find(call => call.method === "remote-access.start");
			expect(start?.params).toEqual({ mode: "workspace", exposure: "lan" });
		} finally {
			await harness.unmount();
		}
	});

	test("an ended share explains its reason and next step", async () => {
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: false,
					lastEnd: {
						exposure: "cloudflared",
						health: "degraded",
						at: "2026-11-19T10:00:00.000Z",
						reason: "exposure degraded",
						detail: "connection reset by peer",
						hint: "Check the tunnel and retry.",
					},
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).toContain("分享已结束");
			expect(dialog.textContent).toContain("分享链路中断，旧链接已失效。");
			expect(dialog.textContent).toContain("Check the tunnel and retry.");
			expect(dialog.textContent).toContain("connection reset by peer");
		} finally {
			await harness.unmount();
		}
	});

	test("a defensive daemon reason stays localized", async () => {
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: false,
					lastEnd: {
						exposure: "lan",
						health: "stopped",
						at: "2026-11-19T10:00:00.000Z",
						reason: "share already ended",
					},
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).toContain("分享已结束。");
			expect(dialog.textContent).not.toContain("share already ended");
		} finally {
			await harness.unmount();
		}
	});

	test("an ignored collab.webUrl warning stays visible on the setup view", async () => {
		const warning = 'collab: ignoring collab.webUrl "file:///x" — must be an http:// or https:// URL';
		const harness = await renderDialog(rpcStub({ status: { hosting: false, warning } }));
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).toContain("已忽略 collab.webUrl——该来源的浏览器访客会被拒绝。");
			expect(dialog.textContent).toContain("http:// or https://");
		} finally {
			await harness.unmount();
		}
	});

	test("an ignored collab.webUrl warning is also shown beside a live share", async () => {
		const warning = 'collab: ignoring collab.webUrl "file:///x" — must be an http:// or https:// URL';
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: true,
					exposure: "lan",
					webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
					health: { health: "ready" },
					warning,
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).toContain("已忽略 collab.webUrl——该来源的浏览器访客会被拒绝。");
			expect(dialog.textContent).toContain("http:// or https://");
		} finally {
			await harness.unmount();
		}
	});

	test("a new start clears the previous lastEnd card", async () => {
		const stub = rpcStub({
			status: {
				hosting: false,
				lastEnd: {
					exposure: "lan",
					health: "stopped",
					at: "2026-11-19T10:00:00.000Z",
					reason: "stopped from gui",
				},
			},
			start: () => ({
				hosting: true,
				exposure: "lan",
				webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
				health: { health: "ready" },
			}),
		});
		const harness = await renderDialog(stub);
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).toContain("分享已结束");

			clickButton(dialog, "开始共享");
			await flush();
			expect(dialog.textContent).not.toContain("分享已结束");
			expect(dialog.querySelector("canvas") === null).toBe(false);
		} finally {
			await harness.unmount();
		}
	});

	test("a degraded live share drops the QR and the old link", async () => {
		const link = "https://192.168.1.7:7654/#ws://192.168.1.7:7654";
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: true,
					exposure: "lan",
					webLink: link,
					health: { health: "degraded", detail: "tunnel lost" },
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			expect(dialog.querySelector("canvas") === null).toBe(true);
			expect(dialog.textContent).not.toContain(link);
			expect(dialog.textContent).not.toContain("复制链接");
			expect(dialog.textContent).not.toContain("获取配对码");
			expect(dialog.textContent).toContain("分享链路已降级");
			expect(dialog.textContent).toContain("链接已停止展示");
		} finally {
			await harness.unmount();
		}
	});

	test("a LAN share offers the pair code and the address the phone must type", async () => {
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: true,
					exposure: "lan",
					webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
					health: { health: "ready" },
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "获取配对码");
			await flush();
			expect(dialog.textContent).toContain("123456");
			expect(dialog.textContent).toContain("192.168.1.7");
		} finally {
			await harness.unmount();
		}
	});

	test("a public tunnel share shows the full link instead of a pair code", async () => {
		const link = "https://quiet-lake.trycloudflare.com/#wss://quiet-lake.trycloudflare.com";
		const harness = await renderDialog(
			rpcStub({
				exposures: {
					default: "lan",
					exposures: [LAN_READY, { ...CLOUDFLARED_MISSING, health: "ready", install: undefined }],
				},
				status: {
					hosting: true,
					exposure: "cloudflared",
					webLink: link,
					health: { health: "ready" },
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			expect(dialog.textContent).not.toContain("获取配对码");
			expect(dialog.textContent).toContain(link);
			expect(dialog.textContent).toContain("不需要配对码或局域网地址");
		} finally {
			await harness.unmount();
		}
	});
});

describe("RemoteAccessDialog hierarchy", () => {
	test("the decisive action sits in the footer, never inside the scrolling body", async () => {
		const harness = await renderDialog(rpcStub());
		try {
			const dialog = harness.dialog();
			const start = findButton(dialog, "开始共享");
			const foot = dialog.querySelector(".gui-collab-foot");
			const body = dialog.querySelector(".gui-collab-grid");
			// Burning the start action below an optional install guide is what
			// made it unreachable: the two-column body grows past the dialog's
			// max-height and the overflow is clipped, not scrolled.
			expect(foot?.contains(start)).toBe(true);
			expect(body?.contains(start)).toBe(false);
			expect(foot?.previousElementSibling?.className).toContain("gui-collab-frame");
		} finally {
			await harness.unmount();
		}
	});

	test("a live share keeps its stop action in the footer", async () => {
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: true,
					exposure: "lan",
					webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
					health: { health: "ready" },
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			const stop = findButton(dialog, "停止共享");
			expect(dialog.querySelector(".gui-collab-foot")?.contains(stop)).toBe(true);
			expect(dialog.querySelector(".gui-collab-grid")?.contains(stop)).toBe(false);
			// Copying the link is the live state's primary in-body action; the
			// page itself is the way to prove the link works before inviting.
			expect(buttonLabels(dialog)).toContain("在浏览器打开");
			expect(buttonLabels(dialog)).not.toContain("刷新");
		} finally {
			await harness.unmount();
		}
	});

	test("the network paths behave as one radio group for the keyboard", async () => {
		const harness = await renderDialog(rpcStub());
		try {
			const dialog = harness.dialog();
			const group = radioGroup(dialog, "网络方式");
			if (!group) throw new Error("exposure group missing");
			const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
			expect(radios.length).toBeGreaterThan(1);
			const stops = (active: number): number[] => radios.map((_, index) => (index === active ? 0 : -1));
			// One tab stop: only the checked path is tabbable, so a keyboard user
			// does not have to tab through every path to reach Start.
			expect(radios.map(el => el.tabIndex)).toEqual(stops(0));
			act(() => {
				group.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
			});
			const afterArrow = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
			expect(afterArrow[1]?.getAttribute("aria-checked")).toBe("true");
			expect(afterArrow.map(el => el.tabIndex)).toEqual(stops(1));
			act(() => {
				group.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
			});
			const afterEnd = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
			expect(afterEnd[afterEnd.length - 1]?.getAttribute("aria-checked")).toBe("true");
		} finally {
			await harness.unmount();
		}
	});

	test("the capability model line stays outside the scrolling body", async () => {
		const harness = await renderDialog(rpcStub());
		try {
			const dialog = harness.dialog();
			const lede = dialog.querySelector(".gui-collab-lede");
			// One sentence explains both columns; it must not scroll away with
			// whichever way-in happens to be long.
			expect(lede === null).toBe(false);
			expect(dialog.querySelector(".gui-collab-grid")?.contains(lede)).toBe(false);
			expect(lede?.nextElementSibling?.className).toContain("gui-collab-frame");
		} finally {
			await harness.unmount();
		}
	});

	test("install guidance is folded into the option that needs it", async () => {
		const harness = await renderDialog(rpcStub());
		try {
			const dialog = harness.dialog();
			const card = exposureCard(dialog, "Cloudflare Tunnel");
			const details = card.querySelector(".gui-collab-exposure-more");
			// Collapsed by default so a missing prerequisite cannot outrank the
			// choice it belongs to, and scoped to that option rather than
			// repeated as a standalone card.
			expect(details?.dataset.open).toBeUndefined();
			expect(card.querySelector(".gui-disclosure-summary")?.getAttribute("aria-expanded")).toBe("false");
			expect(details?.textContent).toContain("brew install cloudflared");
			expect(dialog.querySelectorAll(".gui-collab-exposure-more").length).toBe(1);
			expect(exposureCard(dialog, "局域网").querySelector(".gui-collab-exposure-more") === null).toBe(true);
		} finally {
			await harness.unmount();
		}
	});

	test("each option states who can reach it and who carries the traffic", async () => {
		const harness = await renderDialog(rpcStub());
		try {
			const dialog = harness.dialog();
			// The capabilities come from the probe; the choice between four
			// paths is not readable from their names alone.
			expect(exposureCard(dialog, "局域网").textContent).toContain("仅同一网络");
			const tunnel = exposureCard(dialog, "Cloudflare Tunnel");
			expect(tunnel.textContent).toContain("公网可达");
			expect(tunnel.textContent).toContain("经第三方中转");
		} finally {
			await harness.unmount();
		}
	});
});

describe("RemoteAccessDialog share lifetime", () => {
	test("a time-limited share counts down the deadline it was given", async () => {
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: true,
					exposure: "lan",
					webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
					health: { health: "ready" },
					expiresAt: Date.now() + 90_000,
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			// A share that dies on its own must say so up front; peers should
			// not be the ones to discover the cut.
			expect(dialog.textContent).toMatch(/分享将在 \d+m\d+s 后自动结束/);
		} finally {
			await harness.unmount();
		}
	});

	test("a share without a time limit shows no countdown", async () => {
		const harness = await renderDialog(
			rpcStub({
				status: {
					hosting: true,
					exposure: "lan",
					webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
					health: { health: "ready" },
				},
			}),
		);
		try {
			expect(harness.dialog().textContent).not.toContain("后自动结束");
		} finally {
			await harness.unmount();
		}
	});
});

describe("RemoteAccessDialog Cloudflare 429 recovery", () => {
	test("a Cloudflare 429 refusal explains rate limiting and offers one-click LAN fallback", async () => {
		const stub = rpcStub({
			exposures: {
				default: "cloudflared",
				exposures: [LAN_READY, { ...CLOUDFLARED_MISSING, health: "ready", install: undefined }],
			},
			start: params => {
				if (params.exposure === "cloudflared") {
					throw new Error("cloudflared: quick tunnel provisioning failed with status 429");
				}
				return {
					hosting: true,
					exposure: "lan",
					webLink: "https://192.168.1.7:7654/#ws://192.168.1.7:7654",
					health: { health: "ready" },
				};
			},
		});
		const harness = await renderDialog(stub);
		try {
			const dialog = harness.dialog();
			// Defaults to LAN when LAN is ready; explicitly switch to Cloudflare to test 429 recovery.
			clickRadio(dialog, "网络方式", "Cloudflare Tunnel");
			clickButton(dialog, "开始共享");
			await flush();

			const alert = dialog.querySelector('.gui-collab-share [role="alert"]');
			expect(alert?.textContent).toContain("429");
			expect(alert?.textContent).toContain("改用局域网并开启");

			clickButton(dialog, "改用局域网并开启");
			await flush();
			const lastStart = stub.calls.filter(call => call.method === "remote-access.start").at(-1);
			expect(lastStart?.params).toEqual({ mode: "workspace", exposure: "lan" });
			expect(dialog.querySelector("canvas") === null).toBe(false);
		} finally {
			await harness.unmount();
		}
	});
});

describe("RemoteAccessDialog channels", () => {
	test("a channel-list failure offers retry instead of claiming no channels exist", async () => {
		const harness = await renderDialog(
			rpcStub({
				channelsList: () => {
					throw new Error("daemon unavailable");
				},
			}),
		);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			const alert = dialog.querySelector(".gui-im-mgr [role='alert']");
			expect(alert?.textContent).toContain("无法加载");
			expect(alert?.textContent).not.toContain("尚未配置渠道");
			expect(Array.from(alert?.querySelectorAll("button") ?? []).some(el => el.textContent === "重试")).toBe(true);
		} finally {
			await harness.unmount();
		}
	});

	test("a connected channel appears in the connected list with status text instead of an unlabelled dot", async () => {
		const harness = await renderDialog(
			rpcStub({
				channelsList: () => [
					{ kind: "discord", state: "off", config: {} },
					{ kind: "telegram", state: "connected", config: {} },
				],
			}),
		);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			const connectedRows = Array.from(dialog.querySelectorAll(".gui-im-connected-row"));
			const telegram = connectedRows.find(row => row.textContent?.includes("Telegram"));
			expect(telegram?.textContent).toContain("已连接");
			expect(connectedRows.some(row => row.textContent?.includes("Discord"))).toBe(false);
		} finally {
			await harness.unmount();
		}
	});

	test("QR-first channels advertise QR setup on the platform tile", async () => {
		const harness = await renderDialog(
			rpcStub({
				channelsList: () => [
					{ kind: "discord", state: "off", config: {} },
					{ kind: "wechat", state: "off", config: {} },
				],
			}),
		);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			const tiles = Array.from(dialog.querySelectorAll(".gui-im-platform-tile"));
			const discord = tiles.find(tile => tile.textContent?.includes("Discord"));
			const wechat = tiles.find(tile => tile.textContent?.includes("微信"));
			expect(discord?.textContent).toContain("连接");
			expect(wechat?.textContent).toContain("扫码");
		} finally {
			await harness.unmount();
		}
	});

	test("channel configuration exposes a persistent label for its credential input", async () => {
		const harness = await renderDialog(
			rpcStub({
				channelsList: () => [{ kind: "discord", state: "off", config: {} }],
			}),
		);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			const tiles = Array.from(dialog.querySelectorAll(".gui-im-platform-tile"));
			const discord = tiles.find(tile => tile.textContent?.includes("Discord"));
			const connect = discord?.querySelector<HTMLButtonElement>(".gui-im-platform-btn");
			if (!connect) throw new Error("channel-specific connect action missing");
			act(() => connect.click());
			await flush();
			expect(dialog.querySelector(".gui-im-back")?.textContent).toContain("Discord");
			expect(dialog.querySelector('input[aria-label="Bot 令牌"]') === null).toBe(false);
		} finally {
			await harness.unmount();
		}
	});

	test("refreshes pairing requests live on channels.changed and collapses smoothly on approve", async () => {
		let pending: { kind: string; senderId: string; senderName?: string; code: string; expiresAt: number }[] = [];
		const stub = rpcStub({
			channelsList: () => [{ kind: "wechat", state: "connected", detail: "connected", config: {} }],
			channelsPairingList: () => pending,
			channelsPairingApprove: () => {
				pending = [];
				return { ok: true, senderId: "wx_user_123456" };
			},
			channelsAccessList: () => ({
				paired: { wechat: ["wx_user_123456"] },
				names: { wechat: { wx_user_123456: "小林" } },
			}),
		});
		const harness = await renderDialog(stub);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			expect(dialog.querySelector(".gui-im-pairing-card") === null).toBe(true);

			// Incoming pairing request pushed via daemon global-event.
			pending = [
				{
					kind: "wechat",
					senderId: "wx_user_123456",
					senderName: "小林",
					code: "972351",
					expiresAt: Date.now() + 60_000,
				},
			];
			await act(async () => {
				stub.emit({ kind: "global-event", seq: 1, payload: { type: "channels.changed", at: Date.now() } });
			});
			await flush();

			expect(dialog.querySelector(".gui-im-pairing-sender")?.textContent).toContain("小林");
			const pairingCode = dialog.querySelector(".gui-im-pairing-code");
			expect(pairingCode?.textContent).toBe("972351");
			const reveal = dialog.querySelector(".gui-im-pairing-card")?.closest(".gui-collapse");
			expect(reveal?.classList.contains("gui-collapse--open")).toBe(true);

			// Approving shows the tactile Approved beat before collapsing smoothly.
			clickButton(dialog, "批准配对");
			await flush();
			expect(dialog.querySelector(".gui-im-approve-btn")?.textContent).toContain("已批准");
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 460));
			});
			await flush();
			expect(reveal?.classList.contains("gui-collapse--open")).toBe(false);
			expect(reveal?.getAttribute("aria-hidden")).toBe("true");
		} finally {
			await harness.unmount();
		}
	});

	test("detail view shows paired sender name and sends connectivity test message", async () => {
		const stub = rpcStub({
			channelsList: () => [
				{
					kind: "wechat",
					state: "connected",
					detail: "connected",
					capabilities: {
						mode: "chat",
						streaming: "none",
						interactiveActions: "text-fallback",
						messageMutation: { edit: false, recall: false },
						threads: false,
						inbound: { images: true, files: true, voice: true },
						outbound: { markdown: false, images: true, files: true },
					},
					config: {},
				},
			],
			channelsAccessList: () => ({
				paired: { wechat: ["wx_user_123456"] },
				names: { wechat: { wx_user_123456: "小林" } },
			}),
			channelsTestMessage: () => ({ ok: true }),
		});
		const harness = await renderDialog(stub);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			const row = dialog.querySelector<HTMLButtonElement>(".gui-im-connected-row");
			if (!row) throw new Error("connected row missing");
			act(() => row.click());
			await flush();

			expect(dialog.querySelector(".gui-im-paired-name")?.textContent).toBe("小林");
			const testBtn = dialog.querySelector<HTMLButtonElement>(".gui-im-test-btn");
			if (!testBtn) throw new Error("test message button missing");
			act(() => testBtn.click());
			await flush();
			expect(testBtn.getAttribute("data-status")).toBe("sent");
			expect(testBtn.textContent).toContain("已发送");
		} finally {
			await harness.unmount();
		}
	});

	test("lists multiple accounts per platform with inline bot selectors in global view", async () => {
		const stub = rpcStub({
			channelsList: () => [
				{
					kind: "feishu",
					platform: "feishu",
					label: "主飞书",
					state: "connected",
					detail: "connected",
					botId: "b1",
					config: {},
				},
				{
					kind: "feishu#2",
					platform: "feishu",
					label: "研发飞书",
					state: "connected",
					detail: "connected",
					botId: "b2",
					config: {},
				},
			],
		});
		const harness = await renderDialog(stub);
		try {
			const dialog = harness.dialog();
			clickButton(dialog, "聊天渠道");
			await flush();
			const rows = Array.from(dialog.querySelectorAll(".gui-im-connected-item"));
			expect(rows).toHaveLength(2);
			expect(rows[0]?.textContent).toContain("主飞书");
			expect(rows[1]?.textContent).toContain("研发飞书");
			const feishuTile = Array.from(dialog.querySelectorAll(".gui-im-platform-tile")).find(tile =>
				tile.textContent?.includes("飞书"),
			);
			expect(feishuTile?.textContent).toContain("已添加 2 个");
			expect(feishuTile?.textContent).toContain("新增账号");
		} finally {
			await harness.unmount();
		}
	});
});
