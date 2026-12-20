/**
 * Companion Settings → 多宠互动舞台、环境道具、棱镜光谱与徽章图鉴.
 */

import { Segmented } from "@musepi/client-core";
import {
	PET_BOND_CHANGED_EVENT,
	PET_INTERACTION_CATALOG,
	PET_RARITY_LABELS_ZH,
	type PetInteractionDef,
	readPetBondState,
	recordPetInteraction,
	resolvePetBondLevel,
} from "@musepi/client-core/src/lib/pet-bond";
import {
	PET_STAGE_CHANGED_EVENT,
	PET_STAGE_MAX_CAST,
	type PetHabitatId,
	type PetStageConfig,
	type PrismSpectrumId,
	readPetStageConfig,
	writePetStageConfig,
} from "@musepi/client-core/src/lib/pet-stage";
import {
	BUILTIN_PIXEL_PETS,
	compilePixelFrameToSvg,
	type PixelPetDefinition,
	svgTextToDataUrl,
} from "@musepi/client-core/src/lib/pixel-pets";
import { GuiSelect, Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import { AchievementBadgeGallery } from "./achievement-badge-gallery";
import { type ReactNode, useEffect, useMemo, useState } from "react";

const HABITAT_OPTIONS: Array<{ value: PetHabitatId; label: string }> = [
	{ value: "auto", label: "跟随季节（默认）" },
	{ value: "none", label: "无道具" },
	{ value: "blossom", label: "春日樱盆" },
	{ value: "campfire", label: "暖心篝火" },
	{ value: "coffee", label: "热气咖啡" },
	{ value: "crystal", label: "棱镜水晶" },
	{ value: "lantern", label: "小纸灯笼" },
	{ value: "books", label: "书堆" },
	{ value: "cactus", label: "仙人掌" },
	{ value: "hourglass", label: "沙漏" },
];

const SPECTRUM_OPTIONS: Array<{ value: PrismSpectrumId; label: string }> = [
	{ value: "accent", label: "品牌" },
	{ value: "warm", label: "暖金" },
	{ value: "cobalt", label: "钴蓝" },
	{ value: "iris", label: "鸢尾" },
	{ value: "amber", label: "琥珀" },
	{ value: "mono", label: "单色" },
];

function badgeIconUrl(item: PetInteractionDef): string {
	const h = item.icon.rows.length;
	const w = item.icon.rows[0]?.length ?? 10;
	return svgTextToDataUrl(compilePixelFrameToSvg({ width: w, height: h, palette: item.icon.palette }, item.icon.rows));
}

export function PetStageSettingsSection({ customPets }: { customPets: readonly PixelPetDefinition[] }): ReactNode {
	const [config, setConfig] = useState<PetStageConfig>(() => readPetStageConfig());
	const [bond, setBond] = useState(() => readPetBondState());
	const [badgesOpen, setBadgesOpen] = useState(false);
	const [galleryOpen, setGalleryOpen] = useState(false);
	const [selectedBadgeId, setSelectedBadgeId] = useState<string | null>(null);

	const badgeIcons = useMemo(() => {
		const map = new Map<string, string>();
		for (const item of PET_INTERACTION_CATALOG) map.set(item.id, badgeIconUrl(item));
		return map;
	}, []);

	useEffect(() => {
		const syncStage = (): void => setConfig(readPetStageConfig());
		const syncBond = (): void => setBond(readPetBondState());
		window.addEventListener(PET_STAGE_CHANGED_EVENT, syncStage);
		window.addEventListener(PET_BOND_CHANGED_EVENT, syncBond);
		return () => {
			window.removeEventListener(PET_STAGE_CHANGED_EVENT, syncStage);
			window.removeEventListener(PET_BOND_CHANGED_EVENT, syncBond);
		};
	}, []);

	const update = (patch: Partial<PetStageConfig>): void => {
		setConfig(writePetStageConfig(patch));
	};

	const allPets = [...BUILTIN_PIXEL_PETS, ...customPets];
	const toggleCastPet = (id: string): void => {
		const exists = config.cast.includes(id);
		if (exists) {
			if (config.cast.length <= 1) return;
			update({ cast: config.cast.filter(x => x !== id) });
		} else {
			if (config.cast.length >= PET_STAGE_MAX_CAST) return;
			update({ cast: [...config.cast, id] });
		}
	};

	const level = resolvePetBondLevel(bond.xp);
	const unlockedCount = Object.keys(bond.unlocked).length;
	const selectedBadge = selectedBadgeId ? PET_INTERACTION_CATALOG.find(item => item.id === selectedBadgeId) ?? null : null;
	const selectedRec = selectedBadge ? bond.unlocked[selectedBadge.id] : undefined;

	return (
		<div className="gui-settings-section">
			<div className="gui-settings-section-title">多宠互动舞台与棱镜光效</div>
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">启用多宠同台互动</div>
						<div className="gui-settings-row-desc">
							多只像素伙伴在输入框上沿漫步、跳越、拖拽叠罗汉（最高 5 层，底层触发受压表情），空闲后自动进入 z Z 休眠。
						</div>
					</div>
					<Switch
						checked={config.enabled}
						ariaLabel="启用多宠同台互动"
						onChange={next => update({ enabled: next })}
					/>
				</div>

				<Reveal open={config.enabled}>
					<div className="gui-settings-row gui-settings-row--stack">
						<div>
							<div className="gui-settings-row-label">出场伙伴（最多 {PET_STAGE_MAX_CAST} 只）</div>
							<div className="gui-settings-row-desc">点击增减同台角色；三击舞台上任意伙伴可切换极光彩蛋光晕。</div>
						</div>
						<div className="gui-pet-cast-row">
							{allPets.map(p => {
								const active = config.cast.includes(p.id);
								return (
									<button
										key={p.id}
										type="button"
										className={`gui-pet-cast-chip${active ? " is-active" : ""}`}
										aria-pressed={active}
										onClick={() => toggleCastPet(p.id)}
									>
										<span>{p.name}</span>
									</button>
								);
							})}
						</div>
					</div>

					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">环境道具</div>
							<div className="gui-settings-row-desc">默认随四季切换（春樱/夏仙人掌/秋灯笼/冬篝火，未启用季节主题时为咖啡杯），也可固定选择。</div>
						</div>
						<GuiSelect<PetHabitatId>
							ariaLabel="环境道具"
							value={config.habitat}
							options={HABITAT_OPTIONS}
							onChange={habitat => {
								update({ habitat });
								recordPetInteraction("habitat_switch");
							}}
						/>
					</div>
				</Reveal>

				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">输入框底部棱镜反光</div>
						<div className="gui-settings-row-desc">在输入框底边叠加柔和的多色光谱边缘高光，随减少动效与性能档位自动收敛。</div>
					</div>
					<Switch
						checked={config.prismRim}
						ariaLabel="输入框底部棱镜反光"
						onChange={prismRim => update({ prismRim })}
					/>
				</div>

				<Reveal open={config.prismRim}>
					<div className="gui-settings-row gui-settings-row--stack">
						<div>
							<div className="gui-settings-row-label">棱镜光谱色板</div>
							<div className="gui-settings-row-desc">切换底部棱镜边光与指针近场光的色彩基调。</div>
						</div>
						<Segmented<PrismSpectrumId>
							ariaLabel="棱镜光谱色板"
							className="gui-seg--wide"
							value={config.prismSpectrum}
							options={SPECTRUM_OPTIONS}
							onChange={prismSpectrum => update({ prismSpectrum })}
						/>
					</div>
				</Reveal>

				<div className="gui-settings-row gui-settings-row--stack">
					<div className="flex w-full items-center justify-between gap-3">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">
								羁绊 Lv.{level.level} · {level.labelZh}（{bond.xp} XP）
							</div>
							<div className="gui-settings-row-desc">
								已解锁 {unlockedCount} / {PET_INTERACTION_CATALOG.length} 枚像素徽章 · 点击任意徽章查看获取方式
							</div>
						</div>
						<div className="flex flex-none items-center gap-2">
							<button type="button" className="gui-btn" onClick={() => setGalleryOpen(true)}>
								3D 成就图鉴
							</button>
							<button type="button" className="gui-btn" onClick={() => setBadgesOpen(v => !v)}>
								{badgesOpen ? "收起图鉴" : "查看图鉴"}
							</button>
						</div>
					</div>
					<div className="gui-pet-bond-bar" aria-hidden="true">
						<span style={{ width: `${Math.round(level.progress * 100)}%` }} />
					</div>
					<Reveal open={badgesOpen} className="gui-pet-badges-reveal">
						<div className="gui-pet-badges-grid">
							{PET_INTERACTION_CATALOG.map(item => {
								const rec = bond.unlocked[item.id];
								const hiddenSecret = item.category === "secret" && !rec;
								const selected = selectedBadgeId === item.id;
								return (
									<button
										key={item.id}
										type="button"
										className={`gui-pet-badge-chip${rec ? " is-unlocked" : ""}${selected ? " is-selected" : ""}`}
										data-rarity={item.rarity}
										aria-pressed={selected}
										onClick={() => setSelectedBadgeId(prev => (prev === item.id ? null : item.id))}
									>
										<span className="gui-pet-badge-emblem" aria-hidden="true">
											<img
												src={badgeIcons.get(item.id)}
												alt=""
												width={22}
												height={22}
												draggable={false}
											/>
										</span>
										<span className="gui-pet-badge-copy">
											<span className="truncate">{hiddenSecret ? "???" : item.labelZh}</span>
											<span className="gui-pet-badge-meta tabular-nums">
												{PET_RARITY_LABELS_ZH[item.rarity]} · {rec ? `×${rec.count}` : `+${item.xp} XP`}
											</span>
										</span>
									</button>
								);
							})}
						</div>
						{selectedBadge && (
							<div className="gui-pet-badge-detail" data-rarity={selectedBadge.rarity}>
								<img
									src={badgeIcons.get(selectedBadge.id)}
									alt=""
									width={32}
									height={32}
									className={selectedRec ? "" : "is-locked"}
									draggable={false}
								/>
								<div className="min-w-0 flex-1">
									<div className="gui-pet-badge-detail__title">
										<span>{selectedBadge.category === "secret" && !selectedRec ? "隐藏彩蛋徽章" : selectedBadge.labelZh}</span>
										<span className="gui-pet-badge-detail__tag">
											{PET_RARITY_LABELS_ZH[selectedBadge.rarity]} · +{selectedBadge.xp} XP
										</span>
									</div>
									<div className="gui-pet-badge-detail__hint">
										{selectedBadge.category === "secret" && !selectedRec
											? "提示：在输入框舞台上试着多点几下同一只伙伴…"
											: selectedBadge.hintZh}
									</div>
								</div>
								<div className="gui-pet-badge-detail__stat tabular-nums">
									{selectedRec ? `已触发 ${selectedRec.count} 次` : "未解锁"}
								</div>
							</div>
						)}
					</Reveal>
				</div>
			</div>
			<AchievementBadgeGallery open={galleryOpen} onClose={() => setGalleryOpen(false)} />
		</div>
	);
}
