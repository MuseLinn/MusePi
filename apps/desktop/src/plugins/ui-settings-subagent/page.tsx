import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import { dispatchSettingsChanged, SchemaTabSection } from "@musepi/client-ui-settings-form";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { ModelPickerRow } from "../../components/ModelPickerRow";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

const SUBAGENT_MODEL_KEY = "task.subagentModel";
const SUMMARY_MODEL_KEY = "session.summary.model";
const TASKS_TAB = "tasks";

/** Settings → 任务与子智能体: TUI tasks-tab parity (modes, subagent
 *  limits, isolation, commands & skills groups), schema driven. Two rows are
 *  custom pickers because their choices are model roles plus the live catalog,
 *  which the schema renderer cannot enumerate: the subagent model, and the
 *  model that writes session intent summaries.
 *
 *  The summary switch itself needs no row here — it is a boolean, and the
 *  schema renderer already draws every boolean in this tab as a toggle. Only
 *  the model choice has runtime options.
 *
 *  The live subagent roster lives in the session right rail (AgentsPanel), not
 *  in settings (dedupe 2026-08-11). */
export default function SubagentsSettingsPage({ rpc }: SlotProps): ReactNode {
	return (
		<>
			<h2 className="gui-settings-page-title">{t("settings.tasksSubagents")}</h2>
			<ModelPickerRow
				rpc={rpc ?? null}
				settingKey={SUBAGENT_MODEL_KEY}
				schemaTab={TASKS_TAB}
				followLabel={t("settings.subagentModelFollowDefault")}
			/>
			<ModelPickerRow
				rpc={rpc ?? null}
				settingKey={SUMMARY_MODEL_KEY}
				schemaTab={TASKS_TAB}
				followLabel={t("settings.summaryModelFollowDefault")}
			/>
			<SchemaTabSection rpc={rpc ?? null} tabs={[TASKS_TAB]} excludeKeys={[SUBAGENT_MODEL_KEY, SUMMARY_MODEL_KEY]} />
			<GoalSurfacePreview rpc={rpc ?? null} />
		</>
	);
}

const GOAL_SURFACE_KEY = "goal.surface";

/**
 * Visual companion to the `goal.surface` schema select above: two miniature
 * surfaces showing where an active goal is managed under each choice —
 * the composer chip+card, or a pod on the agent island. Clicking either
 * writes the same setting the schema select owns, so the two controls can
 * never disagree about the stored value.
 */
function GoalSurfacePreview({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [surface, setSurface] = useState<"composer" | "island">("composer");
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", { keys: [GOAL_SURFACE_KEY] })
			.then(res => {
				if (alive) setSurface(res?.[GOAL_SURFACE_KEY] === "island" ? "island" : "composer");
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);
	const pick = (next: "composer" | "island"): void => {
		setSurface(next);
		if (!rpc) return;
		void rpc
			.request("settings.set", { key: GOAL_SURFACE_KEY, value: next })
			.then(() => dispatchSettingsChanged(GOAL_SURFACE_KEY))
			.catch(() => {});
	};
	const cardStyle = (selected: boolean): CSSProperties => ({
		display: "flex",
		flexDirection: "column",
		gap: 10,
		alignItems: "flex-start",
		padding: 14,
		borderRadius: "var(--radius-lg)",
		border: selected ? "1px solid var(--color-accent-bd, var(--color-border))" : "1px solid var(--color-border)",
		background: selected ? "color-mix(in oklab, var(--color-accent) 8%, transparent)" : "transparent",
		cursor: "pointer",
		textAlign: "left",
		width: "100%",
	});
	const pillMock = (
		<span
			className="gui-agent-island"
			style={{ position: "relative", left: "auto", top: "auto", transform: "none", maxWidth: "none" }}
		>
			<span className="gui-agent-island-avatar" aria-hidden="true">
				<span
					style={{
						width: 28,
						height: 28,
						borderRadius: "50%",
						background: "var(--color-accent)",
						display: "block",
					}}
				/>
			</span>
			<span className="gui-agent-island-copy">
				<span className="gui-agent-island-line">
					<span className="gui-agent-island-name">Demo</span>
				</span>
				<span className="gui-agent-island-meta">
					<span className="gui-agent-island-dot" aria-hidden="true" />
					<span className="gui-agent-island-status">{t("general.agentIslandWorking")}</span>
				</span>
			</span>
		</span>
	);
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
			<span style={{ fontSize: "var(--ui-font-size-sm)", color: "var(--color-text-muted)" }}>
				{t("general.goalSurfacePreview")}
			</span>
			<div
				style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}
				role="radiogroup"
				aria-label={t("general.goalSurfacePreview")}
			>
				<button
					type="button"
					role="radio"
					aria-checked={surface === "composer"}
					style={cardStyle(surface === "composer")}
					onClick={() => pick("composer")}
				>
					<strong>{t("general.goalSurfaceComposer")}</strong>
					{pillMock}
					<span
						style={{
							alignSelf: "stretch",
							border: "1px solid var(--color-border)",
							borderRadius: "var(--radius-md)",
							padding: "8px 10px",
							display: "flex",
							flexDirection: "column",
							gap: 6,
						}}
					>
						<span style={{ fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 6 }}>
							<Icon name="target" className="h-3.5 w-3.5" /> {t("general.goalMode")}
						</span>
						<span style={{ color: "var(--color-text-muted)", overflowWrap: "anywhere" }}>
							{t("general.agentIslandRunningTool", { tool: "bash" })}
						</span>
					</span>
				</button>
				<button
					type="button"
					role="radio"
					aria-checked={surface === "island"}
					style={cardStyle(surface === "island")}
					onClick={() => pick("island")}
				>
					<strong>{t("general.goalSurfaceIsland")}</strong>
					<span style={{ display: "flex", flexDirection: "column", gap: 0, alignSelf: "stretch" }}>
						{pillMock}
						<span
							style={{
								marginTop: 4,
								borderTop: "1px solid var(--color-border)",
								padding: "6px 8px 0",
								display: "flex",
								alignItems: "center",
								gap: 8,
								color: "var(--color-text-muted)",
								fontSize: "var(--ui-font-size-xs)",
							}}
						>
							<Icon name="target" className="h-3.5 w-3.5" aria-hidden="true" />
							<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
								{t("general.agentIslandRunningTool", { tool: "bash" })}
							</span>
						</span>
					</span>
				</button>
			</div>
		</div>
	);
}
