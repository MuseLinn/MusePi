/**
 * Session mode toggles (TUI /fast /computer /vision /prewalk parity): a
 * compact popover in the composer action row. Data comes from the 10s
 * session.modes poll (useModeToggles); each control mutates through the
 * daemon RPC and merges the response back immediately. RPC failures keep
 * the last known state (fail silent).
 */

import type { RpcClient } from "@musepi/client-core";
import { Segmented, type SegmentedOption } from "@musepi/client-core";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { useModeToggles } from "@musepi/client-ui-composer/src/composer/use-mode-toggles";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";
import { useState } from "react";

export function SessionModeTogglesContent({
	rpc,
	sessionId,
	onBack,
}: {
	rpc: RpcClient;
	sessionId: string;
	/** Optional back button when embedded inside the `+` attach sub-picker. */
	onBack?(): void;
}): ReactNode {
	const { state, toggleFast, toggleComputer, setVision, armPrewalk } = useModeToggles(rpc, sessionId);
	const fastOn = state.fastModeEnabled;
	const fastInactive = fastOn && !state.fastModeActive;
	const computerOn = state.computerEnabled;
	const visionMode = state.vision.mode;
	const prewalkArmed = state.prewalk.enabled;
	// Built in render (not module scope) so a locale switch re-labels them.
	const visionSegments: SegmentedOption<typeof visionMode>[] = [
		{ value: "auto", label: t("tools.visionAuto") },
		{ value: "on", label: t("tools.visionOn") },
		{ value: "off", label: t("tools.visionOff") },
	];
	return (
		<div className="gui-mode-toggle-popover" role="dialog" aria-label={t("tools.modeToggles")}>
			{onBack ? (
				<div className="gui-mode-toggle-header">
					<button type="button" className="gui-mode-toggle-back" onClick={onBack}>
						<Icon name="arrow-left-s" className="h-3.5 w-3.5" />
						<span>{t("tools.modeToggles")}</span>
					</button>
				</div>
			) : null}
			{/* Computer tool switch (global default: enabled; per-session override). */}
			<div className="gui-mode-toggle-row">
				<span className="gui-mode-toggle-label">
					<Icon name="computer" className="h-3.5 w-3.5" />
					{t("tools.computerTool")}
				</span>
				<Switch
					checked={computerOn}
					onChange={() => toggleComputer()}
					ariaLabel={t("tools.computerTool")}
					size="sm"
				/>
			</div>
			{/* Vision delegation mode: segmented auto/on/off. */}
			<div className="gui-mode-toggle-row">
				<span className="gui-mode-toggle-label">
					<Icon name="eye" className="h-3.5 w-3.5" />
					{t("tools.visionMode")}
				</span>
				<Segmented
					className="gui-seg--compact"
					ariaLabel={t("tools.visionMode")}
					value={visionMode}
					options={visionSegments}
					onChange={setVision}
				/>
			</div>
			{/* Fast priority tier switch: model/provider-specific; when enabled
			 * but the active model does not realize it (fastModeActive false)
			 * show a muted note. */}
			<div className="gui-mode-toggle-row">
				<span className="gui-mode-toggle-label">
					<Icon name="pulse" className="h-3.5 w-3.5" />
					{t("tools.fastMode")}
				</span>
				<Switch checked={fastOn} onChange={() => toggleFast()} ariaLabel={t("tools.fastMode")} size="sm" />
			</div>
			{fastInactive ? <div className="gui-mode-toggle-note">{t("tools.fastModeUnavailable")}</div> : null}
			{/* Prewalk: one-shot arm (strong model plans → switches to @smol on first edit). */}
			<div className="gui-mode-toggle-row">
				<span className="gui-mode-toggle-label">
					<Icon name="brain-ai-3" className="h-3.5 w-3.5" />
					{t("tools.prewalk")}
				</span>
				<button
					type="button"
					className={`gui-mode-toggle-arm${prewalkArmed ? " gui-mode-toggle-arm--armed" : ""}`}
					onClick={armPrewalk}
					aria-pressed={prewalkArmed}
				>
					{prewalkArmed ? <Icon name="check" className="h-3 w-3" /> : null}
					{t(prewalkArmed ? "tools.prewalkArmed" : "tools.prewalk")}
				</button>
			</div>
		</div>
	);
}

export function SessionModeToggles({ rpc, sessionId }: { rpc: RpcClient; sessionId: string }): ReactNode {
	const [open, setOpen] = useState(false);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen);
	return (
		<div ref={anchorRef} className="gui-mode-toggles">
			<button
				type="button"
				className={`gui-composer-ico${open ? " gui-composer-ico--active" : ""}`}
				title={t("tools.modeToggles")}
				aria-label={t("tools.modeToggles")}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
			>
				<Icon name="equalizer-2" className="h-3.5 w-3.5" />
			</button>
			{renderMenu(<SessionModeTogglesContent rpc={rpc} sessionId={sessionId} />)}
		</div>
	);
}
