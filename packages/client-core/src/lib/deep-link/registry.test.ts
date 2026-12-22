import { describe, expect, it } from "bun:test";
import { buildDeepLink, DEEP_LINK_SPECS, type DeepLinkHostContext, deepLinkRegistry, parseDeepLink } from "./registry";

describe("DeepLinkRegistry", () => {
	it("parses valid app:// URIs across all supported kinds", () => {
		expect(parseDeepLink("app://settings/connectors")?.params).toEqual({ section: "connectors" });
		expect(parseDeepLink("app://settings/session-memory#memory")).toMatchObject({
			kind: "settings",
			params: { section: "session-memory" },
			hash: "memory",
		});
		expect(parseDeepLink("app://project/proj-1/budget")).toMatchObject({
			kind: "project",
			params: { projectId: "proj-1", tab: "budget" },
		});
		expect(parseDeepLink("app://project/proj-1")).toMatchObject({
			kind: "project",
			params: { projectId: "proj-1", tab: "general" },
		});
		expect(parseDeepLink("app://plugin/@scope/my-plugin?project=proj-1")).toMatchObject({
			kind: "plugin",
			params: { id: "@scope/my-plugin" },
			query: { project: "proj-1" },
		});
		expect(parseDeepLink("app://skill/pdf-reader?project=proj-1")).toMatchObject({
			kind: "skill",
			params: { name: "pdf-reader" },
		});
		expect(parseDeepLink("app://mcp/github")).toMatchObject({
			kind: "mcp",
			params: { serverName: "github" },
		});
		expect(deepLinkRegistry.parse("app://panel/git?focus=1")).toMatchObject({
			kind: "panel",
			params: { panelId: "git" },
			query: { focus: "1" },
		});
		expect(parseDeepLink("app://session/sess-42#entry-9")).toMatchObject({
			kind: "session",
			params: { sessionId: "sess-42" },
			hash: "entry-9",
		});
		expect(parseDeepLink("app://view/capability")).toMatchObject({
			kind: "view",
			params: { dest: "capability" },
		});
	});

	it("parses file:// URIs with percent decoding and line ranges", () => {
		expect(parseDeepLink("file:///D:/repo/a.ts#L10-L20")).toMatchObject({
			kind: "file",
			params: { path: "D:/repo/a.ts", line: "10", endLine: "20" },
			hash: "L10-L20",
		});
		expect(parseDeepLink("file:///tmp/my%20file.md#L5")).toMatchObject({
			kind: "file",
			params: { path: "/tmp/my file.md", line: "5" },
		});
	});

	it("rejects dangerous schemes, traversal, encoded slashes, and unknown hosts", () => {
		const rejected = [
			"javascript:alert(1)",
			"JaVaScRiPt:alert(1)",
			"%6aavascript:alert(1)",
			"vbscript:msgbox(1)",
			"data:text/html,<script>alert(1)</script>",
			"blob:https://example.com/uuid",
			"https://example.com",
			"file://evil.com/share/a.ts",
			"app://unknown/foo",
			"app://settings/nonexistent-section",
			"app://project/proj-1/invalid-tab",
			"app://plugin/../../etc/passwd",
			"app://plugin/%2e%2e/secret",
			"app://plugin/a%2fb",
			"app://panel/arbitrary-unregistered-panel",
			"app://view/evil",
			"app://settings/general\nInjected",
			"app://settings/general\u0000",
			"",
			"   ",
		];
		for (const uri of rejected) {
			expect(deepLinkRegistry.parse(uri), `expected rejected: ${JSON.stringify(uri)}`).toBeNull();
		}
	});

	it("dispatches validated links to the matching host handler", async () => {
		const calls: unknown[] = [];
		const ctx: DeepLinkHostContext = {
			openSettings: (section, opts) => calls.push(["settings", section, opts]),
			openProject: (id, tab) => calls.push(["project", id, tab]),
			openPlugin: (id, opts) => calls.push(["plugin", id, opts]),
			openPanel: (id, opts) => calls.push(["panel", id, opts]),
			openFile: (p, opts) => {
				calls.push(["file", p, opts]);
				return { ok: true };
			},
		};
		expect((await deepLinkRegistry.resolve(buildDeepLink.settings("connectors"), ctx)).ok).toBe(true);
		expect((await deepLinkRegistry.resolve(buildDeepLink.project("p1", "budget"), ctx)).ok).toBe(true);
		expect((await deepLinkRegistry.resolve(buildDeepLink.plugin("@org/ext", "p1"), ctx)).ok).toBe(true);
		expect((await deepLinkRegistry.resolve(buildDeepLink.panel("git", true), ctx)).ok).toBe(true);
		expect((await deepLinkRegistry.resolve(buildDeepLink.file("D:/a/b.ts", 12, 18), ctx)).ok).toBe(true);
		expect((await deepLinkRegistry.resolve("javascript:alert(1)", ctx)).ok).toBe(false);
		expect(calls).toEqual([
			["settings", "connectors", {}],
			["project", "p1", "budget"],
			["plugin", "@org/ext", { projectId: "p1" }],
			["panel", "git", { focus: true }],
			["file", "D:/a/b.ts", { line: 12, endLine: 18 }],
		]);
	});

	it("exposes non-empty spec metadata for introspection and prompt docs", () => {
		expect(DEEP_LINK_SPECS.length).toBeGreaterThanOrEqual(9);
		expect(DEEP_LINK_SPECS.map(s => s.kind)).toContain("project");
		expect(DEEP_LINK_SPECS.map(s => s.kind)).toContain("plugin");
	});
});
