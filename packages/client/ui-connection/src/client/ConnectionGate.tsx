/**
 * ConnectionGate — what the shell renders while no RPC client is open.
 *
 * The gate used to be `if (!rpc)` in `app.tsx`: every reason for "no client"
 * produced 无法连接本地守护进程, so a deliberate 断开 was reported as a fault.
 * The decision now lives here, in one place with one entry point, so the
 * surface a user sees is a function of the connection facts and nothing else:
 *
 *  - `unreachable`      → failure copy + 导出诊断 / 重启应用 (never the calm list alone);
 *  - `disconnected-by-user` / `unconfigured` → the connection manager, no failure copy;
 *  - `starting` / `connected` → the manager too, but with the header saying so.
 *
 * It exists as a component (rather than inline JSX) so the surface choice can
 * be asserted without mounting the whole shell: a regression that stopped
 * choosing the disconnected surface has to fail a test.
 */

import { t } from "@musepi/client-core";
import type { CatalogHost, ManagedTargetStatus } from "@musepi/client-core/src/lib/connection/remote-lifecycle";
import { type ConnectionFacts, deriveConnectionState } from "@musepi/client-core/src/lib/connection/state";
import type { TargetStatusMap } from "@musepi/client-core/src/lib/connection/target-store";
import type { ConnectionTarget } from "@musepi/client-core/src/lib/connection/targets";
import type { WslRunner } from "@musepi/client-core/src/lib/connection/wsl";
import { BootRecoveryActions } from "@musepi/client-ui-layout/src/client/StartupSplash";
import type { ReactNode } from "react";
import { ConnectionManager } from "./ConnectionManager";
import { formatConnectionError } from "./format-connection-error";

function GateErrorBanner({
	raw,
	platform,
	onCopy,
}: {
	raw: string;
	platform?: string;
	onCopy?(text: string): void;
}): ReactNode {
	const formatted = formatConnectionError(raw, platform);
	if (!formatted.summary) return null;
	return (
		<div className="gui-conn-gate-error-card" role="alert">
			<p className="gui-error gui-conn-gate-error">{formatted.summary}</p>
			{formatted.guidance.length > 0 && (
				<ul className="gui-conn-gate-guidance">
					{formatted.guidance.map(step => (
						<li key={step}>{step}</li>
					))}
				</ul>
			)}
			{formatted.command && (
				<div className="gui-conn-gate-cmd-row">
					<code className="gui-conn-gate-cmd">{formatted.command}</code>
					{onCopy && (
						<button type="button" className="gui-btn gui-btn-xs" onClick={() => onCopy(formatted.command!)}>
							{t("general.copy")}
						</button>
					)}
				</div>
			)}
			{formatted.detail && (
				<details className="gui-conn-gate-error-details">
					<summary className="gui-conn-gate-error-toggle">{t("settings.connectionDetails")}</summary>
					<pre className="gui-conn-gate-error-pre">{formatted.detail}</pre>
				</details>
			)}
		</div>
	);
}

export function ConnectionGate({
	facts,
	targets,
	statuses,
	activeTargetId,
	busyId,
	lastError,
	connectError,
	error,
	detect,
	platform,
	managed,
	catalog,
	onStartManaged,
	onStopManaged,
	overlay,
	onConnect,
	onAdd,
	onRemove,
	onCopy,
}: {
	/** The four connection facts plus "has the user configured anything". */
	facts: ConnectionFacts;
	targets: readonly ConnectionTarget[];
	statuses: TargetStatusMap;
	activeTargetId: string | null;
	busyId: string | null;
	/** Error of the attempt in flight. */
	lastError: string | null;
	/** Error the last attempt settled on (kept after it finished). */
	connectError: string | null;
	/** Shell-level error banner, shown alongside a failure. */
	error: string | null;
	detect?: WslRunner;
	platform?: string;
	/** Managed-process status per target (tunnels, WSL daemons, containers). */
	managed?: Record<string, ManagedTargetStatus>;
	/** The merged host catalog, read once by the shell (see useHostCatalog). */
	catalog?: readonly CatalogHost[];
	onStartManaged?(target: ConnectionTarget): void;
	onStopManaged?(target: ConnectionTarget): void;
	/** Rendered inside the shell, above the gate (boot splash hand-off). */
	overlay?: ReactNode;
	onConnect(target: ConnectionTarget): void;
	onAdd(target: ConnectionTarget): void;
	onRemove(id: string): void;
	onCopy(text: string): void;
}): ReactNode {
	const connectionState = deriveConnectionState(facts);
	const busyTarget = targets.find(target => target.id === busyId) ?? null;
	const retryTarget =
		targets.find(target => target.id === activeTargetId) ??
		targets.find(target => target.kind === "local") ??
		targets[0] ??
		null;
	const primaryError = error || connectError || lastError || null;
	const secondaryError = connectError && primaryError && connectError !== primaryError ? connectError : null;
	return (
		<div className="gui-shell gui-shell--conn-gate" data-connection-state={connectionState}>
			<div className="gui-conn-drag-bar" data-gui-window-drag="band" aria-hidden="true" />
			<ConnectionManager
				state={connectionState}
				recoveryMode={connectionState === "unreachable"}
				targets={targets}
				statuses={statuses}
				activeTargetId={activeTargetId}
				busyId={busyTarget?.id ?? null}
				lastError={lastError}
				detect={detect}
				platform={platform}
				managed={managed}
				catalog={catalog}
				onStartManaged={onStartManaged}
				onStopManaged={onStopManaged}
				onConnect={onConnect}
				onAdd={onAdd}
				onRemove={onRemove}
				onCopy={onCopy}
			>
				{/* Failure-only actions. They belong to the failed attempt, not to
				 * the manager: a deliberate disconnect must not look like an error. */}
				{connectionState === "unreachable" ? (
					<div className="gui-conn-gate-recovery">
						{primaryError && <GateErrorBanner raw={primaryError} platform={platform} onCopy={onCopy} />}
						{secondaryError && <GateErrorBanner raw={secondaryError} platform={platform} onCopy={onCopy} />}
						<div className="gui-conn-gate-actions">
							{retryTarget && (
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									disabled={busyTarget !== null}
									onClick={() => onConnect(retryTarget)}
								>
									{busyTarget?.id === retryTarget.id ? t("settings.connecting") : t("general.retry")}
								</button>
							)}
							<BootRecoveryActions />
						</div>
					</div>
				) : (
					connectionState === "unconfigured" && <p className="gui-note">{t("settings.connectionUnconfigured")}</p>
				)}
			</ConnectionManager>
			{overlay}
		</div>
	);
}
