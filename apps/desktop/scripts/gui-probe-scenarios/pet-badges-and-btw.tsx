import { setLocale } from "@musepi/client-core";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import { PET_BOND_STORAGE_KEY, PET_INTERACTION_CATALOG } from "@musepi/client-core/src/lib/pet-bond";
import { writePetStageConfig } from "@musepi/client-core/src/lib/pet-stage";
import { compilePixelFrameToSvg, svgTextToDataUrl } from "@musepi/client-core/src/lib/pixel-pets";
import { BtwFloatingCard } from "@musepi/client-ui-conversation/src/client/BtwFloatingCard";
import { PetStageSettingsSection } from "../../src/plugins/ui-companion/pet-stage-section";
import { clickText, type GuiScenario, mount, sleep } from "../gui-probe-helpers";

function seedBondState() {
	const now = Date.now();
	localStorage.setItem(
		PET_BOND_STORAGE_KEY,
		JSON.stringify({
			xp: 137,
			unlocked: {
				poke: { count: 1, lastAt: now },
				pet: { count: 1, lastAt: now },
				stack: { count: 5, lastAt: now },
				toss: { count: 14, lastAt: now },
				wake: { count: 1, lastAt: now },
				aurora_secret: { count: 2, lastAt: now },
			},
		}),
	);
}

function PetBadgesHarness() {
	const secret = PET_INTERACTION_CATALOG.find(item => item.id === "aurora_secret")!;
	const iconUrl = svgTextToDataUrl(
		compilePixelFrameToSvg({ width: 10, height: 10, palette: secret.icon.palette }, secret.icon.rows),
	);
	return (
		<div
			data-probe-badges=""
			style={{
				width: 780,
				padding: "24px 24px 36px",
				background: "var(--color-bg)",
				position: "relative",
			}}
		>
			<div
				className="gui-pet-unlock-toast"
				style={{ position: "static", marginBottom: 14, width: "fit-content" }}
			>
				<img src={iconUrl} alt="" width={18} height={18} />
				<span>解锁新徽章 · 极光彩蛋</span>
				<span className="tabular-nums" style={{ color: "var(--color-accent)", fontWeight: 600 }}>
					+15 XP
				</span>
			</div>
			<PetStageSettingsSection customPets={[]} />
		</div>
	);
}

function BtwGlassHarness() {
	return (
		<div
			data-probe-btw-scene=""
			style={{
				position: "fixed",
				inset: 0,
				overflow: "hidden",
				background:
					"radial-gradient(420px circle at 82% 76%, color-mix(in oklab, var(--color-accent) 30%, transparent), transparent 64%), radial-gradient(360px circle at 64% 48%, color-mix(in oklab, #38bdf8 26%, transparent), transparent 62%), var(--color-bg)",
				padding: "26px 32px",
				color: "var(--color-text-muted)",
				fontSize: 13,
				lineHeight: 1.8,
			}}
		>
			<div style={{ maxWidth: 520, position: "fixed", right: 120, bottom: 180, opacity: 0.92 }}>
				<div style={{ fontWeight: 600, color: "var(--color-text)", marginBottom: 8 }}>
					主会话转录背景（用于检验液态玻璃透折射与层级）
				</div>
				<div>已更新 packages/client-core/src/lib/btw-store.ts 并统一 floating ↔ docked 共享状态。</div>
				<div
					style={{
						marginTop: 12,
						padding: "10px 14px",
						borderRadius: "var(--radius-lg)",
						background: "color-mix(in oklab, var(--color-accent) 18%, var(--surface))",
						border: "1px solid color-mix(in oklab, var(--color-accent) 32%, transparent)",
					}}
				>
					`session.ephemeralAsk` 默认复用当前会话提示词缓存，可在右上角切换 `provider/id`。
				</div>
				<div style={{ marginTop: 16 }}>
					已通过类型检查、CSS 令牌守护与徽章单元测试，准备截取亮暗双主题液态玻璃效果。
				</div>
			</div>
			<BtwFloatingCard
				turns={[
					{
						question: "当前旁路提问默认使用哪个模型？",
						answer:
							"默认跟随 `sideChannelModel` 配置（支持角色别名），未配置时复用当前会话模型以命中缓存；右上角可临时切换 `provider/id`。",
					},
					{
						question: "停靠到侧栏会丢失上下文吗？",
						answer: "不会。浮窗与右侧栏共享同一份 `btw-store` 会话态，切换视图无缝保留全部轮次。",
					},
				]}
				asking={false}
				modelOverride="anthropic/claude-4"
				modelOptions={[
					{ value: "anthropic/claude-4", label: "Claude 4 Sonnet (anthropic)" },
					{ value: "openai/gpt-5", label: "GPT-5 (openai)" },
					{ value: "google/gemini-2.5-pro", label: "Gemini 2.5 Pro (google)" },
				]}
				onModelChange={() => {}}
				onAsk={() => {}}
				onStop={() => {}}
				onBranch={async () => false}
				onDockToPanel={() => {}}
				onClose={() => {}}
			/>
		</div>
	);
}

