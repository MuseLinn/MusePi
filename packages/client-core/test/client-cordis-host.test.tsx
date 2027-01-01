import { describe, expect, it } from "bun:test";
import { Context, Service } from "@deepseek-ai/cordis";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	createClientCordisHost,
	getClientCordisRoot,
	resolveToolImageGallerySlot,
	type ToolImageGalleryProps,
} from "../src/lib/client-cordis-host";
import { resolveToolRenderer } from "../src/tool-render/registry";
import { DefaultToolImageGallery, imageSearchRenderer } from "../src/tool-render/tools/image-search";
import type { ToolRenderProps } from "../src/tool-render/types";

const MOCK_ORIGIN = "https://www.bing.com";

declare module "@deepseek-ai/cordis" {
	interface Context {
		demoGalleryBadge?: { readonly tag: string };
	}
}

class DemoGalleryBadgeService extends Service {
	readonly tag = "cordis-live";
	constructor(ctx: Context) {
		super(ctx, "demoGalleryBadge");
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
});
