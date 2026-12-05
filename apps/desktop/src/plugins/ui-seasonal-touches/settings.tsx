import { Segmented, type SegmentedOption, t } from "@musepi/client-core";
import type { ReactNode } from "react";
import { Reveal } from "../../components/Reveal";
import {
	type SeasonalMode,
	useSeasonalTouches,
	writeSeasonalEnabled,
	writeSeasonalMode,
} from "../../lib/seasonal-touches";

const SEASONAL_MODE_SEGMENTS: SegmentedOption<SeasonalMode>[] = [
	{ value: "auto", label: t("general.auto") },
	{ value: "spring", label: t("settings.seasonSpring") },
	{ value: "summer", label: t("settings.seasonSummer") },
	{ value: "autumn", label: t("settings.seasonAutumn") },
	{ value: "winter", label: t("settings.seasonWinter") },
];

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
