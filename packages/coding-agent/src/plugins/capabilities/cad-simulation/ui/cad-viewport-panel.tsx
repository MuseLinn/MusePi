import type { ReactNode } from "react";
import type {
	ArtifactInspection,
	DxfInspection,
	NgspiceRawInspection,
	StlInspection,
	TouchstoneInspection,
} from "../artifact-inspector";
import type { CadAuditReport } from "../cad-service";
import "./cad-viewport-panel.css";

declare const React: {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactNode;
	useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => void;
	useRef: <T>(initial: T) => { current: T };
	useState: <T>(initial: T) => [T, (value: T | ((current: T) => T)) => void];
};

interface CanvasRect {
	readonly width: number;
	readonly height: number;
}

interface Canvas2DContextLike {
	clearRect(x: number, y: number, w: number, h: number): void;
	fillRect(x: number, y: number, w: number, h: number): void;
	beginPath(): void;
	moveTo(x: number, y: number): void;
	lineTo(x: number, y: number): void;
	stroke(): void;
	fillText(text: string, x: number, y: number): void;
	setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
	fillStyle: string;
	strokeStyle: string;
	lineWidth: number;
	font: string;
}

interface CanvasElementLike {
	width: number;
	height: number;
	getBoundingClientRect(): CanvasRect;
	getContext(kind: "2d"): Canvas2DContextLike | null;
	setPointerCapture?(pointerId: number): void;
}

interface PointerEventLike {
	readonly button: number;
	readonly pointerId: number;
	readonly clientX: number;
	readonly clientY: number;
	readonly currentTarget: CanvasElementLike;
}

interface WheelEventLike {
	readonly deltaY: number;
	preventDefault(): void;
}

interface PanelProps {
	extensionCall?: (method: string, params?: unknown) => Promise<unknown>;
	sessionId?: string | null;
	cwd?: string;
	panelTab?: { target: string | null };
}

interface ViewState {
	yaw: number;
	pitch: number;
	zoom: number;
	panX: number;
	panY: number;
}

interface DragState {
	pointerId: number;
	lastX: number;
	lastY: number;
}

const DEFAULT_VIEW: ViewState = {
	yaw: Math.PI / 4,
	pitch: 0.55,
	zoom: 1,
	panX: 0,
	panY: 0,
};

const NAMESPACE = "cad-simulation";
const DICTIONARIES: Record<string, Record<string, string>> = {
	"zh-CN": {
		title: "CAD 视口",
		unavailable: "此面板需要扩展 RPC 连接。",
		pathPlaceholder: "工作区内文件路径（.stl / .step / .dxf / .s2p / .raw / .cir）",
		inspect: "加载工件",
		audit: "刷新审计",
		tabViewport: "视口",
		tabKernels: "内核",
		tabLogs: "日志 / 波形",
		iso: "等轴测",
		front: "正视",
		top: "俯视",
		side: "侧视",
		reset: "重置",
		emptyViewport: "输入工作区内的 .stl、.dxf、.step、.s2p、.raw 或 .cir 路径以查看真实解析结果。",
		noWaveform: "当前工件无波形数据（支持 .s1p/.s2p 或 ASCII .raw）。",
		noLogs: "暂无仿真输出日志。",
		strictBadge: "STRICT_REAL_SOLVE",
		available: "可用",
		missing: "未安装",
		detected: "已检测到",
		notDetected: "未检测到",
		routingCommercial: "商业套件优先",
		routingOpensource: "开源内核优先",
		canvasAria: "交互式 CAD 线框视口：拖拽旋转或平移，滚轮缩放",
		waveformAria: "真实仿真波形预览",
	},
	"en-US": {
		title: "CAD Viewport",
		unavailable: "This panel requires the extension RPC connection.",
		pathPlaceholder: "Workspace file (.stl / .step / .dxf / .s2p / .raw / .cir)",
		inspect: "Inspect",
		audit: "Refresh Audit",
		tabViewport: "Viewport",
		tabKernels: "Kernels",
		tabLogs: "Log / Wave",
		iso: "Iso",
		front: "Front",
		top: "Top",
		side: "Side",
		reset: "Reset",
		emptyViewport: "Enter a workspace .stl, .dxf, .step, .s2p, .raw, or .cir path to inspect real data.",
		noWaveform: "No waveform preview for this artifact (supports .s1p/.s2p or ASCII .raw).",
		noLogs: "No simulation output logs yet.",
		strictBadge: "STRICT_REAL_SOLVE",
		available: "Ready",
		missing: "Missing",
		detected: "Detected",
		notDetected: "Not detected",
		routingCommercial: "Commercial-first",
		routingOpensource: "Open-source-first",
		canvasAria: "Interactive CAD wireframe viewport: drag to orbit or pan, scroll to zoom",
		waveformAria: "Real simulation waveform plot",
	},
};

