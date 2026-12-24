import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { ImChannelsManager } from "@musepi/client-ui-connection/src/client/ImChannelsManager";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

interface MockChannel {
	kind: string;
	platform?: string;
	label?: string;
	state: string;
	configured?: boolean;
	detail?: string;
	botId?: string;
	config: Record<string, unknown>;
}

interface RpcCall {
	method: string;
	params: Record<string, unknown>;
}

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

function createMockRpc(initialChannels: MockChannel[]): {
	rpc: RpcClient;
	calls: RpcCall[];
	channels: MockChannel[];
	emitChannelsChanged(): void;
} {
	const channels: MockChannel[] = initialChannels.map(item => ({ ...item, config: { ...item.config } }));
	const calls: RpcCall[] = [];
	const listeners = new Set<(event: { kind: string; payload?: unknown }) => void>();

	const rpc = {
		async request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
			calls.push({ method, params });
			if (method === "channels.list") {
				return channels.map(item => ({ ...item, config: { ...item.config } })) as T;
			}
			if (method === "channels.plugins") {
				return [{ kind: "wechat", label: "WeChat", origin: "builtin", registered: true }] as T;
			}
			if (method === "channels.pairing.list") {
				return [] as T;
			}
			if (method === "bot.list") {
				return [{ id: "bot-1", name: "Hagen", main: true }] as T;
			}
			if (method === "channels.access.list") {
				return { paired: {}, names: {} } as T;
			}
			if (method === "channels.create") {
				const id = "wechat:2";
				channels.push({
					kind: id,
					platform: "wechat",
					state: "waiting_scan",
					configured: false,
					botId: typeof params.botId === "string" ? params.botId : undefined,
					config: { token: "", qrUrl: "mock-qr-payload" },
				});
				return { id } as T;
			}
			if (method === "channels.start") {
				const target = channels.find(c => c.kind === params.kind);
				if (target) {
					target.state = "waiting_scan";
					if (typeof params.botId === "string") target.botId = params.botId;
					target.config = { ...target.config, qrUrl: "mock-qr-payload" };
				}
				return { ok: true } as T;
			}
			if (method === "channels.unlink") {
				const index = channels.findIndex(c => c.kind === params.kind);
				if (index >= 0) {
					if (params.kind === "wechat") {
						channels[index] = {
							kind: "wechat",
							platform: "wechat",
							state: "off",
							configured: false,
							config: { token: "" },
						};
					} else {
						channels.splice(index, 1);
					}
				}
				return { ok: true } as T;
			}
			return {} as T;
		},
		addEventListener(fn: (event: { kind: string; payload?: unknown }) => void): () => void {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
	} as unknown as RpcClient;

	return {
		rpc,
		calls,
		channels,
		emitChannelsChanged() {
			for (const fn of listeners) {
				fn({ kind: "global-event", payload: { type: "channels.changed" } });
			}
		},
	};
}

async function mountManager(rpc: RpcClient): Promise<{ container: HTMLElement; root: Root }> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () =>
		root.render(
			<PromptProvider>
				<ImChannelsManager rpc={rpc} fixedBotId="bot-1" fixedBotName="Hagen" />
			</PromptProvider>,
		),
	);
	await until(() => container.querySelector(".gui-im-platform-grid") !== null, "overview platform grid");
	return { container, root };
}

function findWechatTileButton(container: HTMLElement): HTMLButtonElement {
	const tiles = Array.from(container.querySelectorAll<HTMLElement>(".gui-im-platform-tile"));
	const wechatTile = tiles.find(tile => {
		const name = tile.querySelector(".gui-im-platform-name")?.textContent?.trim() ?? "";
		return name === "WeChat" || name === "微信";
	});
	if (!wechatTile) throw new Error("WeChat platform tile not found");
	const btn = wechatTile.querySelector<HTMLButtonElement>(".gui-im-platform-btn");
	if (!btn) throw new Error("WeChat platform action button not found");
	return btn;
}

