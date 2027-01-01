import { describe, expect, it } from "bun:test";
import { Context, Service } from "@deepseek-ai/cordis";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	createClientCordisHost,
	getClientCordisRoot,
	mountClientCordisPlugin,
	mountClientModuleScope,
	resolveClientUISlotContributions,
	resolveToolImageGallerySlot,
	type ToolImageGalleryProps,
} from "../src/lib/client-cordis-host";
import { type SlotComponentBaseProps, SlotComponentHost } from "../src/lib/slot-host-engine";
import { resolveToolRenderer } from "../src/tool-render/registry";
import { DefaultToolImageGallery, imageSearchRenderer } from "../src/tool-render/tools/image-search";
import type { ToolRenderProps } from "../src/tool-render/types";

const MOCK_ORIGIN = "https://www.bing.com";

declare module "@deepseek-ai/cordis" {
	interface Context {
		demoGalleryBadge?: { readonly tag: string };
		demoSidebarState?: { readonly heading: string };
	}
}

class DemoGalleryBadgeService extends Service {
	readonly tag = "cordis-live";
	constructor(ctx: Context) {
		super(ctx, "demoGalleryBadge");
	}
}

class DemoSidebarStateService extends Service {
	readonly heading = "Cordis Sidebar";
	constructor(ctx: Context) {
		super(ctx, "demoSidebarState");
	}
}

