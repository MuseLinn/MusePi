/**
 * The shared look picker: every face the catalog ships as ONE flat grid
 * (each family's styles expanded, rendered in the current tint), then
 * colour dots. No inner scrollbox — the host surface scrolls.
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
import { Segmented, t, tLoose } from "@musepi/client-core";
import type { BotFaceColor, BotMaterial } from "@musepi/client-core/src/lib/bot-face";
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
	faceColor,
	material,
	batchCount,
	photoSrc,
	onPickPreset,
	onPickLook,
	onPickStyle,
	onPickColor,
	onPickFaceColor,
	onPickMaterial,
	onApplyToOthers,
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
	/** Face ink currently chosen; absent = auto (renderer default). The
	 *  segmented row renders only when `onPickFaceColor` is supplied. */
	faceColor?: BotFaceColor;
	/** Surface material currently chosen (pet faces only); absent = plane.
	 *  The segmented row renders only for the pet preset. */
	material?: BotMaterial;
	/** Other bots whose shape differs from the current pick — the batch
	 *  button's count. Host-computed; absent/0 hides the button. */
	batchCount?: number;
	/** The uploaded photo's data URL, when this bot has one. Its thumbnail is
	 *  the seventh face cell; without one there is nothing to select. */
	photoSrc?: string;
	onPickPreset(id: string): void;
	/** One-write look pick (preset + optional style) when the host can save both at once. */
	onPickLook?(preset: string, style?: string): void;
	onPickStyle?(id: string): void;
	onPickColor(hex: string): void;
	/** Face ink pick; `undefined` = auto (clear the override). */
	onPickFaceColor?(value: BotFaceColor | undefined): void;
	/** Material pick (pet preset only); `undefined` = plane. */
	onPickMaterial?(value: BotMaterial | undefined): void;
	/** Apply the current look to every other bot whose shape differs. */
	onApplyToOthers?(): void;
	/** A picked image, already face-sized. Absent hides the photo row. */
	onPickPhoto?(dataUrl: string): void;
	onRemovePhoto?(): void;
	onRandom(): void;
	onReset?(): void;
	onDone?(): void;
}): ReactNode {
	const photoInputRef = useRef<HTMLInputElement | null>(null);
	// Every shipped look as one flat tile list: style-less families contribute
	// their single face; pet/aora expand to their concrete styles. Each tile
	// renders in the CURRENT tint, so colour and shape read together.
	const flatTiles = AVATAR_PRESETS.flatMap(option => {
		const styles = stylesForFamily(option.id);
		return styles
			? styles.map(tileStyle => ({ preset: option.id, style: tileStyle as string | undefined }))
			: [{ preset: option.id, style: undefined as string | undefined }];
	});
	const customSelected = matchingTint(color) === undefined;
	const [pickerOpen, setPickerOpen] = useState(false);
	const { anchorRef: paletteRef, renderMenu: renderPalette } = useFloatingMenu(pickerOpen, setPickerOpen, {
		flip: false,
	});
	const pickTile = (tilePreset: string, tileStyle?: string): void => {
		if (onPickLook) {
			onPickLook(tilePreset, tileStyle);
			return;
		}
		if (tileStyle) {
			if (tilePreset !== preset) onPickPreset(tilePreset);
			onPickStyle?.(tileStyle);
		} else {
			onPickPreset(tilePreset);
		}
	};
	const tileSelected = (tilePreset: string, tileStyle?: string): boolean => {
		if (preset !== tilePreset) return false;
		if (!tileStyle) return true;
		return (style ?? (tilePreset === "pet" ? "sphere" : "")) === tileStyle;
	};
	return (
		<div className="gui-bot-look" data-bot-look="">
			{/* Selection outline def (see .gui-bot-look-family--active in
			    gui-side-panel.css): dilate(alpha,4) minus dilate(alpha,2) is
			    an accent band floating 2px OFF the glyph contour, so the ring
			    reads with breathing room instead of hugging the shape. */}
			<svg aria-hidden="true" style={{ position: "absolute", width: 0, height: 0, color: "var(--color-accent)" }}>
				<defs>
					<filter id="bot-look-selection-outline" x="-40%" y="-40%" width="180%" height="180%">
						<feMorphology in="SourceAlpha" operator="dilate" radius="4" result="far" />
						<feMorphology in="SourceAlpha" operator="dilate" radius="2" result="near" />
						<feComposite in="far" in2="near" operator="out" result="ring" />
						<feFlood flood-color="currentColor" result="flood" />
						<feComposite in="flood" in2="ring" operator="in" result="ringColored" />
						<feMerge>
							<feMergeNode in="ringColored" />
							<feMergeNode in="SourceGraphic" />
						</feMerge>
					</filter>
				</defs>
			</svg>
			{/* Every look in one fixed-height scroll view, grouped under its
			    family caption: all 82 faces stay reachable by scrolling (no
			    second-level family pick), and the dialog keeps its height. */}
			<div className="gui-bot-look-flat-scroll">
				{AVATAR_PRESETS.map(option => (
					<section key={option.id} className="gui-bot-look-section" aria-label={tLoose(option.labelKey)}>
						<span className="gui-bot-look-caption">{tLoose(option.labelKey)}</span>
						<div className="gui-bot-look-flat" role="radiogroup" aria-label={tLoose(option.labelKey)}>
							{flatTiles
								.filter(tile => tile.preset === option.id)
								.map(tile => {
									const selected = tileSelected(tile.preset, tile.style);
									return (
										<button
											key={`${tile.preset}/${tile.style ?? ""}`}
											type="button"
											role="radio"
											aria-checked={selected}
											aria-label={tile.style ? tile.style : tLoose(option.labelKey)}
											title={tile.style ? tile.style : tLoose(option.labelKey)}
											{...(tile.preset === "aora" && tile.style
												? { "data-bot-aora-shape": tile.style }
												: tile.preset === "pet" && tile.style
													? { "data-bot-pet-body": tile.style }
													: { "data-bot-face-id": tile.preset })}
											className={`gui-bot-look-family${selected ? " gui-bot-look-family--active" : ""}`}
											onClick={() => pickTile(tile.preset, tile.style)}
										>
											<span className="gui-bot-look-family-stage" aria-hidden="true">
												{option.render("listening", 28, seed, {
													...(color ? { tint: color } : {}),
													...(faceColor ? { ink: faceColor } : {}),
													...(material ? { material } : {}),
													...(tile.style ? { style: tile.style } : {}),
												})}
											</span>
										</button>
									);
								})}
						</div>
					</section>
				))}
			</div>
			{photoSrc ? (
				<div className="gui-bot-look-photo">
					<span className="gui-bot-look-caption">{t("agents.botsPhoto")}</span>
					<div className="gui-bot-look-photo-row">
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
						{onRemovePhoto ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-bot-photo-remove=""
								onClick={onRemovePhoto}
							>
								{t("agents.botsPhotoRemove")}
							</button>
						) : null}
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
				{onPickPhoto ? (
					<div className="gui-bot-colors-tools">
						<button
							type="button"
							className="gui-btn gui-btn--small"
							data-bot-photo-upload=""
							onClick={() => photoInputRef.current?.click()}
						>
							{t("agents.botsPhotoUpload")}
						</button>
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
				) : null}
				{renderPalette(
					<ColorPickerPanel
						value={color}
						onChange={hex => {
							onPickColor(hex);
						}}
					/>,
				)}
			</div>
			{onPickFaceColor ? (
				<div className="gui-bot-look-facecolor">
					<span className="gui-bot-look-caption">{t("agents.botsFaceColor")}</span>
					<Segmented<"auto" | BotFaceColor>
						value={faceColor ?? "auto"}
						options={[
							{ value: "auto", label: t("agents.botsFaceColorAuto") },
							{ value: "white", label: t("agents.botsFaceColorWhite") },
							{ value: "black", label: t("agents.botsFaceColorBlack") },
						]}
						onChange={value => onPickFaceColor(value === "auto" ? undefined : value)}
						ariaLabel={t("agents.botsFaceColor")}
					/>
				</div>
			) : null}
			{preset === "pet" && onPickMaterial ? (
				<div className="gui-bot-look-material">
					<span className="gui-bot-look-caption">{t("agents.botsMaterial")}</span>
					<Segmented<"plane" | BotMaterial>
						value={material ?? "plane"}
						options={[
							{ value: "plane", label: t("agents.botsMaterialPlane") },
							{ value: "matte", label: t("agents.botsMaterialMatte") },
							{ value: "metallic", label: t("agents.botsMaterialMetallic") },
							{ value: "fluffy", label: t("agents.botsMaterialFluffy") },
						]}
						onChange={value => onPickMaterial(value === "plane" ? undefined : value)}
						ariaLabel={t("agents.botsMaterial")}
					/>
				</div>
			) : null}
			{onReset || onDone || (onApplyToOthers && (batchCount ?? 0) > 0) ? (
				<div className="gui-bot-look-actions">
					{onApplyToOthers && (batchCount ?? 0) > 0 ? (
						<button
							type="button"
							className="gui-btn gui-btn--small"
							data-bot-look-apply-others=""
							onClick={onApplyToOthers}
						>
							{t("agents.botsLookApplyToOthers", { count: batchCount ?? 0 })}
						</button>
					) : null}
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
