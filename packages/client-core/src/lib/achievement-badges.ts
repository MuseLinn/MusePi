/**
 * MusePi Achievement Badge Catalog (0.8.4 preview gallery).
 *
 * Uses exact rendering specs from the badge prototype brief with vendored
 * `badgecraft@0.3.2` (MIT):
 * - hexagon = streak (`silver` / `brushed-silver`, legendary `platinum` + `holographic` embossed)
 * - circle = milestone (`gold` / `brushed-gold`)
 * - shield = challenge (`holographic` rim + `glitter`)
 *
 * Achievement event counters and unlocking persistence are intentionally left
 * unfabricated until v0.8.4 wires real daemon event sources.
 */

import type {
	BadgecraftEnvironment,
	BadgecraftMaterialSpec,
	BadgecraftOptions,
	BadgecraftReliefSpec,
	BadgecraftShape,
} from "../vendor/badgecraft";

export type AchievementTier = "silver" | "gold" | "holographic" | "legendary";

export interface AchievementBadgeDef {
	id: string;
	shape: BadgecraftShape;
	shapeLabelZh: string;
	tier: AchievementTier;
	tierLabelZh: string;
	titleZh: string;
	descZh: string;
	target: number;
	unitZh: string;
	dataSourceNoteZh: string;
	enamelPrimary: string;
	enamelDark: string;
	enamelLight: string;
	motif:
		| { kind: "number"; value: string; size?: number }
		| { kind: "flag" }
		| { kind: "planet" }
		| { kind: "clock" }
		| { kind: "branch" }
		| { kind: "moon_stars" }
		| { kind: "mountain" }
		| { kind: "check" };
}

export interface AchievementBadgeProgress {
	unlocked: boolean;
	current: number;
	unlockedAt?: string;
}

export const BADGE_FONT_STACK =
	"-apple-system,BlinkMacSystemFont,'SF Pro Display','PingFang SC','Noto Sans CJK SC','Microsoft YaHei',sans-serif";

export const BADGE_DEFAULT_RELIEF: BadgecraftReliefSpec = {
	depth: 0.05,
	thickness: 0.03,
	floor: 0.3,
	edge: 0.014,
	enamelLevel: 0.16,
	enamelDome: 0.12,
	ao: 0.45,
	smoothing: 1.3,
};

export const BADGE_BACK_RELIEF: BadgecraftReliefSpec = {
	...BADGE_DEFAULT_RELIEF,
	depth: 0.06,
	smoothing: 1.2,
};

export const BADGE_ENVIRONMENTS: ReadonlyArray<{ value: BadgecraftEnvironment; label: string }> = [
	{ value: "studio", label: "影棚 Studio" },
	{ value: "soft", label: "柔光 Soft" },
	{ value: "sunset", label: "日落 Sunset" },
	{ value: "night", label: "夜幕 Night" },
	{ value: "neon", label: "霓虹 Neon" },
];

export const BADGE_QUALITY_CLOSEUP = 1536;
export const BADGE_QUALITY_GRID = 512;
export const BADGE_LOCKED_COLOR = "#2c2c31";
export const BADGE_POSE_FRONT = { pitch: -5, yaw: -8 } as const;
export const BADGE_POSE_BACK = { pitch: 5, yaw: 172 } as const;

