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
	audit: "审计内核",
	inspect_artifact: "解析工件",
	run_cad_script: "运行 CAD 脚本",
	openscad_render: "OpenSCAD 渲染",
	kicad_drc: "KiCad DRC",
	ngspice_sim: "Ngspice 仿真",
	calculix_fea: "CalculiX FEA",
	open_viewport: "打开 CAD 视口",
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
	const action = stringValue(args.action) ?? "audit";
	const label = ACTION_LABELS[action] ?? "CAD 操作";
	const target = stringValue(args.filePath);
	return target ? `${label} · ${target}` : label;
}

export function Summary({ args }: ToolRenderProps): ReactNode {
	return <span>{actionSummary(args)}</span>;
}

export function Icon(): ReactNode {
	return (
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
			<path d="M12 2.5 20.5 7.4v9.2L12 21.5 3.5 16.6V7.4z" strokeLinejoin="round" />
			<path d="M12 12 20.5 7.4M12 12 3.5 7.4M12 12v9.5" strokeLinejoin="round" />
		</svg>
	);
}

function AuditBody({ details }: { details: Record<string, unknown> }): ReactNode {
	const tools = Array.isArray(details.openSourceTools) ? details.openSourceTools : [];
	const policy = stringValue(details.routingPolicy) ?? "commercial-first";
	return (
		<div style={{ display: "grid", gap: 6, padding: "4px 10px 10px", fontSize: 12 }}>
			<div style={{ opacity: 0.72 }}>路由策略：{policy} · STRICT_REAL_SOLVE</div>
			{tools.map((item, idx) => {
				const tool = record(item);
				const name = stringValue(tool?.name) ?? `tool-${idx}`;
				const available = tool?.available === true;
				const version = stringValue(tool?.version);
				return (
					<div key={name} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
						<span>{name}</span>
						<span style={{ opacity: available ? 0.9 : 0.55 }}>
							{available ? (version ?? "ready") : "unavailable"}
						</span>
					</div>
				);
			})}
		</div>
	);
}

export function Body({ args, result }: ToolRenderProps): ReactNode {
	const details = record(result?.details);
	if (details && args.action === "audit" && Array.isArray(details.openSourceTools)) {
		return <AuditBody details={details} />;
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

export default { label: "CAD 与仿真", Icon, Summary, Body };
