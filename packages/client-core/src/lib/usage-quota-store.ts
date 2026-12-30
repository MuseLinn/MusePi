/**
 * Headless subscription quota store (`usage.reports` + `localAgents.quota`).
 *
 * Framework-agnostic (zero React imports): shares one normalized cache across
 * the composer QuotaPillButton, `/usage` roster, WelcomeStatsCard, Settings →
 * Usage, and Settings → Models → Local agents hover cards.
 */

export const QUOTA_DISPLAY_MODE_KEY = "musepi-gui-quota-display-mode";
export const QUOTA_DISPLAY_MODE_CHANGED_EVENT = "musepi-quota-display-mode-changed";
export const USAGE_QUOTA_CACHE_KEY = "musepi-gui-usage-quota-cache-v1";

const DEFAULT_CACHE_TTL_MS = 45_000;
const ROUTE_CACHE_TTL_MS = 55_000;

export type QuotaDisplayMode = "used" | "remaining";
export type QuotaReportSource = "builtin" | "local-cli";

export interface UsageAmountView {
	used?: number;
	limit?: number;
	unit?: string;
	usedFraction?: number;
	remainingFraction?: number;
}

export interface UsageLimitView {
	id: string;
	label: string;
	scope?: { accountId?: string; projectId?: string; tier?: string; windowId?: string };
	window?: { id?: string; label?: string; durationMs?: number; resetsAt?: number; resetLabel?: string };
	amount: UsageAmountView;
	status?: string;
	notes?: string[];
}

export interface UsageReportView {
	provider: string;
	fetchedAt?: number;
	limits: UsageLimitView[];
	resetCredits?: { availableCount: number; credits?: Array<{ expiresAt?: string; status?: string }> };
	notes?: string[];
	metadata?: Record<string, unknown>;
}

export interface UsageActiveAccountView {
	provider: string;
	accountId?: string;
	email?: string;
}

export interface UsageUnreportedAccountView {
	provider: string;
	email?: string;
	accountId?: string;
	projectId?: string;
	enterpriseUrl?: string;
	orgId?: string;
	orgName?: string;
}

export interface UsageDisabledCredentialView {
	provider: string;
	email?: string;
	accountId?: string;
	orgId?: string;
	orgName?: string;
	cause: string;
	disabledAtMs?: number;
}

export interface UsageReloginDeadlineView {
	provider: string;
	email?: string;
	accountId?: string;
	orgId?: string;
	orgName?: string;
	remainingMs: number;
}

export interface UsageReportsData {
	reports: UsageReportView[];
	activeAccount: UsageActiveAccountView | null;
	unreportedAccounts: UsageUnreportedAccountView[];
	disabledCredentials: UsageDisabledCredentialView[];
	reloginDeadlines: UsageReloginDeadlineView[];
	fetchedAt: number;
}

export interface LocalQuotaWindowView {
	window: string;
	label?: string | null;
	remainingFraction: number | null;
	resetAt: number | null;
	disabled: boolean;
}

export interface LocalQuotaGroupView {
	label: string | null;
	description: string | null;
	windows: LocalQuotaWindowView[];
}

export interface LocalAgentQuotaView {
	status: "ok" | "unsupported" | "error";
	fetchedAt: number | null;
	groups: LocalQuotaGroupView[];
	planType?: string;
	codexCredits?: true;
	source?: "cli" | "rpc" | "live";
	unsupportedReason?: "not-signed-in" | "api-key" | "version" | "unavailable" | null;
	error?: "timeout" | "rate-limited" | "invalid-response" | "probe-failed" | null;
	stale?: boolean;
	staleError?: string | null;
}

export interface UsageQuotaRpc {
	request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

export interface UsageQuotaSnapshot {
	readonly data: UsageReportsData | null;
	readonly routeQuotas: Readonly<Record<string, LocalAgentQuotaView>>;
	readonly routeLoading: Readonly<Record<string, boolean>>;
	readonly loading: boolean;
	readonly refreshing: boolean;
	readonly error: string | null;
	readonly fromPersistence: boolean;
}

export interface UsageQuotaController {
	subscribe(listener: () => void): () => void;
	getSnapshot(): UsageQuotaSnapshot;
	load(opts?: { sessionId?: string | null; refresh?: boolean; force?: boolean }): Promise<UsageReportsData | null>;
	loadRoute(route: string, opts?: { refresh?: boolean }): Promise<LocalAgentQuotaView | null>;
	invalidate(routes?: readonly string[]): void;
}

// ── Display mode preference ("used" vs "remaining") ─────────────────────────

export function readQuotaDisplayMode(): QuotaDisplayMode {
	try {
		return localStorage.getItem(QUOTA_DISPLAY_MODE_KEY) === "remaining" ? "remaining" : "used";
	} catch {
		return "used";
	}
}

export function setQuotaDisplayMode(mode: QuotaDisplayMode): void {
	try {
		localStorage.setItem(QUOTA_DISPLAY_MODE_KEY, mode);
	} catch {
		// localStorage unavailable
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(QUOTA_DISPLAY_MODE_CHANGED_EVENT, { detail: { mode } }));
	}
}

