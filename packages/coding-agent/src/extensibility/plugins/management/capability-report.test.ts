import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { EXTENSION_SLOT_DECLARATION, EXTENSION_SLOT_NAMES } from "@musepi/collab-proto/extension-slots";
import { AGENT_PLUGIN_MANIFEST_SCHEMA } from "../../../discovery/agent-plugin-format";
import type { InstalledPlugin } from "../runtime/types";
import { describePluginCapability } from "./capability-report";

/**
 * The capability report is what separates "the package manager wrote it" from
 * "this host can run it". A package built for another harness installs cleanly
 * and then fails to load, so the verdict is the only thing standing between a
 * person and a plugin that silently does nothing.
 *
 * Each fixture writes a real `package.json` and a real entry file, because the
 * probe reads those from disk; a fixture that only set a field on the object
 * would not exercise the reading path.
 */

async function writeFixture(files: Record<string, string>): Promise<{ dir: string; plugin: InstalledPlugin }> {
	const dir = await mkdtemp(path.join(tmpdir(), "plugin-capability-"));
	for (const [relative, contents] of Object.entries(files)) {
		const target = path.join(dir, relative);
		await Bun.write(target, contents);
	}
	return {
		dir,
		plugin: {
			name: "acme-plugin",
			version: "1.0.0",
			path: dir,
			manifest: { version: "1.0.0" },
			enabledFeatures: null,
			enabled: true,
		},
	};
}