export const ACHIEVEMENT_BADGES: readonly AchievementBadgeDef[] = [
	// ── Streak (Hexagon) ─────────────────────────────────────────────────────
	{
		id: "streak_7",
		shape: "hexagon",
		shapeLabelZh: "连续",
		tier: "silver",
		tierLabelZh: "拉丝银",
		titleZh: "连续 7 天",
		descZh: "连续 7 天与 MusePi 开启真实会话",
		target: 7,
		unitZh: "天",
		dataSourceNoteZh: "待 0.8.4 接入 session_dates",
		enamelPrimary: "#3B6EB5",
		enamelDark: "#264B82",
		enamelLight: "#6E9CD8",
		motif: { kind: "number", value: "7", size: 84 },
	},
	{
		id: "streak_30",
		shape: "hexagon",
		shapeLabelZh: "连续",
		tier: "silver",
		tierLabelZh: "拉丝银",
		titleZh: "连续 30 天",
		descZh: "连续 30 天保持协作习惯",
		target: 30,
		unitZh: "天",
		dataSourceNoteZh: "待 0.8.4 接入 session_dates",
		enamelPrimary: "#1F8A70",
		enamelDark: "#125E4C",
		enamelLight: "#4CB99C",
		motif: { kind: "number", value: "30", size: 68 },
	},
	{
		id: "streak_100",
		shape: "hexagon",
		shapeLabelZh: "连续",
		tier: "legendary",
		tierLabelZh: "铂金全息浮雕",
		titleZh: "百日传奇",
		descZh: "连续 100 天与 MusePi 同行（全金属浮雕）",
		target: 100,
		unitZh: "天",
		dataSourceNoteZh: "待 0.8.4 接入 session_dates",
		enamelPrimary: "#C7CCD6",
		enamelDark: "#8D95A5",
		enamelLight: "#EEF0F6",
		motif: { kind: "number", value: "100", size: 54 },
	},

	// ── Milestone (Circle) ───────────────────────────────────────────────────
	{
		id: "first_task",
		shape: "circle",
		shapeLabelZh: "里程碑",
		tier: "gold",
		tierLabelZh: "拉丝金",
		titleZh: "第一个任务",
		descZh: "完成第一次端到端任务委托",
		target: 1,
		unitZh: "次",
		dataSourceNoteZh: "待 0.8.4 接入 task_completed",
		enamelPrimary: "#C85A32",
		enamelDark: "#8C381B",
		enamelLight: "#E88B63",
		motif: { kind: "flag" },
	},
	{
		id: "tasks_100",
		shape: "circle",
		shapeLabelZh: "里程碑",
		tier: "gold",
		tierLabelZh: "拉丝金",
		titleZh: "第 100 个任务",
		descZh: "累计顺利完成 100 项任务",
		target: 100,
		unitZh: "次",
		dataSourceNoteZh: "待 0.8.4 接入 task_completed",
		enamelPrimary: "#2A5CAA",
		enamelDark: "#1B3D75",
		enamelLight: "#5B8AD4",
		motif: { kind: "number", value: "100", size: 54 },
	},
	{
		id: "first_space",
		shape: "circle",
		shapeLabelZh: "里程碑",
		tier: "gold",
		tierLabelZh: "拉丝金",
		titleZh: "第一个 Space",
		descZh: "创建第一个独立协作空间",
		target: 1,
		unitZh: "个",
		dataSourceNoteZh: "待 0.8.4 接入 space_created",
		enamelPrimary: "#4E46B4",
		enamelDark: "#322C7D",
		enamelLight: "#8079DB",
		motif: { kind: "planet" },
	},
	{
		id: "first_cron",
		shape: "circle",
		shapeLabelZh: "里程碑",
		tier: "gold",
		tierLabelZh: "拉丝金",
		titleZh: "第一个定时任务",
		descZh: "首个自动化定时任务成功运行",
		target: 1,
		unitZh: "次",
		dataSourceNoteZh: "待 0.8.4 接入 cron_run_success",
		enamelPrimary: "#1D7F7A",
		enamelDark: "#125753",
		enamelLight: "#4EB0AA",
		motif: { kind: "clock" },
	},
	{
		id: "tasks_500",
		shape: "circle",
		shapeLabelZh: "里程碑",
		tier: "gold",
		tierLabelZh: "拉丝金",
		titleZh: "第 500 个任务",
		descZh: "累计完成 500 项任务的长期伙伴",
		target: 500,
		unitZh: "次",
		dataSourceNoteZh: "待 0.8.4 接入 task_completed",
		enamelPrimary: "#8E2B43",
		enamelDark: "#5F1B2C",
		enamelLight: "#C45B75",
		motif: { kind: "number", value: "500", size: 52 },
	},

	// ── Challenge (Shield) ───────────────────────────────────────────────────
	{
		id: "multi_agent",
		shape: "shield",
		shapeLabelZh: "高难",
		tier: "holographic",
		tierLabelZh: "全息闪粉",
		titleZh: "多子任务编排",
		descZh: "单次任务并行调度 ≥3 个子任务并全部完成",
		target: 3,
		unitZh: "并发",
		dataSourceNoteZh: "待 0.8.4 接入 fan-out 埋点",
		enamelPrimary: "#534AB7",
		enamelDark: "#383088",
		enamelLight: "#847CE0",
		motif: { kind: "branch" },
	},
	{
		id: "night_owl",
		shape: "shield",
		shapeLabelZh: "高难",
		tier: "holographic",
		tierLabelZh: "全息闪粉",
		titleZh: "深夜赶工",
		descZh: "在 00:00–03:00 期间完成 1 个任务",
		target: 1,
		unitZh: "次",
		dataSourceNoteZh: "待 0.8.4 接入 task_completed 时段",
		enamelPrimary: "#5E5CE6",
		enamelDark: "#4542C4",
		enamelLight: "#8E8CF4",
		motif: { kind: "moon_stars" },
	},
	{
		id: "long_task",
		shape: "shield",
		shapeLabelZh: "高难",
		tier: "holographic",
		tierLabelZh: "全息闪粉",
		titleZh: "长任务攻坚",
		descZh: "单任务持续运行 ≥30 分钟并顺利完成",
		target: 30,
		unitZh: "分钟",
		dataSourceNoteZh: "待 0.8.4 接入任务耗时埋点",
		enamelPrimary: "#246B6E",
		enamelDark: "#154649",
		enamelLight: "#4B9EA2",
		motif: { kind: "mountain" },
	},
	{
		id: "zero_error_week",
		shape: "shield",
		shapeLabelZh: "高难",
		tier: "holographic",
		tierLabelZh: "全息闪粉",
		titleZh: "零失误一周",
		descZh: "连续 7 天内所有已提交任务零异常收官",
		target: 7,
		unitZh: "天",
		dataSourceNoteZh: "待 0.8.4 接入连续无错统计",
		enamelPrimary: "#1E7262",
		enamelDark: "#134D42",
		enamelLight: "#48A895",
		motif: { kind: "check" },
	},
];

