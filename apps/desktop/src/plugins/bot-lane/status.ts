/**
 * What a bot is doing or waiting on, as short lines the lane rows show.
 *
 * Mirrors DS Bot's `bot-status.js`: work in its own chat reads as working;
 * an idle bot with running outgoing delegations is waiting for those bots to
 * hand back, with a compact elapsed label (`4m`, `1h 5m`); otherwise the last
 * reply or the bot's purpose stands. The data comes from the daemon's
 * `bot.list` activity (`working`, `waitingFor: [{ botId, name, since }]`),
 * which reads live presence plus the bots/works delegation store.
 */
import { t } from "@musepi/client-core";

export interface BotWaitingFor {
	botId: string;
	name: string;
	/** Epoch ms when the wait began (the delegation's createdAt). */
	since: number;
}

export interface BotActivityLike {
	text?: string;
	working?: boolean;
	phase?: string;
	tool?: string | null;
	updatedAt?: number;
	waitingFor?: readonly BotWaitingFor[];
}

export interface BotStatusSubject {
	activity?: BotActivityLike | null;
	purpose?: string;
}

const MINUTE = 60_000;

/**
 * Compact elapsed duration: `""` under a minute, then `4m`, `1h 5m`, `2h` —
 * the same labels DS Bot shows beside a wait. Under a minute says nothing, so
 * a wait that just began reads the same as before it started.
 */
function minutesLabel(since: number, now: number): string {
	if (!Number.isFinite(since) || !Number.isFinite(now)) return "";
	const minutes = Math.floor((now - since) / MINUTE);
	if (minutes < 1) return "";
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) return t("agents.botsWaitDurationMinutes", { minutes: String(minutes) });
	if (rest === 0) return t("agents.botsWaitDurationHours", { hours: String(hours) });
	return t("agents.botsWaitDurationHoursMinutes", { hours: String(hours), minutes: String(rest) });
}

/** Distinct, non-empty names of the bots this one waits on to hand back. */
function waitingNames(activity: BotActivityLike | null | undefined): string[] {
	const names: string[] = [];
	for (const wait of activity?.waitingFor ?? []) {
		const name = wait?.name?.trim() || wait?.botId?.trim() || "";
		if (name && !names.includes(name)) names.push(name);
	}
	return names;
}

/** Earliest wait start, or null when the bot is not waiting on anyone. */
function waitingSince(activity: BotActivityLike | null | undefined): number | null {
	let earliest: number | null = null;
	for (const wait of activity?.waitingFor ?? []) {
		const since = wait?.since;
		if (typeof since !== "number" || !Number.isFinite(since)) continue;
		if (earliest === null || since < earliest) earliest = since;
	}
	return earliest;
}

export interface BotWaitingParts {
	/** `等 A、B 交回` — ellipsized when the row is narrow. */
	label: string;
	/** `4m` / `1h 10m`, or `""` under a minute — never truncated. */
	time: string;
}

/**
 * The waiting line split into its truncatable label and its fixed elapsed
 * label, so a long roster of names never pushes the duration out of the row
 * (DS Bot renders the wait text and its minutes as two spans for this reason).
 * Null while the bot is working (its own turn takes precedence) or idle.
 */
export function botWaitingParts(activity: BotActivityLike | null | undefined, now: number): BotWaitingParts | null {
	if (!activity || activity.working === true) return null;
	const names = waitingNames(activity);
	if (names.length === 0) return null;
	const joined = names.join(t("agents.botsWaitNameSeparator"));
	const label = t("agents.botsWaitingHandback", { names: joined });
	const since = waitingSince(activity);
	const time = since === null ? "" : minutesLabel(since, now);
	return { label, time };
}

/**
 * The waiting line (`等 X 交回 4m` / `Waiting for X to hand back 4m`), or
 * `""` while the bot is working or not waiting on anyone.
 */
function waitingSubtitle(activity: BotActivityLike | null | undefined, now: number): string {
	const parts = botWaitingParts(activity, now);
	if (!parts) return "";
	return parts.time ? `${parts.label} ${parts.time}` : parts.label;
}

export type BotStatusKind = "working" | "waiting" | "idle";

/** The row's status bucket: working > waiting > idle. */
export function botStatusKind(activity: BotActivityLike | null | undefined): BotStatusKind {
	if (activity?.working === true) return "working";
	return waitingNames(activity).length > 0 ? "waiting" : "idle";
}

/**
 * The row's second line: working, else waiting + whom + how long, else the
 * last activity text, else what the bot is for.
 */
export function botRowSubtitle(bot: BotStatusSubject, now: number = Date.now()): string {
	if (bot.activity?.working === true) return t("agents.botsWorking");
	const waiting = waitingSubtitle(bot.activity, now);
	if (waiting) return waiting;
	const text = bot.activity?.text?.trim();
	if (text) return text;
	return bot.purpose?.trim() ?? "";
}
