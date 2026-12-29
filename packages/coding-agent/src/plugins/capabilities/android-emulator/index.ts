/**
 * 能力缝声明（索引：docs/capability-seams.md「Android 模拟器插件」）：
 * - 名称+ns：`musepi-android-emulator` Cordis 插件（默认关闭的可选内置插件）、
 *   扩展隔离的 RPC 方法、`android_emulator` Agent 工具、
 *   `panel.tab.android-emulator`（Android Device Hub）与
 *   `panel.tab.android-compose-preview`（Compose Preview）两个按需插槽。
 * - 输入：Android CLI/ADB/Emulator 可执行文件配置、设备与 AVD 标识、设备像素手势、
 *   工作区内 APK/工程路径、Activity、UI tree/layout/logcat 与 Compose `@Preview` 目标。
 * - 输出：SDK 可用性探测、设备/AVD 清单、PNG 帧与标注截图、输入执行结果、
 *   UI tree/JSON layout、logcat、Compose 预览图与组件边界树、右侧面板交互。
 * - 生命周期：挂载时创建共享服务；面板订阅仅跟踪消费者；卸载取消引用并等待
 *   在途截图，只终止本插件启动的模拟器。
 * - 启停：默认关闭（`defaultEnabled: false`），用户显式启用后挂载；无全局常驻采集。
 * - 冲突：独占 `android-emulator.*` RPC 与同名工具；共享 ADB/Android CLI 服务，
 *   设备操作按各自命令执行，截图采集串行且仅缓存最新帧。
 * - 检视入口：`src/plugins/capabilities/android-emulator/`、`docs/extensions-dev.md`。
 */
