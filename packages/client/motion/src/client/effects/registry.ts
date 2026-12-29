/**
 * Unified classic motion-effect catalog, dispatcher, and plugin registry.
 *
 * Mirrors `ui-theme/skins.ts`: contributed plugin effects merge ahead of
 * built-ins (`contributed → built-in`, first id wins), and every CSS color
 * string is sanitized against `url()`, `image*()`, and `expression()`.
 */

import { MOTION_PRESETS_CHANGED_EVENT } from "../send-flight-curves";
import {
	playAttentionBounce,
	playConfetti,
	playDisintegrate,
	playGenie,
	playGooeyMorph,
	playStampThud,
} from "./classic-effects";
import { playComicPuff, playRipple, playSpark, playSpeedline } from "./landing-effects";
import { type EffectHandle, noopEffectHandle, playPoof } from "./poof";

export type SendLandingEffectId = "poof-random" | "comic-puff" | "ripple" | "spark" | "speedline" | "none";
export type ExtensionMotionEffectBase = "poof" | "comic-puff" | "ripple" | "spark" | "speedline";

export type ClassicMotionEffectId =
	| "poof-random"
	| "poof-vanish"
	| "comic-puff"
	| "ripple"
	| "spark"
	| "speedline"
	| "genie"
	| "attention-bounce"
	| "invisible-ink"
	| "gooey-morph"
	| "magnetic-sheen"
	| "confetti"
	| "stamp-thud"
	| "disintegrate";

export interface MotionEffectSpec {
	id: string;
	displayName: string;
	base: ExtensionMotionEffectBase | "none";
	colors?: {
		primary?: string;
		secondary?: string;
	};
	scale?: number;
	durationMs?: number;
	source?: "builtin" | "plugin";
}

export interface ClassicMotionCatalogEntry {
	id: ClassicMotionEffectId;
	name: string;
	nameEn: string;
	origin: string;
	category: "landing" | "exit" | "attention" | "privacy" | "surface" | "celebration";
	plannedTargets: readonly string[];
	reducedMotionBehavior: string;
}

export const DEFAULT_SEND_LANDING_EFFECT_ID: SendLandingEffectId = "poof-random";

export const BUILTIN_SEND_LANDING_EFFECTS: readonly MotionEffectSpec[] = [
	{ id: "poof-random", displayName: "Random Poof", base: "poof", source: "builtin" },
	{ id: "comic-puff", displayName: "Comic Puff", base: "comic-puff", source: "builtin" },
	{ id: "ripple", displayName: "Glass Ripple", base: "ripple", source: "builtin" },
	{ id: "spark", displayName: "Starburst Spark", base: "spark", source: "builtin" },
	{ id: "speedline", displayName: "Speedline Pop", base: "speedline", source: "builtin" },
	{ id: "none", displayName: "None", base: "none", source: "builtin" },
];

