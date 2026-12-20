/**
 * Clean-room companion bond XP levels, rarity tiers, 10x10 pixel badge
 * emblems, unlock hints, and real-time unlock events (Apache-2.0).
 * Tracks 14 direct & workflow interactions with per-item cooldowns and
 * persists quietly in localStorage (0 timers, 0 network requests).
 */

export const PET_BOND_STORAGE_KEY = "musepi-gui-pet-bond-v1";
export const PET_BOND_CHANGED_EVENT = "musepi-pet-bond-changed";
export const PET_BOND_UNLOCK_EVENT = "musepi-pet-bond-unlock";

export type PetBondCategory = "direct" | "workflow" | "secret";
export type PetBadgeRarity = "common" | "rare" | "epic" | "secret";

export interface PetBondLevelDef {
	level: number;
	minXp: number;
	labelZh: string;
	labelEn: string;
}

export const PET_BOND_LEVELS: readonly PetBondLevelDef[] = [
	{ level: 1, minXp: 0, labelZh: "初遇", labelEn: "First Meet" },
	{ level: 2, minXp: 30, labelZh: "熟络", labelEn: "Friendly" },
	{ level: 3, minXp: 90, labelZh: "默契", labelEn: "In Sync" },
	{ level: 4, minXp: 200, labelZh: "挚友", labelEn: "Close Pal" },
	{ level: 5, minXp: 360, labelZh: "星伴", labelEn: "Soulmate" },
];

export const PET_RARITY_LABELS_ZH: Readonly<Record<PetBadgeRarity, string>> = {
	common: "普通",
	rare: "稀有",
	epic: "珍藏",
	secret: "彩蛋",
};

export interface PetBadgeIconDef {
	palette: Record<string, string>;
	rows: readonly string[];
}

export interface PetInteractionDef {
	id: string;
	category: PetBondCategory;
	rarity: PetBadgeRarity;
	xp: number;
	cooldownMs: number;
	labelZh: string;
	labelEn: string;
	hintZh: string;
	hintEn: string;
	icon: PetBadgeIconDef;
}

export interface PetBondUnlockDetail {
	interactionId: string;
	labelZh: string;
	xpAdded: number;
	newlyUnlocked: boolean;
	leveledUp: boolean;
	level: number;
	levelLabelZh: string;
	rarity: PetBadgeRarity;
}

