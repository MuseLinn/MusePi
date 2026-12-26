import type { ReactNode } from "react";
import "./blender-panel.css";

declare const React: {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactNode;
	useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => void;
	useState: <T>(initial: T) => [T, (value: T | ((current: T) => T)) => void];
};

interface BlenderStatus {
	state: "connected" | "not_connected";
	cliAvailable: boolean;
	cliVersion: string | null;
	blenderPath: string;
	mcpEndpoint: string | null;
	mcpReachable: boolean;
	mcpError: string | null;
	guidance?: string;
}

interface BlenderDatablockCounts {
	scenes: number;
	objects: number;
	meshes: number;
	materials: number;
	images: number;
	collections: number;
	cameras: number;
	lights: number;
}

interface BlenderObjectSummary {
	name: string;
	type: string;
	collections: string[];
	materials: string[];
}

interface BlenderInspectReport {
	blendPath: string;
	source: "cli";
	blenderVersion: string | null;
	renderEngine: string | null;
	datablocks: BlenderDatablockCounts;
	objects: BlenderObjectSummary[];
	materials: string[];
	missingFiles: string[];
	linkedLibraries: string[];
}

interface BlenderRenderFrame {
	blendPath: string;
	engine: string;
	renderedAt: number;
	source: string;
	width: number;
	height: number;
	data: string;
	mimeType: string;
}

interface PanelProps {
	extensionCall?: (method: string, params?: unknown) => Promise<unknown>;
	sessionId?: string | null;
	cwd?: string;
	panelTab?: { target: string | null };
}

type ZoomMode = "fit" | "100" | "200";

const NAMESPACE = "blender";
const DICTIONARIES: Record<string, Record<string, string>> = {
	"zh-CN": {
		title: "Blender",
		refresh: "刷新状态",
		unavailable: "此面板需要扩展 RPC 连接。",
		checking: "正在检查 Blender 连接…",
		connectedMcp: "已连接 · MCP + CLI",
		connectedMcpOnly: "已连接 · MCP",
		connectedCli: "已连接 · CLI",
		notConnected: "未连接",
		setupTitle: "尚未连接到 Blender",
		setupBody: "请打开 Blender（或从 blender.org/download 安装），并启用官方 Blender Lab MCP 插件（blender.org/lab/mcp-server），或在插件设置中配置 blenderPath。",
		openDownload: "下载 Blender",
		openMcpDocs: "Blender Lab MCP 说明",
		blendPathLabel: ".blend 文件路径",
		blendPathPlaceholder: "工作区内的 scene.blend",
		engineLabel: "渲染引擎",
		inspect: "检查场景",
		render: "渲染预览",
		emptyPreview: "输入 .blend 路径后点击“渲染预览”或“检查场景”。",
		zoomFit: "适应",
		zoom100: "100%",
		zoom200: "200%",
		download: "下载 PNG",
		datablocks: "数据块概览",
		objects: "场景对象",
		colName: "名称",
		colType: "类型",
		colCollections: "集合",
		colMaterials: "材质",
		missingFiles: "缺失的外部文件",
		linkedLibraries: "链接库",
		noObjects: "此场景中没有对象。",
		previewAlt: "Blender 场景渲染预览",
		statScenes: "场景",
		statObjects: "对象",
		statMeshes: "网格",
		statMaterials: "材质",
		statImages: "图像",
		statCollections: "集合",
		statCameras: "相机",
		statLights: "灯光",
	},
	"en-US": {
		title: "Blender",
		refresh: "Refresh status",
		unavailable: "This panel requires the extension RPC connection.",
		checking: "Checking Blender connection…",
		connectedMcp: "Connected · MCP + CLI",
		connectedMcpOnly: "Connected · MCP",
		connectedCli: "Connected · CLI",
		notConnected: "Not connected",
		setupTitle: "Blender is not connected",
		setupBody: "Open Blender (or install it from blender.org/download/) and enable the official Blender Lab MCP add-on (blender.org/lab/mcp-server/), or configure blenderPath in plugin settings.",
		openDownload: "Download Blender",
		openMcpDocs: "Blender Lab MCP guide",
		blendPathLabel: ".blend file path",
		blendPathPlaceholder: "scene.blend inside the workspace",
		engineLabel: "Render engine",
		inspect: "Inspect scene",
		render: "Render preview",
		emptyPreview: "Enter a .blend path and run Inspect scene or Render preview.",
		zoomFit: "Fit",
		zoom100: "100%",
		zoom200: "200%",
		download: "Download PNG",
		datablocks: "Datablocks",
		objects: "Objects",
		colName: "Name",
		colType: "Type",
		colCollections: "Collections",
		colMaterials: "Materials",
		missingFiles: "Missing external files",
		linkedLibraries: "Linked libraries",
		noObjects: "No objects in this scene.",
		previewAlt: "Rendered Blender scene preview",
		statScenes: "Scenes",
		statObjects: "Objects",
		statMeshes: "Meshes",
		statMaterials: "Materials",
		statImages: "Images",
		statCollections: "Collections",
		statCameras: "Cameras",
		statLights: "Lights",
	},
};

