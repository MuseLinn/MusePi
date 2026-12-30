import { describe, expect, test } from "bun:test";
import { extractMcpAppHtml } from "./resource-html";

describe("extractMcpAppHtml", () => {
	test("prefers the mcp-app HTML profile over a generic text/html item", () => {
		expect(
			extractMcpAppHtml([
				{ mimeType: "text/plain", text: "ignore" },
				{ mimeType: "text/html", text: "<p>generic</p>" },
				{ mimeType: "text/html;profile=mcp-app", text: "<p>app</p>" },
			]),
		).toBe("<p>app</p>");
	});

	test("returns undefined when no text content is present", () => {
		expect(extractMcpAppHtml([{ mimeType: "text/html;profile=mcp-app", blob: "aaaa" }])).toBeUndefined();
	});
});
