/**
 * The shared look picker: a compact family strip, a subordinate style grid
 * only when that family has variants, then a quiet row of colour dots, and a
 * compact shuffle (and optional reset) action.
 *
 * The create dialog, the settings form and the right-hand appearance editor
 * all ask the same question — which face, which tint — so they share this
 * control instead of drawing three slightly different palettes. Colour is
 * painted into the art itself (the brand orb's ink, the companion shell, Aora's body), never as a
 * square frame around it. A square native colour input is not used here.
 *
 * Actions that MusePi cannot honour (upload, a photo library) are not offered.
 */
import { t, tLoose } from "@musepi/client-core";
import type { ReactNode } from "react";
import { AVATAR_PRESETS } from "../../components/avatar-presets";
import { BOT_TINTS, sameTint, stylesForFamily } from "../../lib/bot-tints";

export function BotAppearancePicker({
	preset,
	style,
	seed,
	color,
	onPickPreset,
	onPickStyle,
	onPickColor,
	onRandom,
	onReset,
	onDone,
}: {
	preset?: string;
	/** Concrete style (Aora body or r22 companion body), when that family has a grid. */
	style?: string;
	seed: string;
	/** The tint currently shown — a picked value, or the name-derived one. */
	color: string;
	onPickPreset(id: string): void;
	onPickStyle?(id: string): void;
	onPickColor(hex: string): void;
	onRandom(): void;
	onReset?(): void;
	onDone?(): void;
}): ReactNode {
	const familyStyles = stylesForFamily(preset);
	// Only the selected family should receive the concrete style: an Aora
	// "heart" must not be handed to the pet tile, and a pet "capsule" must
	// not be handed to Aora.
	const familyLook = (id: string) => ({
		...(color ? { tint: color } : {}),
		...(id === preset && style ? { style } : {}),
	});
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
								{option.render("listening", 28, seed, familyLook(option.id))}
							</span>
						</button>
					);
				})}
			</div>
			{familyStyles && onPickStyle ? (
				<div
					className="gui-bot-look-styles"
					role="radiogroup"
					aria-label={preset === "pet" ? tLoose("avatar pet") : tLoose("avatar aora")}
				>
					{familyStyles.map(shape => {
						const selected = (style ?? (preset === "pet" ? "sphere" : "")) === shape;
						return (
							<button
								key={shape}
								type="button"
								role="radio"
								aria-checked={selected}
								aria-label={shape}
								{...(preset === "aora" ? { "data-bot-aora-shape": shape } : { "data-bot-pet-body": shape })}
								className={`gui-bot-look-style${selected ? " gui-bot-look-style--active" : ""}`}
								onClick={() => onPickStyle(shape)}
							>
								<span className="gui-bot-look-style-stage" aria-hidden="true">
									{AVATAR_PRESETS.find(option => option.id === preset)?.render("listening", 22, seed, {
										tint: color,
										style: shape,
									})}
								</span>
							</button>
						);
					})}
				</div>
			) : null}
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
