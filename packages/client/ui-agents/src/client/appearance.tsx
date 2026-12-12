/**
 * The shared look picker: a flat row of family faces, then the selected
 * family's styles as one flat grid under a section caption, then colour
 * dots. No inner scrollbox — the host surface scrolls.
 * circular Random and palette controls stacked on the right. Reset and Done,
 * when present, stay as a small action row; they are not colour actions.
 *
 * The create dialog, the settings form and the right-hand appearance editor
 * all ask the same question — which face, which tint — so they share this
 * control instead of drawing three slightly different palettes. Colour is
 * painted into the art itself (the brand orb's ink, the companion shell, Aora's body), never as a
 * square frame around it. Random and the palette sit as two more colour-dot
 * cells: same 20px circle, same ring. The palette disc fills with the current
 * tint and a quiet rainbow rim. A custom tint opens the same ColorPickerPanel
 * the theme accent setting uses; liquid-glass tokens belong on that panel.
 *
 * An uploaded photo is the seventh face: its thumbnail sits in its own row
 * under the families (selecting it writes the `photo` token), with upload
 * and remove beside it. No library — one bot, one picture.
 */
import { t, tLoose } from "@musepi/client-core";
import { readPhotoFile } from "@musepi/client-core/src/lib/bot-photo";
import { BOT_TINTS, matchingTint, sameTint, stylesForFamily } from "@musepi/client-core/src/lib/bot-tints";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { ColorPickerPanel } from "@musepi/client-ui-composer/src/composer/ColorPicker";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { type CSSProperties, type ReactNode, useRef, useState } from "react";

