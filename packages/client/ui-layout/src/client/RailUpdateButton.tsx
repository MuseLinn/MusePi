import { t, useLocale } from "@musepi/client-core";
import {
	getUpdateState,
	onUpdateAvailable,
	onUpdateState,
	type UpdateCheckResult,
	type UpdaterState,
} from "@musepi/client-core/src/lib/electron";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useState } from "react";

const RING_RADIUS = 10.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const ACTIVE_STATUSES = new Set<UpdaterState["status"]>([
	"available",
	"preparing",
	"downloading",
	"verifying",
	"downloaded",
	"error",
]);

const SKIPPED_VERSION_KEY = "musepi-update-skip-version";

function isSkippedVersion(version: string): boolean {
	if (!version) return false;
	try {
		return localStorage.getItem(SKIPPED_VERSION_KEY) === version;
	} catch {
		return false;
	}
}

/**
 * Left-rail update button with an outer circular SVG progress ring.
 * Only renders while an update is available, in progress, ready to restart,
 * or errored; clicking opens the shared UpdateDialog (`musepi-open-update`).
 */
export function RailUpdateButton(): ReactNode {
	useLocale();
	const [state, setState] = useState<UpdaterState | null>(null);
	const [notice, setNotice] = useState<UpdateCheckResult | null>(null);

	useEffect(() => {
		let cancelled = false;
		void getUpdateState().then(s => {
			if (!cancelled && s) setState(s);
		});
		const unsubState = onUpdateState(setState);
		const unsubNotice = onUpdateAvailable(result => {
			if (result?.latest) setNotice(result);
		});
		return () => {
			cancelled = true;
			unsubState();
			unsubNotice();
		};
	}, []);

	const rawStatus = state?.status ?? "idle";
	const status: UpdaterState["status"] =
		rawStatus !== "idle" && rawStatus !== "checking" ? rawStatus : notice?.latest ? "available" : rawStatus;

	if (!ACTIVE_STATUSES.has(status)) return null;

	const version = state?.version ?? notice?.latest ?? "";
	if (status === "available" && isSkippedVersion(version)) return null;
	const rawPercent = state?.progress?.percent ?? 0;
	const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
	const isSpinning = status === "preparing" || status === "verifying";
	const isDownloading = status === "downloading";
	const isDownloaded = status === "downloaded";
	const isError = status === "error";

	const label = isDownloaded
		? version
			? t("update.restartToVersion", { version })
			: t("update.updateReadyTitle")
		: isDownloading
			? t("update.downloadingPercent", { percent })
			: status === "preparing"
				? t("update.preparingUpdate")
				: status === "verifying"
					? t("update.verifyingUpdate")
					: isError
						? t("update.updateFailedTitleDownload")
						: version
							? t("update.updateAvailableTo", { version })
							: t("update.manualTitle");

	const arcDashArray = isSpinning
		? `${(RING_CIRCUMFERENCE * 0.3).toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`
		: `${RING_CIRCUMFERENCE.toFixed(2)}`;
	const arcDashOffset = isSpinning
		? 0
		: isDownloading
			? RING_CIRCUMFERENCE * (1 - Math.max(4, percent) / 100)
			: isDownloaded || isError
				? 0
				: RING_CIRCUMFERENCE;

	const showArc = isSpinning || isDownloading || isDownloaded || isError;

	return (
		<button
			type="button"
			className={`gui-rail-btn gui-rail-update-btn gui-rail-update-btn--${status}`}
			data-rail-action="update-status"
			data-update-status={status}
			title={label}
			aria-label={label}
			onClick={() => window.dispatchEvent(new CustomEvent("musepi-open-update"))}
		>
			<span className="gui-rail-update-ring-wrap" aria-hidden="true">
				<svg
					className={`gui-rail-update-ring${isSpinning ? " gui-rail-update-ring--spin" : ""}`}
					viewBox="0 0 24 24"
					width="22"
					height="22"
				>
					<circle className="gui-rail-update-ring-track" cx="12" cy="12" r={RING_RADIUS} />
					{showArc && (
						<circle
							className="gui-rail-update-ring-arc"
							cx="12"
							cy="12"
							r={RING_RADIUS}
							strokeDasharray={arcDashArray}
							strokeDashoffset={arcDashOffset}
						/>
					)}
				</svg>
				<Icon name={isDownloaded ? "check" : "download"} className="gui-rail-update-glyph" />
				{status === "available" && <span className="gui-rail-update-dot" />}
			</span>
			<span className="gui-rail-label">{label}</span>
		</button>
	);
}
