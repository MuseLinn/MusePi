import { setLocale } from "@musepi/client-core";
import { type PetActorState, writePetStageConfig } from "@musepi/client-core/src/lib/pet-stage";
import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

const SLING_ACTORS: PetActorState[] = [
	{
		id: "cat",
		petId: "pixel:cat",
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
		id: "crab",
		petId: "pixel:crab",
		x: 196,
		vx: 0,
		dir: -1,
		yOffset: 0,
		vy: 0,
		mode: "carried",
		stackedOn: null,
		poseTimerMs: 2000,
		idleMs: 0,
		leapProgress: 0,
	},
	{
		id: "whale",
		petId: "pixel:deepy",
		x: 196,
		vx: 0,
		dir: -1,
		yOffset: -20,
		vy: 0,
		mode: "idle",
		stackedOn: "crab",
		poseTimerMs: 2000,
		idleMs: 0,
		leapProgress: 0,
	},
];

function PetSlingshotHarness() {
	return (
		<div
			data-probe-slingshot=""
			style={{
				width: 760,
				padding: "130px 28px 36px",
				background: "var(--color-bg)",
			}}
		>
			<div
				className="gui-composer-shell gui-liquid-glass"
				style={{ position: "relative", padding: 4, borderRadius: "var(--radius-2xl)" }}
			>
				<div className="gui-composer-pet-anchor" data-pet="true" style={{ position: "relative" }}>
					<MultiPetStage
						initialActors={SLING_ACTORS}
						habitatOverride="campfire"
						slingshotPreview={{ actorId: "cat", pullDx: -42, pullDy: 46 }}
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
							弹弓蓄力中 · 右键任意伙伴「弹弓发射」或按住 Shift 拖拽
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
							<span>松手发射 · 撞倒叠罗汉</span>
							<span>Esc 取消</span>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

export default {
	"pet-slingshot": {
		capture: "[data-probe-slingshot]",
		async render(root) {
			setLocale("zh-CN");
			writePetStageConfig({ enabled: true, prismRim: true, prismSpectrum: "amber", habitat: "campfire" });
			await mount(<PetSlingshotHarness />, root);
			await sleep(160);
		},
		async measure(body) {
			const sling = body.querySelector<SVGElement>("[data-slingshot='active']");
			const dots = sling ? sling.querySelectorAll("circle").length : 0;
			return {
				elements: measure(body, {
					stage: "[data-pet-stage='multi']",
				}),
				slingshotActive: Boolean(sling),
				trajectoryDots: dots,
			};
		},
		expect: {
			stage: { "box.w": { min: 140 } },
		},
	},
} satisfies Record<string, GuiScenario>;