function roundedPolygonPath(
	sides: number,
	radius: number,
	startDeg: number,
	cornerR: number,
	cx: number,
	cy: number,
): string {
	const pts: Array<[number, number]> = [];
	for (let i = 0; i < sides; i++) {
		const rad = ((startDeg + (360 / sides) * i) * Math.PI) / 180;
		pts.push([cx + Math.cos(rad) * radius, cy + Math.sin(rad) * radius]);
	}
	const fmt = (n: number) => n.toFixed(2);
	const parts: string[] = [];
	for (let i = 0; i < pts.length; i++) {
		const prev = pts[(i + pts.length - 1) % pts.length]!;
		const cur = pts[i]!;
		const next = pts[(i + 1) % pts.length]!;
		const d1x = prev[0] - cur[0];
		const d1y = prev[1] - cur[1];
		const l1 = Math.hypot(d1x, d1y);
		const d2x = next[0] - cur[0];
		const d2y = next[1] - cur[1];
		const l2 = Math.hypot(d2x, d2y);
		const r = Math.min(cornerR, l1 * 0.4, l2 * 0.4);
		const p1: [number, number] = [cur[0] + (d1x / l1) * r, cur[1] + (d1y / l1) * r];
		const p2: [number, number] = [cur[0] + (d2x / l2) * r, cur[1] + (d2y / l2) * r];
		parts.push(`${i === 0 ? "M" : "L"}${fmt(p1[0])} ${fmt(p1[1])}`);
		parts.push(`Q${fmt(cur[0])} ${fmt(cur[1])} ${fmt(p2[0])} ${fmt(p2[1])}`);
	}
	return `${parts.join(" ")} Z`;
}

export function hexFramePath(radius = 48, cx = 50, cy = 50, cornerR = 8.5): string {
	return roundedPolygonPath(6, radius, -90, cornerR, cx, cy);
}

