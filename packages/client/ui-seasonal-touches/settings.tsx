import { Segmented, type SegmentedOption, t } from "@musepi/client-core";
import type { ReactNode } from "react";
import { Reveal } from "@musepi/client-ui-primitives";
import {
	type SeasonalMode,
	useSeasonalTouches,
	writeSeasonalEnabled,
	writeSeasonalMode,
} from "@musepi/client-ui-primitives";

const SEASONAL_MODE_SEGMENTS: SegmentedOption<SeasonalMode>[] = [
	{ value: "auto", label: t("general.auto") },
	{ value: "spring", label: t("settings.seasonSpring") },
	{ value: "summer", label: t("settings.seasonSummer") },
	{ value: "autumn", label: t("settings.seasonAutumn") },
	{ value: "winter", label: t("settings.seasonWinter") },
];

/**
 * The `settings.item.appearance.seasonal` seat occupant: one enable switch plus,
 * while enabled, the season picker.
 *
 * This is the ONLY implementation of the row. The appearance page renders the
 * slot without a fallback, because in this architecture the default UI is itself
 * a plugin — a hardcoded copy beside it would be a second implementation of one
 * setting, free to drift. `SlotComponentHost` therefore draws nothing when no
 * contribution exists, which is the correct empty state: the row belongs to the
 * plugin that owns the seasonal skin.
 */
export default function SeasonalTouchesSettings(): ReactNode {
	const seasonal = useSeasonalTouches();
	return (
		<>
			<div className="gui-settings-row">
				<div className="flex-1">
					<div className="gui-settings-row-label">{t("settings.seasonalTouches")}</div>
					<div className="gui-settings-row-desc">{t("settings.seasonalTouchesDesc")}</div>
				</div>
				<button
					type="button"
					role="switch"
					aria-checked={seasonal.enabled}
					className={`gui-toggle${seasonal.enabled ? " gui-toggle--on" : ""}`}
					onClick={() => writeSeasonalEnabled(!seasonal.enabled)}
					aria-label={t("settings.seasonalTouches")}
				>
					<span className="gui-toggle-knob" />
				</button>
			</div>
			<Reveal open={seasonal.enabled}>
				<div className="gui-settings-field">
					<div className="gui-settings-field-label">{t("settings.seasonalMode")}</div>
					<div className="gui-settings-field-hint">{t("settings.seasonalModeDesc")}</div>
					<div className="gui-settings-field-control">
						<Segmented
							ariaLabel={t("settings.seasonalMode")}
							value={seasonal.mode}
							options={SEASONAL_MODE_SEGMENTS}
							onChange={writeSeasonalMode}
						/>
					</div>
				</div>
			</Reveal>
		</>
	);
}