const ICONS: Record<string, PetBadgeIconDef> = {
	poke: {
		palette: { y: "#fde68a", o: "#f59e0b", w: "#fffbeb" },
		rows: [
			"....w.....",
			"...ywy....",
			"..yoooy...",
			".yowwooy..",
			"..yoooy...",
			"...yoy....",
			"....y.....",
			"..........",
			"..........",
			"..........",
		],
	},
	pet: {
		palette: { p: "#f472b6", r: "#ec4899", w: "#fce7f3" },
		rows: [
			"..........",
			".pp...pp..",
			"pwwp.prrp.",
			"pwrrrrrrp.",
			".rrrrrrr..",
			"..rrrrr...",
			"...rrr....",
			"....r.....",
			"..........",
			"..........",
		],
	},
	stack: {
		palette: { a: "#a78bfa", b: "#fb923c", c: "#60a5fa", d: "#1e1b4b", w: "#ffffff" },
		rows: [
			"...a..a...",
			"..aaaaaa..",
			"..adwada..",
			"..bbbbbb..",
			".bbdbbdb..",
			"..cccccc..",
			".ccdccdc..",
			".cccccccc.",
			"..........",
			"..........",
		],
	},
	toss: {
		palette: { y: "#fde047", o: "#f97316", r: "#ef4444" },
		rows: [
			"......rrr.",
			".......rr.",
			".....y.or.",
			"....y..o..",
			"...y...o..",
			"..y.......",
			".o........",
			"o.........",
			"..........",
			"..........",
		],
	},
	wake: {
		palette: { y: "#fde047", a: "#f59e0b", b: "#60a5fa" },
		rows: [
			"....a.....",
			".a..y..a..",
			"..yyyyy...",
			".yyyyyyy..",
			"..yyyyy...",
			".a..y..a..",
			"....a.....",
			".......bb.",
			"......b...",
			"......bb..",
		],
	},
	feed_coffee: {
		palette: { s: "#e5e7eb", c: "#f5f0e6", h: "#d6cfc2", t: "#6b3e26" },
		rows: [
			"..s..s....",
			"...s..s...",
			"..........",
			".cccccc...",
			".cttttc.c.",
			".cccccchc.",
			".cccccc.c.",
			".cccccch..",
			"..hhhhh...",
			"..........",
		],
	},
	feed_donut: {
		palette: { p: "#f472b6", d: "#d97706", s: "#fde047", b: "#38bdf8" },
		rows: [
			"..........",
			"...pppp...",
			".pppsppbp.",
			".ppb..ppp.",
			".pd....dp.",
			".ddp..pdd.",
			"..dddddd..",
			"...dddd...",
			"..........",
			"..........",
		],
	},
	habitat_switch: {
		palette: { g: "#22c55e", p: "#f472b6", r: "#fb7185", y: "#fde047", t: "#b45309", c: "#d97706" },
		rows: [
			"...ppp....",
			"..pryrp...",
			"...ppp....",
			"....g.....",
			"..g.g.g...",
			"...ggg....",
			"..ccccc...",
			"..tccct...",
			"...ttt....",
			"..........",
		],
	},
	typing_punct: {
		palette: { b: "#60a5fa", w: "#eff6ff", d: "#2563eb" },
		rows: [
			"..........",
			"..bb..bb..",
			".bwwbbwwb.",
			"..bb..bb..",
			"...b...b..",
			"..b...b...",
			"..........",
			"...d..d...",
			"..........",
			"..........",
		],
	},
	send_salute: {
		palette: { c: "#38bdf8", w: "#f0f9ff", d: "#0284c7" },
		rows: [
			".......cc.",
			".....cccc.",
			"...ccwwwc.",
			".ccwwddcc.",
			"..ccddcc..",
			"...cddc...",
			"...c.cc...",
			"..........",
			"..........",
			"..........",
		],
	},
	slash_command: {
		palette: { v: "#c084fc", d: "#7c3aed", y: "#fde047" },
		rows: [
			"......vv..",
			".....vv...",
			"....vv..y.",
			"...vv..yyy",
			"..vv....y.",
			".vv.......",
			"dd........",
			"..........",
			"..........",
			"..........",
		],
	},
	code_copied: {
		palette: { g: "#4ade80", d: "#16a34a", w: "#dcfce7" },
		rows: [
			"..........",
			".gggggg...",
			".gwwwwg...",
			".gw..ggg..",
			".gw..gwwg.",
			".ggggg..g.",
			".....gwwg.",
			".....gggg.",
			"..........",
			"..........",
		],
	},
	task_complete: {
		palette: { y: "#facc15", a: "#f59e0b", d: "#b45309", w: "#fef9c3" },
		rows: [
			"..yyyyyy..",
			".ywwyyyya.",
			".yyyyyyya.",
			"..yyyyya..",
			"...yaay...",
			"....aa....",
			"...aaaa...",
			"..dddddd..",
			"..........",
			"..........",
		],
	},
	aurora_secret: {
		palette: { p: "#c4b5fd", v: "#8b5cf6", c: "#38bdf8", g: "#34d399", w: "#ffffff" },
		rows: [
			"....p.....",
			"...pwp....",
			"..pvcvp...",
			"pwvcgcwp..",
			"..pvcvp...",
			"...pwp....",
			"....g.....",
			"..c...v...",
			"..........",
			"..........",
		],
	},
};

