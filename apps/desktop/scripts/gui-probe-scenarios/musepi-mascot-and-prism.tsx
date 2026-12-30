import { setLocale } from "@musepi/client-core";
import { ComposerSnowCap } from "@musepi/client-core/src/components/ComposerSnowOverlay";
import { type PetActorState, writePetStageConfig } from "@musepi/client-core/src/lib/pet-stage";
import {
	BUILTIN_PIXEL_PETS,
	compilePixelFrameToSvg,
	PIXEL_PET_FRAMES,
	type PixelPetFrameName,
	svgTextToDataUrl,
} from "@musepi/client-core/src/lib/pixel-pets";
import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import PetSettingsPage from "../../src/plugins/ui-companion/page";
import { PetStageSettingsSection } from "../../src/plugins/ui-companion/pet-stage-section";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

const FRAME_LABELS: Record<PixelPetFrameName, string> = {
	idle: "待机 idle",
	working: "工作中 working",
	happy: "开心 happy",
	sleep: "休眠 sleep",
};

function MascotAndCompanionHarness() {
	const musepi = BUILTIN_PIXEL_PETS.find(p => p.id === "pixel:musepi")!;
	const comparisons = BUILTIN_PIXEL_PETS.filter(p =>
		["pixel:musepi", "pixel:deepy", "pixel:crab", "pixel:cat"].includes(p.id),
	);
	const stageActors: PetActorState[] = [
		{
			id: "m",
			petId: "pixel:musepi",
			x: 52,
			vx: 0,
			dir: 1,
			yOffset: 0,
			vy: 0,
			mode: "idle",
			stackedOn: null,
			poseTimerMs: 2000,
			idleMs: 0,
			leapProgress: 0,
		},
		{
			id: "w",
			petId: "pixel:deepy",
			x: 140,
			vx: 0,
			dir: 1,
			yOffset: 0,
			vy: 0,
			mode: "idle",
			stackedOn: null,
			poseTimerMs: 2000,
			idleMs: 0,
			leapProgress: 0,
		},
		{
			id: "c",
			petId: "pixel:crab",
			x: 224,
			vx: 0,
			dir: 1,
			yOffset: 0,
			vy: 0,
			mode: "idle",
			stackedOn: null,
			poseTimerMs: 2000,
			idleMs: 0,
			leapProgress: 0,
		},
		{
			id: "k",
			petId: "pixel:cat",
			x: 306,
			vx: 0,
			dir: -1,
			yOffset: 0,
			vy: 0,
			mode: "idle",
			stackedOn: null,
			poseTimerMs: 2000,
			idleMs: 0,
			leapProgress: 0,
		},
	];

	return (
		<div
			data-probe-mascot=""
			style={{
				width: 980,
				padding: "24px 28px 32px",
				background: "var(--color-bg)",
				color: "var(--color-text)",
				display: "flex",
				flexDirection: "column",
				gap: 24,
			}}
		>
			<div>
				<div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>
					{musepi.name}（{musepi.id}）— {musepi.description}
				</div>
				<div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 12, marginTop: 10 }}>
					{PIXEL_PET_FRAMES.map(frame => {
						const url = svgTextToDataUrl(
							compilePixelFrameToSvg(
								{ width: musepi.width, height: musepi.height, palette: musepi.palette },
								musepi.frames[frame],
							),
						);
						return (
							<div
								key={frame}
								style={{
									borderRadius: "var(--radius-lg)",
									background: "var(--color-surface-raised)",
									boxShadow: "inset 0 0 0 1px var(--border)",
									padding: "16px 12px 12px",
									display: "flex",
									flexDirection: "column",
									alignItems: "center",
									gap: 10,
								}}
							>
								<img
									src={url}
									alt={`${musepi.name} ${frame}`}
									width={96}
									height={84}
									style={{ imageRendering: "pixelated" }}
									draggable={false}
								/>
								<div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>{FRAME_LABELS[frame]}</div>
							</div>
						);
					})}
				</div>
			</div>

			<div>
				<div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>
					同台比例对比（44px）：缪灵 · 小深鲸 · 珊瑚蟹 · 墨团猫
				</div>
				<div
					style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 12, marginBottom: 56 }}
				>
					{comparisons.map(pet => {
						const url = svgTextToDataUrl(
							compilePixelFrameToSvg(
								{ width: pet.width, height: pet.height, palette: pet.palette },
								pet.frames.idle,
							),
						);
						return (
							<div
								key={pet.id}
								style={{
									borderRadius: "var(--radius-lg)",
									background: "var(--color-surface-raised)",
									boxShadow: "inset 0 0 0 1px var(--border)",
									padding: "10px 12px",
									display: "flex",
									alignItems: "center",
									gap: 12,
								}}
							>
								<img
									src={url}
									alt={pet.name}
									width={48}
									height={42}
									style={{ imageRendering: "pixelated", flexShrink: 0 }}
									draggable={false}
								/>
								<div style={{ minWidth: 0 }}>
									<div style={{ fontSize: 13, fontWeight: 600 }}>{pet.name}</div>
									<div style={{ fontSize: 11, color: "var(--color-text-muted)" }}>{pet.id}</div>
								</div>
							</div>
						);
					})}
				</div>
				<div
					className="gui-composer-shell gui-liquid-glass"
					data-snow="true"
					data-season="winter"
					style={{ position: "relative", padding: 4, borderRadius: "var(--radius-2xl)", width: 640 }}
				>
					<ComposerSnowCap season="winter" />
					<div className="gui-composer-pet-anchor" data-pet="true" style={{ position: "relative" }}>
						<MultiPetStage initialActors={stageActors} habitatOverride="auto" seasonOverride="winter" />
						<div
							className="gui-composer-frame"
							style={{
								position: "relative",
								padding: "12px 16px",
								borderRadius: "var(--radius-xl)",
								background: "var(--color-surface-raised)",
								boxShadow: "inset 0 0 0 1px var(--border)",
								fontSize: 13,
							}}
						>
							输入框舞台预览（缪灵 perched alongside companions）
						</div>
					</div>
				</div>
			</div>

			<div style={{ maxWidth: 680 }}>
				<PetStageSettingsSection customPets={[]} />
			</div>
		</div>
	);
}

