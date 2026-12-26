import type { type as arktype } from "@musepi/musepi-type";
import type { AgentToolResult } from "@musepi/pi-agent-core";
import type { ToolDefinition } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import type { AndroidDeviceService } from "./android-service";

interface AndroidToolParams {
	action:
		| "devices"
		| "start"
		| "stop"
		| "screenshot"
		| "annotated_screen"
		| "tap"
		| "swipe"
		| "key"
		| "text"
		| "ui_tree"
		| "layout"
		| "install"
		| "launch"
		| "logcat"
		| "run"
		| "preview_list"
		| "preview_render"
		| "sdk_status";
	device?: string;
	avd?: string;
	x?: number;
	y?: number;
	x2?: number;
	y2?: number;
	durationMs?: number;
	key?: string;
	text?: string;
	apkPath?: string;
	apks?: string[];
	component?: string;
	activity?: string;
	debug?: boolean;
	packageName?: string;
	lines?: number;
	flat?: boolean;
	full?: boolean;
	noIdle?: boolean;
	pretty?: boolean;
	reference?: string;
	all?: boolean;
	fqn?: string;
	fqns?: string[];
	componentTree?: boolean;
	daemon?: boolean;
	buildArgs?: string[];
}

function required(value: string | undefined, name: string): string {
	if (!value) throw new Error(`${name} is required`);
	return value;
}

function number(value: number | undefined, name: string): number {
	if (value === undefined) throw new Error(`${name} is required`);
	return value;
}