function t(key: string): string {
	return window.MusePiI18n?.bind(NAMESPACE)(key) ?? DICTIONARIES["zh-CN"]![key] ?? key;
}

function fmt(n: number | null | undefined, digits = 3): string {
	if (n === null || n === undefined || !Number.isFinite(n)) return "—";
	const abs = Math.abs(n);
	if (abs !== 0 && (abs < 1e-3 || abs >= 1e6)) return n.toExponential(2);
	return n.toFixed(digits);
}

function readThemeColor(el: unknown, name: string, fallback: string): string {
	try {
		const win = window as { getComputedStyle?: (node: unknown) => { getPropertyValue(k: string): string } };
		const value = win.getComputedStyle?.(el)?.getPropertyValue(name)?.trim();
		return value || fallback;
	} catch {
		return fallback;
	}
}

function drawStlWireframe(canvas: CanvasElementLike, artifact: StlInspection, view: ViewState): void {
	const rect = canvas.getBoundingClientRect();
	const w = Math.max(120, Math.round(rect.width));
	const h = Math.max(120, Math.round(rect.height));
	const dpr = Math.min(2, (window as { devicePixelRatio?: number }).devicePixelRatio ?? 1);
	canvas.width = Math.round(w * dpr);
	canvas.height = Math.round(h * dpr);
	const ctx = canvas.getContext("2d");
	if (!ctx) return;

	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	const accent = readThemeColor(canvas, "--color-accent", "#3b82f6");
	const muted = readThemeColor(canvas, "--color-text-muted", "#8b949e");

	const bounds = artifact.bounds;
	if (!bounds || artifact.segments3d.length === 0) {
		ctx.fillStyle = muted;
		ctx.font = "12px monospace";
		ctx.fillText("Empty STL geometry", 16, 28);
		return;
	}

	const cx = (bounds.min[0] + bounds.max[0]) / 2;
	const cy = (bounds.min[1] + bounds.max[1]) / 2;
	const cz = (bounds.min[2] + bounds.max[2]) / 2;
	const span = Math.max(bounds.size[0], bounds.size[1], bounds.size[2], 1e-6);
	const scale = (Math.min(w, h) * 0.62 * view.zoom) / span;
	const cosY = Math.cos(view.yaw);
	const sinY = Math.sin(view.yaw);
	const cosP = Math.cos(view.pitch);
	const sinP = Math.sin(view.pitch);
	const ox = w / 2 + view.panX;
	const oy = h / 2 + view.panY;

	const project = (x: number, y: number, z: number): readonly [number, number] => {
		const dx = x - cx;
		const dy = y - cy;
		const dz = z - cz;
		const rx = dx * cosY - dy * sinY;
		const ry = dx * sinY + dy * cosY;
		const rz = dz;
		const py = ry * sinP + rz * cosP;
		return [ox + rx * scale, oy - py * scale];
	};

	ctx.strokeStyle = accent;
	ctx.lineWidth = 1;
	ctx.beginPath();
	for (const [a, b] of artifact.segments3d) {
		const [x1, y1] = project(a[0], a[1], a[2]);
		const [x2, y2] = project(b[0], b[1], b[2]);
		ctx.moveTo(x1, y1);
		ctx.lineTo(x2, y2);
	}
	ctx.stroke();

	// Draw subtle world-axis triad anchored at bottom-left corner.
	const axisLen = 22;
	const tx = 36;
	const ty = h - 32;
	const axisDirs: Array<{ label: string; color: string; v: readonly [number, number, number] }> = [
		{ label: "X", color: "#ef4444", v: [1, 0, 0] },
		{ label: "Y", color: "#22c55e", v: [0, 1, 0] },
		{ label: "Z", color: "#3b82f6", v: [0, 0, 1] },
	];
	ctx.font = "10px monospace";
	for (const axis of axisDirs) {
		const [vx, vy, vz] = axis.v;
		const rx = vx * cosY - vy * sinY;
		const ry = vx * sinY + vy * cosY;
		const py = ry * sinP + vz * cosP;
		const ex = tx + rx * axisLen;
		const ey = ty - py * axisLen;
		ctx.strokeStyle = axis.color;
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.moveTo(tx, ty);
		ctx.lineTo(ex, ey);
		ctx.stroke();
		ctx.fillStyle = axis.color;
		ctx.fillText(axis.label, ex + 3, ey + 3);
	}
}