export function shieldPath(radius: number, cx = 100, cy = 100): string {
	const s = radius / 84;
	const x = (v: number) => (cx + v * s).toFixed(2);
	const y = (v: number) => (cy + v * s).toFixed(2);
	return `M${x(0)} ${y(-84)} C${x(22)} ${y(-70)} ${x(44)} ${y(-64)} ${x(64)} ${y(-62)} L${x(64)} ${y(-2)} C${x(64)} ${y(40)} ${x(38)} ${y(66)} ${x(0)} ${y(84)} C${x(-38)} ${y(66)} ${x(-64)} ${y(40)} ${x(-64)} ${y(-2)} L${x(-64)} ${y(-62)} C${x(-44)} ${y(-64)} ${x(-22)} ${y(-70)} ${x(0)} ${y(-84)} Z`;
}

export function circlePath(radius: number, cx = 100, cy = 100): string {
	return `M${cx} ${cy - radius}A${radius} ${radius} 0 1 1 ${cx} ${cy + radius}A${radius} ${radius} 0 1 1 ${cx} ${cy - radius}Z`;
}

/** Shape path in 0..100 frame space (passed verbatim to `badgecraft.frame.path`). */
export function badgeFramePath(shape: BadgecraftShape): string {
	if (shape === "hexagon") return hexFramePath(48, 50, 50, 8.5);
	if (shape === "shield") return shieldPath(44, 50, 50);
	return circlePath(47, 50, 50);
}

/** Matching shape clip path in 0..200 SVG art space (prevents square enamel bleed). */
export function badgeArtPath(shape: BadgecraftShape, radius: number): string {
	if (shape === "hexagon") return hexFramePath(radius, 100, 100, Math.round(radius * 0.175));
	if (shape === "shield") return shieldPath(radius, 100, 100);
	return circlePath(radius, 100, 100);
}

function sparkle(cx: number, cy: number, r: number): string {
	const q = r * 0.28;
	return `<path d="M${cx} ${cy - r} L${cx + q} ${cy - q} L${cx + r} ${cy} L${cx + q} ${cy + q} L${cx} ${cy + r} L${cx - q} ${cy + q} L${cx - r} ${cy} L${cx - q} ${cy - q} Z" fill="#FFE9A8" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round" data-relief="raised" data-fill-material="accent"/>`;
}