function AppearancePrismHarness() {
	return (
		<div
			data-probe-appearance-prism=""
			style={{
				width: 780,
				padding: "16px 24px 32px",
				background: "var(--color-bg)",
				color: "var(--color-text)",
			}}
		>
			<AppearanceSettingsPage rpc={null} />
		</div>
	);
}

export default {
	"musepi-mascot": {
		capture: "[data-probe-mascot]",
		async render(root) {
			setLocale("zh-CN");
			writePetStageConfig({ enabled: true, prismRim: true, prismSpectrum: "accent", habitat: "auto" });
			await mount(<MascotAndCompanionHarness />, root);
			await sleep(200);
		},
		async measure(body) {
			const petSectionText = body.querySelector(".gui-settings-section")?.textContent ?? "";
			const musepi = BUILTIN_PIXEL_PETS.find(p => p.id === "pixel:musepi")!;
			return {
				mascotName: musepi.name,
				companionTitle: body.querySelector(".gui-settings-section-title")?.textContent?.trim() ?? "",
				hasPrismInCompanion: petSectionText.includes("棱镜反光") || petSectionText.includes("棱镜光谱"),
			};
		},
	},
	"appearance-prism": {
		capture: "[data-probe-appearance-effects]",
		async render(root) {
			setLocale("zh-CN");
			writePetStageConfig({ enabled: true, prismRim: true, prismSpectrum: "accent", habitat: "auto" });
			await mount(<AppearancePrismHarness />, root);
			await sleep(240);
			// Locate the real "效果" section card containing prism controls and tag it for crisp capture.
			const sections = Array.from(document.querySelectorAll<HTMLElement>(".gui-settings-section"));
			const effects = sections.find(el => el.textContent?.includes("输入框底部棱镜反光"));
			if (effects) {
				effects.setAttribute("data-probe-appearance-effects", "");
				effects.style.padding = "16px 20px";
				effects.style.background = "var(--color-bg)";
				effects.scrollIntoView({ block: "start" });
			}
			await sleep(120);
		},
		async measure(body) {
			const effects = body.querySelector("[data-probe-appearance-effects]");
			const segItems = Array.from(effects?.querySelectorAll<HTMLElement>(".gui-seg-item") ?? []);
			const truncated = segItems.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent);
			return {
				hasPrismRimRow: Boolean(effects?.textContent?.includes("输入框底部棱镜反光")),
				hasPrismSpectrumRow: Boolean(effects?.textContent?.includes("棱镜光谱色板")),
				spectrumLabels: segItems.map(el => el.textContent?.trim()),
				truncatedLabels: truncated,
			};
		},
	},
	"companion-pixel-creator": {
		capture: "[data-pixel-session-panel]",
		async render(root) {
			setLocale("zh-CN");
			localStorage.setItem("musepi-gui-pet-id", "pixel:musepi");
			localStorage.setItem("musepi-gui-pet-pixel-id", "pixel:musepi");
			localStorage.setItem("musepi-gui-pet-enabled", "1");
			await mount(
				<div
					data-probe-creator=""
					style={{
						width: 820,
						padding: "18px 24px 28px",
						background: "var(--color-bg)",
						color: "var(--color-text)",
					}}
				>
					<PetSettingsPage rpc={null} />
				</div>,
				root,
			);
			await sleep(240);
			const toggle = root.querySelector<HTMLButtonElement>("[data-pixel-session-toggle]");
			toggle?.click();
			await sleep(220);
			const panel = root.querySelector<HTMLElement>("[data-pixel-session-panel]");
			panel?.scrollIntoView({ block: "center" });
			await sleep(120);
		},
		async measure(body) {
			const panel = body.querySelector("[data-pixel-session-panel]");
			const hasFileImageBtn = Boolean(panel?.textContent?.includes("参考图转草稿"));
			const hasRefToggle = Boolean(panel?.textContent?.includes("附带参考图"));
			const hasMusepiCard = Boolean(body.textContent?.includes("缪灵"));
			return { hasPanel: Boolean(panel), hasFileImageBtn, hasRefToggle, hasMusepiCard };
		},
	},
} satisfies Record<string, GuiScenario>;