function drawDxfWireframe(canvas: CanvasElementLike, artifact: DxfInspection, view: ViewState): void {
	const rect = canvas.getBoundingClientRect();
	const w = Math.max(120, Math.round(rect.width));
	const h = Math.max(120, Math.round(rect.height));
	const dpr = Math.min(2, (window as { devicePixelRatio?: number }).devicePixelRatio ?? 1);
	canvas.width = Math.round(w * dpr);
	canvas.height = Math.round(h * dpr);
	const ctx = canvas.getContext("2d");
	if (!ctx) return;

	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	const accent = readThemeColor(canvas, "--color-accent", "#3b82f6");
	const muted = readThemeColor(canvas, "--color-text-muted", "#8b949e");

	const bounds = artifact.bounds;
	if (!bounds || artifact.segments2d.length === 0) {
		ctx.fillStyle = muted;
		ctx.font = "12px monospace";
		ctx.fillText("No LINE/LWPOLYLINE segments", 16, 28);
		return;
	}

	const cx = (bounds.min[0] + bounds.max[0]) / 2;
	const cy = (bounds.min[1] + bounds.max[1]) / 2;
	const spanX = Math.max(bounds.size[0], 1e-6);
	const spanY = Math.max(bounds.size[1], 1e-6);
	const baseScale = Math.min((w * 0.8) / spanX, (h * 0.8) / spanY);
	const scale = baseScale * view.zoom;
	const ox = w / 2 + view.panX;
	const oy = h / 2 + view.panY;

	ctx.strokeStyle = accent;
	ctx.lineWidth = 1.2;
	ctx.beginPath();
	for (const [a, b] of artifact.segments2d) {
		ctx.moveTo(ox + (a[0] - cx) * scale, oy - (a[1] - cy) * scale);
		ctx.lineTo(ox + (b[0] - cx) * scale, oy - (b[1] - cy) * scale);
	}
	ctx.stroke();
}

