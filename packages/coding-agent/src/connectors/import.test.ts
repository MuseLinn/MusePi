import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { importConnectorId, importGrokAppDrafts } from "./import";
import { readConnectorState } from "./state";

describe("import connector ids", () => {
	it("slugifies a name and keeps it valid", () => {
		expect(importConnectorId("My Server", [])).toBe("my-server");
		expect(importConnectorId("  Weird__Name!! ", [])).toBe("weird-name");
		expect(importConnectorId("123", [])).toBe("c-123");
	});

	it("avoids a name already taken", () => {
		expect(importConnectorId("server", ["server"])).toBe("server-2");
		expect(importConnectorId("server", ["server", "server-2"])).toBe("server-3");
	});

	it("falls back when a name has nothing usable", () => {
		expect(importConnectorId("!!!", [])).toBe("imported");
	});
});

describe("imported connector storage", () => {
	it("keeps a credential out of the catalog file", async () => {
		const agentDir = await fs.promises.mkdtemp(path.join(tmpdir(), "musepi-connector-import-"));
		const connectorsDir = path.join(agentDir, "connectors");
		await fs.promises.mkdir(connectorsDir, { recursive: true });
		const { writeCustomEntries, readCustomEntries, connectorCustomPath } = await import("./import");

		await writeCustomEntries(
			[
				{
					id: "local-thing",
					name: "Local thing",
					description: "Imported from cursor.",
					auth: { mode: "token" },
					tokenSchema: {
						fields: [{ key: "header:authorization", label: "authorization", type: "password", required: true }],
					},
					source: connectorCustomPath(agentDir),
					sourceKind: "index",
				},
			],
			agentDir,
		);

		const text = await fs.promises.readFile(connectorCustomPath(agentDir), "utf8");
		// The catalog records which credential fields exist, never their values.
		expect(text).toContain("header:authorization");
		expect(text).not.toContain("Bearer");

		const entries = await readCustomEntries(agentDir);
		expect(entries.map(entry => entry.id)).toEqual(["local-thing"]);
	});

	it("lands grok app drafts disabled with no secrets; url-less apps stay recorded only", async () => {
		const agentDir = await fs.promises.mkdtemp(path.join(tmpdir(), "musepi-grok-apps-"));
		const { readCustomEntries: read } = await import("./import");
		const result = await importGrokAppDrafts(
			[
				{ name: "Notes MCP", url: "https://example.com/mcp" },
				{ name: "No URL app" },
				{ name: "Notes MCP", url: "https://example.com/other" },
			],
			{ agentDir },
		);
		expect(result.created).toEqual(["notes-mcp", "notes-mcp-2"]);
		expect(result.recordedOnly).toEqual(["No URL app"]);
		const entries = await read(agentDir);
		expect(entries).toHaveLength(2);
		for (const entry of entries) {
			expect(entry.auth).toEqual({ mode: "none" });
			expect(entry.server?.type).toBe("http");
			expect(entry.tokenSchema).toBeUndefined();
		}
		// No state entry was written: a missing entry reads as not-enabled.
		const state = await readConnectorState(agentDir);
		expect(Object.keys(state.connectors)).toEqual([]);
	});
});
