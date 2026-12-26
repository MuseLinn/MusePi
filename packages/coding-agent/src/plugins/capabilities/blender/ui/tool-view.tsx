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
			<div style={{ display: "grid", gap: 6, padding: "4px 10px 10px", fontSize: 12 }}>
				<div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
					<span>对象 {String(counts.objects ?? 0)}</span>
					<span>网格 {String(counts.meshes ?? 0)}</span>
					<span>材质 {String(counts.materials ?? 0)}</span>
					<span>图像 {String(counts.images ?? 0)}</span>
					<span>集合 {String(counts.collections ?? 0)}</span>
				</div>
				{missing.length > 0 ? <div style={{ color: "var(--tv-err)" }}>缺失文件：{missing.length}</div> : null}
				{libs.length > 0 ? <div style={{ opacity: 0.72 }}>链接库：{libs.length}</div> : null}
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
		<pre
			style={{
				margin: 0,
				padding: "4px 10px 10px",
				maxHeight: 280,
				overflow: "auto",
				whiteSpace: "pre-wrap",
				overflowWrap: "anywhere",
				fontSize: 11.5,
				color: result?.isError ? "var(--tv-err)" : "var(--tv-muted)",
			}}
		>
			{text}
		</pre>
	);
}

export default { label: "Blender", Icon, Summary, Body };
