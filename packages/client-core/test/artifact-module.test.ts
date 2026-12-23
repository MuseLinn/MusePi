import { describe, expect, it } from "bun:test";
import { resolveArtifactUrl } from "../src/lib/artifact-module";

describe("resolveArtifactUrl", () => {
	it("rewrites loopback artifact URLs to the active HTTP(S) page origin", () => {
		const page = { protocol: "https:", origin: "https://my-mac.tailnet.ts.net", hostname: "my-mac.tailnet.ts.net" };
		expect(resolveArtifactUrl("http://127.0.0.1:8301/extensions/artifacts/slot-abc.js?v=1", page)).toBe(
			"https://my-mac.tailnet.ts.net/extensions/artifacts/slot-abc.js?v=1",
		);
		expect(resolveArtifactUrl("http://localhost:8301/extensions/artifacts/slot-abc.css", page)).toBe(
			"https://my-mac.tailnet.ts.net/extensions/artifacts/slot-abc.css",
		);
		expect(resolveArtifactUrl("http://0.0.0.0:8301/extensions/artifacts/slot-abc.js", page)).toBe(
			"https://my-mac.tailnet.ts.net/extensions/artifacts/slot-abc.js",
		);
	});

	it("keeps file:// and non-artifact URLs untouched", () => {
		const filePage = { protocol: "file:", origin: "null", hostname: "" };
		expect(resolveArtifactUrl("http://127.0.0.1:8301/extensions/artifacts/slot-abc.js", filePage)).toBe(
			"http://127.0.0.1:8301/extensions/artifacts/slot-abc.js",
		);

		const webPage = {
			protocol: "https:",
			origin: "https://my-mac.tailnet.ts.net",
			hostname: "my-mac.tailnet.ts.net",
		};
		expect(resolveArtifactUrl("https://cdn.example.com/extensions/artifacts/slot-abc.js", webPage)).toBe(
			"https://cdn.example.com/extensions/artifacts/slot-abc.js",
		);
		expect(resolveArtifactUrl("http://127.0.0.1:8301/other/path.js", webPage)).toBe(
			"http://127.0.0.1:8301/other/path.js",
		);
	});
});
