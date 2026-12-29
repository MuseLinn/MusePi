import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AndroidDeviceService,
	type AndroidProcess,
	type AndroidProcessRunner,
	type AndroidRunResult,
	mapPoint,
	parseAdbDevices,
	resolveAndroidBinary,
} from "./android-service";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function result(stdout: Uint8Array | string = "", exitCode = 0, stderr = ""): AndroidRunResult {
	return { stdout: typeof stdout === "string" ? new TextEncoder().encode(stdout) : stdout, stderr, exitCode };
}

class FakeRunner implements AndroidProcessRunner {
	calls: Array<{ command: string; args: string[]; cwd?: string }> = [];
	responses: AndroidRunResult[] = [];
	started: Array<{ command: string; args: string[]; process: AndroidProcess & { killed: boolean } }> = [];
	onRun:
		| ((call: { command: string; args: string[]; cwd?: string }) => AndroidRunResult | Promise<AndroidRunResult>)
		| undefined;

	async run(
		command: string,
		args: string[],
		options?: { timeoutMs?: number; cwd?: string },
	): Promise<AndroidRunResult> {
		const call = { command, args, ...(options?.cwd ? { cwd: options.cwd } : {}) };
		this.calls.push(call);
		if (this.onRun) return this.onRun(call);
		return this.responses.shift() ?? result();
	}

	start(command: string, args: string[]): AndroidProcess {
		const process = {
			killed: false,
			kill() {
				this.killed = true;
			},
		};
		this.started.push({ command, args, process });
		return process;
	}
}

describe("ADB parsing and coordinates", () => {
	test("keeps only device rows and preserves authorization state", () => {
		expect(
			parseAdbDevices(
				`List of devices attached\nemulator-5554 device product:sdk model:Pixel_8 device:emu\nabc unauthorized transport_id:2\nxyz offline\nhost:1234 device\n\n`,
			),
		).toEqual([
			{ id: "emulator-5554", state: "device", model: "Pixel_8" },
			{ id: "abc", state: "unauthorized", model: null },
			{ id: "xyz", state: "offline", model: null },
			{ id: "host:1234", state: "device", model: null },
		]);
	});

	test("maps displayed image coordinates and rejects points outside the content", () => {
		const rect = { left: 100, top: 50, width: 200, height: 400 };
		const natural = { width: 1080, height: 2160 };
		expect(mapPoint(rect, natural, { x: 150, y: 150 })).toEqual({ x: 270, y: 540 });
		expect(mapPoint(rect, natural, { x: 99, y: 150 })).toBeNull();
		expect(mapPoint(rect, { width: 0, height: 2160 }, { x: 150, y: 150 })).toBeNull();
	});

	test("resolveAndroidBinary preserves explicit override and falls back safely", () => {
		expect(resolveAndroidBinary(" /custom/adb ", "adb")).toBe("/custom/adb");
		expect(typeof resolveAndroidBinary("", "adb")).toBe("string");
	});
});