import { type as arktype } from "@musepi/musepi-type";
import type { ExtensionRpcHandler, PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { AndroidDeviceService, type AndroidLayoutOptions } from "./android-service";
import type { Config } from "./config";
import { createAndroidEmulatorTool } from "./tools";

export { Config } from "./config";

export const name = "musepi-android-emulator";
export const inject = ["tools", "slots", "rpc"] as const;
export const provide = [] as const;

interface DeviceParams {
	device: string;
}

function params<T>(value: unknown): T {
	if (!value || typeof value !== "object") throw new Error("Android emulator parameters must be an object");
	return value as T;
}

function frameResult(frame: { device: string; png: Uint8Array; capturedAt: number }) {
	return {
		device: frame.device,
		capturedAt: frame.capturedAt,
		data: Buffer.from(frame.png).toString("base64"),
		mimeType: "image/png",
	};
}

export function apply(ctx: PluginAPI, config?: Config): void {
	const ready = Promise.resolve(
		new AndroidDeviceService({
			adbPath: config?.adbPath || undefined,
			emulatorPath: config?.emulatorPath || undefined,
			androidCliPath: config?.androidCliPath || undefined,
		}),
	);
	const service = () => ready;
	const register = (
		method: string,
		handler: (service: AndroidDeviceService, value: unknown, cwd: string) => unknown | Promise<unknown>,
	) => {
		const rpc: ExtensionRpcHandler = async (value, ctx) => handler(await ready, value, ctx.cwd);
		ctx.rpc.register(method, rpc);
	};

	register("sdkStatus", android => android.sdkStatus());
	register("probeExecutable", (android, value) => {
		const input = value && typeof value === "object" ? (value as { executable?: unknown; key?: unknown }) : {};
		const executable = typeof input.executable === "string" ? input.executable : "";
		const key = typeof input.key === "string" ? input.key : "";
		const fallback = key === "emulatorPath" ? "emulator" : key === "androidCliPath" ? "android" : "adb";
		return android.probeExecutable(executable, fallback);
	});
	register("devices", async android => {
		const [devices, avds] = await Promise.all([android.devices(), android.avds().catch(() => [])]);
		return { devices, avds };
	});
	register("start", async (android, value) => android.start(params<{ avd: string }>(value).avd));
	register("stop", async (android, value) => android.stop(params<DeviceParams>(value).device));
	register("subscribe", android => ({ subscribers: android.subscribe() }));
	register("unsubscribe", android => ({ subscribers: android.unsubscribe() }));
	register("frame", async (android, value) => frameResult(await android.frame(params<DeviceParams>(value).device)));
	register("screenshot", async (android, value) =>
		frameResult(await android.frame(params<DeviceParams>(value).device, true)),
	);
	register("annotatedScreen", async (android, value) => {
		const screen = await android.annotatedScreen(params<DeviceParams>(value).device);
		return {
			...frameResult(screen),
			annotated: screen.annotated,
			source: screen.source,
			...(screen.fallback ? { fallback: true } : {}),
		};
	});
	register("tap", async (android, value) => {
		const input = params<DeviceParams & { x: number; y: number }>(value);
		await android.tap(input.device, input.x, input.y);
		return { device: input.device };
	});
	register("swipe", async (android, value) => {
		const input = params<DeviceParams & { x: number; y: number; x2: number; y2: number; durationMs?: number }>(value);
		await android.swipe(input.device, { x: input.x, y: input.y }, { x: input.x2, y: input.y2 }, input.durationMs);
		return { device: input.device };
	});
	register("key", async (android, value) => {
		const input = params<DeviceParams & { key: string }>(value);
		await android.key(input.device, input.key);
		return { device: input.device };
	});
	register("text", async (android, value) => {
		const input = params<DeviceParams & { text: string }>(value);
		await android.text(input.device, input.text);
		return { device: input.device };
	});
	register("install", async (android, value, cwd) => {
		const input = params<DeviceParams & { apkPath: string }>(value);
		return android.install(input.device, cwd, input.apkPath);
	});
	register("launch", async (android, value) => {
		const input = params<DeviceParams & { component: string }>(value);
		await android.launch(input.device, input.component);
		return { device: input.device };
	});
	register("run", async (android, value, cwd) => {
		const input =
			value && typeof value === "object"
				? (value as { device?: string; activity?: string; apks?: string[]; debug?: boolean })
				: {};
		return android.runProject(cwd, input);
	});
	register("uiTree", async (android, value) => ({
		device: params<DeviceParams>(value).device,
		xml: await android.uiTree(params<DeviceParams>(value).device),
	}));
	register("layout", async (android, value) => {
		const input = params<DeviceParams & AndroidLayoutOptions>(value);
		return android.layout(input.device, {
			flat: input.flat,
			full: input.full,
			noIdle: input.noIdle,
			pretty: input.pretty,
		});
	});
	register("logcat", async (android, value) => {
		const input = params<DeviceParams & { lines?: number; packageName?: string }>(value);
		return { device: input.device, logs: await android.logcat(input.device, input) };
	});
	register("previewList", async (android, value, cwd) => {
		const input = value && typeof value === "object" ? (value as { reference?: string; all?: boolean }) : {};
		return android.previewList(cwd, input);
	});
	register("previewRender", async (android, value, cwd) => {
		const input = params<{
			reference: string;
			fqns?: string[];
			fqn?: string;
			buildArgs?: string[];
			componentTree?: boolean;
			daemon?: boolean;
		}>(value);
		const fqns = input.fqns?.length ? input.fqns : input.fqn ? [input.fqn] : [];
		const result = await android.previewRender(cwd, {
			reference: input.reference,
			fqns,
			buildArgs: input.buildArgs,
			componentTree: input.componentTree,
			daemon: input.daemon,
		});
		return {
			cwd: result.cwd,
			reference: result.reference,
			fqns: result.fqns,
			output: result.output,
			images: result.images.map(image => ({
				fqn: image.fqn,
				name: image.name,
				data: Buffer.from(image.png).toString("base64"),
				mimeType: "image/png",
				...(image.bounds ? { bounds: image.bounds } : {}),
			})),
		};
	});

	ctx.tools.register(createAndroidEmulatorTool(arktype, service()));
	ctx.tools.registerView("android_emulator", {
		moduleUrl: "./ui/tool-view.tsx",
		label: "Android 模拟器",
	});
	ctx.slots.register({
		slot: "panel.tab.android-emulator",
		moduleUrl: "./ui/emulator-panel.tsx",
		label: "Android 设备中心",
		order: 30,
		availability: "on-demand",
	});
	ctx.slots.register({
		slot: "panel.tab.android-compose-preview",
		moduleUrl: "./ui/compose-preview-panel.tsx",
		label: "Compose 预览",
		order: 31,
		availability: "on-demand",
	});
	ctx.effect(() => () => {
		void ready.then(android => android.dispose());
	});
}