export function BotAppearancePicker({
	preset,
	style,
	seed,
	color,
	photoSrc,
	onPickPreset,
	onPickStyle,
	onPickColor,
	onPickPhoto,
	onRemovePhoto,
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
	/** The uploaded photo's data URL, when this bot has one. Its thumbnail is
	 *  the seventh face cell; without one there is nothing to select. */
	photoSrc?: string;
	onPickPreset(id: string): void;
	onPickStyle?(id: string): void;
	onPickColor(hex: string): void;
	/** A picked image, already face-sized. Absent hides the photo row. */
	onPickPhoto?(dataUrl: string): void;
	onRemovePhoto?(): void;
	onRandom(): void;
	onReset?(): void;
	onDone?(): void;
}): ReactNode {
	const photoInputRef = useRef<HTMLInputElement | null>(null);
	const familyStyles = stylesForFamily(preset);
	const customSelected = matchingTint(color) === undefined;
	const [pickerOpen, setPickerOpen] = useState(false);
	const { anchorRef: paletteRef, renderMenu: renderPalette } = useFloatingMenu(pickerOpen, setPickerOpen, {
		flip: false,
	});
	// Only the selected family should receive the concrete style: an Aora
	// "heart" must not be handed to the pet tile, and a pet "capsule" must
	// not be handed to Aora.
	const familyLook = (id: string) => ({
		...(color ? { tint: color } : {}),
		...(id === preset && style ? { style } : {}),
	});
	return (
		<div className="gui-bot-look" data-bot-look="">
			{/* Level 1: the families as a flat row of faces — a glyph cell with
			 * a ring, its name in the tooltip and aria-label. */}
			<div className="gui-bot-look-families" role="radiogroup" aria-label={t("agents.botsAvatar")}>
				{AVATAR_PRESETS.map(option => {
					const selected = preset === option.id;
					return (
						<button
							key={option.id}
							type="button"
							role="radio"
							aria-checked={selected}
							aria-label={tLoose(option.labelKey)}
							title={tLoose(option.labelKey)}
							data-bot-face-id={option.id}
							className={`gui-bot-look-family${selected ? " gui-bot-look-family--active" : ""}`}
							onClick={() => onPickPreset(option.id)}
						>
							<span className="gui-bot-look-family-stage" aria-hidden="true">
								{option.render("listening", 28, seed, familyLook(option.id))}
							</span>
						</button>
					);
				})}
			</div>
			{onPickPhoto ? (
				<div className="gui-bot-look-photo">
					<span className="gui-bot-look-caption">{t("agents.botsPhoto")}</span>
					<div className="gui-bot-look-photo-row">
						{photoSrc ? (
							<button
								type="button"
								role="radio"
								aria-checked={preset === "photo"}
								aria-label={t("agents.botsPhoto")}
								title={t("agents.botsPhoto")}
								data-bot-photo-current=""
								className={`gui-bot-look-photo-thumb${preset === "photo" ? " gui-bot-look-photo-thumb--active" : ""}`}
								onClick={() => onPickPreset("photo")}
							>
								<img src={photoSrc} alt="" draggable={false} />
							</button>
						) : null}
						<button
							type="button"
							className="gui-btn gui-btn--small"
							data-bot-photo-upload=""
							onClick={() => photoInputRef.current?.click()}
						>
							{t("agents.botsPhotoUpload")}
						</button>
						{photoSrc && onRemovePhoto ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-bot-photo-remove=""
								onClick={onRemovePhoto}
							>
								{t("agents.botsPhotoRemove")}
							</button>
						) : null}
						<input
							ref={photoInputRef}
							type="file"
							accept="image/png,image/jpeg,image/webp,image/gif"
							data-bot-photo-input=""
							hidden
							onChange={event => {
								const file = event.target.files?.[0];
								event.target.value = "";
								if (!file) return;
								void readPhotoFile(file).then(dataUrl => {
									if (dataUrl) onPickPhoto(dataUrl);
								});
							}}
						/>
					</div>
				</div>
			) : null}
			{familyStyles && onPickStyle ? (
				<div className="gui-bot-look-styles-wrap">
					{/* The section caption names whose styles these are. */}
					<span className="gui-bot-look-caption">
						{tLoose(AVATAR_PRESETS.find(option => option.id === preset)?.labelKey ?? "avatar aora")}
					</span>
					<div
						className="gui-bot-look-styles"
						role="radiogroup"
						aria-label={preset === "pet" ? t("avatar pet") : t("avatar aora")}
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
										{AVATAR_PRESETS.find(option => option.id === preset)?.render("listening", 28, seed, {
											tint: color,
											style: shape,
										})}
									</span>
								</button>
							);
						})}
					</div>
				</div>
			) : null}
			<span className="gui-bot-look-caption gui-bot-look-caption--colors">{t("agents.botsColor")}</span>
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
						className="gui-bot-color gui-bot-color-tool"
						data-bot-look-random=""
						aria-label={t("agents.botsLookRandom")}
						title={t("agents.botsLookRandom")}
						onClick={onRandom}
					>
						<span className="gui-bot-color-tool-fill" />
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path
								fill="currentColor"
								d="M18 17.8832V16L23 19L18 22V19.9095C14.9224 19.4698 12.2513 17.4584 11.0029 14.5453L11 14.5386L10.9971 14.5453C9.57893 17.8544 6.32508 20 2.72483 20H2V18H2.72483C5.52503 18 8.05579 16.3312 9.15885 13.7574L9.91203 12L9.15885 10.2426C8.05579 7.66878 5.52503 6 2.72483 6H2V4H2.72483C6.32508 4 9.57893 6.14557 10.9971 9.45473L11 9.46141L11.0029 9.45473C12.2513 6.5416 14.9224 4.53022 18 4.09051V2L23 5L18 8V6.11684C15.7266 6.53763 13.7737 8.0667 12.8412 10.2426L12.088 12L12.8412 13.7574C13.7737 15.9333 15.7266 17.4624 18 17.8832Z"
							/>
						</svg>
					</button>
					<button
						ref={paletteRef}
						type="button"
						className={`gui-bot-color gui-bot-color-tool${customSelected ? " gui-bot-color--active" : ""}`}
						data-bot-color-custom=""
						aria-label={t("settings.pickColor")}
						title={t("settings.pickColor")}
						aria-haspopup="dialog"
						aria-expanded={pickerOpen}
						aria-pressed={customSelected}
						onClick={() => setPickerOpen(open => !open)}
					>
						<span
							className="gui-bot-color-tool-fill gui-bot-color-tool-fill--palette"
							style={{ "--bot-palette-tint": color } as CSSProperties}
						/>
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