describe("describePluginCapability", () => {
	it("reports a package that declares a bundle alongside its own verdict", async () => {
		// The two facts are independent: a bundle's rows name plugins this host
		// does not have, which says nothing about whether this package loads.
		// Folding the row report into the verdict would report a healthy package
		// as broken.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "acme-bundle",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
				dsh: { bundle: { patch: "./rows.yml" } },
			}),
			"index.ts": "export default () => {}",
			"rows.yml":
				"- insert:\n    - id: tool\n      name: '@deepseek-ai/dsh-terminal-bash'\n      disabled: !!js process.platform === 'win32'\n",
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("runnable");
		expect(report.bundle?.rows).toBe(1);
		// Named, not guessed: the report has to say which packages to install.
		expect(report.bundle?.unresolvedNames).toEqual(["@deepseek-ai/dsh-terminal-bash"]);
		expect(report.bundle?.unevaluatedExpressions).toBe(1);
		// And the sentence a person reads has to carry both halves.
		expect(report.summary).toContain("1 行");
		expect(report.summary).toContain("未安装");
	});

	it("leaves the report alone for a package that declares no bundle", async () => {
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "acme-plugin",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
			}),
			"index.ts": "export default () => {}",
		});

		const report = await describePluginCapability(plugin);
		expect(report.bundle).toBeUndefined();
		expect(report.formats).toBeUndefined();
		expect(report.summary).toBe("安装完成，此插件可在当前底座运行。");
	});

	it("says what a foreign-format package brought with it", async () => {
		// A Claude package has no MusePi entry, so without the format providers
		// the report would call it runnable and stop — leaving the skills, hooks
		// and MCP servers the person just installed invisible.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({ name: "acme-claude", version: "1.0.0" }),
			".claude-plugin/plugin.json": JSON.stringify({
				name: "acme-claude",
				version: "1.0.0",
				skills: "./skills",
			}),
			"skills/demo/SKILL.md": "---\nname: demo\ndescription: demo\n---\n",
			"hooks/session-start/hook.sh": "#!/bin/sh\n",
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("runnable");
		expect(report.formats?.map(entry => entry.format)).toEqual(["claude-plugin"]);
		expect(report.summary).toContain("Claude Code");
		expect(report.summary).toContain("技能");
		expect(report.summary).toContain("hooks");
	});

	it("fails a package whose declared foreign format is fatally invalid", async () => {
		// The package targets Agent Plugins but its manifest cannot be used, so
		// none of its portable components load. Calling that "runnable" would
		// report a package that contributes nothing as healthy.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({ name: "acme-agent", version: "1.0.0" }),
			"plugin.json": JSON.stringify({ $schema: AGENT_PLUGIN_MANIFEST_SCHEMA, name: "Bad Name" }),
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("incompatible");
		expect(report.missing.some(entry => entry.includes("agent-plugins"))).toBe(true);
		expect(report.summary).toContain("Agent Plugins");
	});

	it("fails a bundle whose declared patch file is missing", async () => {
		// A package that points at a file it did not ship is broken, not
		// merely empty — the difference between "contributes nothing" and
		// "cannot be read" is the whole point of the report.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "acme-bundle",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
				dsh: { bundle: { patch: "./absent.yml" } },
			}),
			"index.ts": "export default () => {}",
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("incompatible");
		expect(report.missing.some(entry => entry.includes("absent.yml"))).toBe(true);
	});

	it("reports a plugin whose dependencies this host provides as runnable", async () => {
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "acme-plugin",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
				peerDependencies: { "@musepi/pi-utils": "^1.0.0", react: "^19.0.0" },
			}),
			"index.ts": "export default () => {}",
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("runnable");
		expect(report.missing).toEqual([]);
	});

	it("names the foreign runtime packages that make a plugin unloadable", async () => {
		// The shape a plugin built for another harness actually has: its peer
		// dependencies point at that harness's packages, none of which exist here.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "foreign-plugin",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
				peerDependencies: {
					"@deepseek-ai/dsh-client-ui-sidebar-right": "^0.2.0",
					"@deepseek-ai/dsh-agent": "^0.2.0",
					"@musepi/pi-utils": "^1.0.0",
				},
			}),
			"index.ts": "export default () => {}",
		});

		const report = await describePluginCapability(plugin);
		// Installed, but not loadable here — and the reason is named rather than
		// left for the person to meet as a load error.
		expect(report.verdict).toBe("incompatible");
		expect(report.missing).toContain("@deepseek-ai/dsh-client-ui-sidebar-right");
		expect(report.missing).toContain("@deepseek-ai/dsh-agent");
		// The dependency this host does provide is not reported as missing.
		expect(report.missing).not.toContain("@musepi/pi-utils");
	});

	it("reports a component whose slot this host does not mount as partial, not broken", async () => {
		// A plugin that loads but whose card has nowhere to appear is a different
		// problem from one that cannot load, and the verdict says so.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "other-harness-ui",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
			}),
			"index.ts": `pi.slots.register({ name: "otherhost.some.slot" }, () => null);`,
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("partial");
		expect(report.unhostedSlots).toContain("otherhost.some.slot");
		expect(report.missing).toEqual([]);
	});

	it("accepts a slot this host declares, including a prefixed family", async () => {
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "sidebar-card",
				version: "1.0.0",
				musepi: { extensions: ["index.ts"] },
			}),
			"index.ts": `pi.registerComponent({ slot: "panel.tab.mine", moduleUrl: "../ui.tsx" });`,
		});

		const report = await describePluginCapability(plugin);
		// `panel.tab.` is a hosted family, so this card has a mount site.
		expect(report.unhostedSlots).toEqual([]);
		expect(report.verdict).toBe("runnable");
	});

	it("reports a declared entry that is not on disk as load-blocking", async () => {
		// A package that publishes an entry it cannot load: the dependency list
		// says nothing is missing, so only the entry check catches this.
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "broken-plugin",
				version: "1.0.0",
				musepi: { extensions: ["missing.ts"] },
			}),
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("incompatible");
		expect(report.missing.join(" ")).toContain("missing.ts");
	});

	it("does not downgrade a plugin with JSDoc ctx.tools or dotted strings like config.json", async () => {
		const { plugin } = await writeFixture({
			"package.json": JSON.stringify({
				name: "clean-plugin",
				version: "1.2.0",
				musepi: { extensions: ["src/index.ts"] },
			}),
			"plugin.json": JSON.stringify({
				$schema: AGENT_PLUGIN_MANIFEST_SCHEMA,
				name: "clean-plugin",
				version: "1.2.0",
			}),
			"mcp.json": JSON.stringify({
				mcpServers: {
					rea: { command: "npx", args: ["-y", "rea-agents@latest"] },
					craft: { command: "node", args: ["scripts/craft-bridge-mcp.mjs"] },
				},
			}),
			"skills/demo/SKILL.md": "---\nname: demo\ndescription: demo\n---\n",
			"src/index.ts": `
				/** Uses ctx.tools.register and config.json; fake slot panel.tab.comment */
				const cfg = "config.json";
				const dotted = "a.b.c";
				export function apply(ctx: any) {
					ctx.slots.register({ slot: "panel.tab.real", moduleUrl: "./ui/panel.tsx" });
					ctx.tools.registerView("demo_tool", { moduleUrl: "./ui/view.tsx" });
					return cfg + dotted;
				}
			`,
		});

		const report = await describePluginCapability(plugin);
		expect(report.verdict).toBe("runnable");
		expect(report.unhostedSlots).toEqual([]);
		expect(report.declared?.counts.skills).toBe(1);
		expect(report.declared?.counts.mcpServers).toBe(2);
		expect(report.declared?.counts.extensions).toBe(1);
		expect(report.declared?.counts.slots).toBe(1);
		expect(report.declared?.counts.uiModules).toBe(2);
		expect(report.declared?.items.slots).toEqual([{ name: "panel.tab.real", hosted: true }]);
	});

	it("accepts every slot the host declares, without a copy of the list", async () => {
		// The check used to carry its own list of exact names and prefix
		// families. It matched, and would have gone on matching right up until a
		// slot was added in the one authoritative place: from then on every
		// plugin registering into the new slot rendered correctly and was
		// reported here as having nowhere to appear. Driving the case from the
		// declaration itself means a newly declared slot is covered the moment it
		// exists, and a slot removed from it stops being accepted.
		for (const slot of EXTENSION_SLOT_NAMES) {
			const { plugin } = await writeFixture({
				"package.json": JSON.stringify({
					name: "slot-probe",
					version: "1.0.0",
					musepi: { extensions: ["index.ts"] },
				}),
				"index.ts": `pi.registerComponent({ slot: ${JSON.stringify(slot)}, moduleUrl: "../ui.tsx" });`,
			});

			const report = await describePluginCapability(plugin);
			expect({ slot, unhosted: report.unhostedSlots }).toEqual({ slot, unhosted: [] });
		}
		for (const prefix of EXTENSION_SLOT_DECLARATION.prefixes) {
			const slot = `${prefix}probe`;
			const { plugin } = await writeFixture({
				"package.json": JSON.stringify({
					name: "slot-probe",
					version: "1.0.0",
					musepi: { extensions: ["index.ts"] },
				}),
				"index.ts": `pi.registerComponent({ slot: ${JSON.stringify(slot)}, moduleUrl: "../ui.tsx" });`,
			});

			const report = await describePluginCapability(plugin);
			expect({ slot, unhosted: report.unhostedSlots }).toEqual({ slot, unhosted: [] });
		}
	});
});