export const PET_INTERACTION_CATALOG: readonly PetInteractionDef[] = [
	{
		id: "poke",
		category: "direct",
		rarity: "common",
		xp: 4,
		cooldownMs: 2500,
		labelZh: "轻戳伙伴",
		labelEn: "Poke",
		hintZh: "单击舞台上清醒的像素伙伴",
		hintEn: "Click an awake companion on the stage",
		icon: ICONS.poke!,
	},
	{
		id: "pet",
		category: "direct",
		rarity: "common",
		xp: 6,
		cooldownMs: 4000,
		labelZh: "抚摸伙伴",
		labelEn: "Pat",
		hintZh: "双击伙伴或右键菜单点「抚摸」",
		hintEn: "Double-click a companion or use its menu",
		icon: ICONS.pet!,
	},
	{
		id: "stack",
		category: "direct",
		rarity: "rare",
		xp: 10,
		cooldownMs: 8000,
		labelZh: "叠罗汉",
		labelEn: "Stack Tower",
		hintZh: "将一只伙伴拖拽停放到另一只上方",
		hintEn: "Drag and drop a companion onto another",
		icon: ICONS.stack!,
	},
	{
		id: "toss",
		category: "direct",
		rarity: "rare",
		xp: 3,
		cooldownMs: 8000,
		labelZh: "轻抛生气",
		labelEn: "Playful Toss",
		hintZh: "快速轻甩伙伴或使用 Shift+拖拽弹弓发射",
		hintEn: "Flick a companion or launch with Shift+drag slingshot",
		icon: ICONS.toss!,
	},
	{
		id: "wake",
		category: "direct",
		rarity: "common",
		xp: 5,
		cooldownMs: 5000,
		labelZh: "唤醒打盹",
		labelEn: "Wake Up",
		hintZh: "单击正在冒 z Z 的休眠伙伴",
		hintEn: "Click a sleeping companion showing z Z",
		icon: ICONS.wake!,
	},
	{
		id: "feed_coffee",
		category: "direct",
		rarity: "rare",
		xp: 12,
		cooldownMs: 8000,
		labelZh: "递杯咖啡",
		labelEn: "Offer Coffee",
		hintZh: "右键伙伴 → 快捷栏点「咖啡」",
		hintEn: "Right-click a companion → Coffee",
		icon: ICONS.feed_coffee!,
	},
	{
		id: "feed_donut",
		category: "direct",
		rarity: "rare",
		xp: 12,
		cooldownMs: 8000,
		labelZh: "喂甜甜圈",
		labelEn: "Share Donut",
		hintZh: "右键伙伴 → 快捷栏点「甜甜圈」",
		hintEn: "Right-click a companion → Donut",
		icon: ICONS.feed_donut!,
	},
	{
		id: "habitat_switch",
		category: "direct",
		rarity: "common",
		xp: 4,
		cooldownMs: 6000,
		labelZh: "布置道具",
		labelEn: "Decorate Stage",
		hintZh: "在上方「环境道具」下拉切换一次摆件",
		hintEn: "Switch the stage prop above",
		icon: ICONS.habitat_switch!,
	},
	{
		id: "typing_punct",
		category: "workflow",
		rarity: "common",
		xp: 3,
		cooldownMs: 8000,
		labelZh: "标点律动",
		labelEn: "Punctuation Perk",
		hintZh: "在输入框键入 ? / ! 等标点触发律动",
		hintEn: "Type punctuation like ? or ! in the composer",
		icon: ICONS.typing_punct!,
	},
	{
		id: "send_salute",
		category: "workflow",
		rarity: "common",
		xp: 4,
		cooldownMs: 5000,
		labelZh: "发送敬礼",
		labelEn: "Send Salute",
		hintZh: "发送一条普通对话消息",
		hintEn: "Send a chat message",
		icon: ICONS.send_salute!,
	},
	{
		id: "slash_command",
		category: "workflow",
		rarity: "epic",
		xp: 8,
		cooldownMs: 10000,
		labelZh: "斜杠互动",
		labelEn: "Slash Cheer",
		hintZh: "以 / 开头发送任意斜杠指令",
		hintEn: "Submit a slash command starting with /",
		icon: ICONS.slash_command!,
	},
	{
		id: "code_copied",
		category: "workflow",
		rarity: "common",
		xp: 5,
		cooldownMs: 8000,
		labelZh: "复制代码",
		labelEn: "Code Copied",
		hintZh: "点击对话回复中代码块的复制按钮",
		hintEn: "Copy a code block from a reply",
		icon: ICONS.code_copied!,
	},
	{
		id: "task_complete",
		category: "workflow",
		rarity: "epic",
		xp: 8,
		cooldownMs: 12000,
		labelZh: "任务完工",
		labelEn: "Task Complete",
		hintZh: "等待一轮对话任务顺利完成",
		hintEn: "Finish an assistant turn without errors",
		icon: ICONS.task_complete!,
	},
	{
		id: "aurora_secret",
		category: "secret",
		rarity: "secret",
		xp: 15,
		cooldownMs: 30000,
		labelZh: "极光彩蛋",
		labelEn: "Aurora Secret",
		hintZh: "连续三击舞台上任意一只伙伴",
		hintEn: "Triple-click any companion on the stage",
		icon: ICONS.aurora_secret!,
	},
];

