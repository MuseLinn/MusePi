import { type RpcClient, t } from "@musepi/client-core";
import {
	type CliUpdateRowView,
	getLocalAgentUpdatesController,
	type LocalAgentUpdatesSnapshot,
	visibleCliUpdateRows,
} from "@musepi/client-core/src/lib/local-agent-updates-store";
import { Button, Icon, Reveal } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";

const EMPTY_SNAPSHOT: LocalAgentUpdatesSnapshot = {
	rows: [],
	loaded: false,
	checking: false,
	error: null,
	dismissed: {},
};

const NOOP_SUBSCRIBE = (): (() => void) => () => {};

function copyText(text: string): void {
	void navigator.clipboard?.writeText(text).catch(() => {});
}

function statusLine(row: CliUpdateRowView): string | null {
	if (row.state === "updating") {
		return t("update.cliActionUpdating", { name: row.name, version: row.latest });
	}
	if (row.state === "waiting") {
		return t("update.cliActionWaiting", { reason: row.waitingFor ?? "turn" });
	}
	if (row.state === "updated") {
		return t("update.cliActionUpdated", { version: row.version ?? row.latest });
	}
	if (row.state === "failed") {
		return row.reason ? `${t("update.cliActionFailed")}: ${row.reason}` : t("update.cliActionFailed");
	}
	return null;
}

/**
 * Floating CLI update toast mounted inside `.gui-toast-deck`.
 *
 * Uses the exact `.gui-update-toast` + `.gui-update-toast-pane gui-liquid-glass`
 * split from `UpdateToast.tsx` so backdrop-filter lives on the static inner pane.
 * - 1 visible update: crisp single-agent card (OpenMausBot parity).
 * - 2+ visible updates: aggregated card with expandable `<Reveal>` list and
 *   "Update all" (Orca parity).
 */
