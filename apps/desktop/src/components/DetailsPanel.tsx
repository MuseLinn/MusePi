import { AgentsPanel, t } from "@musepi/client-core";
import { SubagentAvatar } from "@musepi/client-ui-agents/src/client/SubagentAvatar";
import type { AgentSnapshot, SessionState, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import type { ReactNode } from "react";

/**
 * Right-hand details pane (prototype §3, 300px): session metadata card on
 * top, agent panel below. Pure-data props — no daemon coupling.
 */
export function DetailsPanel({
	agents,
	progress,
	lifecycle,
	state,
}: {
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	state: SessionState | null;
}): ReactNode {
	const meta: Array<[string, string]> = [];
	if (state?.cwd) meta.push([t("settings.cwd"), state.cwd]);
	if (state?.model?.id) meta.push([t("settings.model"), `${state.model.provider}/${state.model.id}`]);
	// SessionState carries participants; surface a count when present.
	const participants = state?.participants?.length ?? 0;
	if (participants > 0) meta.push([t("settings.participants"), String(participants)]);

	return (
		<aside className="gui-details">
			{meta.length > 0 && (
				<section className="gui-details-section">
					<h3 className="gui-details-title">{t("settings.session")}</h3>
					<dl className="gui-details-meta">
						{meta.map(([k, v]) => (
							<div key={k} className="gui-details-meta-row">
								<dt>{k}</dt>
								<dd title={v}>{v}</dd>
							</div>
						))}
					</dl>
				</section>
			)}
			<section className="gui-details-section">
				<h3 className="gui-details-title">{t("settings.agents")}</h3>
				<AgentsPanel
					agents={agents}
					progress={progress}
					lifecycle={lifecycle}
					selectedId={null}
					renderAvatar={(agent, payload, now) => <SubagentAvatar agent={agent} payload={payload} now={now} />}
					onSelect={() => {}}
				/>
			</section>
		</aside>
	);
}
