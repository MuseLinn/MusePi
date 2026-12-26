import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	assertSafeBlenderPython,
	BlenderSafetyError,
	BlenderService,
	type BlenderMcpFetcher,
	type BlenderMcpResponse,
	type BlenderProcessRunner,
	type BlenderRunResult,
	parseBlenderVersion,
} from "./blender-service";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function result(stdout: Uint8Array | string = "", exitCode = 0, stderr = ""): BlenderRunResult {
	return { stdout: typeof stdout === "string" ? new TextEncoder().encode(stdout) : stdout, stderr, exitCode };
}

function mcpResponse(body: unknown, ok = true, status = 200): BlenderMcpResponse {
	return {
		ok,
		status,
		async json() {
			return body;
		},
		async text() {
			return typeof body === "string" ? body : JSON.stringify(body);
		},
	};
}

class FakeRunner implements BlenderProcessRunner {
	calls: Array<{ command: string; args: string[] }> = [];
	onRun:
		| ((call: { command: string; args: string[] }) => BlenderRunResult | Promise<BlenderRunResult>)
		| undefined;

	async run(command: string, args: string[]): Promise<BlenderRunResult> {
		const call = { command, args };
		this.calls.push(call);
		if (this.onRun) return this.onRun(call);
		return result();
	}
}

describe("Blender safety & helpers", () => {
	test("parses Blender version banners", () => {
		expect(parseBlenderVersion("Blender 4.3.2\n\tbuild date: 2025-01-01")).toBe("4.3.2");
		expect(parseBlenderVersion("Blender 4.4.0-alpha\n")).toBe("4.4.0-alpha");
		expect(parseBlenderVersion("no version here")).toBeNull();
	});

	test("blocks read_factory_settings variants before execution", () => {
		for (const snippet of [
			"import bpy; bpy.ops.wm.read_factory_settings(use_empty=True)",
			"wm.read_factory_settings()",
			'getattr(bpy.ops.wm, "READ_FACTORY_SETTINGS")()',
		]) {
			try {
				assertSafeBlenderPython(snippet);
				throw new Error(`Expected safety block for: ${snippet}`);
			} catch (error) {
				expect(error).toBeInstanceOf(BlenderSafetyError);
				expect((error as BlenderSafetyError).code).toBe("UNSAFE_BPY_READ_FACTORY_SETTINGS");
			}
		}
		expect(() => assertSafeBlenderPython("import bpy; print(len(bpy.data.objects))")).not.toThrow();
	});
});

