/**
 * The shared look picker: a compact family strip, a subordinate style grid
 * only when that family has variants, then a quiet grid of colour dots with
 * circular Random and palette controls stacked on the right. Reset and Done,
 * when present, stay as a small action row; they are not colour actions.
 *
 * The create dialog, the settings form and the right-hand appearance editor
 * all ask the same question — which face, which tint — so they share this
 * control instead of drawing three slightly different palettes. Colour is
 * painted into the art itself (the brand orb's ink, the companion shell, Aora's body), never as a
 * square frame around it. A square native colour input is not used here: a
 * custom tint opens the same ColorPickerPanel the theme accent setting uses.
 *
 * Actions that MusePi cannot honour (upload, a photo library) are not offered.
 */
import { t, tLoose } from "@musepi/client-core";
import { type ReactNode, useState } from "react";
import { AVATAR_PRESETS } from "../../components/avatar-presets";
import { ColorPickerPanel } from "../../components/ColorPicker";
import { BOT_TINTS, matchingTint, sameTint, stylesForFamily } from "../../lib/bot-tints";
import { useFloatingMenu } from "../../lib/use-floating-menu";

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
	const customSelected = matchingTint(color) === undefined;
	const [pickerOpen, setPickerOpen] = useState(false);
	const { anchorRef: paletteRef, renderMenu: renderPalette } = useFloatingMenu(pickerOpen, setPickerOpen);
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
			<div className="gui-bot-colors">
				<div className="gui-bot-colors-dots" role="radiogroup" aria-label={t("agents.botsColor")}>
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
				<div className="gui-bot-colors-tools">
					<button
						type="button"
						className="gui-bot-color-tool"
						data-bot-look-random=""
						aria-label={t("agents.botsLookRandom")}
						title={t("agents.botsLookRandom")}
						onClick={onRandom}
					>
						<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
							<path
								fill="currentColor"
								d="M18 17.8832V16L23 19L18 22V19.9095C14.9224 19.4698 12.2513 17.4584 11.0029 14.5453L11 14.5386L10.9971 14.5453C9.57893 17.8544 6.32508 20 2.72483 20H2V18H2.72483C5.52503 18 8.05579 16.3312 9.15885 13.7574L9.91203 12L9.15885 10.2426C8.05579 7.66878 5.52503 6 2.72483 6H2V4H2.72483C6.32508 4 9.57893 6.14557 10.9971 9.45473L11 9.46141L11.0029 9.45473C12.2513 6.5416 14.9224 4.53022 18 4.09051V2L23 5L18 8V6.11684C15.7266 6.53763 13.7737 8.0667 12.8412 10.2426L12.088 12L12.8412 13.7574C13.7737 15.9333 15.7266 17.4624 18 17.8832Z"
							/>
						</svg>
					</button>
					<button
						ref={paletteRef}
						type="button"
						className={`gui-bot-color-tool${customSelected ? " gui-bot-color-tool--custom" : ""}`}
						data-bot-color-custom=""
						aria-label={t("settings.pickColor")}
						title={t("settings.pickColor")}
						aria-haspopup="dialog"
						aria-expanded={pickerOpen}
						aria-pressed={customSelected}
						style={customSelected ? { background: color } : undefined}
						onClick={() => setPickerOpen(open => !open)}
					>
						<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
							<path
								fill="currentColor"
								d="M12 2C17.5222 2 22 5.97778 22 10.8889C22 13.9556 19.5111 16.4444 16.4444 16.4444H14.4778C13.5556 16.4444 12.8111 17.1889 12.8111 18.1111C12.8111 18.5333 12.9778 18.9222 13.2333 19.2111C13.5 19.5111 13.6667 19.9 13.6667 20.3333C13.6667 21.2556 12.9 22 12 22C6.47778 22 2 17.5228 2 12C2 6.47778 6.47778 2 12 2ZM10.8111 18.1111C10.8111 16.0843 12.451 14.4444 14.4778 14.4444H16.4444C18.4065 14.4444 20 12.851 20 10.8889C20 7.1392 16.4677 4 12 4C7.58235 4 4 7.58235 4 12C4 16.19 7.2226 19.6285 11.324 19.9718C10.9948 19.4168 10.8111 18.7761 10.8111 18.1111ZM7.5 12C6.67157 12 6 11.3284 6 10.5C6 9.67157 6.67157 9 7.5 9C8.32843 9 9 9.67157 9 10.5C9 11.3284 8.32843 12 7.5 12ZM16.5 12C15.6716 12 15 11.3284 15 10.5C15 9.67157 15.6716 9 16.5 9C17.3284 9 18 9.67157 18 10.5C18 11.3284 17.3284 12 16.5 12ZM12 9C11.1716 9 10.5 8.32843 10.5 7.5C10.5 6.67157 11.1716 6 12 6C12.8284 6 13.5 6.67157 13.5 7.5C13.5 8.32843 12.8284 9 12 9Z"
							/>
						</svg>
					</button>
				</div>
				{renderPalette(
					<ColorPickerPanel
						value={color}
						onChange={hex => {
							onPickColor(hex);
						}}
					/>,
				)}
			</div>
			{onReset || onDone ? (
				<div className="gui-bot-look-actions">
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
			) : null}
		</div>
	);
}