export function LocalAgentUpdateToast({
	rpc,
	autoPoll = true,
}: {
	rpc: RpcClient | null;
	autoPoll?: boolean;
}): ReactNode {
	const controller = rpc ? getLocalAgentUpdatesController(rpc) : null;
	const subscribe = useCallback(
		(listener: () => void) => (controller ? controller.subscribe(listener) : NOOP_SUBSCRIBE()),
		[controller],
	);
	const getSnap = useCallback(() => (controller ? controller.getSnapshot() : EMPTY_SNAPSHOT), [controller]);
	const snap = useSyncExternalStore(subscribe, getSnap, getSnap);
	const [expanded, setExpanded] = useState(false);

	useEffect(() => {
		if (!controller || !autoPoll) return;
		return controller.ensureBackgroundPolling();
	}, [controller, autoPoll]);

	const rows = visibleCliUpdateRows(snap);
	if (!controller || rows.length === 0) return null;

	const dismissAll = (): void => {
		for (const row of rows) {
			if (row.state === "available" || row.state === "failed" || row.state === "updated") {
				controller.dismiss(row.key, row.latest);
			}
		}
	};

	const single = rows.length === 1 ? rows[0]! : null;
	const runnableCount = rows.filter(r => !r.manual && r.state === "available").length;
	const anyActive = rows.some(r => r.state === "waiting" || r.state === "updating");

	return (
		<div className="gui-update-toast gui-cli-update-toast" role="status" data-cli-update-toast="">
			<div className="gui-update-toast-pane gui-liquid-glass">
				{single ? (
					<>
						<div className="gui-update-toast-head">
							<span className="gui-update-toast-title">
								{t("update.cliAvailableTitle", { name: single.name })}
							</span>
							<span className="gui-update-toast-versions">
								v{single.current} → v{single.latest}
							</span>
							{single.state !== "updating" && single.state !== "waiting" ? (
								<button
									type="button"
									className="gui-update-toast-close"
									onClick={() => controller.dismiss(single.key, single.latest)}
									title={t("settings.close")}
									aria-label={t("settings.close")}
								>
									×
								</button>
							) : null}
						</div>
						<div className="gui-update-toast-notes">{statusLine(single) ?? t("update.cliAvailableBody")}</div>
						{single.state === "updating" || single.state === "waiting" ? (
							<div className="gui-update-toast-progress">
								<div className="gui-update-toast-progress-bar gui-update-toast-progress-bar--indeterminate" />
							</div>
						) : null}
						{single.state === "updated" ? (
							<div className="gui-update-toast-done">
								<Icon name="check" className="h-3.5 w-3.5" />
								<span>{t("update.cliActionUpdated", { version: single.version ?? single.latest })}</span>
							</div>
						) : null}
						{single.state === "available" || single.state === "failed" ? (
							<div className="gui-update-toast-actions">
								{single.manual ? (
									<Button
										size="xs"
										variant="secondary"
										data-cli-update-copy={single.key}
										onClick={() => copyText(single.command)}
									>
										{t("update.cliManualHint")}
									</Button>
								) : (
									<Button
										size="xs"
										variant="primary"
										data-cli-update-start={single.key}
										onClick={() => void controller.start(single.key)}
									>
										{t("update.cliActionUpdate")}
									</Button>
								)}
								{single.state === "failed" && !single.manual ? (
									<Button
										size="xs"
										variant="ghost"
										data-cli-update-copy={single.key}
										onClick={() => copyText(single.command)}
									>
										{t("update.cliManualHint")}
									</Button>
								) : null}
								<Button
									size="xs"
									variant="ghost"
									data-cli-update-skip={single.key}
									onClick={() => controller.dismiss(single.key, single.latest)}
								>
									{t("update.cliSkipVersion")}
								</Button>
							</div>
						) : null}
					</>
				) : (
					<>
						<div className="gui-update-toast-head">
							<span className="gui-update-toast-title">{t("update.cliMultiTitle", { count: rows.length })}</span>
							<span className="gui-update-toast-versions">{rows.map(r => r.name).join(" · ")}</span>
							{!anyActive ? (
								<button
									type="button"
									className="gui-update-toast-close"
									onClick={dismissAll}
									title={t("settings.close")}
									aria-label={t("settings.close")}
								>
									×
								</button>
							) : null}
						</div>
						<div className="gui-update-toast-notes">{t("update.cliMultiBody")}</div>
						<div className="gui-update-toast-actions">
							{runnableCount > 0 ? (
								<Button
									size="xs"
									variant="primary"
									data-cli-update-all=""
									onClick={() => void controller.startAll()}
								>
									{t("update.cliActionUpdateAll")}
								</Button>
							) : null}
							<Button size="xs" variant="ghost" data-cli-update-toggle="" onClick={() => setExpanded(v => !v)}>
								{expanded ? t("update.cliCollapseList") : t("update.cliExpandList")}
							</Button>
						</div>
						<Reveal open={expanded}>
							<ul className="gui-cli-update-list" data-cli-update-list="">
								{rows.map(row => (
									<li key={row.key} className="gui-cli-update-item" data-cli-update-item={row.key}>
										<div className="gui-cli-update-item-info">
											<span className="gui-cli-update-item-name">{row.name}</span>
											<span className="gui-cli-update-item-ver">
												v{row.current} → v{row.latest}
											</span>
											{statusLine(row) ? (
												<span className="gui-cli-update-item-status">{statusLine(row)}</span>
											) : null}
										</div>
										<div className="gui-cli-update-item-actions">
											{row.state === "updating" || row.state === "waiting" ? (
												<span className="gui-cli-update-item-busy">
													{row.state === "waiting" ? "…" : "↻"}
												</span>
											) : row.state === "updated" ? (
												<Icon name="check" className="h-3.5 w-3.5" />
											) : row.manual ? (
												<Button
													size="xs"
													variant="secondary"
													data-cli-update-copy={row.key}
													onClick={() => copyText(row.command)}
												>
													{t("update.cliManualHint")}
												</Button>
											) : (
												<Button
													size="xs"
													variant="secondary"
													data-cli-update-start={row.key}
													onClick={() => void controller.start(row.key)}
												>
													{t("update.cliActionUpdate")}
												</Button>
											)}
										</div>
									</li>
								))}
							</ul>
						</Reveal>
					</>
				)}
			</div>
		</div>
	);
}
