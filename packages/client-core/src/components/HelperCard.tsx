import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { CREDENTIAL_CARD_STYLE } from "./credential-card-shared";

/** Lifecycle states of a bot's background helper. */
export type HelperStatus = "running" | "completed" | "failed" | "stopped";

/**
 * One background helper as the host renders it in the parent conversation.
 * The host owns the lifecycle: it pushes live progress while the helper runs
 * and swaps in the final result / failure / stop state when the run settles.
 */
export interface HelperCardData {
	helperId: string;
	name: string;
	task: string;
	status: HelperStatus;
	progress?: string;
	result?: string;
}

function statusLabel(status: HelperStatus): string {
	switch (status) {
		case "running":
			return t("tools.helperRunning");
		case "completed":
			return t("tools.helperCompleted");
		case "failed":
			return t("tools.helperFailed");
		case "stopped":
			return t("tools.helperStopped");
	}
}

function statusIcon(status: HelperStatus): "loader" | "check" | "alert" | "stop" {
	switch (status) {
		case "running":
			return "loader";
		case "completed":
			return "check";
		case "failed":
			return "alert";
		case "stopped":
			return "stop";
	}
}

/**
 * Inline card for a bot's background helper (`run_subagent`, W515).
 *
 * Folded by default: a native toggle button holds the robot tile, the helper
 * name, a status pill (icon + text; running adds a gentle pulse that stops
 * under reduced motion) and a chevron, with one truncated task line beneath.
 * Opening it shows the full task with preserved line breaks plus the live
 * progress, or the completed result, failure text or stopped note; long
 * blocks wrap anywhere and scroll vertically inside a bounded height.
 *
 * A running helper with an `onStop` callback gets one quiet "Stop helper"
 * button (disabled and reading "Stopping…" while stopping, error shown in
 * role="alert" without changing the running status, retry allowed). Enter is
 * never bound to stop, and a new helperId resets the folded state, stopping
 * flag and error. Status and content follow the props on every render.
 */
export function HelperCard({
	helper,
	onStop,
}: {
	helper: HelperCardData;
	/** Present while running and stoppable; absent otherwise. */
	onStop?: () => Promise<void>;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [stopping, setStopping] = useState(false);
	const [error, setError] = useState("");
	const busyRef = useRef(false);
	const helperIdRef = useRef(helper.helperId);
	helperIdRef.current = helper.helperId;
	const detailId = useId();

	// A different helper starts folded with no stale error or stopping flag.
	// Same-helper status updates (runner completion, failure, stop) keep the
	// reader's open state intact.
	useEffect(() => {
		busyRef.current = false;
		setOpen(false);
		setStopping(false);
		setError("");
	}, [helper.helperId]);

	const running = helper.status === "running";
	const task = helper.task;
	const progress = helper.progress?.trim() ?? "";
	const result = helper.result?.trim() ?? "";

	const stop = async (): Promise<void> => {
		if (!onStop || busyRef.current) return;
		busyRef.current = true;
		setStopping(true);
		setError("");
		const forId = helper.helperId;
		try {
			await onStop();
			// Success keeps the button disabled ("Stopping…") until the host
			// pushes the helper's stopped status through props.
		} catch (err) {
			if (helperIdRef.current !== forId) return;
			// The helper itself is still running: only the stop attempt failed.
			busyRef.current = false;
			setStopping(false);
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<div
			className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-cred-card gui-helper-card"
			style={CREDENTIAL_CARD_STYLE}
			data-helper-status={helper.status}
		>
			<button
				type="button"
				className="gui-helper-toggle"
				aria-expanded={open}
				aria-controls={open ? detailId : undefined}
				onClick={() => setOpen(current => !current)}
			>
				<span className="gui-cred-head">
					<span className="gui-cred-tile" aria-hidden="true">
						<Icon name="robot" className="h-4 w-4" />
					</span>
					<span className="gui-cred-heading">
						<span className="gui-cred-title gui-helper-name">{helper.name}</span>
					</span>
					<span className={`gui-helper-status gui-helper-status--${helper.status}`}>
						<Icon name={statusIcon(helper.status)} className="gui-helper-status-icon" />
						<span className="gui-helper-status-text">{statusLabel(helper.status)}</span>
					</span>
					<Icon
						name="arrow-down-s"
						className={`gui-ask-card-chevron gui-helper-chevron${open ? " gui-ask-card-chevron--open" : ""}`}
					/>
				</span>
				{open ? null : <span className="gui-helper-summary">{task}</span>}
			</button>
			{open ? (
				<div id={detailId} className="gui-helper-body">
					<div className="gui-helper-section">
						<span className="gui-helper-label">{t("tools.helperTaskLabel")}</span>
						<p className="gui-helper-text gui-helper-task">{task}</p>
					</div>
					{running && progress ? (
						<div className="gui-helper-section">
							<span className="gui-helper-label">{t("tools.helperProgressLabel")}</span>
							<p className="gui-helper-text gui-helper-progress">{progress}</p>
						</div>
					) : null}
					{helper.status === "completed" && result ? (
						<div className="gui-helper-section">
							<span className="gui-helper-label">{t("tools.helperResultLabel")}</span>
							<p className="gui-helper-text gui-helper-result">{result}</p>
						</div>
					) : null}
					{helper.status === "failed" ? (
						<div className="gui-helper-section">
							<span className="gui-helper-label">{t("tools.helperErrorLabel")}</span>
							{result ? (
								<p className="gui-helper-text gui-helper-result">{result}</p>
							) : (
								<p className="gui-helper-fallback">{t("tools.helperFailedFallback")}</p>
							)}
						</div>
					) : null}
					{helper.status === "stopped" ? <p className="gui-helper-note">{t("tools.helperStoppedNote")}</p> : null}
				</div>
			) : null}
			{running && onStop ? (
				<div className="gui-helper-stoprow">
					<button
						type="button"
						className="gui-btn gui-btn-quiet gui-cred-cancel gui-helper-stop"
						disabled={stopping}
						onClick={() => void stop()}
					>
						{stopping ? t("tools.helperStopping") : t("tools.helperStop")}
					</button>
				</div>
			) : null}
			{running && onStop && error ? (
				<p className="gui-error gui-cred-error gui-helper-error" role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}
