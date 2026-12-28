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
 * and remove beside it. The per-bot library behind this quick row lives in
 * the manage popover's third tab (#W245, BotAvatarLibrary).
 */
import { Segmented, t, tLoose } from "@musepi/client-core";
import type { BotFaceColor, BotMaterial } from "@musepi/client-core/src/lib/bot-face";
import { readPhotoFile } from "@musepi/client-core/src/lib/bot-photo";
import { BOT_TINTS, matchingTint, sameTint, stylesForFamily } from "@musepi/client-core/src/lib/bot-tints";
import type { OrbState } from "@musepi/client-core/src/vendor/thinking-orbs/index";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { ColorPickerPanel } from "@musepi/client-ui-composer/src/composer/ColorPicker";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import {
	type CSSProperties,
	memo,
	type ReactNode,
	startTransition,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

/**
 * Every shipped look flattened once at module load (the preset catalog is
 * static): style-less families contribute their single face, pet/aora
 * expand to concrete styles. Grouped by preset for the section render, so
 * a re-render never re-walks or re-filters the catalog.
 */
const TILES_BY_PRESET: ReadonlyMap<string, ReadonlyArray<{ preset: string; style?: string }>> = (() => {
	const byPreset = new Map<string, Array<{ preset: string; style?: string }>>();
	for (const option of AVATAR_PRESETS) {
		const styles = stylesForFamily(option.id);
		byPreset.set(
			option.id,
			styles
				? styles.map(tileStyle => ({ preset: option.id, style: tileStyle as string }))
				: [{ preset: option.id }],
		);
	}
	return byPreset;
})();

/** One face tile. Memoized: a selection or tint change re-renders only the
 *  tiles whose props actually changed (selection flips two tiles; the art
 *  itself is keyed by preset/style/seed/tint), instead of reconciling all
 *  82 SVG trees on every dialog state change. */
const LookTile = memo(function LookTile({
	presetId,
	styleId,
	label,
	seed,
	tint,
	ink,
	material,
	selected,
	render,
	onPick,
}: {
	presetId: string;
	styleId?: string;
	label: string;
	seed: string;
	tint: string;
	ink?: BotFaceColor;
	material?: BotMaterial;
	selected: boolean;
	render: (
		state: "listening",
		size: number,
		seed: string,
		look: { tint?: string; style?: string; ink?: BotFaceColor; material?: BotMaterial; still?: boolean },
	) => ReactNode;
	onPick(preset: string, style?: string): void;
}): ReactNode {
	return (
		<button
			type="button"
			role="radio"
			aria-checked={selected}
			aria-label={styleId ?? label}
			title={styleId ?? label}
			{...(presetId === "aora" && styleId
				? { "data-bot-aora-shape": styleId }
				: presetId === "pet" && styleId
					? { "data-bot-pet-body": styleId }
					: presetId === "pixel" && styleId
						? { "data-bot-pixel-pet": styleId }
						: { "data-bot-face-id": presetId })}
			className={`gui-bot-look-family${selected ? " gui-bot-look-family--active" : ""}`}
			onClick={() => onPick(presetId, styleId)}
		>
			<span className="gui-bot-look-family-stage" aria-hidden="true">
				{render("listening", 28, seed, {
					still: !selected,
					...(tint ? { tint } : {}),
					...(ink ? { ink } : {}),
					...(material ? { material } : {}),
					...(styleId ? { style: styleId } : {}),
				})}
			</span>
		</button>
	);
});

/** The pinned-expression vocabulary (`BotIdentity.defaultMood`): the orb
 *  axis every preset projects from. The row renders each state as the
 *  current face wearing it, so the choice reads visually in any locale. */
const MOOD_OPTIONS: readonly OrbState[] = [
	"working",
	"searching",
	"solving",
	"listening",
	"composing",
	"shaping",
	"waiting",
];

/** Presets that actually consume `mascotFaceColor` (`AvatarLook.ink`).
 *  See `avatar-presets.tsx`: pet shell face + hex/spark glyph strokes use
 *  `ink`; orbs, aora, pixel, punk and photo ignore it. */
const FACE_COLOR_PRESETS = new Set<string>(["pet", "hex", "spark"]);

/** Presets that project distinct visual expressions across `MOOD_OPTIONS`.
 *  Static/two-frame presets (punk, photo, pixel, hex, spark) hide the row so
 *  the picker never offers dead controls. */
const MOOD_PRESETS = new Set<string>(["pet", "aora", "orbs"]);

/** Presets that do not consume `tint` (pixel sprites and deterministic punks). */
const UNCOLORED_PRESETS = new Set<string>(["pixel", "punk"]);

type FamilyTab = "pet" | "aora" | "pixel" | "other";

const FAMILY_TABS: readonly { id: FamilyTab; labelKey: string; presets: readonly string[] }[] = [
	{ id: "pet", labelKey: "avatar pet", presets: ["pet"] },
	{ id: "aora", labelKey: "avatar aora", presets: ["aora"] },
	{ id: "pixel", labelKey: "avatar pixel", presets: ["pixel"] },
	{ id: "other", labelKey: "agents.botsFamilyOther", presets: ["orbs", "hex", "spark", "punk"] },
];

function familyTabForPreset(preset?: string): FamilyTab {
	if (preset === "aora") return "aora";
	if (preset === "pixel") return "pixel";
	if (preset === "orbs" || preset === "hex" || preset === "spark" || preset === "punk") return "other";
	return "pet";
}

const PRESET_BY_ID = new Map(AVATAR_PRESETS.map(option => [option.id, option] as const));

export function BotAppearancePicker({
	preset,
	style,
	seed,
	color,
	faceColor,
	material,
	batchCount,
	photoSrc,
	mood,
	onPickMood,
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
	deferTiles = false,
}: {
	/** Defer the tail of large families (Aora's 71 shapes) to the next animation
	 *  frame so switching to Aora paints immediately without blocking frame 1. */
	deferTiles?: boolean;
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
	/** The identity's pinned default expression; absent/empty = automatic.
	 *  The mood row renders only when `onPickMood` is supplied. */
	mood?: string;
	/** Pick a pinned expression (`undefined` = back to automatic). */
	onPickMood?(mood: OrbState | undefined): void;
	onRemovePhoto?(): void;
	onRandom(): void;
	onReset?(): void;
	onDone?(): void;
}): ReactNode {
	const photoInputRef = useRef<HTMLInputElement | null>(null);
	// Optimistic local state: clicks reflect on the exact click frame without
	// waiting for the daemon `bot.upsert` round-trip, then re-sync whenever
	// authoritative props arrive from the host.
	const [optPreset, setOptPreset] = useState(preset);
	const [optStyle, setOptStyle] = useState(style);
	const [optColor, setOptColor] = useState(color);
	const [optFaceColor, setOptFaceColor] = useState(faceColor);
	const [optMaterial, setOptMaterial] = useState(material);
	const [optMood, setOptMood] = useState(mood);
	useEffect(() => setOptPreset(preset), [preset]);
	useEffect(() => setOptStyle(style), [style]);
	useEffect(() => setOptColor(color), [color]);
	useEffect(() => setOptFaceColor(faceColor), [faceColor]);
	useEffect(() => setOptMaterial(material), [material]);
	useEffect(() => setOptMood(mood), [mood]);

	const [activeFamily, setActiveFamily] = useState<FamilyTab>(() => familyTabForPreset(preset));
	useEffect(() => {
		if (preset && preset !== "photo") setActiveFamily(familyTabForPreset(preset));
	}, [preset]);

	// For Aora (71 tiles), paint the first 25 tiles immediately on frame 1 and
	// reveal the rest via startTransition on the next frame when `deferTiles`
	// is enabled, keeping tab switches snappy.
	const [aoraTailReady, setAoraTailReady] = useState(!deferTiles);
	useEffect(() => {
		if (!deferTiles || activeFamily !== "aora" || aoraTailReady) return;
		let cancelled = false;
		const frame = requestAnimationFrame(() => {
			if (!cancelled) startTransition(() => setAoraTailReady(true));
		});
		return () => {
			cancelled = true;
			cancelAnimationFrame(frame);
		};
	}, [deferTiles, activeFamily, aoraTailReady]);

	// The grid's tint trails the picked colour through a transition so the dot
	// ring responds immediately while repainting tiles stays interruptible.
	const [settledTint, setSettledTint] = useState(optColor);
	useEffect(() => {
		if (settledTint === optColor) return;
		startTransition(() => setSettledTint(optColor));
	}, [optColor, settledTint]);

	const customSelected = matchingTint(optColor) === undefined;
	const [pickerOpen, setPickerOpen] = useState(false);
	const { anchorRef: paletteRef, renderMenu: renderPalette } = useFloatingMenu(pickerOpen, setPickerOpen, {
		flip: false,
	});
	// Keep callbacks in a ref so `pickTile` has a permanently stable identity:
	// callers often pass inline arrow props (e.g. `onPickLook`), which would
	// otherwise defeat `LookTile`'s `React.memo`.
	const pickHandlersRef = useRef({ onPickLook, onPickPreset, onPickStyle, preset: optPreset });
	pickHandlersRef.current = { onPickLook, onPickPreset, onPickStyle, preset: optPreset };
	const pickTile = useCallback((tilePreset: string, tileStyle?: string): void => {
		setOptPreset(tilePreset);
		setOptStyle(tileStyle);
		const current = pickHandlersRef.current;
		if (current.onPickLook) {
			current.onPickLook(tilePreset, tileStyle);
			return;
		}
		if (tileStyle) {
			if (tilePreset !== current.preset) current.onPickPreset(tilePreset);
			current.onPickStyle?.(tileStyle);
		} else {
			current.onPickPreset(tilePreset);
		}
	}, []);
	const tileSelected = (tilePreset: string, tileStyle?: string): boolean => {
		if (optPreset !== tilePreset) return false;
		if (!tileStyle) return true;
		return (optStyle ?? (tilePreset === "pet" ? "sphere" : tilePreset === "pixel" ? "musepi" : "")) === tileStyle;
	};
	const currentTab = FAMILY_TABS.find(tab => tab.id === activeFamily) ?? FAMILY_TABS[0]!;
	const activeOptions = currentTab.presets
		.map(id => PRESET_BY_ID.get(id))
		.filter((option): option is (typeof AVATAR_PRESETS)[number] => option !== undefined);

	return (
		<div className="gui-bot-look" data-bot-look="">
			{/* Compact family pill bar (Option B): mounts ONLY the active family's
			    tiles (25 pure-SVG MusePi tiles on open instead of all 106 live trees)
			    and avoids scrolling past unrelated families. */}
			<div className="gui-bot-look-families" role="tablist" aria-label={t("agents.botsLookEdit")}>
				{FAMILY_TABS.map(tab => {
					const active = tab.id === activeFamily;
					return (
						<button
							key={tab.id}
							type="button"
							role="tab"
							aria-selected={active}
							data-bot-family-tab={tab.id}
							className={`gui-bot-look-family-tab${active ? " gui-bot-look-family-tab--active" : ""}`}
							onClick={() => setActiveFamily(tab.id)}
						>
							{tLoose(tab.labelKey)}
						</button>
					);
				})}
			</div>
			<div className="gui-bot-look-flat-scroll">
				{activeFamily === "other" ? (
					<div className="gui-bot-look-flat" role="radiogroup" aria-label={tLoose(currentTab.labelKey)}>
						{activeOptions.map(option => {
							const tile = (TILES_BY_PRESET.get(option.id) ?? [])[0];
							if (!tile) return null;
							return (
								<LookTile
									key={option.id}
									presetId={tile.preset}
									styleId={tile.style}
									label={tLoose(option.labelKey)}
									seed={seed}
									tint={UNCOLORED_PRESETS.has(option.id) ? "" : settledTint}
									ink={FACE_COLOR_PRESETS.has(option.id) ? optFaceColor : undefined}
									material={undefined}
									selected={tileSelected(tile.preset, tile.style)}
									render={option.render}
									onPick={pickTile}
								/>
							);
						})}
					</div>
				) : (
					activeOptions.map(option => {
						const allTiles = TILES_BY_PRESET.get(option.id) ?? [];
						const tiles = option.id === "aora" && !aoraTailReady ? allTiles.slice(0, 25) : allTiles;
						const tileTint = UNCOLORED_PRESETS.has(option.id) ? "" : settledTint;
						const tileInk = FACE_COLOR_PRESETS.has(option.id) ? optFaceColor : undefined;
						const tileMaterial = option.id === "pet" ? optMaterial : undefined;
						return (
							<div
								key={option.id}
								className="gui-bot-look-flat"
								role="radiogroup"
								aria-label={tLoose(option.labelKey)}
							>
								{tiles.map(tile => (
									<LookTile
										key={`${tile.preset}/${tile.style ?? ""}`}
										presetId={tile.preset}
										styleId={tile.style}
										label={tLoose(option.labelKey)}
										seed={seed}
										tint={tileTint}
										ink={tileInk}
										material={tileMaterial}
										selected={tileSelected(tile.preset, tile.style)}
										render={option.render}
										onPick={pickTile}
									/>
								))}
							</div>
						);
					})
				)}
			</div>
			{photoSrc ? (
				<div className="gui-bot-look-photo">
					<span className="gui-bot-look-caption">{t("agents.botsPhoto")}</span>
					<div className="gui-bot-look-photo-row">
						<button
							type="button"
							role="radio"
							aria-checked={optPreset === "photo"}
							aria-label={t("agents.botsPhoto")}
							title={t("agents.botsPhoto")}
							data-bot-photo-current=""
							className={`gui-bot-look-photo-thumb${optPreset === "photo" ? " gui-bot-look-photo-thumb--active" : ""}`}
							onClick={() => {
								setOptPreset("photo");
								onPickPreset("photo");
							}}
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
			<div className="gui-bot-look-controls">
				<span className="gui-bot-look-caption gui-bot-look-caption--colors">{t("agents.botsColor")}</span>
				<div className="gui-bot-colors">
					<div className="gui-bot-colors-dots" role="radiogroup" aria-label={t("agents.botsColor")}>
						{BOT_TINTS.map(tint => {
							const selected = sameTint(optColor, tint);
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
									onClick={() => {
										setOptColor(tint);
										onPickColor(tint);
									}}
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
								style={{ "--bot-palette-tint": optColor } as CSSProperties}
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
							value={optColor}
							onChange={hex => {
								setOptColor(hex);
								onPickColor(hex);
							}}
						/>,
					)}
				</div>
				{onPickFaceColor && optPreset && FACE_COLOR_PRESETS.has(optPreset) ? (
					<div className="gui-bot-look-facecolor">
						<span className="gui-bot-look-caption">{t("agents.botsFaceColor")}</span>
						<Segmented<"auto" | BotFaceColor>
							value={optFaceColor ?? "auto"}
							options={[
								{ value: "auto", label: t("agents.botsFaceColorAuto") },
								{ value: "white", label: t("agents.botsFaceColorWhite") },
								{ value: "black", label: t("agents.botsFaceColorBlack") },
							]}
							onChange={value => {
								const next = value === "auto" ? undefined : value;
								setOptFaceColor(next);
								onPickFaceColor(next);
							}}
							ariaLabel={t("agents.botsFaceColor")}
						/>
					</div>
				) : null}
				{optPreset === "pet" && onPickMaterial ? (
					<div className="gui-bot-look-material">
						<span className="gui-bot-look-caption">{t("agents.botsMaterial")}</span>
						<Segmented<"plane" | BotMaterial>
							value={optMaterial ?? "plane"}
							options={[
								{ value: "plane", label: t("agents.botsMaterialPlane") },
								{ value: "matte", label: t("agents.botsMaterialMatte") },
								{ value: "metallic", label: t("agents.botsMaterialMetallic") },
								{ value: "fluffy", label: t("agents.botsMaterialFluffy") },
								{ value: "bead", label: t("agents.botsMaterialBead") },
							]}
							onChange={value => {
								const next = value === "plane" ? undefined : value;
								setOptMaterial(next);
								onPickMaterial(next);
							}}
							ariaLabel={t("agents.botsMaterial")}
						/>
					</div>
				) : null}
				{onPickMood && (!optPreset || MOOD_PRESETS.has(optPreset)) ? (
					<div className="gui-bot-look-mood">
						<span className="gui-bot-look-caption">{t("agents.botsDefaultMood")}</span>
						<div className="gui-bot-look-mood-row" role="radiogroup" aria-label={t("agents.botsDefaultMood")}>
							<button
								type="button"
								role="radio"
								aria-checked={!optMood}
								data-bot-mood-auto=""
								className={`gui-btn gui-btn--small${!optMood ? " gui-bot-look-mood-auto--active" : ""}`}
								onClick={() => {
									setOptMood(undefined);
									onPickMood(undefined);
								}}
							>
								{t("agents.botsMoodAuto")}
							</button>
							{MOOD_OPTIONS.map(option => {
								const selected = optMood === option;
								return (
									<button
										key={option}
										type="button"
										role="radio"
										aria-checked={selected}
										aria-label={option}
										title={option}
										data-bot-mood={option}
										className={`gui-bot-look-mood-btn${selected ? " gui-bot-look-mood-btn--active" : ""}`}
										onClick={() => {
											setOptMood(option);
											onPickMood(option);
										}}
									>
										<AgentAvatar
											state={option}
											pinnedMood={option}
											size={28}
											seed={seed}
											preset={optPreset}
											style={optStyle}
											tint={optColor}
											ink={optFaceColor}
											material={optMaterial}
											still
										/>
									</button>
								);
							})}
						</div>
					</div>
				) : null}
			</div>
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