export function createAndroidEmulatorTool(
	schema: typeof arktype,
	service: AndroidDeviceService | Promise<AndroidDeviceService>,
): ToolDefinition {
	return {
		name: "android_emulator",
		label: "Android Device Hub",
		description:
			"Inspect and operate Android devices, emulators, and Compose previews via the android CLI with adb/emulator fallback. Use devices, sdk_status, start/stop, screenshot, annotated_screen, layout/ui_tree, run, install, launch, logcat, preview_list, and preview_render together to develop and verify Android apps.",
		parameters: schema({
			action: schema(
				"'devices' | 'start' | 'stop' | 'screenshot' | 'annotated_screen' | 'tap' | 'swipe' | 'key' | 'text' | 'ui_tree' | 'layout' | 'install' | 'launch' | 'logcat' | 'run' | 'preview_list' | 'preview_render' | 'sdk_status'",
			),
			device: "string?",
			avd: "string?",
			x: "number?",
			y: "number?",
			x2: "number?",
			y2: "number?",
			durationMs: "number?",
			key: "string?",
			text: "string?",
			apkPath: "string?",
			apks: "string[]?",
			component: "string?",
			activity: "string?",
			debug: "boolean?",
			packageName: "string?",
			lines: "number?",
			flat: "boolean?",
			full: "boolean?",
			noIdle: "boolean?",
			pretty: "boolean?",
			reference: "string?",
			all: "boolean?",
			fqn: "string?",
			fqns: "string[]?",
			componentTree: "boolean?",
			daemon: "boolean?",
			buildArgs: "string[]?",
		}),
		approval: "exec",
		loadMode: "discoverable",
		async execute(
			_toolCallId,
			rawParams,
			_signal,
			_onUpdate,
			ctx,
		): Promise<AgentToolResult<Record<string, unknown>>> {
			const params = rawParams as AndroidToolParams;
			try {
				const android = await service;
				const device = params.device;
				switch (params.action) {
					case "sdk_status": {
						const status = await android.sdkStatus();
						return {
							content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
							details: { action: params.action, ...status },
						};
					}
					case "devices": {
						const [devices, avds] = await Promise.all([android.devices(), android.avds().catch(() => [])]);
						return {
							content: [{ type: "text", text: JSON.stringify({ devices, avds }, null, 2) }],
							details: { action: params.action, devices, avds },
						};
					}
					case "start": {
						const started = await android.start(required(params.avd, "avd"));
						return {
							content: [{ type: "text", text: `Started and booted ${started.avd}.` }],
							details: { action: params.action, ...started },
						};
					}
					case "stop": {
						const stopped = await android.stop(required(device, "device"));
						return {
							content: [{ type: "text", text: `Stopped ${stopped.device} via ${stopped.method}.` }],
							details: { action: params.action, ...stopped },
						};
					}
					case "screenshot": {
						const id = required(device, "device");
						const frame = await android.frame(id, true);
						return {
							content: [
								{ type: "text", text: `Captured ${id}.` },
								{ type: "image", data: Buffer.from(frame.png).toString("base64"), mimeType: "image/png" },
							],
							details: {
								action: params.action,
								device: id,
								capturedAt: frame.capturedAt,
								panelTab: {
									surface: "ext:panel.tab.android-emulator",
									target: id,
									dedupeKey: id,
									label: `Android · ${id}`,
								},
							},
						};
					}
					case "annotated_screen": {
						const id = required(device, "device");
						const screen = await android.annotatedScreen(id);
						return {
							content: [
								{
									type: "text",
									text: screen.annotated
										? `Captured annotated screen for ${id}.`
										: `android screen unavailable; captured plain screenshot for ${id}.`,
								},
								{ type: "image", data: Buffer.from(screen.png).toString("base64"), mimeType: "image/png" },
							],
							details: {
								action: params.action,
								device: id,
								capturedAt: screen.capturedAt,
								annotated: screen.annotated,
								source: screen.source,
								...(screen.fallback ? { fallback: true } : {}),
								panelTab: {
									surface: "ext:panel.tab.android-emulator",
									target: id,
									dedupeKey: id,
									label: `Android · ${id}`,
								},
							},
						};
					}
					case "tap":
						await android.tap(required(device, "device"), number(params.x, "x"), number(params.y, "y"));
						break;
					case "swipe":
						await android.swipe(
							required(device, "device"),
							{ x: number(params.x, "x"), y: number(params.y, "y") },
							{ x: number(params.x2, "x2"), y: number(params.y2, "y2") },
							params.durationMs,
						);
						break;
					case "key":
						await android.key(required(device, "device"), required(params.key, "key"));
						break;
					case "text":
						await android.text(required(device, "device"), required(params.text, "text"));
						break;
					case "ui_tree": {
						const xml = await android.uiTree(required(device, "device"));
						return { content: [{ type: "text", text: xml }], details: { action: params.action, device } };
					}
					case "layout": {
						const result = await android.layout(required(device, "device"), {
							flat: params.flat,
							full: params.full,
							noIdle: params.noIdle,
							pretty: params.pretty,
						});
						const text =
							typeof result.layout === "string" ? result.layout : JSON.stringify(result.layout, null, 2);
						return {
							content: [{ type: "text", text }],
							details: {
								action: params.action,
								device: result.device,
								format: result.format,
								source: result.source,
								...(result.fallback ? { fallback: true } : {}),
							},
						};
					}
					case "install": {
						const installed = await android.install(
							required(device, "device"),
							// `ExtensionContext.cwd` is the session's own directory (the runner
							// updates it with the session), unlike the mount-time `cwd` a plugin
							// sees in `apply`.
							ctx.cwd,
							required(params.apkPath, "apkPath"),
						);
						return {
							content: [{ type: "text", text: `Installed ${installed.packagePath} on ${device}.` }],
							details: { action: params.action, device, ...installed },
						};
					}
					case "launch":
						await android.launch(required(device, "device"), required(params.component, "component"));
						break;
					case "run": {
						const result = await android.runProject(ctx.cwd, {
							device: params.device,
							activity: params.activity,
							apks: params.apks,
							debug: params.debug,
						});
						return {
							content: [{ type: "text", text: result.output || "android run completed." }],
							details: { action: params.action, ...result },
						};
					}
					case "preview_list": {
						const result = await android.previewList(ctx.cwd, {
							reference: params.reference,
							all: params.all,
						});
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({ reference: result.reference, previews: result.previews }, null, 2),
								},
							],
							details: { action: params.action, reference: result.reference, previews: result.previews },
						};
					}
					case "preview_render": {
						const reference = required(params.reference, "reference");
						const fqns = params.fqns?.length ? params.fqns : params.fqn ? [params.fqn] : [];
						if (!fqns.length) throw new Error("fqn or fqns is required");
						const result = await android.previewRender(ctx.cwd, {
							reference,
							fqns,
							buildArgs: params.buildArgs,
							componentTree: params.componentTree,
							daemon: params.daemon,
						});
						const content: AgentToolResult<Record<string, unknown>>["content"] = [
							{
								type: "text",
								text:
									result.output ||
									`Rendered ${result.images.length} preview image(s) for ${reference}.`,
							},
						];
						for (const img of result.images.slice(0, 4)) {
							content.push({
								type: "image",
								data: Buffer.from(img.png).toString("base64"),
								mimeType: "image/png",
							});
						}
						return {
							content,
							details: {
								action: params.action,
								reference,
								fqns: result.fqns,
								imageCount: result.images.length,
								panelTab: {
									surface: "ext:panel.tab.android-compose-preview",
									target: reference,
									dedupeKey: reference,
									label: `Compose · ${reference}`,
								},
							},
						};
					}
					case "logcat": {
						const logs = await android.logcat(required(device, "device"), {
							lines: params.lines,
							packageName: params.packageName,
						});
						return {
							content: [{ type: "text", text: logs || "No matching logcat lines." }],
							details: { action: params.action, device, packageName: params.packageName },
						};
					}
				}
				return {
					content: [{ type: "text", text: `Android ${params.action} completed on ${device}.` }],
					details: { ...params },
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
					details: { action: params.action },
					isError: true,
				};
			}
		},
	};
}