// ── Pure normalization & presentation helpers ───────────────────────────────

/** Compact "resets in …" duration label (e.g. `12m`, `2h15m`, `3d5h`). */
export function fmtQuotaDuration(ms: number): string {
	const mins = Math.max(0, Math.round(ms / 60_000));
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h${mins % 60 ? `${mins % 60}m` : ""}`;
	const days = Math.floor(hours / 24);
	return `${days}d${hours % 24 ? `${hours % 24}h` : ""}`;
}

/** Used fraction `0..1` (or `>1` for overage) from whichever field is set. */
export function quotaUsedFraction(limit: UsageLimitView): number | null {
	const amount = limit.amount;
	if (amount.usedFraction !== undefined && Number.isFinite(amount.usedFraction)) return amount.usedFraction;
	if (
		amount.used !== undefined &&
		amount.limit !== undefined &&
		Number.isFinite(amount.used) &&
		Number.isFinite(amount.limit) &&
		amount.limit > 0
	) {
		return amount.used / amount.limit;
	}
	if (amount.unit === "percent" && amount.used !== undefined && Number.isFinite(amount.used)) {
		return amount.used / 100;
	}
	if (amount.remainingFraction !== undefined && Number.isFinite(amount.remainingFraction)) {
		return Math.max(0, 1 - amount.remainingFraction);
	}
	return null;
}

export function quotaReportKey(report: UsageReportView, index = 0): string {
	const meta = report.metadata ?? {};
	const source = reportSourceOf(report);
	const route = typeof meta.route === "string" ? meta.route : "";
	const profileId = typeof meta.profileId === "string" ? meta.profileId : "";
	const accountId = typeof meta.accountId === "string" ? meta.accountId : "";
	const email = typeof meta.email === "string" ? meta.email : "";
	return `${source}:${report.provider}:${route || profileId || accountId || email || index}`;
}

export function reportSourceOf(report: UsageReportView): QuotaReportSource {
	return report.metadata?.source === "local-cli" ? "local-cli" : "builtin";
}

export function reportPlanLabel(report: UsageReportView): string | null {
	const raw = report.metadata?.planType;
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim().replace(/_/g, " ");
	if (!trimmed) return null;
	return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function reportAccountLabel(report: UsageReportView): string | null {
	const meta = report.metadata ?? {};
	if (typeof meta.profileName === "string" && meta.profileName.trim()) return meta.profileName.trim();
	if (typeof meta.email === "string" && meta.email.trim()) return meta.email.trim();
	if (typeof meta.accountLabel === "string" && meta.accountLabel.trim()) return meta.accountLabel.trim();
	if (typeof meta.accountId === "string" && meta.accountId.trim()) return meta.accountId.trim();
	return null;
}

export function reportDisplayName(report: UsageReportView): string {
	const engineName = report.metadata?.engineName;
	if (typeof engineName === "string" && engineName.trim()) return engineName.trim();
	return report.provider
		.split(/[-_]/g)
		.map(part => (part ? `${part[0]!.toUpperCase()}${part.slice(1)}` : ""))
		.join(" ");
}

const SHORT_WINDOW_MAX_DURATION_MS = 12 * 3_600_000;
const WEEKLY_MIN_DURATION_MS = 5 * 86_400_000;

function isShortWindow(limit: UsageLimitView): boolean {
	const id = [limit.window?.id, limit.scope?.windowId, limit.window?.label, limit.label]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
	if (id.includes("week") || id.includes("7d") || id.includes("7 day") || id.includes("month") || id.includes("30d")) {
		return false;
	}
	const durationMs = limit.window?.durationMs;
	if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
		if (durationMs >= WEEKLY_MIN_DURATION_MS) return false;
		if (durationMs <= SHORT_WINDOW_MAX_DURATION_MS) return true;
	}
	return (
		id.includes("5h") ||
		id.includes("5-hour") ||
		id.includes("5 hour") ||
		id.includes("rolling") ||
		id.includes("session") ||
		/(?:^|\s)\d+h(?:\s|$)/.test(id)
	);
}

function isWeeklyWindow(limit: UsageLimitView): boolean {
	const durationMs = limit.window?.durationMs;
	if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= WEEKLY_MIN_DURATION_MS) {
		return true;
	}
	const id = [limit.window?.id, limit.scope?.windowId, limit.window?.label, limit.label]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
	return id.includes("week") || id.includes("7d") || id.includes("7 day");
}

/** Extract the tightest weekly and short-window limits for dual-concentric rings. */
export function reportPrimaryWindows(report: UsageReportView): {
	weekly: UsageLimitView | null;
	short: UsageLimitView | null;
	extra: UsageLimitView[];
} {
	let weekly: UsageLimitView | null = null;
	let weeklyFrac = -1;
	let short: UsageLimitView | null = null;
	let shortFrac = -1;
	const extra: UsageLimitView[] = [];
	for (const limit of report.limits ?? []) {
		const frac = quotaUsedFraction(limit) ?? 0;
		const isUnscoped = !limit.scope?.tier;
		if (isWeeklyWindow(limit) && isUnscoped) {
			if (!weekly || frac > weeklyFrac) {
				if (weekly) extra.push(weekly);
				weekly = limit;
				weeklyFrac = frac;
			} else {
				extra.push(limit);
			}
		} else if (isShortWindow(limit) && isUnscoped) {
			if (!short || frac > shortFrac) {
				if (short) extra.push(short);
				short = limit;
				shortFrac = frac;
			} else {
				extra.push(limit);
			}
		} else {
			extra.push(limit);
		}
	}
	if (!weekly && !short && extra.length > 0) {
		const first = extra.shift()!;
		if (isWeeklyWindow(first)) weekly = first;
		else short = first;
	}
	return { weekly, short, extra };
}

/** Highest used fraction across all limits of a report (for urgency sorting). */
export function reportUrgencyFraction(report: UsageReportView): number {
	let peak = -1;
	for (const limit of report.limits ?? []) {
		const frac = quotaUsedFraction(limit);
		if (frac !== null && frac > peak) peak = frac;
	}
	return peak;
}

export function sortReportsByUrgency(reports: readonly UsageReportView[]): UsageReportView[] {
	return [...reports].sort((a, b) => {
		const diff = reportUrgencyFraction(b) - reportUrgencyFraction(a);
		if (Math.abs(diff) > 0.001) return diff;
		return reportDisplayName(a).localeCompare(reportDisplayName(b));
	});
}

export function nextResetDeadlineMs(reports: readonly UsageReportView[], nowMs = Date.now()): number | null {
	let earliest: number | null = null;
	for (const report of reports) {
		for (const limit of report.limits ?? []) {
			const at = limit.window?.resetsAt;
			if (typeof at !== "number" || !Number.isFinite(at) || at <= nowMs) continue;
			if (earliest === null || at < earliest) earliest = at;
		}
	}
	return earliest;
}

export function quotaToneOf(
	usedFraction: number | null | undefined,
	status?: string,
): "ok" | "warn" | "danger" | "muted" {
	if (status === "exhausted") return "danger";
	if (status === "warning") return "warn";
	if (usedFraction === null || usedFraction === undefined || !Number.isFinite(usedFraction)) return "muted";
	if (usedFraction >= 0.95) return "danger";
	if (usedFraction >= 0.75) return "warn";
	return "ok";
}

export function formatQuotaPercent(
	usedFraction: number | null | undefined,
	mode: QuotaDisplayMode,
): { pct: number; text: string } | null {
	if (usedFraction === null || usedFraction === undefined || !Number.isFinite(usedFraction)) return null;
	const clamped = Math.min(1, Math.max(0, usedFraction));
	const usedPct = Math.round(clamped * 100);
	const displayPct = mode === "remaining" ? 100 - usedPct : usedPct;
	return { pct: displayPct, text: `${displayPct}%` };
}

export function reportPeakSummary(
	report: readonly UsageReportView[],
): { usedFraction: number; provider: string; label: string } | null {
	let best: { usedFraction: number; provider: string; label: string } | null = null;
	for (const item of report) {
		for (const limit of item.limits ?? []) {
			const frac = quotaUsedFraction(limit);
			if (frac === null) continue;
			if (!best || frac > best.usedFraction) {
				best = { usedFraction: frac, provider: reportDisplayName(item), label: limit.label };
			}
		}
	}
	return best;
}

// ── WeakMap singleton controller ────────────────────────────────────────────

const controllersByRpc = new WeakMap<UsageQuotaRpc, UsageQuotaController>();

function readPersistedQuotaData(): UsageReportsData | null {
	if (typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(USAGE_QUOTA_CACHE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<UsageReportsData>;
		if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.reports)) return null;
		return {
			reports: parsed.reports,
			activeAccount: parsed.activeAccount ?? null,
			unreportedAccounts: Array.isArray(parsed.unreportedAccounts) ? parsed.unreportedAccounts : [],
			disabledCredentials: Array.isArray(parsed.disabledCredentials) ? parsed.disabledCredentials : [],
			reloginDeadlines: Array.isArray(parsed.reloginDeadlines) ? parsed.reloginDeadlines : [],
			fetchedAt: typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : Date.now(),
		};
	} catch {
		return null;
	}
}

function writePersistedQuotaData(data: UsageReportsData): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(USAGE_QUOTA_CACHE_KEY, JSON.stringify(data));
	} catch {
		// Ignore quota / storage-disabled errors.
	}
}

function createUsageQuotaController(rpc: UsageQuotaRpc): UsageQuotaController {
	const persisted = readPersistedQuotaData();
	let snapshot: UsageQuotaSnapshot = {
		data: persisted,
		routeQuotas: {},
		routeLoading: {},
		loading: false,
		refreshing: false,
		error: null,
		fromPersistence: persisted !== null,
	};
	const listeners = new Set<() => void>();
	const routeUpdatedAt = new Map<string, number>();
	const routeInflight = new Map<string, Promise<LocalAgentQuotaView | null>>();
	const routeInflightSeq = new Map<string, number>();
	let inflightLoad: Promise<UsageReportsData | null> | null = null;
	let inflightLoadSeq = 0;
	let lastLoadedAt = 0;
	let seq = 0;
	let routeSeq = 0;
	const routeMinSeq = new Map<string, number>();

	const emit = (next: UsageQuotaSnapshot): void => {
		snapshot = next;
		for (const listener of listeners) listener();
	};

	const load = async (
		opts: { sessionId?: string | null; refresh?: boolean; force?: boolean } = {},
	): Promise<UsageReportsData | null> => {
		const refresh = opts.refresh === true;
		const force = opts.force === true || refresh;
		const now = Date.now();
		if (!force && snapshot.data && !snapshot.fromPersistence && now - lastLoadedAt < DEFAULT_CACHE_TTL_MS) {
			return snapshot.data;
		}
		if (!refresh && inflightLoad) return inflightLoad;
		const mySeq = ++seq;
		emit({
			...snapshot,
			loading: snapshot.data === null,
			refreshing: snapshot.data !== null,
			error: null,
		});
		const run = (async (): Promise<UsageReportsData | null> => {
			try {
				const params: Record<string, unknown> = {};
				if (opts.sessionId) params.sessionId = opts.sessionId;
				if (refresh) params.refresh = true;
				const res = await rpc.request<{
					reports?: UsageReportView[];
					activeAccount?: UsageActiveAccountView | null;
					unreportedAccounts?: UsageUnreportedAccountView[];
					disabledCredentials?: UsageDisabledCredentialView[];
					reloginDeadlines?: UsageReloginDeadlineView[];
				}>("usage.reports", params);
				if (mySeq !== seq) return snapshot.data;
				const normalized: UsageReportsData = {
					reports: Array.isArray(res?.reports) ? res.reports : [],
					activeAccount: res?.activeAccount ?? null,
					unreportedAccounts: Array.isArray(res?.unreportedAccounts) ? res.unreportedAccounts : [],
					disabledCredentials: Array.isArray(res?.disabledCredentials) ? res.disabledCredentials : [],
					reloginDeadlines: Array.isArray(res?.reloginDeadlines) ? res.reloginDeadlines : [],
					fetchedAt: Date.now(),
				};
				lastLoadedAt = normalized.fetchedAt;
				writePersistedQuotaData(normalized);
				emit({
					...snapshot,
					data: normalized,
					loading: false,
					refreshing: false,
					error: null,
					fromPersistence: false,
				});
				return normalized;
			} catch (err) {
				if (mySeq === seq) {
					emit({
						...snapshot,
						loading: false,
						refreshing: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
				return snapshot.data;
			} finally {
				if (inflightLoadSeq === mySeq) {
					inflightLoad = null;
					inflightLoadSeq = 0;
				}
			}
		})();
		if (!refresh) {
			inflightLoad = run;
			inflightLoadSeq = mySeq;
		}
		return run;
	};

	const loadRoute = async (route: string, opts: { refresh?: boolean } = {}): Promise<LocalAgentQuotaView | null> => {
		const key = route.trim();
		if (!key) return null;
		const refresh = opts.refresh === true;
		const existing = routeInflight.get(key);
		if (existing && !refresh) return existing;
		const updatedAt = routeUpdatedAt.get(key) ?? 0;
		const prev = snapshot.routeQuotas[key];
		if (!refresh && prev && Date.now() - updatedAt < ROUTE_CACHE_TTL_MS) {
			return prev;
		}
		const minSeq = refresh ? ++routeSeq : (routeMinSeq.get(key) ?? 0);
		if (refresh) routeMinSeq.set(key, minSeq);
		const mySeq = ++routeSeq;
		emit({
			...snapshot,
			routeLoading: { ...snapshot.routeLoading, [key]: true },
		});
		const run = (async (): Promise<LocalAgentQuotaView | null> => {
			try {
				const res = await rpc.request<LocalAgentQuotaView>("localAgents.quota", {
					route: key,
					...(refresh ? { refresh: true } : {}),
				});
				if (mySeq < (routeMinSeq.get(key) ?? 0)) return snapshot.routeQuotas[key] ?? null;
				if (res && typeof res === "object" && typeof res.status === "string") {
					routeUpdatedAt.set(key, Date.now());
					emit({
						...snapshot,
						routeQuotas: { ...snapshot.routeQuotas, [key]: res },
						routeLoading: { ...snapshot.routeLoading, [key]: false },
					});
					return res;
				}
				return snapshot.routeQuotas[key] ?? null;
			} catch {
				const fallback: LocalAgentQuotaView =
					prev?.status === "ok"
						? { ...prev, stale: true, staleError: "probe-failed" }
						: {
								status: "error",
								fetchedAt: Date.now(),
								groups: [],
								unsupportedReason: null,
								error: "probe-failed",
							};
				if (mySeq >= (routeMinSeq.get(key) ?? 0)) {
					routeUpdatedAt.set(key, Date.now());
					emit({
						...snapshot,
						routeQuotas: { ...snapshot.routeQuotas, [key]: fallback },
						routeLoading: { ...snapshot.routeLoading, [key]: false },
					});
				}
				return fallback;
			} finally {
				if (routeInflightSeq.get(key) === mySeq) {
					routeInflight.delete(key);
					routeInflightSeq.delete(key);
				}
				if (snapshot.routeLoading[key]) {
					emit({
						...snapshot,
						routeLoading: { ...snapshot.routeLoading, [key]: false },
					});
				}
			}
		})();
		routeInflight.set(key, run);
		routeInflightSeq.set(key, mySeq);
		return run;
	};

	const invalidate = (routes?: readonly string[]): void => {
		if (!routes) {
			lastLoadedAt = 0;
			routeUpdatedAt.clear();
			routeInflight.clear();
			emit({ ...snapshot, routeQuotas: {}, routeLoading: {} });
			return;
		}
		const nextQuotas = { ...snapshot.routeQuotas };
		const nextLoading = { ...snapshot.routeLoading };
		for (const route of routes) {
			routeUpdatedAt.delete(route);
			routeInflight.delete(route);
			routeMinSeq.set(route, ++routeSeq);
			delete nextQuotas[route];
			delete nextLoading[route];
		}
		emit({ ...snapshot, routeQuotas: nextQuotas, routeLoading: nextLoading });
	};

	return {
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot(): UsageQuotaSnapshot {
			return snapshot;
		},
		load,
		loadRoute,
		invalidate,
	};
}

export function getUsageQuotaController(rpc: UsageQuotaRpc): UsageQuotaController {
	let controller = controllersByRpc.get(rpc);
	if (!controller) {
		controller = createUsageQuotaController(rpc);
		controllersByRpc.set(rpc, controller);
	}
	return controller;
}
