import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { stageDaemon } from "../scripts/stage-desktop-daemon";
import { compileComponentModule } from "../src/daemon/extension-artifact-compiler";

const temporaryDirs: string[] = [];

async function fixture(): Promise<{ repoRoot: string; outputDir: string; binaryPath: string }> {
	const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-stage-daemon-"));
	temporaryDirs.push(repoRoot);
	const binaryPath = path.join(repoRoot, "musepi.exe");
	await Bun.write(binaryPath, "compiled daemon");
	const codingAgentRoot = path.join(repoRoot, "packages", "coding-agent");
	await Bun.write(path.join(codingAgentRoot, "src", "daemon", "pty-bridge.cjs"), "// staged PTY bridge\n");
	await Bun.write(
		path.join(codingAgentRoot, "node_modules", "bun-pty", "package.json"),
		JSON.stringify({ name: "bun-pty" }),
	);
	await Bun.write(
		path.join(codingAgentRoot, "node_modules", "bun-pty", "rust-pty", "target", "release", "rust_pty.dll"),
		"bun native asset",
	);
	await Bun.write(
		path.join(codingAgentRoot, "node_modules", "node-pty", "package.json"),
		JSON.stringify({ name: "node-pty" }),
	);
	const hostPrebuild = `${process.platform}-${process.arch}`;
	await Bun.write(
		path.join(codingAgentRoot, "node_modules", "node-pty", "prebuilds", hostPrebuild, "pty.node"),
		"node native asset",
	);
	await Bun.write(
		path.join(codingAgentRoot, "node_modules", "node-pty", "prebuilds", hostPrebuild, "pty.pdb"),
		"debug symbols",
	);
	await Bun.write(
		path.join(codingAgentRoot, "node_modules", "node-pty", "prebuilds", "freebsd-x64", "pty.node"),
		"foreign native asset",
	);
	for (const [root, name] of [
		["packages/coding-agent/src/plugins", "daemon-plugin"],
		["apps/desktop/src/plugins", "desktop-plugin"],
		// The promoted client packages stage from packages/client as a third
		// tree; the fixture needs a member or staging refuses the empty tree.
		["packages/client", "client-plugin"],
	] as const) {
		const pluginDir = path.join(repoRoot, root, name);
		await Bun.write(
			path.join(pluginDir, "package.json"),
			JSON.stringify({
				name,
				musepi: {
					extensions: ["./index.ts"],
					components: [{ id: "backend", entry: "./component.ts", description: "Backend component" }],
				},
			}),
		);
		await Bun.write(path.join(pluginDir, "label.ts"), `export const label = ${JSON.stringify(name)};\n`);
		await Bun.write(
			path.join(repoRoot, "node_modules", "@musepi", "pi-utils", "package.json"),
			JSON.stringify({ name: "@musepi/pi-utils", type: "module", exports: "./index.js" }),
		);
		await Bun.write(
			path.join(repoRoot, "node_modules", "cross-spawn", "package.json"),
			JSON.stringify({ name: "cross-spawn", type: "module", exports: "./index.js" }),
		);
		await Bun.write(
			path.join(repoRoot, "node_modules", "cross-spawn", "index.js"),
			`export const transitiveLabel = "transitive";\n`,
		);
		await Bun.write(
			path.join(repoRoot, "node_modules", "@musepi", "pi-utils", "index.js"),
			`import { transitiveLabel } from "cross-spawn";\nexport const internalLabel = "self-contained:" + transitiveLabel;\n`,
		);
		await Bun.write(
			path.join(pluginDir, "component.ts"),
			`import { internalLabel } from "@musepi/pi-utils";\nimport { label } from "./label";\nexport default function component(pi) { pi.effect(() => {}, label + ":" + internalLabel); }\n`,
		);
		await Bun.write(
			path.join(pluginDir, "index.ts"),
			`import { label } from "./label";\nexport function apply(pi) { pi.registerComponent({ slot: "panel.tab.test", moduleUrl: "./page.tsx", label }); }\nexport default apply;\n`,
		);
		await Bun.write(
			path.join(pluginDir, "page.tsx"),
			`import "./page.css";\nexport default function Page() { return <main>Plugin</main>; }\n`,
		);
		await Bun.write(path.join(pluginDir, "page.css"), "main { color: red; }\n");
		await Bun.write(
			path.join(pluginDir, "skills", "fixture-skill", "SKILL.md"),
			"---\nname: fixture-skill\ndescription: Fixture skill\n---\nUse the fixture resource.\n",
		);
		await Bun.write(path.join(pluginDir, "skills", "fixture-skill", "scripts", "search.py"), "print('fixture')\n");
		// Display text is read from disk by discovery, never imported by the entry.
		await Bun.write(
			path.join(pluginDir, "locale", "zh-CN.json"),
			JSON.stringify({ meta: { title: `${name} 中文名`, description: `${name} 中文说明` } }),
		);
	}
	const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-staged-standalone-"));
	temporaryDirs.push(outputDir);
	return { repoRoot, outputDir, binaryPath };
}