describe("BlenderService", () => {
	test("returns honest not_connected status with setup guidance when CLI and MCP are unavailable", async () => {
		const runner = new FakeRunner();
		runner.onRun = () => {
			throw new Error("ENOENT");
		};
		const fetcher: BlenderMcpFetcher = async () => {
			throw new Error("ECONNREFUSED");
		};
		const service = new BlenderService({
			blenderPath: "blender",
			mcpEndpoint: "http://127.0.0.1:9876/mcp",
			runner,
			fetcher,
		});
		const status = await service.status();
		expect(status.state).toBe("not_connected");
		expect(status.cliAvailable).toBe(false);
		expect(status.mcpReachable).toBe(false);
		expect(status.mcpError).toContain("ECONNREFUSED");
		expect(status.guidance).toContain("blender.org/download");
		expect(status.guidance).toContain("blender.org/lab/mcp-server");
		expect(status.guidance).not.toContain("pypi");
	});

	test("reports connected status when CLI version probe succeeds", async () => {
		const runner = new FakeRunner();
		runner.onRun = ({ args }) => {
			expect(args).toEqual(["--version"]);
			return result("Blender 4.3.2\n");
		};
		const service = new BlenderService({ blenderPath: "/usr/bin/blender", runner });
		const status = await service.status();
		expect(status).toEqual({
			state: "connected",
			cliAvailable: true,
			cliVersion: "4.3.2",
			blenderPath: "/usr/bin/blender",
			mcpEndpoint: null,
			mcpReachable: false,
			mcpError: null,
		});
	});

	test("rejects .blend paths outside the workspace or with wrong extension", async () => {
		const root = await mkdtemp(join(tmpdir(), "musepi-blender-test-"));
		const outside = await mkdtemp(join(tmpdir(), "musepi-blender-outside-"));
		try {
			const outsideFile = join(outside, "escape.blend");
			await writeFile(outsideFile, "blend");
			await writeFile(join(root, "notes.txt"), "not a blend");
			const runner = new FakeRunner();
			const service = new BlenderService({ runner });

			await expect(service.inspectBlend(root, "notes.txt")).rejects.toThrow(".blend");
			await expect(service.inspectBlend(root, "../outside.blend")).rejects.toThrow("workspace");
			await expect(service.inspectBlend(root, outsideFile)).rejects.toThrow("workspace");

			const linkPath = join(root, "link.blend");
			try {
				await symlink(outsideFile, linkPath);
				await expect(service.inspectBlend(root, "link.blend")).rejects.toThrow("workspace");
			} catch {
				// Symlink creation may require elevated permissions on Windows.
			}
			expect(runner.calls).toHaveLength(0);
		} finally {
			await rm(root, { recursive: true, force: true });
			await rm(outside, { recursive: true, force: true });
		}
	});

	test("inspectBlend parses sentinel JSON while ignoring Blender banner noise", async () => {
		const root = await mkdtemp(join(tmpdir(), "musepi-blender-inspect-"));
		try {
			const blendFile = join(root, "hero.blend");
			await writeFile(blendFile, "BLENDER");
			const runner = new FakeRunner();
			runner.onRun = ({ args }) => {
				expect(args[0]).toBe("--background");
				expect(args[2]).toBe("--python-exit-code");
				expect(args[3]).toBe("1");
				return result(
					[
						"Blender 4.3.2 (hash 123)",
						"Read blend: hero.blend",
						'MUSEPI_BLENDER_JSON:{"blenderVersion":"4.3.2","renderEngine":"BLENDER_EEVEE_NEXT","datablocks":{"scenes":1,"objects":2,"meshes":1,"materials":1,"images":1,"collections":1,"cameras":1,"lights":0},"objects":[{"name":"Cube","type":"MESH","collections":["Collection"],"materials":["Metal"]}],"materials":["Metal"],"missingFiles":["//textures/missing.png"],"linkedLibraries":["//libs/rig.blend"]}',
						"Blender quit",
					].join("\n"),
				);
			};
			const service = new BlenderService({ runner });
			const report = await service.inspectBlend(root, "hero.blend");
			expect(report.source).toBe("cli");
			expect(report.blenderVersion).toBe("4.3.2");
			expect(report.datablocks.objects).toBe(2);
			expect(report.objects).toEqual([
				{ name: "Cube", type: "MESH", collections: ["Collection"], materials: ["Metal"] },
			]);
			expect(report.missingFiles).toEqual(["//textures/missing.png"]);
			expect(report.linkedLibraries).toEqual(["//libs/rig.blend"]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("renderPreview writes via CLI, validates PNG bytes, and returns render metadata", async () => {
		const root = await mkdtemp(join(tmpdir(), "musepi-blender-render-src-"));
		try {
			await writeFile(join(root, "scene.blend"), "BLENDER");
			const runner = new FakeRunner();
			runner.onRun = async ({ args }) => {
				const expr = args[args.indexOf("--python-expr") + 1] ?? "";
				const match = expr.match(/scene\.render\.filepath\s*=\s*("[^"]+")/);
				if (!match) throw new Error("Missing filepath in render script");
				const outputPath = JSON.parse(match[1]!) as string;
				await writeFile(outputPath, PNG);
				return result("Saved preview.png\n");
			};
			const service = new BlenderService({ runner, defaultRenderEngine: "CYCLES" });
			const rendered = await service.renderPreview(root, "scene.blend", { width: 800, height: 600, samples: 16 });
			expect(rendered.source).toBe("cli");
			expect(rendered.engine).toBe("CYCLES");
			expect(rendered.width).toBe(800);
			expect(rendered.height).toBe(600);
			expect(rendered.png).toEqual(PNG);
			expect(rendered.renderedAt).toBeGreaterThan(0);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("executePython rejects read_factory_settings before calling CLI or MCP", async () => {
		const runner = new FakeRunner();
		let fetchCalls = 0;
		const fetcher: BlenderMcpFetcher = async () => {
			fetchCalls += 1;
			return mcpResponse({ result: { stdout: "" } });
		};
		const service = new BlenderService({ mcpEndpoint: "http://127.0.0.1:9876/mcp", runner, fetcher });
		await expect(service.executePython(process.cwd(), "bpy.ops.wm.read_factory_settings()")).rejects.toBeInstanceOf(
			BlenderSafetyError,
		);
		expect(runner.calls).toHaveLength(0);
		expect(fetchCalls).toBe(0);
	});

	test("executePython uses live MCP when configured without blendPath and does not fall back on MCP error", async () => {
		const runner = new FakeRunner();
		const fetcher: BlenderMcpFetcher = async (_url, init) => {
			expect(init.method).toBe("POST");
			return mcpResponse({ jsonrpc: "2.0", id: 1, error: { message: "Add-on rejected script" } });
		};
		const service = new BlenderService({ mcpEndpoint: "http://127.0.0.1:9876/mcp", runner, fetcher });
		await expect(service.executePython(process.cwd(), "print('ok')")).rejects.toThrow("Add-on rejected script");
		expect(runner.calls).toHaveLength(0);
	});

	test("dispose rejects subsequent operations", async () => {
		const service = new BlenderService({ runner: new FakeRunner() });
		service.dispose();
		await expect(service.status()).rejects.toThrow("disposed");
	});
});
