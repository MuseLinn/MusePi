import { type TranslationKey, t, tLoose } from "@musepi/client-core";
import { dispatchPetChanged } from "@musepi/client-core/src/lib/companion-events";
import { dispatchUserAvatarChanged } from "@musepi/client-core/src/lib/user-avatar";
import { Switch } from "@musepi/client-ui-settings-form";
import { CircleCheck as CircleCheckIconData, Circle as CircleIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useEffect, useState } from "react";
import "../i18n-companion-style";
import type { RpcClient } from "@musepi/client-core";
import {
	artFormatForPackage,
	BUILTIN_AORA_ART_ID,
	BUILTIN_SPRITE_PRESETS,
	BUILTIN_VECTOR_ART_ID,
	type CompanionArtFormat,
	companionArtForId,
	companionArtId,
	loadSpritePackages,
	type SpritePackage,
	setCompanionArtFormat,
	setCompanionArtId,
} from "@musepi/client-core/src/lib/companion";
import {
	COMPANION_ACCESSORIES,
	COMPANION_DECOR_FLAGS,
	type CompanionAccessory,
	type CompanionDecor,
	companionDecor,
	setCompanionAccessory,
	setCompanionDecorFlag,
} from "@musepi/client-core/src/lib/companion-decor";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { listAllPixelPets } from "@musepi/client-core/src/lib/pixel-pets";
import { CompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { dispatchSettingsChanged } from "@musepi/client-ui-settings-form";
import { AVATAR_PRESETS, avatarPresetId } from "./avatar-presets";

/** Onboarding personalization uses the same pet, decoration, avatar and
 * streaming preferences as Settings. Every pet card and the right-hand
 * desktop/composer preview render the selected CompanionArt, including decor. */
export function PersonalizeSetup({
	rpc,
	companionPlacement,
	onPlacementChange,
}: {
	rpc: RpcClient | null;
	companionPlacement: "input" | "desktop";
	onPlacementChange: (mode: "input" | "desktop") => void;
}): ReactNode {
	const [avatarId, setAvatarId] = useState<string>(avatarPresetId);
	const [smooth, setSmooth] = useState(true);
	const [selectedPet, setSelectedPet] = useState<string>(() => companionArtId());
	const [petdex] = useState<SpritePackage[]>(() => loadSpritePackages());
	const [decor, setDecor] = useState<CompanionDecor>(() => companionDecor());

	useEffect(() => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", { keys: ["display.smoothStreaming"] })
			.then(v => {
				const s = v?.["display.smoothStreaming"];
				if (typeof s === "boolean") setSmooth(s);
			})
			.catch(() => {});
	}, [rpc]);

	const pickAvatar = (id: string): void => {
		tapFeedback();
		setAvatarId(id);
		try {
			localStorage.setItem("musepi-gui-avatar", id);
		} catch {
			// storage unavailable
		}
		dispatchUserAvatarChanged();
	};

	const toggleSmooth = (): void => {
		tapFeedback();
		setSmooth(v => {
			const next = !v;
			void rpc
				?.request("settings.set", { key: "display.smoothStreaming", value: next })
				.then(() => dispatchSettingsChanged("display.smoothStreaming"))
				.catch(() => {});
			return next;
		});
	};

	const pickPet = (id: string): void => {
		tapFeedback();
		setSelectedPet(id);
		setCompanionArtId(id);
		dispatchPetChanged();
	};

	const companionOptions: { id: string; displayName: string; description: string; mode: CompanionArtFormat }[] = [
		{
			id: BUILTIN_VECTOR_ART_ID,
			displayName: t("settings.builtinPet"),
			description: t("settings.builtinPetDescription"),
			mode: "vector",
		},
		{
			id: BUILTIN_AORA_ART_ID,
			displayName: t("settings.aoraPet"),
			description: t("settings.aoraPetDescription"),
			mode: "vector",
		},
		...listAllPixelPets().map(p => ({
			id: p.id,
			displayName: p.name,
			description: p.description,
			mode: "pixel" as const,
		})),
		...BUILTIN_SPRITE_PRESETS.map(p => ({
			id: p.id,
			displayName: t(p.displayName as TranslationKey),
			description: t(p.description as TranslationKey),
			mode: "sprite" as const,
		})),
		...petdex.map(p => ({
			id: p.id,
			displayName: p.displayName,
			description: p.description ?? "",
			mode: artFormatForPackage(p),
		})),
	];
	// The style follows the resolved selection: choosing a pet of the other
	// mode moves the switch, and picking a style restores that mode's pick.
	const style = companionArtForId(selectedPet).mode;
	const visibleCompanionOptions = companionOptions.filter(p => p.mode === style);
	// Decoration layers only exist on the builtin sphere; an imported sheet is
	// a baked bitmap.
	const builtinSelected = companionArtForId(selectedPet).kind === "builtin";

	const pickStyle = (mode: CompanionArtFormat): void => {
		tapFeedback();
		setCompanionArtFormat(mode);
		setSelectedPet(companionArtId());
		dispatchPetChanged();
	};

	const pickPlacement = (mode: "input" | "desktop"): void => {
		onPlacementChange(mode);
		try {
			localStorage.setItem("musepi-gui-pet-mode", mode);
		} catch {
			// storage unavailable
		}
		dispatchPetChanged();
	};

	return (
		<div className="gui-obo-personalize">
			<div className="gui-obo-pers-section">
				<div className="gui-obo-pers-label">{t("settings.petDisplayMode")}</div>
				<div className="flex items-center gap-1.5">
					<button
						type="button"
						className={`gui-obo-seg${companionPlacement === "input" ? " gui-obo-seg--active" : ""}`}
						aria-pressed={companionPlacement === "input"}
						onClick={() => pickPlacement("input")}
					>
						{t("settings.petModeInput")}
					</button>
					<button
						type="button"
						className={`gui-obo-seg${companionPlacement === "desktop" ? " gui-obo-seg--active" : ""}`}
						aria-pressed={companionPlacement === "desktop"}
						onClick={() => pickPlacement("desktop")}
					>
						{t("settings.petModeDesktop")}
					</button>
				</div>
			</div>

			<div className="gui-obo-pers-section">
				<div className="gui-obo-pers-label">{t("settings.agentAvatarStyle")}</div>
				<div className="flex items-center gap-1.5">
					{AVATAR_PRESETS.map(p => (
						<button
							key={p.id}
							type="button"
							className={`gui-avatar-opt${avatarId === p.id ? " gui-avatar-opt--active" : ""}`}
							title={t(p.labelKey as TranslationKey)}
							aria-pressed={avatarId === p.id}
							onClick={() => pickAvatar(p.id)}
						>
							{p.render("working", 20)}
						</button>
					))}
				</div>
			</div>

			<div className="gui-obo-pers-section">
				<div className="gui-obo-pers-label">{t("settings.smoothStreaming")}</div>
				<Switch checked={smooth} onChange={() => toggleSmooth()} ariaLabel={t("settings.smoothStreaming")} />
			</div>

			<div className="gui-obo-pers-section">
				<div className="gui-obo-pers-label">{tLoose("settings.petStyle")}</div>
				<div className="flex items-center gap-1.5">
					<button
						type="button"
						className={`gui-obo-seg${style === "vector" ? " gui-obo-seg--active" : ""}`}
						aria-pressed={style === "vector"}
						onClick={() => pickStyle("vector")}
					>
						{tLoose("settings.petStyleVector")}
					</button>
					<button
						type="button"
						className={`gui-obo-seg${style === "pixel" ? " gui-obo-seg--active" : ""}`}
						aria-pressed={style === "pixel"}
						onClick={() => pickStyle("pixel")}
					>
						{tLoose("settings.petStylePixel")}
					</button>
					<button
						type="button"
						className={`gui-obo-seg${style === "sprite" ? " gui-obo-seg--active" : ""}`}
						aria-pressed={style === "sprite"}
						onClick={() => pickStyle("sprite")}
					>
						{tLoose("settings.petStyleSprite")}
					</button>
				</div>
			</div>

			<div className="gui-obo-pers-section gui-obo-pers-section--stack">
				<div className="gui-obo-pers-label">{t("tools.petAppearance")}</div>
				<div className="gui-obo-pet-grid" role="radiogroup" aria-label={t("tools.petAppearance")}>
					{visibleCompanionOptions.map((p, index) => {
						const selected = selectedPet === p.id;
						return (
							<button
								key={p.id}
								type="button"
								role="radio"
								data-pet-option
								className={`gui-obo-pet-chip${selected ? " gui-obo-pet-chip--active" : ""}`}
								title={p.description || p.displayName}
								aria-checked={selected}
								tabIndex={selected ? 0 : -1}
								onClick={() => pickPet(p.id)}
								onKeyDown={e => {
									let nextIndex: number | null = null;
									if (e.key === "ArrowRight" || e.key === "ArrowDown")
										nextIndex = (index + 1) % visibleCompanionOptions.length;
									if (e.key === "ArrowLeft" || e.key === "ArrowUp")
										nextIndex = (index - 1 + visibleCompanionOptions.length) % visibleCompanionOptions.length;
									if (e.key === "Home") nextIndex = 0;
									if (e.key === "End") nextIndex = visibleCompanionOptions.length - 1;
									if (nextIndex === null) return;
									e.preventDefault();
									const next = visibleCompanionOptions[nextIndex];
									if (!next) return;
									pickPet(next.id);
									e.currentTarget.parentElement
										?.querySelectorAll<HTMLButtonElement>("[data-pet-option]")
										.item(nextIndex)
										.focus();
								}}
							>
								<span className="gui-obo-pet-preview" aria-hidden="true">
									<CompanionArt
										mood="rest"
										art={companionArtForId(p.id)}
										size={40}
										scale={0.48}
										frozen
										gloss={decor.gloss}
										accessory={decor.accessory}
										body={decor.body}
										bead={decor.bead}
										beadSize={decor.beadSize}
									/>
								</span>
								<span className="gui-obo-pet-name">
									{p.displayName}
									<MorphIcon
										icon={selected ? CircleCheckIconData : CircleIconData}
										size={14}
										spring="snappy"
										reducedMotion="user"
										className="gui-obo-pet-check"
									/>
								</span>
							</button>
						);
					})}
				</div>
			</div>

			<div className="gui-obo-pers-decor">
				{COMPANION_DECOR_FLAGS.map(flag => (
					<div className="gui-obo-pers-decor-row" key={flag.key}>
						<span className="gui-obo-pers-label">{t(flag.labelKey as TranslationKey)}</span>
						<Switch
							checked={decor[flag.key]}
							disabled={!builtinSelected}
							ariaLabel={t(flag.labelKey as TranslationKey)}
							onChange={value => {
								setDecor({ ...decor, [flag.key]: value });
								setCompanionDecorFlag(flag.key, value);
							}}
						/>
					</div>
				))}
				<div className="gui-obo-pers-decor-row">
					<span className="gui-obo-pers-label">{t("settings.petAccessory")}</span>
					<div className="gui-obo-pet-accessories" role="radiogroup" aria-label={t("settings.petAccessory")}>
						{COMPANION_ACCESSORIES.map((value: CompanionAccessory) => (
							<button
								key={value}
								type="button"
								role="radio"
								aria-checked={decor.accessory === value}
								className={`gui-obo-seg${decor.accessory === value ? " gui-obo-seg--active" : ""}`}
								disabled={!builtinSelected}
								onClick={() => {
									setDecor({ ...decor, accessory: value });
									setCompanionAccessory(value);
								}}
							>
								{t(`pet accessory ${value}` as TranslationKey)}
							</button>
						))}
					</div>
				</div>
				<p className="gui-obo-pers-decor-note">
					{builtinSelected ? t("settings.petDecorDescription") : t("settings.petDecorDescriptionImported")}
				</p>
			</div>
		</div>
	);
}