function drawWaveform(canvas: CanvasElementLike, artifact: TouchstoneInspection | NgspiceRawInspection): void {
	const rect = canvas.getBoundingClientRect();
	const w = Math.max(160, Math.round(rect.width));
	const h = Math.max(120, Math.round(rect.height));
	const dpr = Math.min(2, (window as { devicePixelRatio?: number }).devicePixelRatio ?? 1);
	canvas.width = Math.round(w * dpr);
	canvas.height = Math.round(h * dpr);
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, w, h);

	const accent = readThemeColor(canvas, "--color-accent", "#3b82f6");
	const muted = readThemeColor(canvas, "--color-text-muted", "#8b949e");

	let xs: number[] = [];
	let ys: number[] = [];
	let label = "";

	if (artifact.kind === "touchstone" && artifact.previewPoints.length >= 2) {
		xs = artifact.previewPoints.map(p => p.frequency);
		ys = artifact.previewPoints.map(p => p.s11?.[0] ?? 0);
		label = `${artifact.parameter}11 (${artifact.dataFormat}) vs ${artifact.frequencyUnit}`;
	} else if (artifact.kind === "ngspice-raw" && artifact.previewPoints.length >= 2 && artifact.variables.length >= 2) {
		const xName = artifact.variables[0]!.name;
		const yName = artifact.variables[1]!.name;
		xs = artifact.previewPoints.map(p => p[xName] ?? 0);
		ys = artifact.previewPoints.map(p => p[yName] ?? 0);
		label = `${yName} vs ${xName}`;
	}

	if (xs.length < 2) {
		ctx.fillStyle = muted;
		ctx.font = "12px monospace";
		ctx.fillText("No plottable points", 16, 28);
		return;
	}

	const pad = 28;
	const minX = Math.min(...xs);
	const maxX = Math.max(...xs);
	const minY = Math.min(...ys);
	const maxY = Math.max(...ys);
	const spanX = Math.max(maxX - minX, 1e-12);
	const spanY = Math.max(maxY - minY, 1e-12);

	ctx.strokeStyle = muted;
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(pad, pad);
	ctx.lineTo(pad, h - pad);
	ctx.lineTo(w - pad, h - pad);
	ctx.stroke();

	ctx.strokeStyle = accent;
	ctx.lineWidth = 1.6;
	ctx.beginPath();
	for (let i = 0; i < xs.length; i += 1) {
		const px = pad + ((xs[i]! - minX) / spanX) * (w - pad * 2);
		const py = h - pad - ((ys[i]! - minY) / spanY) * (h - pad * 2);
		if (i === 0) ctx.moveTo(px, py);
		else ctx.lineTo(px, py);
	}
	ctx.stroke();

	ctx.fillStyle = muted;
	ctx.font = "10px monospace";
	ctx.fillText(label, pad + 6, 16);
	ctx.fillText(fmt(maxY, 2), 4, pad + 4);
	ctx.fillText(fmt(minY, 2), 4, h - pad);
}

export function apply(ctx: { effect(dispose: () => void): void }): void {
	window.MusePiI18n?.register(NAMESPACE, DICTIONARIES);
	ctx.effect(() => window.MusePiI18n?.unregister(NAMESPACE));
}