describe("AndroidDeviceService", () => {
	test("returns PNG frames and shares one in-flight screencap", async () => {
		const runner = new FakeRunner();
		const pending = Promise.withResolvers<AndroidRunResult>();
		let captures = 0;
		runner.onRun = () => {
			captures += 1;
			return pending.promise;
		};
		const service = new AndroidDeviceService({ adbPath: "adb", runner });
		const first = service.frame("emulator-5554");
		const second = service.frame("emulator-5554");
		await Bun.sleep(0);
		expect(captures).toBe(1);
		pending.resolve(result(PNG));
		const [a, b] = await Promise.all([first, second]);
		expect(a.device).toBe("emulator-5554");
		expect(a.png).toEqual(PNG);
		expect(b.png).toEqual(PNG);
	});

	test("does not reuse a frame captured for another device", async () => {
		const runner = new FakeRunner();
		runner.responses = [result(PNG), result(Uint8Array.from([...PNG, 4]))];
		const service = new AndroidDeviceService({ adbPath: "adb", runner });
		const first = service.frame("emulator-5554");
		const second = service.frame("serial-2");
		const frames = await Promise.all([first, second]);
		expect(frames[0]!.device).toBe("emulator-5554");
		expect(frames[1]!.device).toBe("serial-2");
		expect(frames[1]!.png.at(-1)).toBe(4);
	});

	test("validates device input before executing it", async () => {
		const runner = new FakeRunner();
		const service = new AndroidDeviceService({ adbPath: "adb", runner });
		await expect(service.tap("bad device", 1, 2)).rejects.toThrow("device");
		await expect(service.tap("emulator-5554", -1, 2)).rejects.toThrow("coordinates");
		await expect(service.text("emulator-5554", "hello\nworld")).rejects.toThrow("single-line");
		await expect(service.key("emulator-5554", "NOT_A_KEY")).rejects.toThrow("key");
		expect(runner.calls).toHaveLength(0);
	});

	test("escapes printable text for the remote Android shell", async () => {
		const runner = new FakeRunner();
		const service = new AndroidDeviceService({ adbPath: "adb", runner });
		await service.text("emulator-5554", "a b'c");
		expect(runner.calls[0]!.args).toEqual(["-s", "emulator-5554", "shell", "input", "text", "'a%sb'\\''c'"]);
	});

	test("rejects APK paths outside the workspace", async () => {
		const root = await mkdtemp(join(tmpdir(), "musepi-android-service-"));
		try {
			await writeFile(join(root, "app-debug.apk"), "apk");
			const runner = new FakeRunner();
			const service = new AndroidDeviceService({ adbPath: "adb", runner });
			await expect(service.install("emulator-5554", root, "../outside.apk")).rejects.toThrow("workspace");
			await service.install("emulator-5554", root, "app-debug.apk");
			expect(runner.calls[0]!.args.slice(0, 5)).toEqual(["-s", "emulator-5554", "install", "-r", "-g"]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("rejects uiautomator diagnostics instead of returning them as XML", async () => {
		const runner = new FakeRunner();
		runner.onRun = ({ args }) => {
			if (args.includes("uiautomator")) return result("ERROR: null root node returned by UiTestAutomationBridge.");
			if (args.includes("cat")) return result("cat: /sdcard/musepi-ui-tree.xml: No such file or directory");
			return result();
		};
		const service = new AndroidDeviceService({ adbPath: "adb", runner });
		await expect(service.uiTree("emulator-5554")).rejects.toThrow("UI hierarchy");
	});

	test("dispose is idempotent and kills only emulator processes it started", async () => {
		const runner = new FakeRunner();
		const service = new AndroidDeviceService({ adbPath: "adb", emulatorPath: "emulator", runner });
		await service.start("MusePi-Mobile-Test");
		expect(runner.started).toHaveLength(1);
		await service.dispose();
		await service.dispose();
		expect(runner.started[0]!.process.killed).toBe(true);
		await expect(service.frame("emulator-5554")).rejects.toThrow("disposed");
	});

	test("sdkStatus probes android, adb, and emulator without throwing when missing", async () => {
		const runner = new FakeRunner();
		runner.onRun = ({ command }) => {
			if (command === "android") throw new Error("ENOENT: android not found");
			if (command === "adb") return result("Android Debug Bridge version 1.0.41\n");
			return result("Pixel_8_API_35\n");
		};
		const service = new AndroidDeviceService({
			adbPath: "adb",
			emulatorPath: "emulator",
			androidCliPath: "android",
			runner,
		});
		const status = await service.sdkStatus();
		expect(status.android.available).toBe(false);
		expect(status.android.error).toContain("ENOENT");
		expect(status.adb.available).toBe(true);
		expect(status.adb.version).toContain("1.0.41");
		expect(status.emulator.available).toBe(true);
		expect(status.avds).toEqual(["Pixel_8_API_35"]);
	});

	test("stop kills emulator serials via adb and rejects physical devices when android CLI fails", async () => {
		const runner = new FakeRunner();
		runner.onRun = ({ command }) => {
			if (command === "android") return result("", 1, "not an emulator");
			return result();
		};
		const service = new AndroidDeviceService({ adbPath: "adb", androidCliPath: "android", runner });
		const stopped = await service.stop("emulator-5554");
		expect(stopped).toEqual({ device: "emulator-5554", stopped: true, method: "adb" });
		expect(runner.calls[0]!.args).toEqual(["-s", "emulator-5554", "emu", "kill"]);
		await expect(service.stop("R5CT123456")).rejects.toThrow("only emulators");
	});

	test("layout prefers android CLI JSON and falls back to uiautomator XML", async () => {
		const runner = new FakeRunner();
		runner.onRun = ({ command }) => {
			if (command === "android") return result('{"nodes":[{"text":"OK"}]}');
			return result();
		};
		const service = new AndroidDeviceService({ adbPath: "adb", androidCliPath: "android", runner });
		const jsonResult = await service.layout("emulator-5554", { pretty: true, flat: true });
		expect(jsonResult).toMatchObject({
			device: "emulator-5554",
			format: "json",
			source: "android-cli",
			layout: { nodes: [{ text: "OK" }] },
		});

		const fallbackRunner = new FakeRunner();
		fallbackRunner.onRun = ({ command, args }) => {
			if (command === "android") return result("", 1, "missing");
			if (args.includes("cat")) return result('<hierarchy rotation="0" />');
			return result("UI hierchary dumped");
		};
		const fallbackService = new AndroidDeviceService({
			adbPath: "adb",
			androidCliPath: "android",
			runner: fallbackRunner,
		});
		const xmlResult = await fallbackService.layout("emulator-5554");
		expect(xmlResult).toMatchObject({
			device: "emulator-5554",
			format: "xml",
			source: "uiautomator",
			fallback: true,
			layout: '<hierarchy rotation="0" />',
		});
	});

	test("annotatedScreen writes via android CLI and falls back to screencap", async () => {
		const runner = new FakeRunner();
		runner.onRun = async ({ command, args }) => {
			if (command === "android") {
				const outIdx = args.indexOf("--output");
				if (outIdx >= 0 && args[outIdx + 1]) await writeFile(args[outIdx + 1]!, PNG);
				return result();
			}
			return result(PNG);
		};
		const service = new AndroidDeviceService({ adbPath: "adb", androidCliPath: "android", runner });
		const annotated = await service.annotatedScreen("emulator-5554");
		expect(annotated.annotated).toBe(true);
		expect(annotated.source).toBe("android-cli");
		expect(annotated.png).toEqual(PNG);

		const fallbackRunner = new FakeRunner();
		fallbackRunner.onRun = ({ command }) => (command === "android" ? result("", 1, "missing") : result(PNG));
		const fallbackService = new AndroidDeviceService({
			adbPath: "adb",
			androidCliPath: "android",
			runner: fallbackRunner,
		});
		const plain = await fallbackService.annotatedScreen("emulator-5554");
		expect(plain.annotated).toBe(false);
		expect(plain.source).toBe("screencap");
		expect(plain.fallback).toBe(true);
	});

	test("runProject, previewList, and previewRender stay contained to workspace cwd", async () => {
		const root = await mkdtemp(join(tmpdir(), "musepi-android-preview-"));
		try {
			const fqn = "com.example.ui.HomeScreenKt.HomeScreenPreview";
			const outDir = join(root, "build", "compose-preview", fqn);
			await mkdir(outDir, { recursive: true });
			await writeFile(join(outDir, "HomeScreenPreview_0.png"), PNG);
			await writeFile(
				join(outDir, "HomeScreenPreview_0.json"),
				JSON.stringify({
					width: 100,
					height: 200,
					components: [{ name: "Text", bounds: { left: 0, top: 0, right: 50, bottom: 20 } }],
				}),
			);

			const runner = new FakeRunner();
			runner.onRun = ({ args }) => {
				if (args[0] === "preview" && args[1] === "list") {
					return result(JSON.stringify([{ fqn, name: "HomeScreenPreview" }]));
				}
				return result("OK");
			};
			const service = new AndroidDeviceService({ androidCliPath: "android", runner });

			const runRes = await service.runProject(root, { device: "emulator-5554", activity: ".MainActivity" });
			expect(runRes.output).toBe("OK");
			expect(runner.calls[0]!.args).toEqual(["run", "--device=emulator-5554", "--activity=.MainActivity"]);

			const listRes = await service.previewList(root, { reference: "gradle://.?:app@debug", all: true });
			expect(listRes.previews).toEqual([{ fqn, name: "HomeScreenPreview" }]);

			const renderRes = await service.previewRender(root, {
				reference: "gradle://.?:app@debug",
				fqns: [fqn],
				componentTree: true,
			});
			expect(renderRes.images).toHaveLength(1);
			expect(renderRes.images[0]!.name).toBe("HomeScreenPreview_0.png");
			expect(renderRes.images[0]!.bounds?.components?.[0]?.name).toBe("Text");

			await expect(service.runProject(root, { apks: ["../escape.apk"] })).rejects.toThrow("workspace");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
