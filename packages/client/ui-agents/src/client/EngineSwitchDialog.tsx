import { t } from "@musepi/client-core";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { EngineSwitchSummary } from "./model-picker";

/**
 * Structured engine-switch confirmation (W530).
 *
 * Replaces the old one-blob `confirm(title + "\n\n" + joined notes)` in both
 * entry points (bot settings dialog and the right-panel manage pane). The
 * first thing read is the target (engine · model · optional thinking effort),
 * then what stays, what changes, and — only for local engines — the warning
 * rows. Reuses the shared DialogFrame (focus trap, Escape, stacked modals,
 * body portal) so it stacks above the settings dialog like the old confirm.
 */
export function EngineSwitchDialog({
	open,
	botName,
	summary,
	busy = false,
	onCancel,
	onConfirm,
}: {
	open: boolean;
	botName: string;
	summary: EngineSwitchSummary | null;
	busy?: boolean;
	onCancel(): void;
	onConfirm(): void;
}): ReactNode {
	const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
	const titleId = `gui-engine-switch-title-${uid}`;
	const ledeId = `gui-engine-switch-lede-${uid}`;
	const title = t("agents.botEngineConfirmTitle", { name: botName });
	const keptHeading = t("agents.botEngineConfirmKept");
	const changesHeading = t("agents.botEngineConfirmChanges");
	const careHeading = t("agents.botEngineConfirmCare");
	return (
		<DialogFrame
			open={open && summary !== null}
			onClose={onCancel}
			label={title}
			labelledBy={titleId}
			describedBy={ledeId}
			className="gui-dialog--engine-switch"
		>
			{summary ? (
				<div className="gui-engine-switch" data-engine-switch="">
					<div className="gui-engine-switch-head">
						<span className="gui-engine-switch-tile" aria-hidden="true">
							<Icon name="arrow-left-right" className="h-4 w-4" />
						</span>
						<div className="gui-engine-switch-heading">
							<h3 id={titleId} className="gui-engine-switch-title">
								{title}
							</h3>
							<p id={ledeId} className="gui-engine-switch-lede">
								{t("agents.botEngineConfirmLede")}
							</p>
						</div>
					</div>

					<section
						className="gui-engine-switch-target"
						data-engine-switch-target=""
						aria-label={t("agents.botEngineConfirmTarget")}
					>
						<span className="gui-engine-switch-overline">{t("agents.botEngineConfirmTarget")}</span>
						<div className="gui-engine-switch-engine" data-engine-switch-engine="">
							{summary.target.engine}
						</div>
						<div className="gui-engine-switch-target-meta">
							<span
								className={`gui-engine-switch-model${
									summary.target.defaultModel ? " gui-engine-switch-model--default" : ""
								}`}
								data-engine-switch-model=""
								data-default={summary.target.defaultModel ? "true" : undefined}
								title={summary.target.model}
							>
								{summary.target.model}
							</span>
							{summary.target.effort ? (
								<span className="gui-engine-switch-effort" data-engine-switch-effort="">
									{summary.target.effort}
								</span>
							) : null}
						</div>
					</section>

					<div className="gui-engine-switch-groups">
						{summary.kept.length > 0 ? (
							<section className="gui-engine-switch-group" data-engine-switch-kept="" aria-label={keptHeading}>
								<h4 className="gui-engine-switch-group-title">{keptHeading}</h4>
								<ul className="gui-engine-switch-list">
									{summary.kept.map(line => (
										<li key={line} className="gui-engine-switch-item gui-engine-switch-item--kept">
											<Icon name="check" className="gui-engine-switch-item-icon h-3.5 w-3.5" />
											<span>{line}</span>
										</li>
									))}
								</ul>
							</section>
						) : null}
						{summary.changes.length > 0 ? (
							<section
								className="gui-engine-switch-group"
								data-engine-switch-changes=""
								aria-label={changesHeading}
							>
								<h4 className="gui-engine-switch-group-title">{changesHeading}</h4>
								<ul className="gui-engine-switch-list">
									{summary.changes.map(line => (
										<li key={line} className="gui-engine-switch-item gui-engine-switch-item--change">
											<Icon name="arrow-right" className="gui-engine-switch-item-icon h-3.5 w-3.5" />
											<span>{line}</span>
										</li>
									))}
								</ul>
							</section>
						) : null}
					</div>

					{summary.warnings.length > 0 ? (
						<section
							className="gui-engine-switch-warnings"
							data-engine-switch-warnings=""
							aria-label={careHeading}
						>
							<h4 className="gui-engine-switch-group-title">{careHeading}</h4>
							<ul className="gui-engine-switch-list">
								{summary.warnings.map(warning => (
									<li
										key={warning.kind}
										className="gui-engine-switch-warning"
										data-engine-switch-warning={warning.kind}
									>
										<Icon name="alert" className="gui-engine-switch-warning-icon h-3.5 w-3.5" />
										<span>{warning.text}</span>
									</li>
								))}
							</ul>
						</section>
					) : null}

					<div className="gui-engine-switch-actions">
						<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
							{t("settings.cancel")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn-primary"
							data-engine-switch-confirm=""
							onClick={onConfirm}
							disabled={busy}
						>
							{t("agents.botEngineConfirmOk")}
						</button>
					</div>
				</div>
			) : null}
		</DialogFrame>
	);
}

interface EngineSwitchDialogState {
	open: boolean;
	botName: string;
	summary: EngineSwitchSummary | null;
}

/**
 * Promise-based host for the structured dialog (same shape as `useConfirm`):
 * `requestEngineSwitch(botName, summary)` resolves true on confirm and false
 * on cancel / Escape / backdrop. While one request is up, a second call
 * resolves false without replacing the open dialog (busy-safe).
 */
export function useEngineSwitchDialog(): {
	requestEngineSwitch(botName: string, summary: EngineSwitchSummary): Promise<boolean>;
	dialog: ReactNode;
	open: boolean;
} {
	const [state, setState] = useState<EngineSwitchDialogState>({ open: false, botName: "", summary: null });
	const pendingRef = useRef<((ok: boolean) => void) | null>(null);
	const requestEngineSwitch = useCallback((botName: string, summary: EngineSwitchSummary): Promise<boolean> => {
		if (pendingRef.current) return Promise.resolve(false);
		const { promise, resolve } = Promise.withResolvers<boolean>();
		pendingRef.current = resolve;
		setState({ open: true, botName, summary });
		return promise;
	}, []);
	const settle = useCallback((ok: boolean): void => {
		const resolve = pendingRef.current;
		pendingRef.current = null;
		resolve?.(ok);
		setState(prev => (prev.open ? { ...prev, open: false } : prev));
	}, []);
	useEffect(
		() => () => {
			const resolve = pendingRef.current;
			pendingRef.current = null;
			resolve?.(false);
		},
		[],
	);
	return {
		requestEngineSwitch,
		dialog: (
			<EngineSwitchDialog
				open={state.open}
				botName={state.botName}
				summary={state.summary}
				onCancel={() => settle(false)}
				onConfirm={() => settle(true)}
			/>
		),
		open: state.open,
	};
}
