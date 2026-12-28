import type { ReactNode } from "react";
import "./compose-preview-panel.css";

declare const React: {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactNode;
	useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => void;
	useState: <T>(initial: T) => [T, (value: T | ((current: T) => T)) => void];
};

interface PreviewEntry {
	fqn: string;
	name?: string;
}

interface ComponentBounds {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

interface PreviewComponent {
	name: string;
	bounds?: ComponentBounds;
	sourceLocation?: { fileName?: string; lineNumber?: number };
	semantics?: Record<string, unknown>;
	children?: PreviewComponent[];
}

interface PreviewTree {
	width?: number;
	height?: number;
	components?: PreviewComponent[];
}

interface PreviewImage {
	fqn: string;
	name: string;
	data: string;
	mimeType: string;
	bounds?: PreviewTree;
}

interface PanelProps {
	extensionCall?: (method: string, params?: unknown) => Promise<unknown>;
	sessionId?: string | null;
	cwd?: string;
	panelTab?: { target: string | null };
}

const NAMESPACE = "android-compose-preview";
const DICTIONARIES: Record<string, Record<string, string>> = {
	"zh-CN": {
		title: "Compose 预览",
		reference: "目标引用",
		referencePlaceholder: "gradle://.?:app@debug",
		discover: "发现预览",
		render: "渲染选中预览",
		fqnPlaceholder: "手动添加 @Preview FQN",
		addFqn: "添加",
		componentTree: "包含组件树边界",
		daemon: "使用渲染守护进程",
		empty: "输入构建目标并点击“发现预览”，或手动添加 @Preview FQN 后渲染。",
		unavailable: "此面板需要扩展 RPC 连接。",
		rendering: "正在渲染…",
		boundsTitle: "组件边界",
		noBounds: "此预览未生成组件边界 JSON。",
		outputTitle: "CLI 输出",
	},
	"en-US": {
		title: "Compose Preview",
		reference: "Target reference",
		referencePlaceholder: "gradle://.?:app@debug",
		discover: "Discover previews",
		render: "Render selected",
		fqnPlaceholder: "Add @Preview FQN manually",
		addFqn: "Add",
		componentTree: "Include component tree bounds",
		daemon: "Use render daemon",
		empty: "Enter a target reference and discover previews, or add an @Preview FQN manually.",
		unavailable: "This panel requires the extension RPC connection.",
		rendering: "Rendering…",
		boundsTitle: "Component bounds",
		noBounds: "No component bounds JSON was produced for this preview.",
		outputTitle: "CLI output",
	},
};

function t(key: string): string {
	return window.MusePiI18n?.bind(NAMESPACE)(key) ?? DICTIONARIES["zh-CN"]![key] ?? key;
}

function flattenComponents(nodes: readonly PreviewComponent[] = [], out: PreviewComponent[] = []): PreviewComponent[] {
	for (const node of nodes) {
		out.push(node);
		if (node.children?.length) flattenComponents(node.children, out);
	}
	return out;
}

export function apply(ctx: { effect(dispose: () => void): void }): void {
	window.MusePiI18n?.register(NAMESPACE, DICTIONARIES);
	ctx.effect(() => window.MusePiI18n?.unregister(NAMESPACE));
}

export function ComposePreviewPanel({ extensionCall, panelTab }: PanelProps): ReactNode {
	const h = React.createElement;
	const [reference, setReference] = React.useState(panelTab?.target ?? "gradle://.?:app@debug");
	const [discovered, setDiscovered] = React.useState<PreviewEntry[]>([]);
	const [selected, setSelected] = React.useState<string[]>([]);
	const [manualFqn, setManualFqn] = React.useState("");
	const [componentTree, setComponentTree] = React.useState(true);
	const [daemon, setDaemon] = React.useState(false);
	const [images, setImages] = React.useState<PreviewImage[]>([]);
	const [activeComponent, setActiveComponent] = React.useState<PreviewComponent | null>(null);
	const [output, setOutput] = React.useState("");
	const [error, setError] = React.useState("");
	const [busy, setBusy] = React.useState(false);

	React.useEffect(() => {
		const target = panelTab?.target?.trim();
		if (target) setReference(target);
	}, [panelTab?.target]);

	if (!extensionCall) return h("div", { className: "compose-preview-state", role: "alert" }, t("unavailable"));

	const toggleFqn = (fqn: string) => {
		setSelected(current => (current.includes(fqn) ? current.filter(item => item !== fqn) : [...current, fqn]));
	};

	const addManualFqn = () => {
		const trimmed = manualFqn.trim();
		if (!trimmed) return;
		if (!discovered.some(item => item.fqn === trimmed)) {
			setDiscovered(current => [...current, { fqn: trimmed }]);
		}
		if (!selected.includes(trimmed)) {
			setSelected(current => [...current, trimmed]);
		}
		setManualFqn("");
	};

	const discover = async () => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			const result = (await extensionCall("previewList", { reference, all: true })) as {
				previews?: PreviewEntry[];
				raw?: string;
			};
			const list = Array.isArray(result.previews) ? result.previews : [];
			setDiscovered(list);
			setSelected(list.slice(0, 3).map(item => item.fqn));
			setOutput(result.raw ?? "");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	const renderPreviews = async () => {
		if (busy || !selected.length) return;
		setBusy(true);
		setError("");
		setActiveComponent(null);
		try {
			const result = (await extensionCall("previewRender", {
				reference,
				fqns: selected,
				componentTree,
				daemon,
			})) as { images?: PreviewImage[]; output?: string };
			setImages(Array.isArray(result.images) ? result.images : []);
			setOutput(result.output ?? "");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	return h(
		"main",
		{ className: "compose-preview" },
		h(
			"header",
			{ className: "compose-preview-header" },
			h("h2", null, t("title")),
			h(
				"label",
				null,
				h("span", null, t("reference")),
				h("input", {
					value: reference,
					onChange: (event: { target: { value: string } }) => setReference(event.target.value),
					placeholder: t("referencePlaceholder"),
					"aria-label": t("reference"),
				}),
			),
			h(
				"div",
				{ className: "compose-preview-actions" },
				h(
					"button",
					{ type: "button", disabled: busy || !reference.trim(), onClick: () => void discover() },
					t("discover"),
				),
				h(
					"button",
					{ type: "button", disabled: busy || !selected.length, onClick: () => void renderPreviews() },
					busy ? t("rendering") : t("render"),
				),
			),
			h(
				"div",
				{ className: "compose-preview-toggles" },
				h(
					"label",
					{ className: "compose-preview-check" },
					h("input", {
						type: "checkbox",
						checked: componentTree,
						onChange: (event: { target: { checked: boolean } }) => setComponentTree(event.target.checked),
					}),
					h("span", null, t("componentTree")),
				),
				h(
					"label",
					{ className: "compose-preview-check" },
					h("input", {
						type: "checkbox",
						checked: daemon,
						onChange: (event: { target: { checked: boolean } }) => setDaemon(event.target.checked),
					}),
					h("span", null, t("daemon")),
				),
			),
			h(
				"div",
				{ className: "compose-preview-row" },
				h("input", {
					value: manualFqn,
					onChange: (event: { target: { value: string } }) => setManualFqn(event.target.value),
					placeholder: t("fqnPlaceholder"),
					"aria-label": t("fqnPlaceholder"),
				}),
				h("button", { type: "button", disabled: !manualFqn.trim(), onClick: addManualFqn }, t("addFqn")),
			),
		),
		error && h("div", { className: "compose-preview-error", role: "alert" }, error),
		discovered.length > 0 &&
			h(
				"ul",
				{ className: "compose-preview-list", "aria-label": "Previews" },
				discovered.map(entry => {
					const checked = selected.includes(entry.fqn);
					return h(
						"li",
						{ key: entry.fqn },
						h(
							"label",
							{ className: `compose-preview-item ${checked ? "is-selected" : ""}` },
							h("input", {
								type: "checkbox",
								checked,
								onChange: () => toggleFqn(entry.fqn),
							}),
							h("span", null, entry.name ? `${entry.name} · ${entry.fqn}` : entry.fqn),
						),
					);
				}),
			),
		images.length === 0
			? h("div", { className: "compose-preview-state" }, t("empty"))
			: h(
					"section",
					{ className: "compose-preview-gallery" },
					images.map(image => {
						const comps = flattenComponents(image.bounds?.components);
						const width = image.bounds?.width ?? 0;
						const height = image.bounds?.height ?? 0;
						return h(
							"article",
							{ key: `${image.fqn}:${image.name}`, className: "compose-preview-card" },
							h(
								"header",
								{ className: "compose-preview-card-head" },
								h("strong", null, image.name),
								h("span", null, image.fqn),
							),
							h(
								"div",
								{ className: "compose-preview-canvas" },
								h("img", {
									src: `data:${image.mimeType};base64,${image.data}`,
									alt: `${image.fqn} ${image.name}`,
								}),
								width > 0 &&
									height > 0 &&
									comps
										.filter(comp => comp.bounds)
										.slice(0, 64)
										.map((comp, idx) => {
											const b = comp.bounds!;
											return h("button", {
												key: `${comp.name}-${idx}`,
												type: "button",
												className: `compose-preview-bound ${activeComponent === comp ? "is-active" : ""}`,
												"aria-label": comp.name,
												onClick: () => setActiveComponent(comp),
												style: {
													left: `${(b.left / width) * 100}%`,
													top: `${(b.top / height) * 100}%`,
													width: `${Math.max(0, ((b.right - b.left) / width) * 100)}%`,
													height: `${Math.max(0, ((b.bottom - b.top) / height) * 100)}%`,
												},
											});
										}),
							),
							!image.bounds && h("div", { className: "compose-preview-muted" }, t("noBounds")),
						);
					}),
				),
		activeComponent &&
			h(
				"section",
				{ className: "compose-preview-inspector", "aria-label": t("boundsTitle") },
				h("strong", null, activeComponent.name),
				activeComponent.sourceLocation &&
					h(
						"span",
						null,
						`${activeComponent.sourceLocation.fileName ?? ""}:${activeComponent.sourceLocation.lineNumber ?? ""}`,
					),
				activeComponent.bounds &&
					h(
						"code",
						null,
						`[${activeComponent.bounds.left}, ${activeComponent.bounds.top}, ${activeComponent.bounds.right}, ${activeComponent.bounds.bottom}]`,
					),
				activeComponent.semantics && h("pre", null, JSON.stringify(activeComponent.semantics, null, 2)),
			),
		output &&
			h(
				"details",
				{ className: "compose-preview-output" },
				h("summary", null, t("outputTitle")),
				h("pre", null, output),
			),
	);
}

export default ComposePreviewPanel;

declare const window: {
	MusePiI18n?: {
		register(namespace: string, dictionaries: Record<string, Record<string, string>>): void;
		unregister(namespace: string): void;
		bind(namespace: string): (key: string) => string;
	};
};
