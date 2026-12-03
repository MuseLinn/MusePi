/**
 * The shared look picker: a face grid, two rows of circular colour dots, and
 * a compact shuffle (and optional reset) action.
 *
 * The create dialog, the settings form and the right-hand appearance editor
 * all ask the same question — which face, which tint — so they share this
 * control instead of drawing three slightly different palettes. The colour
 * dots are circles with a crisp outer ring on the selected one; a square
 * native colour input is not used here.
 *
 * Actions that MusePi cannot honour (upload, a photo library) are not offered.
 */
import { t, tLoose } from "@musepi/client-core";
import type { ReactNode } from "react";
import { AVATAR_PRESETS } from "../../components/avatar-presets";
import { BOT_TINTS, sameTint } from "../../lib/bot-tints";

export function BotAppearancePicker({
	preset,
	seed,
	color,
	onPickPreset,
	onPickColor,
	onRandom,
	onReset,
	onDone,
}: {
	preset?: string;
	seed: string;
	/** The tint currently shown — a picked value, or the name-derived one. */
	color: string;
	onPickPreset(id: string): void;
	onPickColor(hex: string): void;
	onRandom(): void;
	onReset?(): void;
	onDone?(): void;
}): ReactNode {
	return (
		<div className="gui-bot-look" data-bot-look="">
			<div className="gui-bot-look-faces" role="radiogroup" aria-label={t("agents.botsAvatar")}>
				{AVATAR_PRESETS.map(option => {
					const selected = preset === option.id;
					return (
						<button
							key={option.id}
							type="button"
							role="radio"
							aria-checked={selected}
							aria-label={tLoose(option.labelKey)}
							data-bot-face-id={option.id}
							className={`gui-bot-look-face${selected ? " gui-bot-look-face--active" : ""}`}
							onClick={() => onPickPreset(option.id)}
						>
							<span className="gui-bot-look-face-stage" aria-hidden="true">
								{option.render("listening", 32, seed)}
							</span>
						</button>
					);
				})}
			</div>
			<div className="gui-bot-colors" role="radiogroup" aria-label={t("agents.botsColor")}>
				{BOT_TINTS.map(tint => {
					const selected = sameTint(color, tint);
					return (
						<button
							key={tint}
							type="button"
							role="radio"
							aria-checked={selected}
							aria-pressed={selected}
							aria-label={tint}
							data-bot-tint={tint}
							className={`gui-bot-color${selected ? " gui-bot-color--active" : ""}`}
							onClick={() => onPickColor(tint)}
						>
							<span style={{ background: tint }} />
						</button>
					);
				})}
			</div>
			<div className="gui-bot-look-actions">
				<button type="button" className="gui-btn gui-btn--small" data-bot-look-random="" onClick={onRandom}>
					{t("agents.botsLookRandom")}
				</button>
				{onReset ? (
					<button type="button" className="gui-btn gui-btn--small" data-bot-look-reset="" onClick={onReset}>
						{t("agents.botsLookReset")}
					</button>
				) : null}
				{onDone ? (
					<button type="button" className="gui-btn gui-btn--small" data-bot-look-done="" onClick={onDone}>
						{t("agents.botsLookDone")}
					</button>
				) : null}
			</div>
		</div>
	);
}