describe("ImChannelsManager WeChat unauthenticated QR setup draft cleanup", () => {
	it("unlinks newly created wechat:2 draft when navigating back before scanning", async () => {
		const mock = createMockRpc([
			{
				kind: "wechat",
				platform: "wechat",
				state: "connected",
				configured: true,
				botId: "bot-1",
				config: { token: "••••1234" },
			},
		]);
		const { container } = await mountManager(mock.rpc);

		await act(async () => {
			findWechatTileButton(container).click();
		});
		await until(() => mock.calls.some(c => c.method === "channels.create"), "channels.create called");
		await until(() => container.querySelector(".gui-im-back") !== null, "setup back button");

		await act(async () => {
			container.querySelector<HTMLButtonElement>(".gui-im-back")?.click();
		});
		await until(
			() => mock.calls.some(c => c.method === "channels.unlink" && c.params.kind === "wechat:2"),
			"channels.unlink for wechat:2",
		);

		expect(mock.channels.some(c => c.kind === "wechat:2")).toBe(false);
	});

	it("unlinks fresh default wechat draft when unmounting before scanning", async () => {
		const mock = createMockRpc([
			{
				kind: "wechat",
				platform: "wechat",
				state: "off",
				configured: false,
				config: { token: "" },
			},
		]);
		const { container, root } = await mountManager(mock.rpc);

		await act(async () => {
			findWechatTileButton(container).click();
		});
		await until(
			() => mock.calls.some(c => c.method === "channels.start" && c.params.kind === "wechat"),
			"channels.start called for wechat",
		);
		await flush();

		await act(async () => {
			root.unmount();
		});
		mounted.delete(root);
		await until(
			() => mock.calls.some(c => c.method === "channels.unlink" && c.params.kind === "wechat"),
			"channels.unlink on unmount",
		);
	});

	it("shows pending-scan binding and immediate cancel action for unauthenticated waiting_scan WeChat in DetailView", async () => {
		const mock = createMockRpc([
			{
				kind: "wechat:2",
				platform: "wechat",
				state: "waiting_scan",
				configured: false,
				botId: "bot-1",
				config: { token: "", qrUrl: "mock-qr-payload" },
			},
		]);
		const { container } = await mountManager(mock.rpc);

		const row = container.querySelector<HTMLButtonElement>(".gui-im-connected-row");
		expect(row !== null).toBe(true);
		await act(async () => {
			row?.click();
		});
		await until(() => container.querySelector("[data-im-channel-remove]") !== null, "detail remove button");

		const staticVal = container.querySelector<HTMLElement>(".gui-im-static-val")?.textContent;
		expect(staticVal).toBe(t("settings.imPendingScanBind"));

		const cancelBtn = container.querySelector<HTMLButtonElement>('[data-im-channel-remove="cancel"]');
		expect(cancelBtn !== null).toBe(true);
		expect(cancelBtn?.textContent).toContain(t("settings.imCancelConnect"));

		await act(async () => {
			cancelBtn?.click();
		});
		await until(
			() => mock.calls.some(c => c.method === "channels.unlink" && c.params.kind === "wechat:2"),
			"immediate cancel without confirm dialog",
		);
	});

	it("does not unlink wechat:2 once scan completes and advances to DetailView", async () => {
		const mock = createMockRpc([
			{
				kind: "wechat",
				platform: "wechat",
				state: "connected",
				configured: true,
				botId: "bot-1",
				config: { token: "••••1234" },
			},
		]);
		const { container, root } = await mountManager(mock.rpc);

		await act(async () => {
			findWechatTileButton(container).click();
		});
		await until(() => mock.calls.some(c => c.method === "channels.create"), "channels.create called");

		const created = mock.channels.find(c => c.kind === "wechat:2");
		expect(created).toBeDefined();
		if (created) {
			created.state = "connected";
			created.configured = true;
			created.config = { token: "••••5678" };
		}
		await act(async () => {
			mock.emitChannelsChanged();
		});

		await until(
			() => container.querySelector('[data-im-channel-remove="unlink"]') !== null,
			"auto-advanced to connected detail view",
		);

		expect(container.querySelector<HTMLElement>(".gui-im-static-val")?.textContent).toBe(
			t("agents.botChannelBoundHere"),
		);
		expect(container.querySelector('[data-im-channel-remove="unlink"]')?.textContent).toContain(
			t("settings.imRemoveChannel"),
		);

		await act(async () => {
			root.unmount();
		});
		mounted.delete(root);
		await flush();

		expect(mock.calls.some(c => c.method === "channels.unlink")).toBe(false);
	});
});