export const CLASSIC_MOTION_EFFECTS: readonly ClassicMotionCatalogEntry[] = [
	{
		id: "poof-random",
		name: "随机白烟噗",
		nameEn: "Random Poof",
		origin: "macOS Dock Poof",
		category: "landing",
		plannedTargets: ["用户消息气泡落地", "草稿投递完成"],
		reducedMotionBehavior: "直接落位，无云团",
	},
	{
		id: "poof-vanish",
		name: "白烟消失噗",
		nameEn: "Vanish Poof",
		origin: "macOS Dock Poof",
		category: "exit",
		plannedTargets: ["输入框附件芯片移除", "模式按钮切换消失", "快捷标签删除"],
		reducedMotionBehavior: "即时隐藏/移除",
	},
	{
		id: "comic-puff",
		name: "Q 弹漫画噗烟",
		nameEn: "Comic Puff",
		origin: "Cartoon Puff",
		category: "landing",
		plannedTargets: ["消息落地可选预设", "桌宠互动回馈"],
		reducedMotionBehavior: "直接落位，无粒子",
	},
	{
		id: "ripple",
		name: "液态玻璃涟漪",
		nameEn: "Glass Ripple",
		origin: "Material / Glass Specular",
		category: "landing",
		plannedTargets: ["消息落地可选预设", "发送按钮确认", "主题切换"],
		reducedMotionBehavior: "静态高亮态",
	},
	{
		id: "spark",
		name: "微星芒",
		nameEn: "Starburst Spark",
		origin: "Classic Sparkle",
		category: "landing",
		plannedTargets: ["消息落地可选预设", "收藏/星标切换"],
		reducedMotionBehavior: "即时状态切换",
	},
	{
		id: "speedline",
		name: "漫画速度线",
		nameEn: "Speedline Pop",
		origin: "Persona / Celeste UI",
		category: "landing",
		plannedTargets: ["消息落地可选预设", "命令面板快捷执行确认"],
		reducedMotionBehavior: "无放射线",
	},
	{
		id: "genie",
		name: "神奇吸入",
		nameEn: "Genie Suck-in",
		origin: "macOS Dock Genie",
		category: "exit",
		plannedTargets: ["消息收进排队胶囊", "通知收进铃铛图标", "卡片收进右侧栏"],
		reducedMotionBehavior: "直接折叠/淡出",
	},
	{
		id: "attention-bounce",
		name: "重力弹跳提醒",
		nameEn: "Attention Bounce",
		origin: "macOS Dock Bounce",
		category: "attention",
		plannedTargets: ["后台子代理完成", "待审批 Agent Island / 图标提醒"],
		reducedMotionBehavior: "静态徽标提示",
	},
	{
		id: "invisible-ink",
		name: "隐形墨水粒子遮罩",
		nameEn: "Invisible Ink",
		origin: "iMessage Invisible Ink",
		category: "privacy",
		plannedTargets: ["密钥库明文窥视", "敏感环境变量预览", "剧透/折叠思考预览"],
		reducedMotionBehavior: "点击直接切换显示，无闪烁粒子",
	},
	{
		id: "gooey-morph",
		name: "液态融合变形",
		nameEn: "Gooey Pill Morph",
		origin: "Dynamic Island",
		category: "surface",
		plannedTargets: ["Agent Island 合并/分叉副胶囊", "录音/排队态切换"],
		reducedMotionBehavior: "普通几何显隐，无融合滤镜",
	},
	{
		id: "magnetic-sheen",
		name: "磁吸微弹 + 表面扫光",
		nameEn: "Magnetic Sheen",
		origin: "Nintendo Switch Focus",
		category: "surface",
		plannedTargets: ["欢迎页快捷卡片", "主题预设卡", "插件市场卡片"],
		reducedMotionBehavior: "静态边框高亮，无位移与光扫",
	},
	{
		id: "confetti",
		name: "微型纸屑礼花",
		nameEn: "Micro Confetti",
		origin: "Indie Game Celebration",
		category: "celebration",
		plannedTargets: ["首次引导完成", "插件安装成功", "任务清单全部清零"],
		reducedMotionBehavior: "静默成功提示",
	},
	{
		id: "stamp-thud",
		name: "印章落定",
		nameEn: "Stamp Thud",
		origin: "Paper Mario / Stamp UX",
		category: "attention",
		plannedTargets: ["审批卡点击批准/拒绝定格", "校验通过", "任务归档"],
		reducedMotionBehavior: "直接显示最终态徽章",
	},
	{
		id: "disintegrate",
		name: "化灰消散",
		nameEn: "Disintegrate Dust",
		origin: "Particle Erosion",
		category: "exit",
		plannedTargets: ["通知中心删除/清空", "历史条目移除"],
		reducedMotionBehavior: "160ms 短淡出",
	},
];

const UNSAFE_CSS_RE = /url\s*\(|image[-\w]*\s*\(|expression\s*\(/i;
const VALID_BASES = new Set<string>(["poof", "comic-puff", "ripple", "spark", "speedline"]);

let contributedEffects: MotionEffectSpec[] = [];
const customRenderers = new Map<
	string,
	(target: Element, options?: { scale?: number; durationMs?: number; playbackRate?: number }) => EffectHandle
>();

function safeColor(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || UNSAFE_CSS_RE.test(trimmed)) return undefined;
	return trimmed;
}

/** Validate and sanitize a plugin-contributed landing effect declaration. */
export function validateMotionEffect(raw: unknown): MotionEffectSpec | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || r.id.trim().length === 0) return null;
	if (typeof r.displayName !== "string" || r.displayName.trim().length === 0) return null;
	if (typeof r.base !== "string" || !VALID_BASES.has(r.base)) return null;
	const rawColors = (typeof r.colors === "object" && r.colors !== null ? r.colors : null) as Record<
		string,
		unknown
	> | null;
	const primary = rawColors ? safeColor(rawColors.primary) : undefined;
	const secondary = rawColors ? safeColor(rawColors.secondary) : undefined;
	const scale =
		typeof r.scale === "number" && Number.isFinite(r.scale) ? Math.min(1.8, Math.max(0.5, r.scale)) : undefined;
	const durationMs =
		typeof r.durationMs === "number" && Number.isFinite(r.durationMs)
			? Math.min(1200, Math.max(160, Math.round(r.durationMs)))
			: undefined;
	return {
		id: r.id.trim(),
		displayName: r.displayName.trim(),
		base: r.base as ExtensionMotionEffectBase,
		...(primary || secondary
			? { colors: { ...(primary ? { primary } : {}), ...(secondary ? { secondary } : {}) } }
			: {}),
		...(scale !== undefined ? { scale } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		source: "plugin",
	};
}

function notifyPresetsChanged(): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(MOTION_PRESETS_CHANGED_EVENT));
	}
}

