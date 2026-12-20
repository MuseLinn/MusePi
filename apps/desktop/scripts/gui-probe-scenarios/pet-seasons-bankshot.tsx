import { setLocale } from "@musepi/client-core";
import { type PetActorState, type PetStageSeasonId, writePetStageConfig } from "@musepi/client-core/src/lib/pet-stage";
import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

function rowActors(catYShift = 0): PetActorState[] {
	return [
		{ id: "cat", petId: "pixel:cat", x: 56, vx: 0, dir: 1, yOffset: catYShift, vy: 0, mode: "idle", stackedOn: null, poseTimerMs: 2000, idleMs: 0, leapProgress: 0 },
		{ id: "crab", petId: "pixel:crab", x: 162, vx: 0, dir: 1, yOffset: 0, vy: 0, mode: "idle", stackedOn: null, poseTimerMs: 2000, idleMs: 0, leapProgress: 0 },
		{ id: "whale", petId: "pixel:deepy", x: 244, vx: 0, dir: -1, yOffset: 0, vy: 0, mode: "idle", stackedOn: null, poseTimerMs: 2000, idleMs: 0, leapProgress: 0 },
	];
}

const ROWS: Array<{ key: string; label: string; season: PetStageSeasonId | null; sling?: { actorId: string; pullDx: number; pullDy: number } }> = [
	{ key: "spring", label: "春季 · 樱花发夹 + 春日樱盆（44px）", season: "spring" },
	{ key: "summer", label: "夏季 · 遮阳草帽 + 仙人掌", season: "summer" },
	{ key: "autumn", label: "秋季 · 红枫发饰 + 纸灯笼", season: "autumn" },
	{ key: "winter", label: "冬季 · 毛线帽 + 暖心篝火", season: "winter" },
	{ key: "none", label: "未开启季节主题 · 无头饰 + 热气咖啡", season: null },
	{ key: "bankshot", label: "斜上方拉弓 · 向下反弹抛物线", season: "spring", sling: { actorId: "cat", pullDx: -42, pullDy: -40 } },
];

function SeasonsAndBankshotHarness() {
	return (
		<div
			data-probe-seasons=""
			style={{
				width: 760,
				padding: "36px 24px 24px",
				background: "var(--color-bg)",
				display: "flex",
				flexDirection: "column",
				gap: 44,
			}}
		>
			{ROWS.map(row => (
				<div key={row.key} className="gui-composer-shell gui-liquid-glass" style={{ position: "relative", padding: 4, borderRadius: "var(--radius-2xl)" }}>
					<div className="gui-composer-pet-anchor" data-pet="true" style={{ position: "relative" }}>
						<MultiPetStage
							initialActors={row.sling ? rowActors(-18) : rowActors(0)}
							habitatOverride="auto"
							seasonOverride={row.season}
							slingshotPreview={row.sling ?? null}
						/>
						<div
							className="gui-composer-frame"
							style={{
								position: "relative",
								padding: "12px 16px",
								borderRadius: "var(--radius-xl)",
								background: "var(--color-surface-raised)",
								boxShadow: "inset 0 0 0 1px var(--border)",
								fontSize: 13,
								color: "var(--color-text)",
							}}
						>
							{row.label}
						</div>
					</div>
				</div>
			))}
		</div>
	);
}

export default {
	"pet-seasons-bankshot": {
		capture: "[data-probe-seasons]",
		async render(root) {
			setLocale("zh-CN");
			writePetStageConfig({ enabled: true, prismRim: true, prismSpectrum: "accent", habitat: "auto" });
			await mount(<SeasonsAndBankshotHarness />, root);
			await sleep(160);
		},
		async measure(body) {
			const accessories = Array.from(body.querySelectorAll<HTMLElement>("[data-season-accessory]")).map(
				el => el.dataset.seasonAccessory,
			);
			const habitats = Array.from(body.querySelectorAll<HTMLElement>("[data-habitat]")).map(
				el => el.dataset.habitat,
			);
			return {
				accessories,
				habitats,
				slingshotDots: body.querySelectorAll("[data-slingshot='active'] circle").length,
			};
		},
	},
} satisfies Record<string, GuiScenario>;