export function CadViewportPanel({ extensionCall, panelTab }: PanelProps): ReactNode {
	const h = React.createElement;
	const initialPath = panelTab?.target && panelTab.target !== "workspace" ? panelTab.target : "";
	const [tab, setTab] = React.useState<"viewport" | "kernels" | "logs">("viewport");
	const [filePath, setFilePath] = React.useState(initialPath);
	const [artifact, setArtifact] = React.useState<ArtifactInspection | null>(null);
	const [audit, setAudit] = React.useState<CadAuditReport | null>(null);
	const [logOutput, setLogOutput] = React.useState("");
	const [error, setError] = React.useState("");
	const [busy, setBusy] = React.useState(false);
	const [view, setView] = React.useState<ViewState>(DEFAULT_VIEW);
	const [resizeTick, setResizeTick] = React.useState(0);

	const canvasRef = React.useRef<CanvasElementLike | null>(null);
	const waveCanvasRef = React.useRef<CanvasElementLike | null>(null);
	const dragRef = React.useRef<DragState | null>(null);

	const loadAudit = async () => {
		if (!extensionCall) return;
		try {
			const report = (await extensionCall("audit")) as CadAuditReport;
			setAudit(report);
			setError("");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	};

	const inspectPath = async (targetPath: string) => {
		if (!extensionCall || !targetPath.trim()) return;
		setBusy(true);
		setError("");
		try {
			const next = (await extensionCall("inspectArtifact", { filePath: targetPath.trim() })) as ArtifactInspection;
			setArtifact(next);
			setView(DEFAULT_VIEW);
			setLogOutput(
				JSON.stringify(
					next,
					(k, v) =>
						k === "segments3d" || k === "segments2d" ? `[${Array.isArray(v) ? v.length : 0} segments]` : v,
					2,
				),
			);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	React.useEffect(() => {
		const target = panelTab?.target?.trim();
		if (!target || target === "workspace") return;
		setFilePath(target);
		if (!extensionCall) return;
		void inspectPath(target);
	}, [extensionCall, panelTab?.target]);

	React.useEffect(() => {
		if (!extensionCall) return;
		void loadAudit();
	}, [extensionCall]);

	React.useEffect(() => {
		const ObserverCtor = (
			globalThis as {
				ResizeObserver?: new (cb: () => void) => { observe(el: unknown): void; disconnect(): void };
			}
		).ResizeObserver;
		if (typeof ObserverCtor !== "function") return;
		const target = tab === "viewport" ? canvasRef.current : tab === "logs" ? waveCanvasRef.current : null;
		if (!target) return;
		const observer = new ObserverCtor(() => setResizeTick(n => n + 1));
		observer.observe(target);
		return () => observer.disconnect();
	}, [tab, artifact]);

	// Redraw strictly on data, camera, tab, or resize changes (zero background rAF).
	React.useEffect(() => {
		if (tab !== "viewport" || !canvasRef.current || !artifact) return;
		if (artifact.kind === "stl") drawStlWireframe(canvasRef.current, artifact, view);
		else if (artifact.kind === "dxf") drawDxfWireframe(canvasRef.current, artifact, view);
	}, [tab, artifact, view, resizeTick]);

	React.useEffect(() => {
		if (tab !== "logs" || !waveCanvasRef.current || !artifact) return;
		if (artifact.kind === "touchstone" || artifact.kind === "ngspice-raw") {
			drawWaveform(waveCanvasRef.current, artifact);
		}
	}, [tab, artifact, resizeTick]);

	if (!extensionCall) {
		return h("div", { className: "cad-vp-state", role: "alert" }, t("unavailable"));
	}

	const onPointerDown = (event: PointerEventLike) => {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture?.(event.pointerId);
		dragRef.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
	};

	const onPointerMove = (event: PointerEventLike) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		const dx = event.clientX - drag.lastX;
		const dy = event.clientY - drag.lastY;
		drag.lastX = event.clientX;
		drag.lastY = event.clientY;
		if (artifact?.kind === "dxf") {
			setView(curr => ({ ...curr, panX: curr.panX + dx, panY: curr.panY + dy }));
		} else {
			setView(curr => ({
				...curr,
				yaw: curr.yaw - dx * 0.01,
				pitch: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, curr.pitch + dy * 0.01)),
			}));
		}
	};

	const onPointerUp = (event: PointerEventLike) => {
		if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
	};

	const onWheel = (event: WheelEventLike) => {
		event.preventDefault();
		const factor = event.deltaY < 0 ? 1.12 : 0.89;
		setView(curr => ({ ...curr, zoom: Math.max(0.15, Math.min(12, curr.zoom * factor)) }));
	};

	const renderMetrics = (item: ArtifactInspection): ReactNode => {
		const rows: Array<[string, string]> = [];
		if (item.kind === "stl") {
			rows.push(["Format", `STL (${item.format})`]);
			rows.push(["Triangles", String(item.triangleCount)]);
			if (item.bounds) {
				rows.push([
					"Size (X×Y×Z)",
					`${fmt(item.bounds.size[0])} × ${fmt(item.bounds.size[1])} × ${fmt(item.bounds.size[2])}`,
				]);
			}
			rows.push(["Volume", fmt(item.volume)]);
			rows.push(["Surface Area", fmt(item.surfaceArea)]);
			rows.push(["Wireframe Edges", `${item.segments3d.length}${item.sampledSegments ? " (sampled)" : ""}`]);
		} else if (item.kind === "step") {
			rows.push(["Schema", item.schema ?? "unknown"]);
			rows.push(["Entities", String(item.entityCount)]);
			rows.push(["Products", item.productNames.length ? item.productNames.join(", ") : "—"]);
			if (item.originatingSystem) rows.push(["Origin", item.originatingSystem]);
		} else if (item.kind === "dxf") {
			rows.push(["Layers", item.layerNames.length ? item.layerNames.join(", ") : "—"]);
			rows.push(["Entities", String(item.totalEntities)]);
			if (item.bounds) {
				rows.push(["Size (X×Y)", `${fmt(item.bounds.size[0])} × ${fmt(item.bounds.size[1])}`]);
			}
			rows.push(["Segments", `${item.segments2d.length}${item.sampledSegments ? " (sampled)" : ""}`]);
		} else if (item.kind === "touchstone") {
			rows.push(["Ports", `${item.ports}-port`]);
			rows.push(["Options", item.optionLine]);
			rows.push(["Points", String(item.pointCount)]);
			rows.push(["Sweep", `${fmt(item.frequencyMin)} – ${fmt(item.frequencyMax)} ${item.frequencyUnit}`]);
		} else if (item.kind === "ngspice-raw") {
			rows.push(["Format", `RAW (${item.format})`]);
			rows.push(["Plot", item.plotname ?? "—"]);
			rows.push(["Variables", String(item.variableCount)]);
			rows.push(["Points", String(item.pointCount)]);
		} else {
			rows.push(["Title", item.title ?? "—"]);
			rows.push(["Elements", String(item.elementCount)]);
			rows.push(["Directives", String(item.directives.length)]);
			if (item.subcircuits.length) rows.push(["Subcircuits", item.subcircuits.join(", ")]);
		}
		return h(
			"dl",
			{ className: "cad-vp-metrics" },
			rows.map(([label, value]) =>
				h("div", { key: label, className: "cad-vp-metric" }, h("dt", null, label), h("dd", null, value)),
			),
		);
	};

	const hasCanvas = artifact?.kind === "stl" || artifact?.kind === "dxf";
	const hasWave = artifact?.kind === "touchstone" || artifact?.kind === "ngspice-raw";

	return h(
		"main",
		{ className: "cad-vp" },
		h(
			"header",
			{ className: "cad-vp-header" },
			h(
				"div",
				{ className: "cad-vp-title-row" },
				h("h2", null, t("title")),
				h("span", { className: "cad-vp-badge" }, t("strictBadge")),
			),
			h(
				"div",
				{ className: "cad-vp-input-row" },
				h("input", {
					value: filePath,
					onChange: (event: { target: { value: string } }) => setFilePath(event.target.value),
					placeholder: t("pathPlaceholder"),
					"aria-label": t("pathPlaceholder"),
				}),
				h(
					"button",
					{
						type: "button",
						disabled: busy || !filePath.trim(),
						onClick: () => void inspectPath(filePath),
					},
					t("inspect"),
				),
			),
			h(
				"nav",
				{ className: "cad-vp-tabs", role: "tablist", "aria-label": t("title") },
				(["viewport", "kernels", "logs"] as const).map(key =>
					h(
						"button",
						{
							key,
							type: "button",
							role: "tab",
							"aria-selected": tab === key,
							className: tab === key ? "cad-vp-tab is-active" : "cad-vp-tab",
							onClick: () => setTab(key),
						},
						t(key === "viewport" ? "tabViewport" : key === "kernels" ? "tabKernels" : "tabLogs"),
					),
				),
			),
		),
		error && h("div", { className: "cad-vp-error", role: "alert" }, error),
		tab === "viewport" &&
			h(
				"section",
				{ className: "cad-vp-section" },
				hasCanvas
					? h(
							"div",
							{ className: "cad-vp-canvas-wrap" },
							h("canvas", {
								ref: canvasRef,
								className: "cad-vp-canvas",
								"aria-label": t("canvasAria"),
								onPointerDown,
								onPointerMove,
								onPointerUp,
								onPointerCancel: onPointerUp,
								onWheel,
							}),
							h(
								"div",
								{ className: "cad-vp-presets" },
								artifact.kind === "stl" &&
									h("button", { type: "button", onClick: () => setView({ ...DEFAULT_VIEW }) }, t("iso")),
								artifact.kind === "stl" &&
									h(
										"button",
										{ type: "button", onClick: () => setView({ ...DEFAULT_VIEW, yaw: 0, pitch: 0 }) },
										t("front"),
									),
								artifact.kind === "stl" &&
									h(
										"button",
										{
											type: "button",
											onClick: () => setView({ ...DEFAULT_VIEW, yaw: 0, pitch: Math.PI / 2 }),
										},
										t("top"),
									),
								artifact.kind === "stl" &&
									h(
										"button",
										{
											type: "button",
											onClick: () => setView({ ...DEFAULT_VIEW, yaw: Math.PI / 2, pitch: 0 }),
										},
										t("side"),
									),
								h("button", { type: "button", onClick: () => setView({ ...DEFAULT_VIEW }) }, t("reset")),
							),
						)
					: !artifact && h("div", { className: "cad-vp-state" }, t("emptyViewport")),
				artifact && renderMetrics(artifact),
			),
		tab === "kernels" &&
			h(
				"section",
				{ className: "cad-vp-section" },
				h(
					"div",
					{ className: "cad-vp-toolbar" },
					audit &&
						h(
							"span",
							{ className: "cad-vp-policy" },
							audit.preferCommercial ? t("routingCommercial") : t("routingOpensource"),
						),
					h("button", { type: "button", disabled: busy, onClick: () => void loadAudit() }, t("audit")),
				),
				audit &&
					h(
						"div",
						{ className: "cad-vp-kernel-list" },
						audit.openSourceTools.map(tool =>
							h(
								"div",
								{ key: tool.name, className: "cad-vp-kernel-item" },
								h(
									"div",
									{ className: "cad-vp-kernel-head" },
									h("strong", null, tool.name),
									h(
										"span",
										{ className: tool.available ? "cad-vp-pill is-ok" : "cad-vp-pill is-missing" },
										tool.available ? t("available") : t("missing"),
									),
								),
								tool.version && h("div", { className: "cad-vp-kernel-meta" }, tool.version),
								!tool.available &&
									tool.remediation &&
									h("div", { className: "cad-vp-kernel-meta" }, tool.remediation),
							),
						),
						h(
							"div",
							{ className: "cad-vp-kernel-item" },
							h(
								"div",
								{ className: "cad-vp-kernel-head" },
								h("strong", null, `Python (${audit.pythonPackages.pythonCommand})`),
								h(
									"span",
									{
										className: audit.pythonPackages.available
											? "cad-vp-pill is-ok"
											: "cad-vp-pill is-missing",
									},
									audit.pythonPackages.available ? t("available") : t("missing"),
								),
							),
							h(
								"div",
								{ className: "cad-vp-kernel-meta" },
								`build123d: ${audit.pythonPackages.packages.build123d ? "yes" : "no"} · cadquery: ${audit.pythonPackages.packages.cadquery ? "yes" : "no"} · ezdxf: ${audit.pythonPackages.packages.ezdxf ? "yes" : "no"}`,
							),
						),
						audit.commercialSuites.map(suite =>
							h(
								"div",
								{ key: suite.name, className: "cad-vp-kernel-item" },
								h(
									"div",
									{ className: "cad-vp-kernel-head" },
									h("strong", null, suite.name),
									h(
										"span",
										{ className: suite.detected ? "cad-vp-pill is-ok" : "cad-vp-pill is-missing" },
										suite.detected ? t("detected") : t("notDetected"),
									),
								),
							),
						),
					),
			),
		tab === "logs" &&
			h(
				"section",
				{ className: "cad-vp-section" },
				hasWave
					? h("canvas", {
							ref: waveCanvasRef,
							className: "cad-vp-wave-canvas",
							"aria-label": t("waveformAria"),
						})
					: h("div", { className: "cad-vp-state" }, t("noWaveform")),
				h("pre", { className: "cad-vp-output", tabIndex: 0 }, logOutput || t("noLogs")),
			),
	);
}

export default CadViewportPanel;

declare const window: {
	devicePixelRatio?: number;
	MusePiI18n?: {
		register(namespace: string, dictionaries: Record<string, Record<string, string>>): void;
		unregister(namespace: string): void;
		bind(namespace: string): (key: string) => string;
	};
};