/** Replace plugin-contributed landing effects (`contributed → built-in`). */
export function setContributedMotionEffects(effects: readonly MotionEffectSpec[]): void {
	const validated = effects
		.map(item => validateMotionEffect(item))
		.filter((item): item is MotionEffectSpec => item !== null);
	if (JSON.stringify(validated) === JSON.stringify(contributedEffects)) return;
	contributedEffects = validated;
	notifyPresetsChanged();
}

/** Register a custom imperative renderer for a plugin effect id. */
export function registerCustomEffectRenderer(
	id: string,
	renderer: (
		target: Element,
		options?: { scale?: number; durationMs?: number; playbackRate?: number },
	) => EffectHandle,
): () => void {
	customRenderers.set(id, renderer);
	return () => {
		if (customRenderers.get(id) === renderer) customRenderers.delete(id);
	};
}

/** Merged landing-effect catalog (`contributed → built-in`, first id wins). */
export function getSendLandingEffects(): MotionEffectSpec[] {
	const seen = new Set<string>();
	const out: MotionEffectSpec[] = [];
	for (const effect of [...contributedEffects, ...BUILTIN_SEND_LANDING_EFFECTS]) {
		if (seen.has(effect.id)) continue;
		seen.add(effect.id);
		out.push(effect);
	}
	return out;
}

/** Resolve a landing effect by id, falling back to `poof-random`. */
export function getSendLandingEffect(id: string | null | undefined): MotionEffectSpec {
	const list = getSendLandingEffects();
	return list.find(e => e.id === id) ?? BUILTIN_SEND_LANDING_EFFECTS[0]!;
}

/** Dispatch any message-landing effect (built-in or plugin-contributed). */
export function playSendLandingEffect(
	id: string | null | undefined,
	target: Element,
	options: { playbackRate?: number; borderRadiusPx?: number; zIndex?: number } = {},
): EffectHandle {
	const spec = getSendLandingEffect(id);
	if (spec.base === "none") return noopEffectHandle();
	const renderer = customRenderers.get(spec.id);
	if (renderer) {
		return renderer(target, {
			scale: spec.scale,
			durationMs: spec.durationMs,
			playbackRate: options.playbackRate,
		});
	}
	const shared = {
		scale: spec.scale,
		durationMs: spec.durationMs,
		color: spec.colors?.primary,
		playbackRate: options.playbackRate,
		borderRadiusPx: options.borderRadiusPx,
		zIndex: options.zIndex,
	};
	switch (spec.base) {
		case "poof":
			return playPoof(target, {
				...shared,
				mode: "surround",
				variant: "random",
				speckColor: spec.colors?.secondary,
			});
		case "comic-puff":
			return playComicPuff(target, shared);
		case "ripple":
			return playRipple(target, shared);
		case "spark":
			return playSpark(target, shared);
		case "speedline":
			return playSpeedline(target, shared);
		default:
			return noopEffectHandle();
	}
}

/** Convenience dispatcher covering all classic one-shot effects. */
export function playMotionEffect(
	id: Exclude<ClassicMotionEffectId, "invisible-ink" | "magnetic-sheen">,
	target: HTMLElement,
	options: {
		anchor?: Element | { left: number; top: number; width: number; height: number };
		playbackRate?: number;
		color?: string;
		durationMs?: number;
	} = {},
): EffectHandle {
	switch (id) {
		case "poof-random":
			return playPoof(target, { mode: "surround", variant: "random", ...options });
		case "poof-vanish":
			return playPoof(target, { mode: "vanish", ...options });
		case "comic-puff":
			return playComicPuff(target, options);
		case "ripple":
			return playRipple(target, options);
		case "spark":
			return playSpark(target, options);
		case "speedline":
			return playSpeedline(target, options);
		case "genie":
			return playGenie(target, options.anchor ?? { left: 0, top: 0, width: 24, height: 24 }, options);
		case "attention-bounce":
			return playAttentionBounce(target, options);
		case "gooey-morph":
			return playGooeyMorph(target, options);
		case "confetti":
			return playConfetti(target, options);
		case "stamp-thud":
			return playStampThud(target, options);
		case "disintegrate":
			return playDisintegrate(target, options);
		default:
			return noopEffectHandle();
	}
}