function renderMotif(def: AchievementBadgeDef): string {
	const m = def.motif;
	if (m.kind === "number") {
		if (def.tier === "legendary") {
			return [
				`<path d="M48 118 A56 56 0 0 1 152 118" fill="none" stroke="#6f7787" stroke-width="2.4" stroke-dasharray="5 5" data-stroke-relief="inset" data-stroke-material="base"/>`,
				`<text x="100" y="109" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="${m.size ?? 54}" font-weight="800" letter-spacing="-1.5" fill="#e6e9f2" stroke="#f5f6fa" stroke-width="2.4" paint-order="stroke" data-relief="raised" data-fill-material="accent">${m.value}</text>`,
				sparkle(100, 44, 9),
			].join("");
		}
		return `<text x="100" y="110" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="${m.size ?? 64}" font-weight="800" letter-spacing="-1.5" fill="#ffffff" stroke="#ffffff" stroke-width="2.4" paint-order="stroke" data-relief="raised" data-fill-material="accent">${m.value}</text>`;
	}
	if (m.kind === "moon_stars") {
		return [
			`<path d="M132 32 C95 46 72 65 72 90 C72 115 95 134 132 148 C111 129 103 111 103 90 C103 69 111 51 132 32 Z" fill="#FFD60A" stroke="#ffffff" stroke-width="4" stroke-linejoin="round" data-relief="raised" data-fill-material="accent"/>`,
			sparkle(146, 52, 14),
			sparkle(138, 104, 10),
		].join("");
	}
	if (m.kind === "flag") {
		return [
			`<line x1="76" y1="42" x2="76" y2="138" stroke="#ffffff" stroke-width="5" stroke-linecap="round"/>`,
			`<path d="M78 46 L142 62 L78 86 Z" fill="#FFE28A" stroke="#ffffff" stroke-width="3.6" stroke-linejoin="round" data-relief="raised" data-fill-material="accent"/>`,
			`<ellipse cx="76" cy="140" rx="18" ry="6" fill="#ffffff" data-relief="raised" data-fill-material="accent"/>`,
		].join("");
	}
	if (m.kind === "planet") {
		return [
			`<circle cx="100" cy="88" r="28" fill="#A5B4FC" stroke="#ffffff" stroke-width="3.6" data-relief="raised" data-fill-material="accent"/>`,
			`<ellipse cx="100" cy="90" rx="58" ry="18" transform="rotate(-18 100 90)" fill="none" stroke="#ffffff" stroke-width="4.4"/>`,
			`<circle cx="148" cy="70" r="6" fill="#FDE68A" stroke="#ffffff" stroke-width="2.2" data-relief="raised" data-fill-material="accent"/>`,
		].join("");
	}
	if (m.kind === "clock") {
		return [
			`<circle cx="100" cy="88" r="38" fill="#CCFBF1" stroke="#ffffff" stroke-width="4.6" data-relief="raised" data-fill-material="accent"/>`,
			`<line x1="100" y1="88" x2="100" y2="59" stroke="#0f3d39" stroke-width="6.4" stroke-linecap="round" data-stroke-relief="inset" data-stroke-material="base"/>`,
			`<line x1="100" y1="88" x2="124" y2="96" stroke="#0f3d39" stroke-width="6.4" stroke-linecap="round" data-stroke-relief="inset" data-stroke-material="base"/>`,
			`<circle cx="100" cy="88" r="5.5" fill="#0f3d39" data-relief="inset" data-fill-material="base"/>`,
		].join("");
	}
	if (m.kind === "branch") {
		return [
			`<path d="M72 62 C72 90 128 84 128 112" fill="none" stroke="#ffffff" stroke-width="4.5" stroke-linecap="round"/>`,
			`<line x1="72" y1="62" x2="72" y2="120" stroke="#ffffff" stroke-width="4.5" stroke-linecap="round"/>`,
			`<circle cx="72" cy="54" r="11" fill="#C4B5FD" stroke="#ffffff" stroke-width="3.4" data-relief="raised" data-fill-material="accent"/>`,
			`<circle cx="72" cy="122" r="11" fill="#93C5FD" stroke="#ffffff" stroke-width="3.4" data-relief="raised" data-fill-material="accent"/>`,
			`<circle cx="128" cy="112" r="11" fill="#FDE68A" stroke="#ffffff" stroke-width="3.4" data-relief="raised" data-fill-material="accent"/>`,
		].join("");
	}
	if (m.kind === "mountain") {
		return [
			`<line x1="106" y1="36" x2="106" y2="62" stroke="#ffffff" stroke-width="3.8" stroke-linecap="round"/>`,
			`<polygon points="108,38 134,47 108,56" fill="#FDE047" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round" data-relief="raised" data-fill-material="accent"/>`,
			`<polygon points="48,136 90,74 114,104 126,88 156,136" fill="#99F6E4" stroke="#ffffff" stroke-width="4" stroke-linejoin="round" data-relief="raised" data-fill-material="accent"/>`,
		].join("");
	}
	return `<path d="M66 94 L90 118 L138 66" fill="none" stroke="#ffffff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" data-stroke-relief="raised" data-stroke-material="accent"/>`;
}