describe("client-core real @deepseek-ai/cordis browser host", () => {
	it("exposes a Cordis Context root with the slots Service mounted", () => {
		const root = getClientCordisRoot();
		expect(root).toBeInstanceOf(Context);
		expect(root.slots).toBeDefined();
		expect(typeof root.slots.register).toBe("function");
		expect(typeof root.slots.inject).toBe("function");
	});

	it("resolves cross-plugin provide/inject dependencies and cascades slot cleanup on dispose", async () => {
		expect(resolveToolRenderer("image_search")).toBe(imageSearchRenderer);
		expect(resolveToolImageGallerySlot()).toBe(DefaultToolImageGallery);

		const host = createClientCordisHost();
		const customRenderer = { Summary: () => "cordis-dependent-summary" } as never;
		let appliedCount = 0;

		const dependentPlugin = {
			name: "dependent-gallery-plugin",
			inject: ["slots", "demoGalleryBadge"],
			apply(ctx: Context) {
				appliedCount += 1;
				const badgeTag = ctx.demoGalleryBadge!.tag;
				const CustomGallery = ({ items }: ToolImageGalleryProps): ReactNode => (
					<div data-cordis-badge={badgeTag}>items:{items.length}</div>
				);
				ctx.slots.inject("tool.call.toolview", function* () {
					yield ctx.slots.register({ name: "tool.call.toolview", key: "image_search" }, customRenderer);
				});
				ctx.slots.inject("tool.call.images", function* () {
					yield ctx.slots.register({ name: "tool.call.images" }, CustomGallery);
				});
			},
		};

		const depFiber = host.plugin(dependentPlugin);
		expect(appliedCount).toBe(0);
		expect(resolveToolRenderer("image_search")).toBe(imageSearchRenderer);

		const svcFiber = host.plugin(DemoGalleryBadgeService);
		await svcFiber;
		await depFiber;
		expect(appliedCount).toBe(1);
		expect(resolveToolRenderer("image_search")).toBe(customRenderer);

		const renderBody = imageSearchRenderer.Body as (props: ToolRenderProps) => ReactNode;
		const html = renderToStaticMarkup(
			renderBody({
				args: { query: "cordis test" },
				result: {
					content: [{ type: "text", text: "ok" }],
					details: {
						provider: "bing",
						results: [{ title: "Sample", imageUrl: `${MOCK_ORIGIN}/sample.jpg` }],
					},
				},
				running: false,
			} as never),
		);
		expect(html).toContain('data-cordis-badge="cordis-live"');
		expect(html).toContain("items:1");

		await svcFiber.dispose();
		expect(resolveToolRenderer("image_search")).toBe(imageSearchRenderer);
		expect(resolveToolImageGallerySlot()).toBe(DefaultToolImageGallery);

		await depFiber.dispose();
	});

	it("renders browser Cordis UI slot plugins in SlotComponentHost and restores fallback on cascading dispose", async () => {
		const slot = "sidebar.footer";
		const fallbackHtml = renderToStaticMarkup(
			<SlotComponentHost rpc={null} slot={slot} fallback={<span>builtin-footer</span>} />,
		);
		expect(fallbackHtml).toContain("builtin-footer");

		const uiPlugin = {
			name: "cordis-sidebar-footer-plugin",
			inject: ["slots", "demoSidebarState"],
			apply(ctx: Context) {
				const heading = ctx.demoSidebarState!.heading;
				const FooterBadge = ({ slot: s }: SlotComponentBaseProps): ReactNode => (
					<div data-cordis-slot={s}>{heading}</div>
				);
				ctx.slots.inject(slot, function* () {
					yield ctx.slots.register(
						{ name: slot, id: "cordis-footer-badge", order: 10, extensionId: "cordis-sidebar-footer-plugin" },
						FooterBadge,
					);
				});
			},
		};

		const pluginFiber = mountClientCordisPlugin(uiPlugin);
		expect(resolveClientUISlotContributions(slot)).toHaveLength(0);

		const svcFiber = mountClientCordisPlugin(DemoSidebarStateService);
		await svcFiber;
		await pluginFiber;

		const liveHtml = renderToStaticMarkup(
			<SlotComponentHost rpc={null} slot={slot} fallback={<span>builtin-footer</span>} />,
		);
		expect(liveHtml).toContain('data-cordis-slot="sidebar.footer"');
		expect(liveHtml).toContain("Cordis Sidebar");
		expect(liveHtml).not.toContain("builtin-footer");

		await svcFiber.dispose();
		expect(resolveClientUISlotContributions(slot)).toHaveLength(0);
		const restoredHtml = renderToStaticMarkup(
			<SlotComponentHost rpc={null} slot={slot} fallback={<span>builtin-footer</span>} />,
		);
		expect(restoredHtml).toContain("builtin-footer");

		await pluginFiber.dispose();
	});

	it("supports list slot order + id replacement and module scope reverse-order teardown", () => {
		const slot = "sidebar.footer";
		const log: string[] = [];
		let capturedSignal: AbortSignal | null = null;

		const disposeScope = mountClientModuleScope("demo-module@sidebar.footer", scope => {
			capturedSignal = scope.signal;
			expect(scope.cordis).toBeInstanceOf(Context);
			scope.effect(() => log.push("first"));
			scope.effect(() => log.push("second"));

			const First = (): ReactNode => <span>first-pill</span>;
			const Second = (): ReactNode => <span>second-pill</span>;
			const Replacement = (): ReactNode => <span>replaced-pill</span>;

			scope.slots.register({ name: slot, id: "pill-a", order: 20 }, First);
			scope.slots.register({ name: slot, id: "pill-b", order: 5 }, Second);
			scope.slots.register({ name: slot, id: "pill-a", order: 20 }, Replacement);
		});

		expect(capturedSignal!.aborted).toBe(false);
		const html = renderToStaticMarkup(<SlotComponentHost rpc={null} slot={slot} />);
		expect(html).toContain("second-pill");
		expect(html).toContain("replaced-pill");
		expect(html).not.toContain("first-pill");
		expect(html.indexOf("second-pill")).toBeLessThan(html.indexOf("replaced-pill"));

		disposeScope();
		expect(capturedSignal!.aborted).toBe(true);
		expect(log).toEqual(["second", "first"]);
		expect(resolveClientUISlotContributions(slot)).toHaveLength(0);
	});

	it("provides core browser Cordis services (i18n, theme, rpc) with fiber-scoped cleanup", async () => {
		const host = createClientCordisHost();
		expect(host.i18n).toBeDefined();
		expect(host.theme).toBeDefined();
		expect(host.rpc).toBeDefined();

		const ns = "cordis.test.ns";
		let translatedWhileMounted = "";
		const rpcEvents: boolean[] = [];
		const themeEvents: string[] = [];

		const platformPlugin = {
			name: "platform-services-consumer",
			inject: ["i18n", "theme", "rpc"],
			apply(ctx: Context) {
				ctx.i18n.registerNamespace(ns, {
					"en-US": { greeting: "Hello Cordis" },
					"zh-CN": { greeting: "你好 Cordis" },
				});
				const tNs = ctx.i18n.bindNamespace(ns);
				translatedWhileMounted = tNs("greeting");
				ctx.theme.subscribe(() => {
					themeEvents.push(ctx.theme.preference);
				});
				ctx.rpc.subscribe(client => {
					rpcEvents.push(client !== null);
				});
			},
		};

		const fiber = host.plugin(platformPlugin);
		await fiber;

		expect(translatedWhileMounted === "Hello Cordis" || translatedWhileMounted === "你好 Cordis").toBe(true);
		expect(host.i18n.tLoose(`${ns}:greeting`)).toBe(translatedWhileMounted);

		await expect(host.rpc.request("system.ping")).rejects.toThrow("RPC client is not connected");
		const mockRpc = {
			request: async <T,>(method: string): Promise<T> => ({ ok: true, method }) as T,
		} as never;
		const releaseRpc = host.rpc.bind(mockRpc);
		expect(host.rpc.connected).toBe(true);
		expect(rpcEvents).toEqual([true]);
		const ping = await host.rpc.request<{ ok: boolean; method: string }>("system.ping");
		expect(ping).toEqual({ ok: true, method: "system.ping" });

		const prevPref = host.theme.preference;
		const nextPref = prevPref === "dark" ? "light" : "dark";
		host.theme.setPreference(nextPref);
		expect(host.theme.preference).toBe(nextPref);
		expect(themeEvents).toContain(nextPref);

		await fiber.dispose();
		expect(host.i18n.tLoose(`${ns}:greeting`)).not.toBe(translatedWhileMounted);
		expect(host.i18n.tLoose(`${ns}:greeting`)).toContain("greeting");

		const themeCountAfterDispose = themeEvents.length;
		const rpcCountAfterDispose = rpcEvents.length;
		host.theme.setPreference(prevPref);
		releaseRpc();
		expect(host.rpc.connected).toBe(false);
		expect(themeEvents.length).toBe(themeCountAfterDispose);
		expect(rpcEvents.length).toBe(rpcCountAfterDispose);
	});
});
