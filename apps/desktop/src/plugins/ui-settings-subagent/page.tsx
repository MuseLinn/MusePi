import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";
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
 *  The goal-surface choice and its live preview live in Appearance: where a
 *  goal is managed is a display choice (see GoalSurfacePreview).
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
		</>
	);
}
