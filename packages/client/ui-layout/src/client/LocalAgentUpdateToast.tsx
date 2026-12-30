import { type RpcClient, t } from "@musepi/client-core";
import {
	type CliUpdateRowView,
	getLocalAgentUpdatesController,
	type LocalAgentUpdatesSnapshot,
	visibleCliUpdateRows,
} from "@musepi/client-core/src/lib/local-agent-updates-store";
import { Button, FLOATING_NOTICE_EXIT_MS, FloatingNoticeCard, Icon, Reveal } from "@musepi/client-ui-primitives";
import { Check, ChevronDown, ChevronRight, Copy, Loader2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const EMPTY_SNAPSHOT: LocalAgentUpdatesSnapshot = {
	rows: [],
	loaded: false,
	checking: false,
	error: null,
	dismissed: {},
	hidden: {},
};

const NOOP_SUBSCRIBE = (): (() => void) => () => {};
const UPDATED_AUTO_HIDE_MS = 6_000;
const COPIED_RESET_MS = 2_000;
const ALREADY_RUNNING_RE = /already in progress|already running/i;

function isAlreadyRunningFailure(row: CliUpdateRowView): boolean {
	return row.state === "failed" && ALREADY_RUNNING_RE.test(row.reason ?? "");
}

function motionOff(): boolean {
	if (typeof window === "undefined") return true;
	if (document.documentElement.classList.contains("gui-motion-off")) return true;
	return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function copyText(text: string): void {
	void navigator.clipboard?.writeText(text).catch(() => {});
}

function formatElapsed(ms: number): string {
	const totalSec = Math.max(0, Math.floor(ms / 1_000));
	if (totalSec < 60) return `${totalSec}s`;
	const minutes = Math.floor(totalSec / 60);
	const seconds = totalSec % 60;
	return `${minutes}m ${seconds}s`;
}

function phaseLabel(row: CliUpdateRowView): string {
	if (row.state === "waiting") {
		return row.waitingFor
			? t("update.cliActionWaiting", { reason: row.waitingFor })
			: t("update.cliPhaseWaitingTurn");
	}
	if (row.phase === "waiting_turn") {
		return row.waitingFor
			? t("update.cliActionWaiting", { reason: row.waitingFor })
			: t("update.cliPhaseWaitingTurn");
	}
	if (row.phase === "draining") return t("update.cliPhaseDraining");
	if (row.phase === "verifying") return t("update.cliPhaseVerifying");
	return t("update.cliPhaseRunning");
}

function statusLine(row: CliUpdateRowView): string | null {
	if (row.state === "updating" || row.state === "waiting") {
		return row.lastLine || phaseLabel(row);
	}
	if (row.state === "updated") {
		return t("update.cliActionUpdated", { version: row.version ?? row.latest });
	}
	if (row.state === "failed") {
		if (isAlreadyRunningFailure(row)) return t("update.cliAlreadyInProgress");
		return row.reason ? `${t("update.cliActionFailed")}: ${row.reason}` : t("update.cliActionFailed");
	}
	return null;
}

/**
 * Floating CLI update toast mounted inside `.gui-toast-deck`.
 *
 * Uses the shared `FloatingNoticeCard` liquid-glass primitive (same wrapper/pane
 * split and 180ms exit motion as `UpdateToast`).
 * - Active updates stay closable (minimizing to background without cancelling)
 *   and automatically revive when reaching `updated` or `failed`.
 * - Single active updates expose live phase, elapsed duration, latest sanitized
 *   stdout/stderr line, and an expandable `<Reveal>` output tail.
 * - Multiple updates show queue progress (`Updating X of N CLIs`) with per-row
 *   status and "Update all".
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
	const [logOpen, setLogOpen] = useState(false);
	const [closing, setClosing] = useState(false);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const autoHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		if (!controller || !autoPoll) return;
		return controller.ensureBackgroundPolling();
	}, [controller, autoPoll]);

	useEffect(() => {
		return () => {
			if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
			if (autoHideTimerRef.current !== null) clearTimeout(autoHideTimerRef.current);
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
		};
	}, []);

	const rows = visibleCliUpdateRows(snap);
	const single = rows.length === 1 ? rows[0]! : null;
	const anyActive = rows.some(r => r.state === "waiting" || r.state === "updating");
	const rowSignature = rows.map(r => `${r.key}:${r.state}:${r.latest}:${r.version ?? ""}:${r.reason ?? ""}`).join("|");

	// Reset exit flag whenever the visible row set changes after a close.
	const prevSignatureRef = useRef(rowSignature);
	useEffect(() => {
		if (prevSignatureRef.current !== rowSignature) {
			prevSignatureRef.current = rowSignature;
			if (closeTimerRef.current !== null) {
				clearTimeout(closeTimerRef.current);
				closeTimerRef.current = null;
			}
			setClosing(false);
		}
	}, [rowSignature]);

	// 1s live elapsed clock while any update is waiting or running.
	useEffect(() => {
		if (!anyActive) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [anyActive]);

	const closeAnimated = useCallback((commit: () => void): void => {
		if (closeTimerRef.current !== null) return;
		if (motionOff()) {
			commit();
			return;
		}
		setClosing(true);
		closeTimerRef.current = setTimeout(() => {
			closeTimerRef.current = null;
			setClosing(false);
			commit();
		}, FLOATING_NOTICE_EXIT_MS);
	}, []);

	// Auto-hide a single completed update after 6s with the exit animation.
	useEffect(() => {
		if (autoHideTimerRef.current !== null) {
			clearTimeout(autoHideTimerRef.current);
			autoHideTimerRef.current = null;
		}
		if (!controller || !single || single.state !== "updated") return;
		autoHideTimerRef.current = setTimeout(() => {
			autoHideTimerRef.current = null;
			closeAnimated(() => controller.hideRows([single]));
		}, UPDATED_AUTO_HIDE_MS);
		return () => {
			if (autoHideTimerRef.current !== null) {
				clearTimeout(autoHideTimerRef.current);
				autoHideTimerRef.current = null;
			}
		};
	}, [controller, single, closeAnimated]);

	const copyCommand = useCallback((key: string, command: string): void => {
		copyText(command);
		setCopiedKey(key);
		if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
		copyTimerRef.current = setTimeout(() => {
			copyTimerRef.current = null;
			setCopiedKey(prev => (prev === key ? null : prev));
		}, COPIED_RESET_MS);
	}, []);

	if (!controller || rows.length === 0) return null;

	const dismissSingle = (row: CliUpdateRowView, skip: boolean): void => {
		closeAnimated(() => {
			if (skip) {
				controller.dismiss(row.key, row.latest);
				if (row.state !== "available") controller.hideRows([row]);
			} else if (row.state === "available") {
				controller.dismiss(row.key, row.latest);
			} else {
				controller.hideRows([row]);
			}
		});
	};

	const dismissAll = (): void => {
		closeAnimated(() => {
			const toHide: CliUpdateRowView[] = [];
			for (const row of rows) {
				if (row.state === "available") controller.dismiss(row.key, row.latest);
				else toHide.push(row);
			}
			if (toHide.length > 0) controller.hideRows(toHide);
		});
	};

	const runnableCount = rows.filter(r => !r.manual && r.state === "available").length;
	const settledCount = rows.filter(r => r.state === "updated" || r.state === "failed").length;
	const closeLabel = anyActive ? t("update.cliHideToBackground") : t("settings.close");

	if (single) {
		const isActive = single.state === "updating" || single.state === "waiting";
		const alreadyRunning = isAlreadyRunningFailure(single);
		const hasTail = Boolean(single.outputTail && single.outputTail.length > 0);
		const elapsedText = isActive && single.startedAt !== undefined ? formatElapsed(now - single.startedAt) : null;
		const isCopied = copiedKey === single.key;

		return (
			<FloatingNoticeCard
				className="gui-cli-update-toast"
				closing={closing}
				title={t("update.cliAvailableTitle", { name: single.name })}
				meta={`v${single.current} → v${single.latest}`}
				closeLabel={closeLabel}
				onClose={() => dismissSingle(single, false)}
				dataAttrs={{ "data-cli-update-toast": "" }}
			>
				{single.state === "available" ? (
					<div className="gui-update-toast-notes">{t("update.cliAvailableBody")}</div>
				) : null}

				{isActive ? (
					<>
						<div className="gui-update-toast-progress-meta">
							<span data-cli-update-phase="">{phaseLabel(single)}</span>
							{elapsedText !== null ? <span data-cli-update-elapsed="">{elapsedText}</span> : null}
						</div>
						<div className="gui-update-toast-progress">
							<div className="gui-update-toast-progress-bar gui-update-toast-progress-bar--indeterminate" />
						</div>
						<div
							className="gui-cli-update-live-log"
							data-cli-update-live-log=""
							title={single.lastLine ?? single.command}
						>
							<Loader2 size={12} className="gui-spin shrink-0" aria-hidden="true" />
							<code>{single.lastLine ?? `$ ${single.command}`}</code>
						</div>
						{hasTail ? (
							<>
								<button
									type="button"
									className="gui-cli-update-log-toggle"
									aria-expanded={logOpen}
									data-cli-update-log-toggle=""
									onClick={() => setLogOpen(v => !v)}
								>
									{logOpen ? (
										<ChevronDown size={12} aria-hidden="true" />
									) : (
										<ChevronRight size={12} aria-hidden="true" />
									)}
									<span>{logOpen ? t("update.cliHideOutput") : t("update.cliShowOutput")}</span>
								</button>
								<Reveal open={logOpen}>
									<pre className="gui-cli-update-log-box" data-cli-update-log-box="">
										{single.outputTail!.join("\n")}
									</pre>
								</Reveal>
							</>
						) : null}
					</>
				) : null}

				{single.state === "updated" ? (
					<div className="gui-update-toast-done">
						<Icon name="check" className="h-3.5 w-3.5" />
						<span>{t("update.cliActionUpdated", { version: single.version ?? single.latest })}</span>
					</div>
				) : null}

				{single.state === "failed" ? (
					<>
						<div
							className={alreadyRunning ? "gui-update-toast-notes" : "gui-update-toast-error"}
							title={single.reason}
						>
							{alreadyRunning
								? t("update.cliAlreadyInProgress")
								: single.reason
									? `${t("update.cliActionFailed")}: ${single.reason}`
									: t("update.cliActionFailed")}
						</div>
						{hasTail ? (
							<>
								<button
									type="button"
									className="gui-cli-update-log-toggle"
									aria-expanded={logOpen}
									data-cli-update-log-toggle=""
									onClick={() => setLogOpen(v => !v)}
								>
									{logOpen ? (
										<ChevronDown size={12} aria-hidden="true" />
									) : (
										<ChevronRight size={12} aria-hidden="true" />
									)}
									<span>{logOpen ? t("update.cliHideOutput") : t("update.cliShowOutput")}</span>
								</button>
								<Reveal open={logOpen}>
									<pre className="gui-cli-update-log-box" data-cli-update-log-box="">
										{single.outputTail!.join("\n")}
									</pre>
								</Reveal>
							</>
						) : null}
					</>
				) : null}

				{single.state === "available" || single.state === "failed" ? (
					<div className="gui-update-toast-actions">
						{alreadyRunning ? (
							<Button
								size="xs"
								variant="primary"
								data-cli-update-recheck={single.key}
								onClick={() => void controller.load({ fresh: true })}
							>
								{t("update.cliActionRecheck")}
							</Button>
						) : null}
						{single.manual ? (
							<Button
								size="xs"
								variant="secondary"
								data-cli-update-copy={single.key}
								onClick={() => copyCommand(single.key, single.command)}
							>
								{isCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
								<span>{isCopied ? t("update.cliCopiedCommand") : t("update.cliManualHint")}</span>
							</Button>
						) : (
							<Button
								size="xs"
								variant={alreadyRunning ? "secondary" : "primary"}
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
								onClick={() => copyCommand(single.key, single.command)}
							>
								{isCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
								<span>{isCopied ? t("update.cliCopiedCommand") : t("update.cliManualHint")}</span>
							</Button>
						) : null}
						<Button
							size="xs"
							variant="ghost"
							data-cli-update-skip={single.key}
							onClick={() => dismissSingle(single, true)}
						>
							{t("update.cliSkipVersion")}
						</Button>
					</div>
				) : null}
			</FloatingNoticeCard>
		);
	}

	const multiTitle = anyActive
		? t("update.cliMultiUpdatingTitle", {
				current: Math.min(settledCount + 1, rows.length),
				total: rows.length,
			})
		: t("update.cliMultiTitle", { count: rows.length });

	return (
		<FloatingNoticeCard
			className="gui-cli-update-toast"
			closing={closing}
			title={multiTitle}
			meta={rows.map(r => r.name).join(" · ")}
			closeLabel={closeLabel}
			onClose={dismissAll}
			dataAttrs={{ "data-cli-update-toast": "" }}
		>
			<div className="gui-update-toast-notes">{t("update.cliMultiBody")}</div>
			<div className="gui-update-toast-actions">
				{runnableCount > 0 ? (
					<Button size="xs" variant="primary" data-cli-update-all="" onClick={() => void controller.startAll()}>
						{t("update.cliActionUpdateAll")}
					</Button>
				) : null}
				<Button size="xs" variant="ghost" data-cli-update-toggle="" onClick={() => setExpanded(v => !v)}>
					{expanded ? t("update.cliCollapseList") : t("update.cliExpandList")}
				</Button>
			</div>
			<Reveal open={expanded}>
				<ul className="gui-cli-update-list" data-cli-update-list="">
					{rows.map(row => {
						const itemLine = statusLine(row);
						return (
							<li key={row.key} className="gui-cli-update-item" data-cli-update-item={row.key}>
								<div className="gui-cli-update-item-info">
									<span className="gui-cli-update-item-name">{row.name}</span>
									<span className="gui-cli-update-item-ver">
										v{row.current} → v{row.latest}
									</span>
									{itemLine ? <span className="gui-cli-update-item-status">{itemLine}</span> : null}
								</div>
								<div className="gui-cli-update-item-actions">
									{row.state === "updating" || row.state === "waiting" ? (
										<span className="gui-cli-update-item-busy" aria-label={phaseLabel(row)}>
											{row.state === "waiting" ? (
												"…"
											) : (
												<Loader2 size={13} className="gui-spin" aria-hidden="true" />
											)}
										</span>
									) : row.state === "updated" ? (
										<Icon name="check" className="h-3.5 w-3.5" />
									) : row.manual ? (
										<Button
											size="xs"
											variant="secondary"
											data-cli-update-copy={row.key}
											onClick={() => copyCommand(row.key, row.command)}
										>
											{copiedKey === row.key ? t("update.cliCopiedCommand") : t("update.cliManualHint")}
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
						);
					})}
				</ul>
			</Reveal>
		</FloatingNoticeCard>
	);
}