const BY_ID = new Map(PET_INTERACTION_CATALOG.map(item => [item.id, item]));

export interface PetBondState {
	xp: number;
	unlocked: Record<string, { count: number; lastAt: number }>;
}

export function resolvePetBondLevel(xp: number): {
	level: number;
	labelZh: string;
	labelEn: string;
	minXp: number;
	nextMinXp: number | null;
	progress: number;
} {
	const safeXp = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
	let idx = 0;
	for (let i = 1; i < PET_BOND_LEVELS.length; i++) {
		if (safeXp >= PET_BOND_LEVELS[i]!.minXp) idx = i;
	}
	const cur = PET_BOND_LEVELS[idx]!;
	const next = PET_BOND_LEVELS[idx + 1] ?? null;
	const progress = next ? Math.max(0, Math.min(1, (safeXp - cur.minXp) / (next.minXp - cur.minXp))) : 1;
	return {
		level: cur.level,
		labelZh: cur.labelZh,
		labelEn: cur.labelEn,
		minXp: cur.minXp,
		nextMinXp: next ? next.minXp : null,
		progress,
	};
}

export function readPetBondState(storage?: Storage | null): PetBondState {
	const st = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
	if (!st) return { xp: 0, unlocked: {} };
	try {
		const raw = st.getItem(PET_BOND_STORAGE_KEY);
		if (!raw) return { xp: 0, unlocked: {} };
		const parsed = JSON.parse(raw) as Partial<PetBondState>;
		const xp = Number.isFinite(Number(parsed.xp)) ? Math.max(0, Math.floor(Number(parsed.xp))) : 0;
		const unlocked: Record<string, { count: number; lastAt: number }> = {};
		if (parsed.unlocked && typeof parsed.unlocked === "object") {
			for (const [key, val] of Object.entries(parsed.unlocked)) {
				if (!BY_ID.has(key) || !val || typeof val !== "object") continue;
				const rec = val as { count?: unknown; lastAt?: unknown };
				unlocked[key] = {
					count: Math.max(0, Math.floor(Number(rec.count) || 0)),
					lastAt: Math.max(0, Math.floor(Number(rec.lastAt) || 0)),
				};
			}
		}
		return { xp, unlocked };
	} catch {
		return { xp: 0, unlocked: {} };
	}
}

export function recordPetInteraction(
	interactionId: string,
	nowMs = Date.now(),
	storage?: Storage | null,
): { state: PetBondState; xpAdded: number; newlyUnlocked: boolean; leveledUp: boolean } {
	const def = BY_ID.get(interactionId);
	const current = readPetBondState(storage);
	if (!def) return { state: current, xpAdded: 0, newlyUnlocked: false, leveledUp: false };
	const prevRec = current.unlocked[interactionId];
	if (prevRec && nowMs - prevRec.lastAt < def.cooldownMs) {
		return { state: current, xpAdded: 0, newlyUnlocked: false, leveledUp: false };
	}
	const prevLevel = resolvePetBondLevel(current.xp).level;
	const next: PetBondState = {
		xp: current.xp + def.xp,
		unlocked: {
			...current.unlocked,
			[interactionId]: { count: (prevRec?.count ?? 0) + 1, lastAt: nowMs },
		},
	};
	const levelInfo = resolvePetBondLevel(next.xp);
	const newlyUnlocked = !prevRec;
	const leveledUp = levelInfo.level > prevLevel;
	const st = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
	try {
		st?.setItem(PET_BOND_STORAGE_KEY, JSON.stringify(next));
		if (!storage && typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent(PET_BOND_CHANGED_EVENT, { detail: next }));
			if (newlyUnlocked || leveledUp) {
				const detail: PetBondUnlockDetail = {
					interactionId: def.id,
					labelZh: def.labelZh,
					xpAdded: def.xp,
					newlyUnlocked,
					leveledUp,
					level: levelInfo.level,
					levelLabelZh: levelInfo.labelZh,
					rarity: def.rarity,
				};
				window.dispatchEvent(new CustomEvent(PET_BOND_UNLOCK_EVENT, { detail }));
			}
		}
	} catch {
		// Ignore quota errors.
	}
	return {
		state: next,
		xpAdded: def.xp,
		newlyUnlocked,
		leveledUp,
	};
}
