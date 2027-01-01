import { describe, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveToolRenderer, toolCallTitle } from "../src/tool-render/registry";
import { imageSearchRenderer, reverseImageSearchRenderer } from "../src/tool-render/tools/image-search";
import type { ToolRenderProps } from "../src/tool-render/types";

const MOCK_ORIGIN = "https://www.bing.com";

const renderImageSummary = imageSearchRenderer.Summary as (props: ToolRenderProps) => ReactNode;
const renderImageBody = imageSearchRenderer.Body as (props: ToolRenderProps) => ReactNode;
const renderReverseSummary = reverseImageSearchRenderer.Summary as (props: ToolRenderProps) => ReactNode;
const renderReverseBody = reverseImageSearchRenderer.Body as (props: ToolRenderProps) => ReactNode;

describe("image_search & reverse_image_search renderers", () => {
	it("registers both renderers and localized labels in the tool-view registry", () => {
		expect(resolveToolRenderer("image_search")).toBe(imageSearchRenderer);
		expect(resolveToolRenderer("reverse_image_search")).toBe(reverseImageSearchRenderer);
		expect(toolCallTitle("image_search", imageSearchRenderer)).not.toBe("image_search");
		expect(toolCallTitle("reverse_image_search", reverseImageSearchRenderer)).not.toBe("reverse_image_search");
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
