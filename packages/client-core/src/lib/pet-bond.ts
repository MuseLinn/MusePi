/**
 * Clean-room companion bond XP levels & interaction codex (Apache-2.0).
 * Tracks 14 direct & workflow interactions with per-item cooldowns and
 * persists quietly in localStorage (0 timers, 0 network requests).
 */

export const PET_BOND_STORAGE_KEY = "musepi-gui-pet-bond-v1";
export const PET_BOND_CHANGED_EVENT = "musepi-pet-bond-changed";

export type PetBondCategory = "direct" | "workflow" | "secret";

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

export interface PetInteractionDef {
	id: string;
	category: PetBondCategory;
	xp: number;
	cooldownMs: number;
	labelZh: string;
	labelEn: string;
}

export const PET_INTERACTION_CATALOG: readonly PetInteractionDef[] = [
	{ id: "poke", category: "direct", xp: 4, cooldownMs: 2500, labelZh: "轻戳伙伴", labelEn: "Poke" },
	{ id: "pet", category: "direct", xp: 6, cooldownMs: 4000, labelZh: "抚摸伙伴", labelEn: "Pat" },
	{ id: "stack", category: "direct", xp: 10, cooldownMs: 8000, labelZh: "叠罗汉", labelEn: "Stack Tower" },
	{ id: "toss", category: "direct", xp: 3, cooldownMs: 8000, labelZh: "轻抛生气", labelEn: "Playful Toss" },
	{ id: "wake", category: "direct", xp: 5, cooldownMs: 5000, labelZh: "唤醒打盹", labelEn: "Wake Up" },
	{ id: "feed_coffee", category: "direct", xp: 12, cooldownMs: 8000, labelZh: "递杯咖啡", labelEn: "Offer Coffee" },
	{ id: "feed_donut", category: "direct", xp: 12, cooldownMs: 8000, labelZh: "喂甜甜圈", labelEn: "Share Donut" },
	{ id: "habitat_switch", category: "direct", xp: 4, cooldownMs: 6000, labelZh: "布置道具", labelEn: "Decorate Stage" },
	{ id: "typing_punct", category: "workflow", xp: 3, cooldownMs: 8000, labelZh: "标点律动", labelEn: "Punctuation Perk" },
	{ id: "send_salute", category: "workflow", xp: 4, cooldownMs: 5000, labelZh: "发送敬礼", labelEn: "Send Salute" },
	{ id: "slash_command", category: "workflow", xp: 8, cooldownMs: 10000, labelZh: "斜杠互动", labelEn: "Slash Cheer" },
	{ id: "code_copied", category: "workflow", xp: 5, cooldownMs: 8000, labelZh: "复制代码", labelEn: "Code Copied" },
	{ id: "task_complete", category: "workflow", xp: 8, cooldownMs: 12000, labelZh: "任务完工", labelEn: "Task Complete" },
	{ id: "aurora_secret", category: "secret", xp: 15, cooldownMs: 30000, labelZh: "极光彩蛋", labelEn: "Aurora Secret" },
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
	const nextLevel = resolvePetBondLevel(next.xp).level;
	const st = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
	try {
		st?.setItem(PET_BOND_STORAGE_KEY, JSON.stringify(next));
		if (!storage && typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent(PET_BOND_CHANGED_EVENT, { detail: next }));
		}
	} catch {
		// Ignore quota errors.
	}
	return {
		state: next,
		xpAdded: def.xp,
		newlyUnlocked: !prevRec,
		leveledUp: nextLevel > prevLevel,
	};
}
