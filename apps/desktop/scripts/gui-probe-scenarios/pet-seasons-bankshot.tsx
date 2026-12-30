import { setLocale } from "@musepi/client-core";
import { ComposerSnowCap } from "@musepi/client-core/src/components/ComposerSnowOverlay";
import { type PetActorState, type PetStageSeasonId, writePetStageConfig } from "@musepi/client-core/src/lib/pet-stage";
import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

function rowActors(catYShift = 0): PetActorState[] {
	return [
		{
			id: "cat",
			petId: "pixel:cat",
			x: 56,
			vx: 0,
			dir: 1,
			yOffset: catYShift,
			vy: 0,
			mode: "idle",
			stackedOn: null,
			poseTimerMs: 2000,
			idleMs: 0,
			leapProgress: 0,
		},
		{
			id: "crab",
			petId: "pixel:crab",
			x: 162,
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
			id: "whale",
			petId: "pixel:deepy",
			x: 244,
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
}

const ROWS: Array<{
	key: string;
	label: string;
	season: PetStageSeasonId | null;
	sling?: { actorId: string; pullDx: number; pullDy: number };
}> = [
	{ key: "spring", label: "春季 · 樱花花垫 + 樱花发夹 + 春日樱盆（44px）", season: "spring" },
	{ key: "summer", label: "夏季 · 翡翠草甸 + 萤火草尖 + 遮阳草帽 + 仙人掌", season: "summer" },
	{ key: "autumn", label: "秋季 · 落叶厚毯 + 红枫发饰 + 纸灯笼", season: "autumn" },
	{ key: "winter", label: "冬季 · 厚实积雪 + 毛线帽 + 暖心篝火", season: "winter" },
	{ key: "none", label: "未开启季节主题 · 无头饰 + 热气咖啡", season: null },
	{
		key: "bankshot",
		label: "斜上方拉弓 · 向下反弹抛物线",
		season: "spring",
		sling: { actorId: "cat", pullDx: -42, pullDy: -40 },
	},
];

function SeasonsAndBankshotHarness() {
	return (
		<div
			data-probe-seasons=""
			style={{
				width: 1060,
				padding: "56px 24px 28px",
				background: "var(--color-bg)",
				display: "grid",
				gridTemplateColumns: "720px 1fr",
				gap: 28,
				alignItems: "start",
			}}
		>
			<div style={{ display: "flex", flexDirection: "column", gap: 58, minWidth: 0 }}>
				{ROWS.map(row => (
					<div
						key={row.key}
						className="gui-composer-shell gui-liquid-glass"
						data-snow={row.season ? "true" : undefined}
						data-season={row.season ?? undefined}
						style={{ position: "relative", padding: 4, borderRadius: "var(--radius-2xl)" }}
					>
						{row.season && <ComposerSnowCap season={row.season} />}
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
			<div style={{ minHeight: 340 }}>
				<ContextMenu
					open
					x={812}
					y={60}
					quotePreview="季以外其他季节主题有做相应的伙伴适配吗？没…"
					footerHint="Shift+右键：原生菜单"
					onClose={() => {}}
					items={[
						{ label: "复制", icon: "file-copy", onSelect: () => {} },
						{ label: "引用到输入框", icon: "file-text", onSelect: () => {} },
						{ divider: true, label: "旁路追问选区", icon: "sparkling", hint: "/btw", onSelect: () => {} },
						{ label: "基于选区规划", icon: "git-branch", hint: "/plan", onSelect: () => {} },
						{
							divider: true,
							label: "压缩上下文",
							icon: "collapse-vertical",
							hint: "/compact",
							onSelect: () => {},
						},
						{ label: "引导设定目标", icon: "star", hint: "/guided-goal", onSelect: () => {} },
					]}
				/>
			</div>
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
			await sleep(220);
		},
		async measure(body) {
			const accessories = Array.from(body.querySelectorAll<HTMLElement>("[data-season-accessory]")).map(
				el => el.dataset.seasonAccessory,
			);
			const habitats = Array.from(body.querySelectorAll<HTMLElement>("[data-habitat]")).map(
				el => el.dataset.habitat,
			);
			const footer = document.body.querySelector(".gui-context-footer");
			return {
				accessories,
				habitats,
				slingshotDots: body.querySelectorAll("[data-slingshot='active'] circle").length,
				hasTranscriptMenuFooter: Boolean(footer),
			};
		},
	},
} satisfies Record<string, GuiScenario>;