function t(key: string): string {
	return window.MusePiI18n?.bind(NAMESPACE)(key) ?? DICTIONARIES["zh-CN"]![key] ?? key;
}

export function apply(ctx: { effect(dispose: () => void): void }): void {
	window.MusePiI18n?.register(NAMESPACE, DICTIONARIES);
	ctx.effect(() => window.MusePiI18n?.unregister(NAMESPACE));
}

function statusPillInfo(status: BlenderStatus | null): { label: string; tone: "ok" | "off" | "idle" } {
	if (!status) return { label: t("checking"), tone: "idle" };
	if (status.state !== "connected") return { label: t("notConnected"), tone: "off" };
	if (status.mcpReachable && status.cliAvailable) return { label: t("connectedMcp"), tone: "ok" };
	if (status.mcpReachable) return { label: t("connectedMcpOnly"), tone: "ok" };
	const version = status.cliVersion ? ` ${status.cliVersion}` : "";
	return { label: `${t("connectedCli")}${version}`, tone: "ok" };
}

export function BlenderPanel({ extensionCall, panelTab }: PanelProps): ReactNode {
	const h = React.createElement;
	const [status, setStatus] = React.useState<BlenderStatus | null>(null);
	const [blendPath, setBlendPath] = React.useState(panelTab?.target ?? "");
	const [engine, setEngine] = React.useState<"BLENDER_EEVEE_NEXT" | "CYCLES">("BLENDER_EEVEE_NEXT");
	const [report, setReport] = React.useState<BlenderInspectReport | null>(null);
	const [frame, setFrame] = React.useState<BlenderRenderFrame | null>(null);
	const [zoom, setZoom] = React.useState<ZoomMode>("fit");
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState("");

	const refreshStatus = async () => {
		if (!extensionCall) return;
		setError("");
		try {
			const next = (await extensionCall("status")) as BlenderStatus;
			setStatus(next);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	};

	React.useEffect(() => {
		if (!extensionCall) return;
		void refreshStatus();
	}, [extensionCall]);

	React.useEffect(() => {
		const target = panelTab?.target?.trim();
		if (!target) return;
		setBlendPath(target);
		if (!extensionCall) return;
		void (async () => {
			setError("");
			try {
				const next = (await extensionCall("inspectBlend", { blendPath: target })) as BlenderInspectReport;
				setReport(next);
			} catch (cause) {
				setError(cause instanceof Error ? cause.message : String(cause));
			}
		})();
	}, [extensionCall, panelTab?.target]);

	const inspect = async () => {
		if (!extensionCall || busy || !blendPath.trim()) return;
		setBusy(true);
		setError("");
		try {
			const next = (await extensionCall("inspectBlend", { blendPath: blendPath.trim() })) as BlenderInspectReport;
			setReport(next);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	const render = async () => {
		if (!extensionCall || busy || !blendPath.trim()) return;
		setBusy(true);
		setError("");
		try {
			const next = (await extensionCall("renderPreview", {
				blendPath: blendPath.trim(),
				engine,
			})) as BlenderRenderFrame;
			setFrame(next);
			setZoom("fit");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	if (!extensionCall) {
		return h("div", { className: "blender-panel-state", role: "alert" }, t("unavailable"));
	}

	const pill = statusPillInfo(status);
	const src = frame ? `data:${frame.mimeType};base64,${frame.data}` : undefined;
	const actionDisabled = busy || !blendPath.trim();
	const datablockEntries: Array<[string, number]> = report
		? [
				[t("statScenes"), report.datablocks.scenes],
				[t("statObjects"), report.datablocks.objects],
				[t("statMeshes"), report.datablocks.meshes],
				[t("statMaterials"), report.datablocks.materials],
				[t("statImages"), report.datablocks.images],
				[t("statCollections"), report.datablocks.collections],
				[t("statCameras"), report.datablocks.cameras],
				[t("statLights"), report.datablocks.lights],
			]
		: [];

	return h(
		"main",
		{ className: "blender-panel" },
		h(
			"header",
			{ className: "blender-panel-header" },
			h(
				"div",
				{ className: "blender-panel-title-row" },
				h("h2", null, t("title")),
				h(
					"span",
					{ className: `blender-status-pill blender-status-pill--${pill.tone}`, role: "status" },
					h("span", { className: "blender-status-dot", "aria-hidden": true }),
					pill.label,
				),
			),
			h(
				"button",
				{ type: "button", onClick: () => void refreshStatus(), disabled: busy },
				t("refresh"),
			),
		),
		status?.state === "not_connected" &&
			h(
				"section",
				{ className: "blender-setup-card", "aria-label": t("setupTitle") },
				h("strong", null, t("setupTitle")),
				h("p", null, status.guidance ?? t("setupBody")),
				h(
					"div",
					{ className: "blender-setup-links" },
					h(
						"a",
						{ href: "https://www.blender.org/download/", target: "_blank", rel: "noreferrer" },
						t("openDownload"),
					),
					h(
						"a",
						{ href: "https://www.blender.org/lab/mcp-server/", target: "_blank", rel: "noreferrer" },
						t("openMcpDocs"),
					),
				),
			),
		h(
			"section",
			{ className: "blender-controls" },
			h(
				"label",
				{ className: "blender-field blender-field--grow" },
				h("span", null, t("blendPathLabel")),
				h("input", {
					value: blendPath,
					onChange: (event: { target: { value: string } }) => setBlendPath(event.target.value),
					placeholder: t("blendPathPlaceholder"),
					"aria-label": t("blendPathLabel"),
				}),
			),
			h(
				"label",
				{ className: "blender-field" },
				h("span", null, t("engineLabel")),
				h(
					"select",
					{
						value: engine,
						onChange: (event: { target: { value: string } }) =>
							setEngine(event.target.value === "CYCLES" ? "CYCLES" : "BLENDER_EEVEE_NEXT"),
						"aria-label": t("engineLabel"),
					},
					h("option", { value: "BLENDER_EEVEE_NEXT" }, "EEVEE Next"),
					h("option", { value: "CYCLES" }, "Cycles"),
				),
			),
			h(
				"div",
				{ className: "blender-actions" },
				h("button", { type: "button", disabled: actionDisabled, onClick: () => void inspect() }, t("inspect")),
				h(
					"button",
					{
						type: "button",
						className: "blender-btn-primary",
						disabled: actionDisabled,
						onClick: () => void render(),
					},
					t("render"),
				),
			),
		),
		error && h("div", { className: "blender-error", role: "alert" }, error),
		h(
			"section",
			{ className: "blender-stage-wrap" },
			src &&
				h(
					"div",
					{ className: "blender-stage-toolbar" },
					h(
						"div",
						{ className: "blender-zoom-group", role: "group", "aria-label": "Zoom" },
						(["fit", "100", "200"] as const).map(mode =>
							h(
								"button",
								{
									key: mode,
									type: "button",
									"aria-pressed": zoom === mode,
									className: zoom === mode ? "is-active" : undefined,
									onClick: () => setZoom(mode),
								},
								mode === "fit" ? t("zoomFit") : mode === "100" ? t("zoom100") : t("zoom200"),
							),
						),
					),
					h(
						"a",
						{
							className: "blender-download",
							href: src,
							download: `blender-preview-${frame?.width ?? 640}x${frame?.height ?? 360}.png`,
						},
						t("download"),
					),
				),
			h(
				"div",
				{ className: `blender-stage blender-stage--zoom-${zoom}` },
				src
					? h("img", {
							className: "blender-preview-img",
							src,
							alt: t("previewAlt"),
							draggable: false,
						})
					: h("div", { className: "blender-panel-state" }, t("emptyPreview")),
			),
		),
		report &&
			h(
				"section",
				{ className: "blender-report", "aria-label": t("datablocks") },
				h("h3", null, t("datablocks")),
				h(
					"div",
					{ className: "blender-stats-grid" },
					datablockEntries.map(([label, count]) =>
						h(
							"div",
							{ key: label, className: "blender-stat" },
							h("span", { className: "blender-stat-value" }, String(count)),
							h("span", { className: "blender-stat-label" }, label),
						),
					),
				),
				h("h3", null, `${t("objects")} (${report.objects.length})`),
				report.objects.length === 0
					? h("div", { className: "blender-empty-row" }, t("noObjects"))
					: h(
							"div",
							{ className: "blender-table-wrap" },
							h(
								"table",
								{ className: "blender-table" },
								h(
									"thead",
									null,
									h(
										"tr",
										null,
										h("th", null, t("colName")),
										h("th", null, t("colType")),
										h("th", null, t("colCollections")),
										h("th", null, t("colMaterials")),
									),
								),
								h(
									"tbody",
									null,
									report.objects.map(obj =>
										h(
											"tr",
											{ key: `${obj.type}:${obj.name}` },
											h("td", null, obj.name),
											h("td", null, obj.type),
											h("td", null, obj.collections.join(", ") || "—"),
											h("td", null, obj.materials.join(", ") || "—"),
										),
									),
								),
							),
						),
				report.missingFiles.length > 0 &&
					h(
						"div",
						{ className: "blender-list-box blender-list-box--warn" },
						h("strong", null, `${t("missingFiles")} (${report.missingFiles.length})`),
						h(
							"ul",
							null,
							report.missingFiles.map(file => h("li", { key: file }, file)),
						),
					),
				report.linkedLibraries.length > 0 &&
					h(
						"div",
						{ className: "blender-list-box" },
						h("strong", null, `${t("linkedLibraries")} (${report.linkedLibraries.length})`),
						h(
							"ul",
							null,
							report.linkedLibraries.map(lib => h("li", { key: lib }, lib)),
						),
					),
			),
	);
}

export default BlenderPanel;

declare const window: {
	MusePiI18n?: {
		register(namespace: string, dictionaries: Record<string, Record<string, string>>): void;
		unregister(namespace: string): void;
		bind(namespace: string): (key: string) => string;
	};
};
