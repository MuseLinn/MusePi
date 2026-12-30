import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MCPManager } from "@musepi/pi-coding-agent/mcp/manager";
import { extractFileMentions, generateFileMentionMessages } from "@musepi/pi-coding-agent/utils/file-mentions";
import { removeWithRetries } from "@musepi/pi-utils";

const tempDirs: string[] = [];

afterEach(async () => {
	for (const dir of tempDirs.splice(0, tempDirs.length)) {
		await removeWithRetries(dir);
	}
});

async function createTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-file-mentions-"));
	tempDirs.push(dir);
	return dir;
}

describe("generateFileMentionMessages path resolution", () => {
	test("auto-reads an exact file path", async () => {
		const cwd = await createTempDir();
		await fs.mkdir(path.join(cwd, "src"), { recursive: true });
		await Bun.write(path.join(cwd, "src", "config.ts"), "export const x = 1;");

		const messages = await generateFileMentionMessages(["src/config.ts"], cwd);
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files).toHaveLength(1);
		expect(message.files[0]?.path).toBe("src/config.ts");
		expect(message.files[0]?.content).toContain("export const x = 1;");
	});

	test("lists an exact directory path", async () => {
		const cwd = await createTempDir();
		await fs.mkdir(path.join(cwd, "src"), { recursive: true });
		await Bun.write(path.join(cwd, "src", "index.ts"), "ok");

		const messages = await generateFileMentionMessages(["src"], cwd);
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files[0]?.path).toBe("src");
		expect(message.files[0]?.content).toContain("index.ts");
	});

	test("does not fuzzy- or prefix-resolve mentions that are not real paths", async () => {
		const cwd = await createTempDir();
		await fs.mkdir(path.join(cwd, "docs"), { recursive: true });
		await Bun.write(path.join(cwd, "docs", "readme.md"), "hello");
		await fs.mkdir(path.join(cwd, "assets"), { recursive: true });
		await Bun.write(path.join(cwd, "assets", "widget-input.svg"), "<svg/>");

		// Partial path (old prefix match), scope-style token and bare substring (old fuzzy
		// match) must all resolve to nothing: the @-selector turns these into real paths
		// before send, so an unresolved mention is prose, not a file reference.
		expect(await generateFileMentionMessages(["docs/rea"], cwd)).toHaveLength(0);
		expect(await generateFileMentionMessages(["widget/"], cwd)).toHaveLength(0);
		expect(await generateFileMentionMessages(["widget"], cwd)).toHaveLength(0);
	});

	test("reads only the mentions that resolve to real paths", async () => {
		const cwd = await createTempDir();
		await Bun.write(path.join(cwd, "real.txt"), "present");

		const messages = await generateFileMentionMessages(["real.txt", "does-not-exist.txt"], cwd);
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files).toHaveLength(1);
		expect(message.files[0]?.path).toBe("real.txt");
		expect(message.files[0]?.content).toContain("present");
	});

	test("resolves quoted paths containing spaces", async () => {
		const cwd = await createTempDir();
		await fs.mkdir(path.join(cwd, "My Folder"), { recursive: true });
		await Bun.write(path.join(cwd, "My Folder", "my file.png"), "image content");

		const mentions = extractFileMentions("Please see @\"My Folder/my file.png\" and @'My Folder/my file.png'");
		expect(mentions).toEqual(["My Folder/my file.png"]);

		const messages = await generateFileMentionMessages(mentions, cwd);
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files).toHaveLength(1);
		expect(message.files[0]?.path).toBe("My Folder/my file.png");
	});

	test("skips auto-reading a binary file instead of injecting raw bytes", async () => {
		const cwd = await createTempDir();
		// TTF header begins with a NUL run; auto-reading it as text would leak
		// control bytes into the conversation (the reported bug).
		await Bun.write(path.join(cwd, "Silver.ttf"), Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x0c, 0x4f, 0x53]));
		// A non-NUL invalid-UTF8 blob must be refused too, not just NUL-bearing files.
		await Bun.write(path.join(cwd, "blob.bin"), Buffer.from([0x4d, 0x5a, 0xff, 0xfe, 0xc0, 0xc0]));

		const messages = await generateFileMentionMessages(["Silver.ttf", "blob.bin"], cwd);
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files).toHaveLength(2);
		for (const file of message.files) {
			expect(file.skippedReason).toBe("binary");
			expect(file.content).toContain("binary file");
			expect(file.content).not.toContain("\u0000");
		}
	});
});

function createFakeMcpManager(
	servers: Record<
		string,
		{
			resources: Array<{ uri: string; name: string }>;
			contents: Record<string, string>;
			throwOnRead?: boolean;
		}
	>,
): MCPManager {
	return {
		getConnectedServers: () => Object.keys(servers),
		getServerResources: (name: string) => {
			const entry = servers[name];
			if (!entry) return undefined;
			return { resources: entry.resources, templates: [] };
		},
		ensureServerResources: async () => {},
		readServerResource: async (name: string, uri: string) => {
			const entry = servers[name];
			if (!entry) return null;
			if (entry.throwOnRead) throw new Error("unauthorized");
			const text = entry.contents[uri];
			if (text === undefined) return null;
			return { contents: [{ uri, text }] };
		},
	} as unknown as MCPManager;
}

describe("generateFileMentionMessages mcp:// resolution", () => {
	test("injects text from an allowed MCP server and skips disallowed ones", async () => {
		const cwd = await createTempDir();
		const mcpManager = createFakeMcpManager({
			"connector:google-drive": {
				resources: [{ uri: "gdrive://files/q3-report", name: "Q3 Report" }],
				contents: { "gdrive://files/q3-report": "Revenue grew 24% YoY." },
			},
			"connector:notion": {
				resources: [{ uri: "notion://pages/secret", name: "Secret" }],
				contents: { "notion://pages/secret": "Should not be injected." },
			},
		});

		const messages = await generateFileMentionMessages(
			["mcp://gdrive://files/q3-report", "mcp://notion://pages/secret"],
			cwd,
			{ mcpManager, allowedMcpServers: new Set(["connector:google-drive"]) },
		);
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files).toHaveLength(1);
		expect(message.files[0]?.path).toBe("mcp://gdrive://files/q3-report");
		expect(message.files[0]?.content).toContain("Revenue grew 24% YoY.");
	});

	test("skips silently when manager is absent, resource is missing, or read throws", async () => {
		const cwd = await createTempDir();
		const mcpManager = createFakeMcpManager({
			broken: {
				resources: [{ uri: "broken://doc", name: "Doc" }],
				contents: {},
				throwOnRead: true,
			},
		});

		expect(await generateFileMentionMessages(["mcp://gdrive://files/q3-report"], cwd)).toHaveLength(0);
		expect(
			await generateFileMentionMessages(["mcp://broken://doc", "mcp://missing://item"], cwd, { mcpManager }),
		).toHaveLength(0);
	});

	test("truncates oversized MCP resource output cleanly", async () => {
		const cwd = await createTempDir();
		const bigText = Array.from({ length: 4000 }, (_, i) => `line-${i}: payload`).join("\n");
		const mcpManager = createFakeMcpManager({
			docs: {
				resources: [{ uri: "docs://large", name: "Large" }],
				contents: { "docs://large": bigText },
			},
		});

		const messages = await generateFileMentionMessages(["mcp://docs://large"], cwd, { mcpManager });
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (message?.role !== "fileMention") {
			throw new Error("expected file mention message");
		}
		expect(message.files[0]?.content).toContain("line-0: payload");
		expect(message.files[0]?.content).not.toContain("line-3999: payload");
	});
});
