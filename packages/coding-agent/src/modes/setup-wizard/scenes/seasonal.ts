import { routeSelectListMouse, type SelectItem, SelectList, type SgrMouseEvent } from "@musepi/pi-tui";
import { t } from "../../../i18n/index.js";
import { DEFAULT_SEASON_PERIODS, resolveSeason } from "../../../render/theme/seasonal";
import { applySeason, getSelectListTheme, theme } from "../../../render/theme/theme";
import type { SetupScene, SetupSceneController, SetupSceneHost } from "./types";

/**
 * Seasonal theming step.
 *
 * Unlike the display-mode step this one is gated by `shouldRun`: the feature is
 * only meaningful while a holiday window is in season, so showing the row in
 * July would be a switch that does nothing. Out of season the step is skipped
 * entirely and the rest of onboarding is unchanged.
 *
 * The step previews the skin before committing, so "on" can be judged from the
 * same screen that offers it — the palette, spinner and art all change live,
 * which is the only honest way to ask whether someone wants them.
 */
class SeasonalSceneController implements SetupSceneController {
	title = t("setup.seasonalThemes");
	subtitle = t("setup.seasonalThisWeek");
	#selectList: SelectList;
	#committing = false;
	/** Render line where the select list begins. */
	#listRowStart = 0;

	constructor(private readonly host: SetupSceneHost) {
		// Evaluated at mount so the locale is resolved when the scene opens.
		const period = DEFAULT_SEASON_PERIODS.join(t("setup.seasonalPeriodJoin"));
		const items: readonly SelectItem[] = [
			{
				value: "on",
				label: `1  ${t("setup.seasonalOn")}`,
				description: t("setup.seasonalOnDesc", period),
			},
			{
				value: "off",
				label: `2  ${t("setup.seasonalOff")}`,
				description: t("setup.seasonalOffDesc"),
			},
		];
		this.#selectList = new SelectList(items, items.length, getSelectListTheme());
		const enabled = host.ctx.settings.get("startup.seasonalThemes");
		this.#selectList.setSelectedIndex(enabled ? 0 : 1);
		this.#selectList.onSelectionChange = item => this.#preview(item.value === "on");
		this.#selectList.onSelect = item => {
			void this.#commit(item.value === "on");
		};
		this.#selectList.onCancel = () => this.#restore();
	}

	invalidate(): void {
		this.#selectList.invalidate();
	}

	handleInput(data: string): void {
		if (this.#committing) return;
		const quickIndex = data >= "1" && data <= "2" ? Number(data) - 1 : -1;
		if (quickIndex >= 0) {
			this.#selectList.setSelectedIndex(quickIndex);
			this.#selectList.handleInput("\r");
			return;
		}
		this.#selectList.handleInput(data);
	}

	/** Wheel moves the highlight (live preview); hover lights the row under the pointer; click confirms it. */
	routeMouse(event: SgrMouseEvent, line: number, _col: number): void {
		if (this.#committing) return;
		routeSelectListMouse(this.#selectList, event, line - this.#listRowStart);
	}

	render(width: number): readonly string[] {
		const lines = [theme.fg("muted", t("setup.seasonalExplain")), theme.fg("dim", t("setup.seasonalEscKeeps")), ""];
		this.#listRowStart = lines.length;
		lines.push(...this.#selectList.render(width));
		return lines;
	}

	/**
	 * Apply the skin without persisting it, so the highlighted row is what you
	 * see. Previewing is what makes the choice reviewable at all.
	 */
	#preview(enabled: boolean): void {
		void applySeason(enabled ? resolveSeason(new Date()) : undefined).then(() => {
			if (this.#committing) return;
			this.host.ctx.ui.invalidate();
			this.host.requestRender();
		});
	}

	#restore(): void {
		const enabled = this.host.ctx.settings.get("startup.seasonalThemes");
		this.#preview(enabled);
		this.host.finish("skipped");
	}

	async #commit(enabled: boolean): Promise<void> {
		if (this.#committing) return;
		this.#committing = true;
		this.host.ctx.settings.set("startup.seasonalThemes", enabled);
		await applySeason(enabled ? resolveSeason(new Date()) : undefined);
		this.host.ctx.ui.invalidate();
		this.host.finish("done");
	}
}

/**
 * `minVersion: 2` re-offers the step to anyone whose stored setup version is
 * still 1, matching the display-mode step introduced alongside it.
 */
export const seasonalSetupScene: SetupScene = {
	id: "seasonal",
	get title() {
		return t("setup.seasonalThemes");
	},
	// Out of season there is nothing to turn on, so the panel is not shown at
	// all. `shouldRun` is consulted per launch, which also means a window that
	// opens later will offer it on the next start instead of never.
	shouldRun: () => resolveSeason(new Date()) !== undefined,
	minVersion: 2,
	mount: host => new SeasonalSceneController(host),
};
