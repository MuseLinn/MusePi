import { routeSelectListMouse, type SelectItem, SelectList, type SgrMouseEvent } from "@musepi/pi-tui";
import { t } from "../../../i18n/index.js";
import { getSelectListTheme, theme } from "../../../render/theme/theme";
import type { SetupScene, SetupSceneController, SetupSceneHost } from "./types";

/**
 * Display-mode step: inline (the terminal's own scrollback) versus fullscreen
 * (the vim/less idiom, scrolled by the app).
 *
 * It exists as its own step with `minVersion: 2` because the mode shipped after
 * the first setup version: raising the version is the only thing that re-opens
 * a completed wizard, so without it an existing user would never be told the
 * option exists. The default here is fullscreen — the mode is what the feature
 * was built for — while the settings row stays off by default so an untouched
 * config never silently changes how someone's terminal behaves.
 *
 * The choice applies immediately (`setFullscreenSession`), so the rest of the
 * wizard is already on the buffer the user picked. That is deliberate: the
 * wizard itself holds the alternate screen, so switching modes mid-flow would
 * otherwise be invisible until the next launch.
 */
class DisplayModeSceneController implements SetupSceneController {
	title = t("setup.chooseDisplayMode");
	subtitle = t("setup.pickHowSessionScrolls");
	#selectList: SelectList;
	#committing = false;
	/** Render line where the select list begins. */
	#listRowStart = 0;

	constructor(private readonly host: SetupSceneHost) {
		// Evaluated at mount so the locale is resolved when the scene opens.
		const items: readonly SelectItem[] = [
			{
				value: "fullscreen",
				label: `1  ${t("setup.displayFullscreen")}`,
				description: t("setup.displayFullscreenDesc"),
			},
			{
				value: "inline",
				label: `2  ${t("setup.displayInline")}`,
				description: t("setup.displayInlineDesc"),
			},
		];
		this.#selectList = new SelectList(items, items.length, getSelectListTheme());
		const current = host.ctx.settings.get("tui.fullscreen");
		this.#selectList.setSelectedIndex(current ? 0 : 1);
		this.#selectList.onSelect = item => {
			void this.#commit(item.value);
		};
		this.#selectList.onCancel = () => this.host.finish("skipped");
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

	/** Wheel moves the highlight; hover lights the row under the pointer; click confirms it. */
	routeMouse(event: SgrMouseEvent, line: number, _col: number): void {
		if (this.#committing) return;
		routeSelectListMouse(this.#selectList, event, line - this.#listRowStart);
	}

	render(width: number): readonly string[] {
		const lines = [theme.fg("muted", t("setup.displayModeExplain")), theme.fg("dim", t("setup.escKeepsCurrent")), ""];
		this.#listRowStart = lines.length;
		lines.push(...this.#selectList.render(width));
		return lines;
	}

	async #commit(value: string): Promise<void> {
		if (this.#committing) return;
		this.#committing = true;
		const fullscreen = value === "fullscreen";
		this.host.ctx.settings.set("tui.fullscreen", fullscreen);
		this.host.ctx.ui.setFullscreenSession(fullscreen);
		this.host.ctx.ui.invalidate();
		this.host.finish("done");
	}
}

export const displayModeSetupScene: SetupScene = {
	id: "display-mode",
	get title() {
		return t("setup.chooseDisplayMode");
	},
	// Version 2: the option did not exist when the first wizard version shipped,
	// so this scene re-runs for anyone whose stored version is still 1.
	minVersion: 2,
	mount: host => new DisplayModeSceneController(host),
};
