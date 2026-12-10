/**
 * Foreign-format providers read a package's declaration and stop there.
 *
 * Each fixture writes the real manifest a package of that format ships, because
 * the providers read from disk: a fixture that only set fields on an object
 * would bypass the path conventions the formats are defined by (`.claude-plugin/`,
 * `.codex-plugin/`, `omp.extensions`). The negative case matters as much as the
 * positive ones — an ordinary npm package must answer "not my format" rather
 * than "empty plugin", or every dependency would look installable as a plugin.
 */
import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { AGENT_PLUGIN_MANIFEST_SCHEMA } from "../src/discovery/agent-plugin-format";
import {
	agentPluginsFormatProvider,
	claudePluginFormatProvider,
	codexPluginFormatProvider,
	piManifestFormatProvider,
} from "../src/extensibility/plugins/compat/format-providers";

async function fixture(files: Record<string, string>): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "compat-format-"));
	for (const [relative, contents] of Object.entries(files)) {
		await Bun.write(path.join(dir, relative), contents);
	}
	return dir;
}

describe("agent-plugins format provider", () => {
	it("reads a standard package's manifest and declared surfaces", async () => {
		const dir = await fixture({
			"plugin.json": JSON.stringify({
				$schema: AGENT_PLUGIN_MANIFEST_SCHEMA,
				name: "acme-agent",
				version: "1.2.3",
				description: "Portable package",
			}),
			"skills/demo/SKILL.md": "---\nname: demo\ndescription: demo\n---\n",
			"mcp.json": JSON.stringify({ mcpServers: {} }),
		});

		const summary = await agentPluginsFormatProvider.describe(dir);
		expect(summary?.format).toBe("agent-plugins");
		expect(summary?.name).toBe("acme-agent");
		expect(summary?.version).toBe("1.2.3");
		expect(summary?.declared).toEqual(["skills", "mcp"]);
		expect(summary?.problem).toBeUndefined();
	});

	it("reports a standard-targeting manifest that cannot be used", async () => {
		const dir = await fixture({
			"plugin.json": JSON.stringify({ $schema: AGENT_PLUGIN_MANIFEST_SCHEMA, name: "Bad Name" }),
		});

		const summary = await agentPluginsFormatProvider.describe(dir);
		expect(summary?.format).toBe("agent-plugins");
		expect(summary?.declared).toEqual([]);
		expect(summary?.problem).toBeString();
	});

	it("keeps a non-fatal spec warning out of the problem field", async () => {
		// An unknown top-level field is a warning the spec asks the loader to
		// report, not a reason the package cannot be used. The install sentence
		// says "declaration has a problem" only for the fatal case, or a working
		// package would read as broken.
		const dir = await fixture({
			"plugin.json": JSON.stringify({
				$schema: AGENT_PLUGIN_MANIFEST_SCHEMA,
				name: "acme-agent",
				unexpected: "ignored",
			}),
		});

		const summary = await agentPluginsFormatProvider.describe(dir);
		expect(summary?.format).toBe("agent-plugins");
		expect(summary?.problem).toBeUndefined();
	});

	it("leaves a directory that does not target the standard to legacy conventions", async () => {
		const dir = await fixture({ "package.json": JSON.stringify({ name: "legacy" }) });
		expect(await agentPluginsFormatProvider.describe(dir)).toBeUndefined();
	});
});

describe("claude-plugin format provider", () => {
	it("reads the manifest's declared paths and directory conventions", async () => {
		const dir = await fixture({
			".claude-plugin/plugin.json": JSON.stringify({
				name: "acme-claude",
				version: "0.2.0",
				skills: "./skills",
				commands: ["./commands"],
				mcpServers: { docs: { type: "http", url: "https://example.invalid/mcp" } },
			}),
			"hooks/session-start/hook.sh": "#!/bin/sh\n",
			"tools/lookup.ts": "export default () => {}\n",
		});

		const summary = await claudePluginFormatProvider.describe(dir);
		expect(summary?.format).toBe("claude-plugin");
		expect(summary?.name).toBe("acme-claude");
		expect(summary?.declared).toEqual(["skills", "commands", "mcp", "hooks", "tools"]);
	});

	it("does not claim a package without a Claude manifest", async () => {
		const dir = await fixture({ "package.json": JSON.stringify({ name: "plain" }) });
		expect(await claudePluginFormatProvider.describe(dir)).toBeUndefined();
	});
});

describe("codex-plugin format provider", () => {
	it("reads display metadata and the skills convention", async () => {
		const dir = await fixture({
			".codex-plugin/plugin.json": JSON.stringify({
				name: "acme-codex",
				interface: { logo: "logo.png", shortDescription: "Codex package" },
			}),
			"skills/demo/SKILL.md": "---\nname: demo\n---\n",
		});

		const summary = await codexPluginFormatProvider.describe(dir);
		expect(summary?.format).toBe("codex-plugin");
		expect(summary?.declared).toEqual(["skills", "icon"]);
		expect(summary?.description).toBe("Codex package");
	});
});

describe("pi-manifest format provider", () => {
	it("recognizes an omp/pi package's extension block", async () => {
		const dir = await fixture({
			"package.json": JSON.stringify({ name: "acme-omp", version: "2.0.0", omp: { extensions: ["./index.ts"] } }),
		});

		const summary = await piManifestFormatProvider.describe(dir);
		expect(summary?.format).toBe("pi-manifest");
		expect(summary?.declared).toEqual(["extensions"]);
	});

	it("keeps a native musepi package out of the foreign formats", async () => {
		const dir = await fixture({
			"package.json": JSON.stringify({ name: "acme-native", musepi: { extensions: ["./index.ts"] } }),
		});
		expect(await piManifestFormatProvider.describe(dir)).toBeUndefined();
	});

	it("answers nothing for a dependency-only package", async () => {
		const dir = await fixture({ "package.json": JSON.stringify({ name: "left-pad" }) });
		expect(await piManifestFormatProvider.describe(dir)).toBeUndefined();
	});
});