export function buildBadgeFrontSvg(def: AchievementBadgeDef, opts?: { year?: string }): string {
	const year = opts?.year ?? "2026";
	const clipId = `mp-clip-${def.id}`;
	const clipPath = badgeArtPath(def.shape, 96);

	if (def.tier === "legendary") {
		const inner = badgeArtPath(def.shape, 86);
		const inner2 = badgeArtPath(def.shape, 77);
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g>
<path d="${clipPath}" fill="#9da5b5" data-relief="flat" data-fill-material="accent"/>
<path d="${inner}" fill="none" stroke="#6f7787" stroke-width="2.2" data-stroke-relief="inset" data-stroke-material="base"/>
<path d="${inner2}" fill="none" stroke="#6f7787" stroke-width="1.3" data-stroke-relief="inset" data-stroke-material="base"/>
${renderMotif(def)}
<text x="100" y="148" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="13" font-weight="700" letter-spacing="2.2" fill="#4f5665" data-relief="inset" data-fill-material="base">${year}</text>
</g></svg>`;
	}

	const isNumeric = def.motif.kind === "number";
	const stripeL = isNumeric ? 42 : 58;
	const stripeR = isNumeric ? 158 : 142;
	const stripeLY = isNumeric ? 149 : 145;
	const stripeRY = isNumeric ? 123 : 127;
	const yearX = def.shape === "shield" ? 136 : def.shape === "hexagon" ? 142 : 140;
	const yearY = def.shape === "shield" ? 168 : def.shape === "hexagon" ? 161 : 162;

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
<defs><clipPath id="${clipId}"><path d="${clipPath}"/></clipPath></defs>
<g clip-path="url(#${clipId})">
<rect x="0" y="0" width="200" height="200" fill="${def.enamelPrimary}"/>
<rect x="0" y="0" width="${stripeL}" height="200" fill="${def.enamelDark}" opacity="0.62"/>
<rect x="${stripeR}" y="0" width="${200 - stripeR}" height="200" fill="#ffffff" opacity="0.12"/>
<polygon points="0,158 200,114 200,200 0,200" fill="#e8e8e8" data-fill-material="accent"/>
<line x1="${stripeL}" y1="0" x2="${stripeL}" y2="${stripeLY}" stroke="#ffffff" stroke-width="3.2"/>
<line x1="${stripeR}" y1="0" x2="${stripeR}" y2="${stripeRY}" stroke="#ffffff" stroke-width="3.2"/>
<line x1="0" y1="158" x2="200" y2="114" stroke="#ffffff" stroke-width="4.2"/>
${renderMotif(def)}
<text x="${yearX}" y="${yearY}" text-anchor="end" font-family="${BADGE_FONT_STACK}" font-size="13.5" font-weight="700" letter-spacing="1.8" fill="#2b2e34" data-relief="inset" data-fill-material="base">${year}</text>
</g></svg>`;
}

export function buildBadgeBackSvg(def: AchievementBadgeDef, opts?: { dateText?: string; emblemMark?: string }): string {
	const dateText = opts?.dateText ?? "0.8.4 PREVIEW";
	const emblemMark = opts?.emblemMark ?? "π";
	const shiftY = def.shape === "shield" ? -5 : 0;
	const g = 'fill="#8a8a8a" data-relief="inset" data-fill-material="base"';
	const gs = 'fill="none" stroke="#8a8a8a" data-stroke-relief="inset" data-stroke-material="base"';
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
<g transform="translate(0,${shiftY})">
<path d="${badgeArtPath(def.shape, 96)}" fill="#9a9a9a" data-relief="flat" data-fill-material="accent"/>
<path d="${badgeArtPath(def.shape, 87)}" ${gs} stroke-width="2"/>
<path d="${badgeArtPath(def.shape, 79)}" ${gs} stroke-width="1.4"/>
<circle cx="100" cy="51" r="14" ${gs} stroke-width="1.6"/>
<text x="100" y="57.5" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="16" font-weight="700" ${g}>${emblemMark}</text>
<text x="100" y="99" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="16.5" font-weight="700" letter-spacing="1.4" ${g}>${def.titleZh}</text>
<line x1="66" y1="113" x2="90" y2="113" stroke="#8a8a8a" stroke-width="1.4" data-stroke-relief="inset" data-stroke-material="base"/>
<line x1="110" y1="113" x2="134" y2="113" stroke="#8a8a8a" stroke-width="1.4" data-stroke-relief="inset" data-stroke-material="base"/>
<path d="M100 108.5 L104.5 113 L100 117.5 L95.5 113 Z" ${g}/>
<text x="100" y="135" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="10.2" font-weight="600" letter-spacing="0.9" ${g}>${dateText}</text>
<text x="101.5" y="157" text-anchor="middle" font-family="${BADGE_FONT_STACK}" font-size="10.5" font-weight="700" letter-spacing="4" ${g}>MUSEPI</text>
<path d="M64 148.5 L67.5 153 L64 157.5 L60.5 153 Z" ${g}/>
<path d="M136 148.5 L139.5 153 L136 157.5 L132.5 153 Z" ${g}/>
</g></svg>`;
}

function tierMaterials(
	tier: AchievementTier,
	side: "front" | "back",
): {
	metal: string | BadgecraftMaterialSpec;
	accent: string | BadgecraftMaterialSpec;
	base: string | BadgecraftMaterialSpec;
} {
	if (tier === "silver") {
		return {
			metal: { preset: "silver", color: "#eaedf2", roughness: 0.22 },
			accent: {
				preset: "brushed-silver",
				color: "#dde2ea",
				roughness: 0.34,
				brushed: 0.72,
				brushDirection: "circular",
			},
			base:
				side === "back"
					? {
							preset: "brushed-silver",
							color: "#a5acb8",
							roughness: 0.42,
							brushed: 0.6,
							brushDirection: "circular",
						}
					: "onyx",
		};
	}
	if (tier === "gold") {
		return {
			metal: { preset: "gold", color: "#f7dc8f", roughness: 0.22 },
			accent: {
				preset: "brushed-gold",
				color: "#f5d780",
				roughness: 0.32,
				brushed: 0.72,
				brushDirection: "circular",
			},
			base:
				side === "back"
					? { preset: "brushed-gold", color: "#b6984d", roughness: 0.42, brushed: 0.6, brushDirection: "circular" }
					: "onyx",
		};
	}
	if (tier === "legendary") {
		return {
			metal: { preset: "holographic", color: "#e5e8f0", roughness: 0.2, iridescence: 0.9, flakes: 0.35 },
			accent: { preset: "platinum", color: "#dfe3ec", roughness: 0.24, brushed: 0.65, brushDirection: "circular" },
			base: { preset: "holographic", color: "#9da4b6", roughness: 0.36, brushed: 0.6, brushDirection: "circular" },
		};
	}
	// holographic shield (challenge) — exact render.html recipe
	return {
		metal: { preset: "holographic", color: "#e7e8ee", roughness: 0.23, iridescence: 0.85, flakes: 0.3 },
		accent:
			side === "back"
				? {
						preset: "holographic",
						color: "#e7e8ee",
						iridescence: 0.85,
						flakes: 0.3,
						roughness: 0.3,
						brushed: 0.75,
						brushDirection: "circular",
					}
				: { preset: "glitter", roughness: 0.3, flakes: 0.75 },
		base:
			side === "back"
				? { preset: "holographic", color: "#9aa0b4", roughness: 0.42, brushed: 0.6, brushDirection: "circular" }
				: "onyx",
	};
}

export function buildBadgeOptions(
	def: AchievementBadgeDef,
	side: "front" | "back",
	opts: {
		variant: "closeup" | "grid";
		environment?: BadgecraftEnvironment;
		locked?: boolean;
		year?: string;
		dateText?: string;
		emblemMark?: string;
		interaction?: "none" | "tilt";
	},
): BadgecraftOptions {
	const mats = tierMaterials(def.tier, side);
	const isBack = side === "back";
	const isEmbossed = isBack || def.tier === "legendary";
	const framePadding = def.shape === "shield" ? 0.015 : def.shape === "hexagon" ? 0.02 : 0.018;
	return {
		svg: isBack
			? buildBadgeBackSvg(def, { dateText: opts.dateText, emblemMark: opts.emblemMark })
			: buildBadgeFrontSvg(def, { year: opts.year }),
		mode: isEmbossed ? "embossed" : "cloisonne",
		frame: {
			shape: def.shape,
			path: badgeFramePath(def.shape),
			padding: framePadding,
			material: "metal",
			innerRing: 0.012,
		},
		relief: isBack ? BADGE_BACK_RELIEF : BADGE_DEFAULT_RELIEF,
		rim: 0.03,
		metal: mats.metal,
		enamel: { preset: "enamel", roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.06 },
		accent: mats.accent,
		base: mats.base,
		environment: opts.environment ?? "studio",
		exposure: 0.94,
		toneMapping: "neutral",
		interaction: opts.interaction ?? (opts.variant === "grid" ? "tilt" : "none"),
		tiltMax: 18,
		pose: isBack ? { ...BADGE_POSE_BACK } : { ...BADGE_POSE_FRONT },
		locked: opts.locked ?? false,
		lockedColor: BADGE_LOCKED_COLOR,
		shadow: opts.variant === "closeup" ? 0.38 : 0.26,
		quality: opts.variant === "closeup" ? BADGE_QUALITY_CLOSEUP : BADGE_QUALITY_GRID,
	};
}
