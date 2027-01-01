import type { ReactNode } from "react";

declare const React: {
	createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactNode;
};

interface ToolResult {
	content: ReadonlyArray<{ type: string; text?: string }>;
	details?: unknown;
	isError?: boolean;
}

interface ToolRenderProps {
	args: Record<string, unknown>;
	result?: ToolResult;
}

const ACTION_LABELS: Record<string, string> = {
	status: "状态检查",
	inspect_blend: "检查场景",
	render_preview: "渲染预览",
	execute_python: "执行 bpy 脚本",
};

function stringValue(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function actionSummary(args: Record<string, unknown>): string {
	const action = stringValue(args.action) ?? "status";
	const label = ACTION_LABELS[action] ?? "Blender";
	const target = stringValue(args.blendPath);
	const engine = action === "render_preview" ? stringValue(args.engine) : undefined;
	return [label, target, engine].filter(Boolean).join(" · ");
}

export function Summary({ args }: ToolRenderProps): ReactNode {
	return <span>{actionSummary(args)}</span>;
}

export function Icon(): ReactNode {
	return (
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
			<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" strokeLinejoin="round" />
			<path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" strokeLinejoin="round" />
		</svg>
	);
}

export function Body({ args, result }: ToolRenderProps): ReactNode {
	const details = record(result?.details);
	if (details && args.action === "inspect_blend" && record(details.datablocks)) {
		const counts = record(details.datablocks)!;
		const missing = Array.isArray(details.missingFiles) ? details.missingFiles : [];
		const libs = Array.isArray(details.linkedLibraries) ? details.linkedLibraries : [];
		return (
			<div className="tv-list">
				<div className="tv-badges">
					<span className="tv-badge">对象 {String(counts.objects ?? 0)}</span>
					<span className="tv-badge">网格 {String(counts.meshes ?? 0)}</span>
					<span className="tv-badge">材质 {String(counts.materials ?? 0)}</span>
					<span className="tv-badge">图像 {String(counts.images ?? 0)}</span>
					<span className="tv-badge">集合 {String(counts.collections ?? 0)}</span>
				</div>
				{missing.length > 0 ? <div className="tv-note tv-note--err">缺失文件：{missing.length}</div> : null}
				{libs.length > 0 ? <div className="tv-note">链接库：{libs.length}</div> : null}
			</div>
		);
	}
	const text = (result?.content ?? [])
		.filter(block => block.type === "text" && typeof block.text === "string")
		.map(block => block.text)
		.join("\n")
		.trim();
	if (!text) return null;
	return (
		<div className="tv-out">
			<pre className={`tv-pre tv-pre--wrap${result?.isError ? " tv-pre--error" : ""}`}>{text}</pre>
		</div>
	);
}

export default { label: "Blender", Icon, Summary, Body };
