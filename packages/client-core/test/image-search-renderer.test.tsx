import { describe, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { imageSearchCardModel, reverseImageCardModel } from "../src/tool-render/models/image-search-model";
import { resolveToolRenderer, toolCallTitle } from "../src/tool-render/registry";
import {
	type ClientToolViewPlugin,
	mountClientToolViewPlugin,
	resolveToolImageGallerySlot,
	type ToolImageGalleryProps,
} from "../src/tool-render/slots";
import {
	DefaultToolImageGallery,
	imageSearchRenderer,
	reverseImageSearchRenderer,
} from "../src/tool-render/tools/image-search";
import type { ToolRenderProps } from "../src/tool-render/types";

const MOCK_ORIGIN = "https://www.bing.com";

const renderImageSummary = imageSearchRenderer.Summary as (props: ToolRenderProps) => ReactNode;
const renderImageBody = imageSearchRenderer.Body as (props: ToolRenderProps) => ReactNode;
const renderReverseSummary = reverseImageSearchRenderer.Summary as (props: ToolRenderProps) => ReactNode;
const renderReverseBody = reverseImageSearchRenderer.Body as (props: ToolRenderProps) => ReactNode;

describe("image_search & reverse_image_search models + slot plugins", () => {
	it("mounts image_search, reverse_image_search, and default gallery through client tool slots", () => {
		expect(resolveToolRenderer("image_search")).toBe(imageSearchRenderer);
		expect(resolveToolRenderer("reverse_image_search")).toBe(reverseImageSearchRenderer);
		expect(resolveToolImageGallerySlot()).toBe(DefaultToolImageGallery);
		expect(toolCallTitle("image_search", imageSearchRenderer)).not.toBe("image_search");
		expect(toolCallTitle("reverse_image_search", reverseImageSearchRenderer)).not.toBe("reverse_image_search");
	});

	it("derives pure card models without React or DOM", () => {
		const imageModel = imageSearchCardModel(
			{ query: "alpine sunrise", aspect: "wide" },
			{
				content: [{ type: "text", text: "ok" }],
				details: {
					provider: "brave",
					results: [
						{
							title: "Alpine Ridge",
							imageUrl: `${MOCK_ORIGIN}/ridge.jpg`,
							sourceUrl: `${MOCK_ORIGIN}/post/ridge`,
							width: 1920,
							height: 1080,
						},
					],
				},
			},
			false,
		);
		expect(imageModel.phase).toBe("ready");
		expect(imageModel.items).toHaveLength(1);
		expect(imageModel.items[0]!.dimensions).toBe("1920×1080");
		expect(imageModel.items[0]!.openImageHref).toBe(`${MOCK_ORIGIN}/ridge.jpg`);

		const reverseModel = reverseImageCardModel(
			{ image_path: "/tmp/sample.png" },
			{
				content: [{ type: "text", text: "ok" }],
				details: {
					provider: "custom_endpoint",
					input: { kind: "file", ref: "/tmp/sample.png" },
					bestGuess: "Tokyo Tower",
					matches: [{ title: "Guide", pageUrl: `${MOCK_ORIGIN}/tower`, similarity: 0.945 }],
				},
			},
			false,
		);
		expect(reverseModel.phase).toBe("ready");
		expect(reverseModel.inputLabel).toBe("sample.png");
		expect(reverseModel.items[0]!.similarityPercent).toBeCloseTo(94.5, 2);
	});

	it("renders skeleton cards while image_search is running", () => {
		const html = renderToStaticMarkup(
			renderImageBody({ args: { query: "mount fuji dawn" }, result: undefined, running: true } as never),
		);
		expect(html).toContain("tv-imgsearch-loading");
		expect(html).toContain("tv-imgsearch-card--skeleton");
		expect(html).toContain("mount fuji dawn");
	});

	it("renders thumbnail cards with dimensions, domain, and links for image_search", () => {
		const result = {
			content: [{ type: "text" as const, text: "Image search (brave)..." }],
			details: {
				provider: "brave",
				query: "mount fuji dawn",
				results: [
					{
						title: "Mount Fuji Dawn",
						imageUrl: `${MOCK_ORIGIN}/photos/fuji.jpg`,
						thumbnailUrl: `${MOCK_ORIGIN}/th/fuji.jpg`,
						sourceUrl: `${MOCK_ORIGIN}/guide/fuji`,
						sourceDomain: "bing.com",
						width: 1920,
						height: 1080,
					},
				],
			},
		};
		const summaryHtml = renderToStaticMarkup(
			renderImageSummary({ args: { query: "mount fuji dawn", aspect: "wide" }, result, running: false } as never),
		);
		expect(summaryHtml).toContain("mount fuji dawn");
		expect(summaryHtml).toContain("wide");
		expect(summaryHtml).toContain("brave");

		const bodyHtml = renderToStaticMarkup(
			renderImageBody({ args: { query: "mount fuji dawn", aspect: "wide" }, result, running: false } as never),
		);
		expect(bodyHtml).toContain("tv-imgsearch-grid");
		expect(bodyHtml).toContain("tv-imgsearch-thumb");
		expect(bodyHtml).toContain(`${MOCK_ORIGIN}/th/fuji.jpg`);
		expect(bodyHtml).toContain("1920×1080");
		expect(bodyHtml).toContain("Mount Fuji Dawn");
		expect(bodyHtml).toContain("bing.com");
	});

	it("renders best guess, similarity badge, and match cards for reverse_image_search", () => {
		const result = {
			content: [{ type: "text" as const, text: "Reverse image search..." }],
			details: {
				provider: "custom_endpoint",
				input: { kind: "file", ref: "/tmp/sample.png" },
				bestGuess: "Tokyo Tower",
				matches: [
					{
						title: "Tokyo Tower Official Guide",
						pageUrl: `${MOCK_ORIGIN}/tower`,
						imageUrl: `${MOCK_ORIGIN}/tower.jpg`,
						thumbnailUrl: `${MOCK_ORIGIN}/tower-thumb.jpg`,
						sourceDomain: "bing.com",
						similarity: 0.945,
						snippet: "Observation deck and lighting schedule",
					},
				],
			},
		};
		const summaryHtml = renderToStaticMarkup(
			renderReverseSummary({ args: { image_path: "/tmp/sample.png" }, result, running: false } as never),
		);
		expect(summaryHtml).toContain("sample.png");
		expect(summaryHtml).toContain("Tokyo Tower");

		const bodyHtml = renderToStaticMarkup(
			renderReverseBody({ args: { image_path: "/tmp/sample.png" }, result, running: false } as never),
		);
		expect(bodyHtml).toContain("tv-imgsearch-guess");
		expect(bodyHtml).toContain("Tokyo Tower");
		expect(bodyHtml).toContain("95%");
		expect(bodyHtml).toContain("Tokyo Tower Official Guide");
		expect(bodyHtml).toContain("Observation deck and lighting schedule");
	});

	it("allows Cordis-style client plugins to override tool.call.toolview and tool.call.images and restores on dispose", () => {
		const customRenderer = { Summary: () => "custom-summary" } as never;
		const CustomGallery = ({ items }: ToolImageGalleryProps): ReactNode => (
			<div data-custom-gallery="yes">custom-count:{items.length}</div>
		);

		const plugin: ClientToolViewPlugin = {
			name: "custom-image-override",
			inject: ["slots"],
			apply(ctx) {
				const releaseViews = ctx.slots.inject("tool.call.toolview", function* () {
					yield ctx.slots.register({ name: "tool.call.toolview", key: "image_search" }, customRenderer);
				});
				const releaseGallery = ctx.slots.inject("tool.call.images", function* () {
					yield ctx.slots.register({ name: "tool.call.images" }, CustomGallery);
				});
				return () => {
					releaseGallery();
					releaseViews();
				};
			},
		};

		const dispose = mountClientToolViewPlugin(plugin);
		try {
			expect(resolveToolRenderer("image_search")).toBe(customRenderer);
			expect(resolveToolImageGallerySlot()).toBe(CustomGallery);

			const html = renderToStaticMarkup(
				renderImageBody({
					args: { query: "test" },
					result: {
						content: [{ type: "text", text: "ok" }],
						details: {
							provider: "bing",
							results: [{ title: "Item 1", imageUrl: `${MOCK_ORIGIN}/a.jpg` }],
						},
					},
					running: false,
				} as never),
			);
			expect(html).toContain('data-custom-gallery="yes"');
			expect(html).toContain("custom-count:1");
		} finally {
			dispose();
		}

		expect(resolveToolRenderer("image_search")).toBe(imageSearchRenderer);
		expect(resolveToolImageGallerySlot()).toBe(DefaultToolImageGallery);
	});

	it("renders muted error state when tool returns isError", () => {
		const html = renderToStaticMarkup(
			renderImageBody({
				args: { query: "broken" },
				result: { content: [{ type: "text", text: "All providers failed" }], isError: true },
				running: false,
			} as never),
		);
		expect(html).toContain("tv-library-error");
		expect(html).toContain("All providers failed");
	});
});