export default {
	"pet-badges-reveal": {
		capture: "[data-probe-badges]",
		async render(root) {
			setLocale("zh-CN");
			seedBondState();
			writePetStageConfig({ enabled: true, prismRim: true, prismSpectrum: "accent", habitat: "auto" });
			await mount(<PetBadgesHarness />, root);
			await clickText(root, "button", "查看图鉴");
			await sleep(480);
			await clickText(root, "button", "极光彩蛋");
			await sleep(160);
		},
		async measure(body) {
			const reveal = body.querySelector<HTMLElement>(".gui-pet-badges-reveal");
			const grid = body.querySelector<HTMLElement>(".gui-pet-badges-grid");
			const card = body.querySelector<HTMLElement>(".gui-settings-group-card");
			const detail = body.querySelector<HTMLElement>(".gui-pet-badge-detail");
			const revealRect = reveal?.getBoundingClientRect();
			const gridRect = grid?.getBoundingClientRect();
			const cardRect = card?.getBoundingClientRect();
			const detailRect = detail?.getBoundingClientRect();
			const badgeImgs = Array.from(body.querySelectorAll<HTMLImageElement>(".gui-pet-badge-emblem img"));
			const loadedImgs = badgeImgs.filter(img => img.naturalWidth > 0).length;
			const trailingGapPx = cardRect && detailRect ? Math.round(cardRect.bottom - detailRect.bottom) : -1;
			const cols = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length : 0;
			return {
				badgeCount: badgeImgs.length,
				loadedImgs,
				cols,
				revealWidth: Math.round(revealRect?.width ?? 0),
				revealHeight: Math.round(revealRect?.height ?? 0),
				gridHeight: Math.round(gridRect?.height ?? 0),
				cardHeight: Math.round(cardRect?.height ?? 0),
				trailingGapPx,
				hasDetail: Boolean(detail),
				noBlankOverflow: trailingGapPx >= 0 && trailingGapPx <= 48,
			};
		},
	},
	"btw-floating-card": {
		capture: "viewport",
		async render(root) {
			setLocale("zh-CN");
			ensureLiquidGlass();
			await mount(<BtwGlassHarness />, root);
			await sleep(240);
		},
		async measure() {
			const card = document.body.querySelector<HTMLElement>(".gui-btw-card");
			const head = card?.querySelector<HTMLElement>(".gui-btw-head");
			const frost = card?.querySelector<HTMLElement>(".gui-liquid-glass-frost");
			const dockBtn = card?.querySelector<HTMLElement>("[aria-label='停靠到侧栏']");
			const trigger = card?.querySelector<HTMLElement>(".gui-btw-model .gui-select-trigger");
			const frostStyle = frost ? getComputedStyle(frost) : null;
			const headKids = head
				? Array.from(head.children).map(el => ({
						tag: el.tagName,
						w: Math.round(el.getBoundingClientRect().width),
						sw: el.scrollWidth,
					}))
				: [];
			return {
				hasLiquidGlass: Boolean(card?.classList.contains("gui-liquid-glass")),
				hasWarp: Boolean(card?.querySelector(".gui-liquid-glass-warp")),
				hasLgFilter: Boolean(card?.hasAttribute("data-lg-filter")),
				frostBackdropFilter: frostStyle?.backdropFilter ?? "none",
				cardWidth: Math.round(card?.getBoundingClientRect().width ?? 0),
				headClientW: head?.clientWidth ?? -1,
				headScrollW: head?.scrollWidth ?? -1,
				headScrollOverflow: head ? head.scrollWidth - head.clientWidth : -1,
				triggerWidth: Math.round(trigger?.getBoundingClientRect().width ?? 0),
				dockAfterContent: dockBtn ? getComputedStyle(dockBtn, "::after").content : "none",
				headKids,
				hasDockBtn: Boolean(dockBtn),
				hasCloseBtn: Boolean(card?.querySelector("[aria-label='关闭']")),
			};
		},
	},
} satisfies Record<string, GuiScenario>;