afterEach(async () => {
	await Promise.all(temporaryDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

describe("desktop daemon staging", () => {
	it("ships loadable plugin bundles without their source dependency graph", async () => {
		const options = await fixture();
		await stageDaemon(options);

		expect(await Bun.file(path.join(options.outputDir, "musepi.exe")).text()).toBe("compiled daemon");
		expect(
			await Bun.file(
				path.join(options.outputDir, "node_modules", "bun-pty", "rust-pty", "target", "release", "rust_pty.dll"),
			).text(),
		).toBe("bun native asset");
		const hostPrebuild = `${process.platform}-${process.arch}`;
		expect(
			await Bun.file(
				path.join(options.outputDir, "node_modules", "node-pty", "prebuilds", hostPrebuild, "pty.node"),
			).text(),
		).toBe("node native asset");
		expect(
			await Bun.file(
				path.join(options.outputDir, "node_modules", "node-pty", "prebuilds", hostPrebuild, "pty.pdb"),
			).exists(),
		).toBe(false);
		expect(
			await Bun.file(
				path.join(options.outputDir, "node_modules", "node-pty", "prebuilds", "freebsd-x64", "pty.node"),
			).exists(),
		).toBe(false);
		expect(await Bun.file(path.join(options.outputDir, "plugins", "terminal", "pty-bridge.cjs")).text()).toBe(
			"// staged PTY bridge\n",
		);
		for (const [root, name] of [
			["plugins", "daemon-plugin"],
			["desktop-plugins", "desktop-plugin"],
		] as const) {
			const pluginDir = path.join(options.outputDir, root, name);
			const manifest = await Bun.file(path.join(pluginDir, "package.json")).json();
			expect(manifest.musepi.extensions).toEqual(["./index.js"]);
			expect(manifest.musepi.components).toEqual([
				{ id: "backend", entry: "./component.js", description: "Backend component" },
			]);
			expect(await Bun.file(path.join(pluginDir, "label.ts")).exists()).toBe(false);
			expect(await Bun.file(path.join(pluginDir, "skills", "fixture-skill", "SKILL.md")).text()).toContain(
				"name: fixture-skill",
			);
			expect(await Bun.file(path.join(pluginDir, "skills", "fixture-skill", "scripts", "search.py")).text()).toBe(
				"print('fixture')\n",
			);
			// Without this copy the packaged build silently loses every translated
			// plugin name and falls back to the manifest label.
			expect(await Bun.file(path.join(pluginDir, "locale", "zh-CN.json")).json()).toEqual({
				meta: { title: `${name} 中文名`, description: `${name} 中文说明` },
			});

			const effects: Array<{ label: string }> = [];
			const component = await import(`file:///${path.join(pluginDir, "component.js").replaceAll("\\", "/")}`);
			component.default({ effect: (_dispose: () => void, label: string) => effects.push({ label }) });
			expect(effects).toEqual([{ label: `${name}:self-contained:transitive` }]);

			const registrations: Array<{ slot: string; moduleUrl: string; label: string }> = [];
			const entry = await import(`file:///${path.join(pluginDir, "index.js").replaceAll("\\", "/")}`);
			entry.default({
				registerComponent: (component: (typeof registrations)[number]) => registrations.push(component),
			});
			expect(registrations).toEqual([{ slot: "panel.tab.test", moduleUrl: "./page.js", label: name }]);
			expect((await compileComponentModule(path.join(pluginDir, "page.js"))).css).toContain("color:red");
		}
	});

	it("rejects a staged plugin whose declared entry is missing", async () => {
		const options = await fixture();
		const brokenEntry = path.join(
			options.repoRoot,
			"apps",
			"desktop",
			"src",
			"plugins",
			"desktop-plugin",
			"index.ts",
		);
		await fs.rm(brokenEntry);

		await expect(stageDaemon(options)).rejects.toThrow("ENOENT");
	});

	it("refuses a staged tree that carries development artifacts", async () => {
		const options = await fixture();
		const pluginDir = path.join(options.repoRoot, "packages", "coding-agent", "src", "plugins", "daemon-plugin");
		await Bun.write(path.join(pluginDir, "skills", "fixture-skill", "scripts", "debug.test.ts"), "export {};\n");

		await expect(stageDaemon(options)).rejects.toThrow("development artifacts");
	});

	it("drops maintainer-only scripts from the staged product skills", async () => {
		const options = await fixture();
		const pluginDir = path.join(
			options.repoRoot,
			"packages",
			"coding-agent",
			"src",
			"plugins",
			"prompt",
			"product-skills",
		);
		await Bun.write(
			path.join(pluginDir, "package.json"),
			JSON.stringify({ name: "product-skills", musepi: { extensions: ["./index.ts"] } }),
		);
		await Bun.write(path.join(pluginDir, "index.ts"), "export function apply() {}\n");
		await Bun.write(
			path.join(pluginDir, "skills", "ui-ux-pro-max", "scripts", "validate_data.py"),
			"print('maintainer')\n",
		);
		await Bun.write(path.join(pluginDir, "skills", "ui-ux-pro-max", "scripts", "search.py"), "print('runtime')\n");

		await stageDaemon(options);

		const staged = path.join(options.outputDir, "plugins", "product-skills", "skills", "ui-ux-pro-max", "scripts");
		expect(await Bun.file(path.join(staged, "validate_data.py")).exists()).toBe(false);
		expect(await Bun.file(path.join(staged, "search.py")).exists()).toBe(true);
	});

	it("resolves moduleUrl relative to the declaring entry, not the package root", async () => {
		const options = await fixture();
		const pluginDir = path.join(options.repoRoot, "apps", "desktop", "src", "plugins", "session-sections");
		await Bun.write(
			path.join(pluginDir, "package.json"),
			JSON.stringify({
				name: "session-sections",
				musepi: {
					extensions: ["./index.ts"],
					components: [
						{ id: "plugins", entry: "./plugins/entry.ts", description: "Plugins" },
						{ id: "agents", entry: "./agents/entry.ts", description: "Agents" },
						{ id: "resources", entry: "./resources/entry.ts", description: "Resources" },
					],
				},
			}),
		);
		await Bun.write(path.join(pluginDir, "index.ts"), "export function apply() {}\nexport default apply;\n");
		for (const [entry, page, body] of [
			["plugins/entry.ts", "plugins/page.tsx", "Plugins"],
			["agents/entry.ts", "agents/page.tsx", "Agents"],
			["resources/entry.ts", "resources/ui/resources-section.tsx", "Resources"],
		] as const) {
			const rel = `./${page.split("/").slice(1).join("/")}`;
			await Bun.write(
				path.join(pluginDir, entry),
				`export function apply(pi) { pi.registerComponent({ slot: "test", moduleUrl: ${JSON.stringify(rel)}, label: ${JSON.stringify(body)} }); }\nexport default apply;\n`,
			);
			await Bun.write(
				path.join(pluginDir, page),
				`export default function Page() { return <main>${body}</main>; }\n`,
			);
		}

		await stageDaemon(options);

		const staged = path.join(options.outputDir, "desktop-plugins", "session-sections");
		expect(await Bun.file(path.join(staged, "page.js")).exists()).toBe(false);
		for (const file of ["plugins/page.js", "agents/page.js", "resources/ui/resources-section.js"]) {
			expect(await Bun.file(path.join(staged, file)).exists()).toBe(true);
		}
		const pluginsCode = await Bun.file(path.join(staged, "plugins", "page.js")).text();
		const agentsCode = await Bun.file(path.join(staged, "agents", "page.js")).text();
		expect(pluginsCode).toContain("Plugins");
		expect(agentsCode).toContain("Agents");
		expect(pluginsCode).not.toBe(agentsCode);
	});
});
