import { setLocale } from "@musepi/client-core";
import { type PetActorState, writePetStageConfig } from "@musepi/client-core/src/lib/pet-stage";
import { initPointerLightAutoBind } from "@musepi/client-core/src/lib/pointer-light-bus";
import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { PetStageSettingsSection } from "../../src/plugins/ui-companion/pet-stage-section";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

const SHOWCASE_ACTORS: PetActorState[] = [
	{
		id: "crab",
		petId: "pixel:crab",
		x: 56,
		vx: 0,
		dir: 1,
		yOffset: 0,
		vy: 0,
		mode: "carried",
		stackedOn: null,
		poseTimerMs: 2000,
		idleMs: 0,
		leapProgress: 0,
	},
	{
		id: "cat",
		petId: "pixel:cat",
		x: 56,
		vx: 0,
		dir: 1,
		yOffset: -20,
		vy: 0,
		mode: "idle",
		stackedOn: "crab",
		poseTimerMs: 2000,
		idleMs: 0,
		leapProgress: 0,
	},
	{
		id: "whale",
		petId: "pixel:deepy",
		x: 162,
		vx: 0,
		dir: 1,
		yOffset: 0,
		vy: 0,
		mode: "sleep",
		stackedOn: null,
		poseTimerMs: 2000,
		idleMs: 60000,
		leapProgress: 0,
	},
];

function MultiPetPrismHarness() {
	return (
		<div
			data-probe-multi-pet=""
			style={{
				width: 1040,
				minHeight: 620,
				padding: "56px 24px 28px",
				background: "var(--color-bg)",
				display: "grid",
				gridTemplateColumns: "700px 1fr",
				gap: 28,
				alignItems: "start",
			}}
		>
			<div style={{ minWidth: 0 }}>
				{/* Simulated composer card with stacked multi-pet stage + campfire + winter hat + bottom prism rim */}
				<div
					className="gui-composer-shell gui-liquid-glass"
					style={{ position: "relative", padding: 4, borderRadius: "var(--radius-2xl)" }}
				>
					<div className="gui-composer-pet-anchor" data-pet="true" style={{ position: "relative" }}>
						<MultiPetStage
							initialActors={SHOWCASE_ACTORS}
							habitatOverride="campfire"
							winterOverride
							auroraActorId="cat"
						/>
						<div
							className="gui-composer-frame"
							style={{
								position: "relative",
								padding: "14px 16px 12px",
								borderRadius: "var(--radius-xl)",
								background: "var(--color-surface-raised)",
								boxShadow: "inset 0 0 0 1px var(--border)",
							}}
						>
							<div style={{ color: "var(--color-text)", fontSize: 14, minHeight: 28 }}>
								还有什么遗漏的事项？多只像素伙伴叠在输入框上沿啦
							</div>
							<div
								style={{
									display: "flex",
									justifyContent: "space-between",
									marginTop: 10,
									fontSize: 12,
									color: "var(--color-text-muted)",
								}}
							>
								<span>+ · Gemini · 极速</span>
								<span>多宠舞台 · 叠罗汉 · z Z 休眠 · 棱镜底边</span>
							</div>
						</div>
					</div>
				</div>

				<div style={{ marginTop: 18 }}>
					<PetStageSettingsSection customPets={[]} />
				</div>
			</div>

			{/* Right-hand open column keeps ContextMenu clear of the composer top-avoidance clamp */}
			<div style={{ minHeight: 280 }}>
				<ContextMenu
					x={812}
					y={92}
					open
					onClose={() => {}}
					quotePreview="拖拽伙伴到另一只上方即可叠罗汉"
					quickActions={[
						{ label: "引用", icon: "file-text", onSelect: () => {} },
						{ label: "复制", icon: "file-copy", onSelect: () => {} },
						{ label: "分叉", icon: "git-branch", onSelect: () => {} },
					]}
					items={[
						{ label: "在新窗口打开", icon: "external-link", onSelect: () => {} },
						{ label: "折叠本轮", icon: "collapse-vertical", onSelect: () => {} },
						{ divider: true, label: "导出为 Markdown", icon: "download", onSelect: () => {} },
					]}
				/>
			</div>
		</div>
	);
}

let disposeAutoBind: (() => void) | null = null;

async function renderShowcase(root: HTMLElement): Promise<void> {
	setLocale("zh-CN");
	writePetStageConfig({ enabled: true, prismRim: true, prismSpectrum: "iris", habitat: "campfire" });
	await mount(<MultiPetPrismHarness />, root);
	disposeAutoBind?.();
	disposeAutoBind = initPointerLightAutoBind();
	await sleep(160);
	const menu = document.body.querySelector<HTMLElement>(".gui-menu-popup");
	if (menu) {
		const rect = menu.getBoundingClientRect();
		window.dispatchEvent(
			new MouseEvent("contextmenu", { clientX: rect.left + 40, clientY: rect.top + 28, bubbles: true }),
		);
		await sleep(160);
	}
}

export default {
	"multi-pet-prism": {
		capture: "[data-probe-multi-pet]",
		async render(root) {
			await renderShowcase(root);
		},
		async measure(body) {
			const stage = body.querySelector<HTMLElement>("[data-pet-stage='multi']");
			const carried = body.querySelector<HTMLElement>("[data-actor-mode='carried']");
			const stacked = body.querySelector<HTMLElement>("[data-stacked-on='crab']");
			const sleeping = body.querySelector<HTMLElement>("[data-actor-mode='sleep']");
			const prop = body.querySelector<HTMLElement>("[data-habitat='campfire']");
			const rail = document.body.querySelector<HTMLElement>(".gui-context-rail");
			const quote = document.body.querySelector<HTMLElement>(".gui-context-quote");
			return {
				elements: measure(body, {
					stage: "[data-pet-stage='multi']",
					prop: "[data-habitat='campfire']",
				}),
				stageOk: Boolean(stage && carried && stacked && sleeping && prop),
				menuExtrasOk: Boolean(rail && quote),
				prismRimAttr: document.documentElement.dataset.prismRim ?? "",
				prismSpectrumAttr: document.documentElement.dataset.prismSpectrum ?? "",
			};
		},
		expect: {
			stage: { "box.w": { min: 140 } },
			prop: { "box.w": { min: 20 } },
		},
	},
} satisfies Record<string, GuiScenario>;
