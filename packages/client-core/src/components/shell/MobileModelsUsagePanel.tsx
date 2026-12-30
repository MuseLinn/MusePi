import { GuiSelect, type SelectOption } from "@musepi/client-ui-primitives";
import { Eye as EyeIconData, EyeOff as EyeOffIconData } from "lucide";
import {
	AlertCircle,
	BarChart3,
	Check,
	Copy,
	Cpu,
	ExternalLink,
	KeyRound,
	LogIn,
	Monitor,
	Plus,
	RefreshCw,
	Search,
	Server,
	Sparkles,
	Terminal,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t, type TranslationKey } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import type { SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import {
	cacheHitRateFromBuckets,
	formatCompactCount,
	formatShortEta,
	formatTokenBookEquivalent,
} from "../../lib/usage-insights";
import { ModelBrandIcon } from "../model-brand-icon";
import { MobileSyncPanel } from "./MobileSyncPanel";
import { pressableProps } from "./Pressable";
import { Segmented } from "./Segmented";

export type ModelsUsageSection = "providers" | "role-models" | "usage";
export type UsageRangeKey = "7d" | "30d" | "all";
export type SyncActionState = "idle" | "loading" | "success" | "error";

const PROVIDER_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[^\s/]+$/i;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ROLE_THINK_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const DEFAULT_EFFORT_LADDER = ["low", "medium", "high"] as const;

/** Built-in mobile role definitions (TUI / Desktop modelRoles parity). */
export const MOBILE_MODEL_ROLES: ReadonlyArray<{
	key: "default" | "smol" | "slow";
	tag: string;
	titleKey: TranslationKey;
	descKey: TranslationKey;
}> = [
	{
		key: "default",
		tag: "DEFAULT",
		titleKey: "shell.modelsUsage.roleDefaultTitle",
		descKey: "shell.modelsUsage.roleDefaultDesc",
	},
	{
		key: "smol",
		tag: "SMOL",
		titleKey: "shell.modelsUsage.roleSmolTitle",
		descKey: "shell.modelsUsage.roleSmolDesc",
	},
	{
		key: "slow",
		tag: "SLOW",
		titleKey: "shell.modelsUsage.roleSlowTitle",
		descKey: "shell.modelsUsage.roleSlowDesc",
	},
];

const EFFORT_LABEL_KEY: Record<string, TranslationKey> = {
	inherit: "shell.modelsUsage.effortInherit",
	auto: "shell.modelsUsage.effortAuto",
	off: "shell.modelsUsage.effortOff",
	minimal: "shell.modelsUsage.effortMinimal",
	low: "shell.modelsUsage.effortLow",
	medium: "shell.modelsUsage.effortMedium",
	high: "shell.modelsUsage.effortHigh",
	xhigh: "shell.modelsUsage.effortXhigh",
	max: "shell.modelsUsage.effortMax",
};

/** Split `provider/model:level` into the bare `provider/model` selector and effort suffix. */
export function splitRoleValue(value: string): { model: string; level: string | null } {
	const trimmed = value.trim();
	const colon = trimmed.lastIndexOf(":");
	if (colon > 0) {
		const suffix = trimmed.slice(colon + 1);
		if ([...ROLE_THINK_LEVELS, "auto", "inherit"].includes(suffix)) {
			return { model: trimmed.slice(0, colon), level: suffix };
		}
	}
	return { model: trimmed, level: null };
}

/** Rebuild a role selector with a thinking suffix (`inherit` strips the suffix). */
export function joinRoleValue(model: string, level: string | null): string {
	const bare = model.trim();
	if (bare === "") return "";
	return level && level !== "inherit" ? `${bare}:${level}` : bare;
}

/** Normalize a daemon model row into strict `provider/id` format (returns `""` if invalid). */
export function normalizeProviderModelId(rawId: string, provider?: string): string {
	const trimmedId = rawId.trim();
	if (trimmedId === "") return "";
	if (trimmedId.includes("/")) {
		return PROVIDER_MODEL_ID_RE.test(trimmedId) ? trimmedId : "";
	}
	const trimmedProvider = provider?.trim() ?? "";
	if (trimmedProvider === "") return "";
	const combined = `${trimmedProvider}/${trimmedId}`;
	return PROVIDER_MODEL_ID_RE.test(combined) ? combined : "";
}

/** Format an estimated USD cost cleanly for compact KPI tiles. */
export function formatEstimatedCost(cost: number | null): string {
	if (cost === null || !Number.isFinite(cost)) return "—";
	if (cost === 0) return "$0.00";
	if (cost < 0.01) return `$${cost.toFixed(4)}`;
	if (cost < 1) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(2)}`;
}

/** Raw wire shapes returned by daemon `providers.list`, `models.catalog`, `models.listCustom`. */
interface DaemonOAuthProvider {
	id: string;
	name?: string;
	available?: boolean;
	storeCredentialsAs?: string;
	loginKind?: "oauth" | "api-key";
	loggedIn?: boolean;
}

interface DaemonCredentialRow {
	id: number;
	accountLabel: string;
	note?: string | null;
}

interface MobileOAuthState {
	providerId: string;
	url?: string;
	launchUrl?: string;
	userCode?: string;
	instructions?: string;
	message?: string;
	waitingInput?: boolean;
	pending: boolean;
}

interface DaemonApiProvider {
	id: string;
	name?: string;
	modelCount?: number;
	models?: string[];
	configured?: boolean;
}

interface DaemonCustomProviderConfig {
	label?: string;
	baseUrl?: string;
	api?: string;
	models?: Array<{ id: string; name?: string }>;
}

interface DaemonCatalogProvider {
	provider: string;
	name?: string;
	available?: boolean;
	modelCount?: number;
	models?: Array<{ id: string; name?: string }>;
}

interface DaemonAvailableModel {
	id: string;
	name?: string;
	provider?: string;
	providerLabel?: string;
	efforts?: string[];
}

export interface MobileProviderEntry {
	id: string;
	loginId: string;
	name: string;
	configured: boolean;
	canLogin: boolean;
	available: boolean;
	isCustom: boolean;
	baseUrl: string;
	api: string;
	modelCount: number;
	sampleModels: string[];
}

export interface MobileRoleModelItem {
	/** Strictly `provider/id`. */
	id: string;
	name: string;
	provider: string;
	efforts: string[];
}

/** Merge daemon `providers.list`, `models.listCustom`, and `models.catalog` into one sorted list. */
export function mergeProviderEntries(
	oauthList: readonly DaemonOAuthProvider[],
	apiList: readonly DaemonApiProvider[],
	customMap: Record<string, DaemonCustomProviderConfig>,
	catalogList: readonly DaemonCatalogProvider[],
): MobileProviderEntry[] {
	const map = new Map<string, MobileProviderEntry>();

	const upsert = (id: string, patch: Partial<MobileProviderEntry>): void => {
		const key = id.trim();
		if (key === "") return;
		const existing = map.get(key);
		if (!existing) {
			map.set(key, {
				id: key,
				loginId: patch.loginId?.trim() || key,
				name: patch.name?.trim() || key,
				configured: patch.configured === true,
				canLogin: patch.canLogin === true,
				available: patch.available ?? true,
				isCustom: patch.isCustom === true,
				baseUrl: patch.baseUrl ?? "",
				api: patch.api ?? "openai-completions",
				modelCount: patch.modelCount ?? 0,
				sampleModels: patch.sampleModels ?? [],
			});
			return;
		}
		if (patch.name?.trim() && existing.name === existing.id) existing.name = patch.name.trim();
		if (patch.configured) existing.configured = true;
		if (patch.canLogin) {
			if (!existing.canLogin && patch.loginId) existing.loginId = patch.loginId;
			existing.canLogin = true;
		}
		if (patch.available !== undefined) existing.available = existing.available || patch.available;
		if (patch.isCustom) existing.isCustom = true;
		if (patch.baseUrl) existing.baseUrl = patch.baseUrl;
		if (patch.api) existing.api = patch.api;
		if ((patch.modelCount ?? 0) > existing.modelCount) existing.modelCount = patch.modelCount ?? existing.modelCount;
		if (patch.sampleModels && patch.sampleModels.length > existing.sampleModels.length) {
			existing.sampleModels = patch.sampleModels;
		}
	};

	for (const row of oauthList) {
		const key = row.storeCredentialsAs?.trim() || row.id;
		upsert(key, {
			loginId: row.id,
			name: row.name || key,
			configured: row.loggedIn === true,
			canLogin: row.loginKind !== "api-key",
			available: row.available !== false,
		});
	}
	for (const row of apiList) {
		upsert(row.id, {
			name: row.name || row.id,
			configured: row.configured === true,
			modelCount: row.modelCount ?? row.models?.length ?? 0,
			sampleModels: Array.isArray(row.models) ? row.models.slice(0, 4) : [],
		});
	}
	for (const row of catalogList) {
		upsert(row.provider, {
			name: row.name || row.provider,
			configured: row.available === true,
			modelCount: row.modelCount ?? row.models?.length ?? 0,
			sampleModels: Array.isArray(row.models) ? row.models.slice(0, 4).map(m => m.id) : [],
		});
	}
	for (const [name, cfg] of Object.entries(customMap)) {
		const models = Array.isArray(cfg?.models) ? cfg.models : [];
		upsert(name, {
			name: cfg?.label?.trim() || name,
			configured: true,
			isCustom: true,
			baseUrl: cfg?.baseUrl?.trim() ?? "",
			api: cfg?.api?.trim() || "openai-completions",
			modelCount: models.length,
			sampleModels: models.slice(0, 4).map(m => m.id),
		});
	}

	return [...map.values()].sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name));
}

/** Normalized usage dashboard data for the mobile Usage & Quota subpage. */
export interface TopModelUsageRow {
	id: string;
	provider: string;
	tokens: number;
	requests: number;
	sharePct: number;
}

export interface QuotaLimitItem {
	id: string;
	label: string;
	usedPct: number;
	resetsAtMs: number | null;
}

export interface QuotaProviderCard {
	provider: string;
	accountLabel: string;
	limits: QuotaLimitItem[];
}

export interface UsageSummaryData {
	totalTokens: number;
	cacheHitRate: number | null;
	estimatedCost: number | null;
	totalRequests: number;
	topModels: TopModelUsageRow[];
	quotas: QuotaProviderCard[];
}

interface RawStatsDashboard {
	overall?: {
		totalRequests?: number;
		totalInputTokens?: number;
		totalOutputTokens?: number;
		totalCacheReadTokens?: number;
		totalCacheWriteTokens?: number;
		totalCost?: number;
	};
	byModel?: Array<{
		model: string;
		provider?: string;
		totalRequests?: number;
		totalInputTokens?: number;
		totalOutputTokens?: number;
		totalCacheReadTokens?: number;
		totalCacheWriteTokens?: number;
	}>;
}

interface RawLedgerOverview {
	total?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		calls?: number;
		total?: number;
	};
}

interface RawLedgerByModel {
	models?: Array<{
		key: string;
		total?: number;
		calls?: number;
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
	}>;
}

interface RawUsageReports {
	reports?: Array<{
		provider?: string;
		account?: string;
		email?: string;
		plan?: string;
		limits?: Array<{
			id?: string;
			label?: string;
			name?: string;
			used?: number;
			limit?: number;
			usedPercent?: number;
			remainingPercent?: number;
			resetsAt?: number | string | null;
		}>;
	}>;
}

function parseResetsAtMs(raw: number | string | null | undefined): number | null {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return raw > 1e12 ? raw : raw * 1000;
	}
	if (typeof raw === "string" && raw.trim() !== "") {
		const parsed = Date.parse(raw);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

/** Combine `stats.dashboard`, `usage.overview` + `usage.byModel`, and `usage.reports` into one view model. */
export function normalizeUsageData(
	dashboard: RawStatsDashboard | null,
	overview: RawLedgerOverview | null,
	byModel: RawLedgerByModel | null,
	reports: RawUsageReports | null,
): UsageSummaryData {
	const dashOverall = dashboard?.overall;
	const ledgerTotal = overview?.total;

	const input = dashOverall?.totalInputTokens ?? ledgerTotal?.input ?? 0;
	const output = dashOverall?.totalOutputTokens ?? ledgerTotal?.output ?? 0;
	const cacheRead = dashOverall?.totalCacheReadTokens ?? ledgerTotal?.cacheRead ?? 0;
	const cacheWrite = dashOverall?.totalCacheWriteTokens ?? ledgerTotal?.cacheWrite ?? 0;

	const dashSum = input + output + cacheRead + cacheWrite;
	const ledgerSum = ledgerTotal?.total ?? 0;
	const totalTokens = Math.max(dashSum, ledgerSum);
	const totalRequests = dashOverall?.totalRequests ?? ledgerTotal?.calls ?? 0;
	const estimatedCost =
		typeof dashOverall?.totalCost === "number" && Number.isFinite(dashOverall.totalCost)
			? dashOverall.totalCost
			: null;
	const cacheHitRate = cacheHitRateFromBuckets({ input, output, cacheRead, cacheWrite });

	const rawModels: Array<{ id: string; provider: string; tokens: number; requests: number }> = [];
	if (Array.isArray(dashboard?.byModel) && dashboard.byModel.length > 0) {
		for (const row of dashboard.byModel) {
			const tokens =
				(row.totalInputTokens ?? 0) +
				(row.totalOutputTokens ?? 0) +
				(row.totalCacheReadTokens ?? 0) +
				(row.totalCacheWriteTokens ?? 0);
			const id = normalizeProviderModelId(row.model, row.provider) || row.model;
			const provider = row.provider || (id.includes("/") ? id.slice(0, id.indexOf("/")) : "");
			if (tokens > 0 || (row.totalRequests ?? 0) > 0) {
				rawModels.push({ id, provider, tokens, requests: row.totalRequests ?? 0 });
			}
		}
	} else if (Array.isArray(byModel?.models)) {
		for (const row of byModel.models) {
			const tokens =
				row.total ?? (row.input ?? 0) + (row.output ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);
			const provider = row.key.includes("/") ? row.key.slice(0, row.key.indexOf("/")) : "";
			if (tokens > 0 || (row.calls ?? 0) > 0) {
				rawModels.push({ id: row.key, provider, tokens, requests: row.calls ?? 0 });
			}
		}
	}

	rawModels.sort((a, b) => b.tokens - a.tokens);
	const modelSum = rawModels.reduce((acc, item) => acc + item.tokens, 0) || totalTokens;
	const topModels: TopModelUsageRow[] = rawModels.slice(0, 6).map(item => ({
		...item,
		sharePct: modelSum > 0 ? Math.min(100, Math.round((item.tokens / modelSum) * 1000) / 10) : 0,
	}));

	const quotas: QuotaProviderCard[] = [];
	for (const report of reports?.reports ?? []) {
		if (!report.provider || !Array.isArray(report.limits) || report.limits.length === 0) continue;
		const limits: QuotaLimitItem[] = [];
		for (let idx = 0; idx < report.limits.length; idx++) {
			const lim = report.limits[idx];
			if (!lim) continue;
			let usedPct: number | null = null;
			if (typeof lim.usedPercent === "number" && Number.isFinite(lim.usedPercent)) {
				usedPct = lim.usedPercent;
			} else if (typeof lim.remainingPercent === "number" && Number.isFinite(lim.remainingPercent)) {
				usedPct = 100 - lim.remainingPercent;
			} else if (
				typeof lim.used === "number" &&
				typeof lim.limit === "number" &&
				Number.isFinite(lim.used) &&
				Number.isFinite(lim.limit) &&
				lim.limit > 0
			) {
				usedPct = (lim.used / lim.limit) * 100;
			}
			if (usedPct === null) continue;
			const clamped = Math.max(0, Math.min(100, Math.round(usedPct * 10) / 10));
			limits.push({
				id: lim.id ?? `${report.provider}-${idx}`,
				label: lim.label ?? lim.name ?? lim.id ?? `Window ${idx + 1}`,
				usedPct: clamped,
				resetsAtMs: parseResetsAtMs(lim.resetsAt),
			});
		}
		if (limits.length > 0) {
			const accountParts = [report.plan, report.email ?? report.account].filter(Boolean);
			quotas.push({
				provider: report.provider,
				accountLabel: accountParts.join(" · "),
				limits,
			});
		}
	}

	return {
		totalTokens,
		cacheHitRate,
		estimatedCost,
		totalRequests,
		topModels,
		quotas,
	};
}

/** Lightweight hub-level summary hook powering the 3 rows + 1-tap `更新模型库` sync in `MobileSettings`. */
export interface MobileModelsSummary {
	connected: boolean;
	configuredProviders: number | null;
	defaultModel: string;
	usageTokens30d: number | null;
	refreshState: SyncActionState;
	refreshCatalog(): Promise<void>;
	reloadSummary(): Promise<void>;
}

export function useMobileModelsSummary(client?: SessionClient | null): MobileModelsSummary {
	const [configuredProviders, setConfiguredProviders] = useState<number | null>(null);
	const [defaultModel, setDefaultModel] = useState<string>("");
	const [usageTokens30d, setUsageTokens30d] = useState<number | null>(null);
	const [refreshState, setRefreshState] = useState<SyncActionState>("idle");
	const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearResetTimer = useCallback((): void => {
		if (resetTimerRef.current !== null) {
			clearTimeout(resetTimerRef.current);
			resetTimerRef.current = null;
		}
	}, []);

	useEffect(() => clearResetTimer, [clearResetTimer]);

	const reloadSummary = useCallback(async (): Promise<void> => {
		if (!client) {
			setConfiguredProviders(null);
			setDefaultModel("");
			setUsageTokens30d(null);
			return;
		}
		const [providersRes, customRes, settingsRes, overviewRes] = await Promise.allSettled([
			client.rpc<{ oauth?: DaemonOAuthProvider[]; api?: DaemonApiProvider[] } | DaemonOAuthProvider[]>(
				"providers.list",
				{},
			),
			client.rpc<{ providers?: Record<string, DaemonCustomProviderConfig> }>("models.listCustom", {}),
			client.rpc<{
				modelRoles?: Record<string, string>;
				resolvedRoleModels?: Record<string, { id: string; name?: string } | null>;
			}>("settings.get", { keys: ["modelRoles", "resolvedRoleModels"] }),
			client.rpc<RawLedgerOverview>("usage.overview", { range: "30d" }),
		]);

		if (providersRes.status === "fulfilled") {
			const raw = providersRes.value;
			const oauth = Array.isArray(raw) ? raw : (raw?.oauth ?? []);
			const api = Array.isArray(raw) ? [] : (raw?.api ?? []);
			const custom = customRes.status === "fulfilled" ? (customRes.value?.providers ?? {}) : {};
			const merged = mergeProviderEntries(oauth, api, custom, []);
			setConfiguredProviders(merged.filter(p => p.configured).length);
		}

		if (settingsRes.status === "fulfilled") {
			const assigned = settingsRes.value?.modelRoles?.default ?? "";
			const resolved = settingsRes.value?.resolvedRoleModels?.default?.id ?? "";
			const active = splitRoleValue(assigned).model || resolved;
			setDefaultModel(active);
		}

		if (overviewRes.status === "fulfilled") {
			const total = overviewRes.value?.total?.total;
			setUsageTokens30d(typeof total === "number" && Number.isFinite(total) ? total : 0);
		}
	}, [client]);

	useEffect(() => {
		void reloadSummary();
	}, [reloadSummary]);

	const refreshCatalog = useCallback(async (): Promise<void> => {
		if (!client || refreshState === "loading") return;
		clearResetTimer();
		setRefreshState("loading");
		try {
			await client.rpc("models.refreshRuntime", {});
			await reloadSummary();
			hapticSemantic("confirm");
			setRefreshState("success");
		} catch {
			hapticSemantic("error");
			setRefreshState("error");
		}
		resetTimerRef.current = setTimeout(() => {
			setRefreshState("idle");
			resetTimerRef.current = null;
		}, 2200);
	}, [client, refreshState, clearResetTimer, reloadSummary]);

	return {
		connected: Boolean(client),
		configuredProviders,
		defaultModel,
		usageTokens30d,
		refreshState,
		refreshCatalog,
		reloadSummary,
	};
}

/** Calm, inviting offline card when no daemon (remote or local Linux) is connected. */
function OfflineModelsCard({
	onOpenLocalLinux,
	onOpenComputers,
}: {
	onOpenLocalLinux?(): void;
	onOpenComputers?(): void;
}): ReactNode {
	return (
		<section className="mmu-offline-card" data-models-offline-card="true">
			<div className="mmu-offline-icon" aria-hidden="true">
				<Server size={20} />
			</div>
			<div className="mmu-offline-copy">
				<h3 className="mmu-offline-title">{t("shell.modelsUsage.offlineTitle")}</h3>
				<p className="mmu-offline-desc">{t("shell.modelsUsage.offlineDesc")}</p>
			</div>
			<div className="mmu-offline-actions">
				{onOpenLocalLinux && (
					<button
						type="button"
						className="mmu-btn mmu-btn--primary"
						data-offline-jump="local-linux"
						onClick={onOpenLocalLinux}
						{...pressableProps()}
					>
						<Terminal size={15} aria-hidden="true" />
						<span>{t("shell.modelsUsage.openWorkbench")}</span>
					</button>
				)}
				{onOpenComputers && (
					<button
						type="button"
						className="mmu-btn mmu-btn--secondary"
						data-offline-jump="computers"
						onClick={onOpenComputers}
						{...pressableProps()}
					>
						<Monitor size={15} aria-hidden="true" />
						<span>{t("shell.modelsUsage.openComputers")}</span>
					</button>
				)}
			</div>
		</section>
	);
}

/** Subpage 1: Providers (`服务商管理`) — daemon `providers.list` / `models.listCustom` /
 *  `models.catalog` + masked API key / base URL configuration drawer + `models.refreshRuntime`. */
function MobileProvidersView({
	client,
	onCatalogChanged,
}: {
	client: SessionClient;
	onCatalogChanged?(): void;
}): ReactNode {
	const [entries, setEntries] = useState<MobileProviderEntry[] | null>(null);
	const [query, setQuery] = useState("");
	const [syncState, setSyncState] = useState<SyncActionState>("idle");
	const [drawerTarget, setDrawerTarget] = useState<{
		id: string;
		loginId: string;
		name: string;
		isNew: boolean;
		isCustom: boolean;
		canLogin: boolean;
	} | null>(null);
	const [customId, setCustomId] = useState("");
	const [apiKeyDraft, setApiKeyDraft] = useState("");
	const [showSecret, setShowSecret] = useState(false);
	const [baseUrlDraft, setBaseUrlDraft] = useState("");
	const [apiProtocol, setApiProtocol] = useState<"openai-completions" | "anthropic-messages">("openai-completions");
	const [modelIdDraft, setModelIdDraft] = useState("");
	const [saving, setSaving] = useState(false);
	const [testState, setTestState] = useState<SyncActionState>("idle");
	const [testMsg, setTestMsg] = useState("");
	const [formError, setFormError] = useState("");
	const [statusMsg, setStatusMsg] = useState("");
	const [credentials, setCredentials] = useState<DaemonCredentialRow[] | null>(null);
	const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});
	const [oauthState, setOauthState] = useState<MobileOAuthState | null>(null);
	const [oauthInput, setOauthInput] = useState("");
	const [oauthCopied, setOauthCopied] = useState(false);
	const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (syncTimerRef.current !== null) clearTimeout(syncTimerRef.current);
		};
	}, []);

	const loadProviders = useCallback(async (): Promise<void> => {
		const [providersRes, customRes, catalogRes] = await Promise.allSettled([
			client.rpc<{ oauth?: DaemonOAuthProvider[]; api?: DaemonApiProvider[] } | DaemonOAuthProvider[]>(
				"providers.list",
				{},
			),
			client.rpc<{ providers?: Record<string, DaemonCustomProviderConfig> }>("models.listCustom", {}),
			client.rpc<DaemonCatalogProvider[]>("models.catalog", {}),
		]);

		const rawProviders = providersRes.status === "fulfilled" ? providersRes.value : null;
		const oauth = Array.isArray(rawProviders) ? rawProviders : (rawProviders?.oauth ?? []);
		const api = Array.isArray(rawProviders) ? [] : (rawProviders?.api ?? []);
		const custom = customRes.status === "fulfilled" ? (customRes.value?.providers ?? {}) : {};
		const catalog = catalogRes.status === "fulfilled" && Array.isArray(catalogRes.value) ? catalogRes.value : [];

		setEntries(mergeProviderEntries(oauth, api, custom, catalog));
	}, [client]);

	useEffect(() => {
		void loadProviders();
	}, [loadProviders]);

	// Subscribe to daemon `provider-*` events so OAuth URLs, device codes, and prompts update live.
	useEffect(() => {
		if (typeof client.onDaemonEvent !== "function") return;
		return client.onDaemonEvent(ev => {
			const kind = typeof ev.type === "string" ? ev.type : "";
			if (!kind.startsWith("provider-")) return;
			const providerId = typeof ev.providerId === "string" ? ev.providerId : "";
			if (kind === "provider-auth") {
				setOauthState({
					providerId,
					url: typeof ev.url === "string" ? ev.url : undefined,
					launchUrl: typeof ev.launchUrl === "string" ? ev.launchUrl : undefined,
					userCode: typeof ev.userCode === "string" ? ev.userCode : undefined,
					instructions: typeof ev.instructions === "string" ? ev.instructions : undefined,
					message: typeof ev.message === "string" ? ev.message : undefined,
					pending: true,
				});
			} else if (kind === "provider-prompt") {
				setOauthState(prev => ({
					providerId: providerId || prev?.providerId || "",
					url: prev?.url,
					launchUrl: prev?.launchUrl,
					userCode: prev?.userCode,
					instructions: prev?.instructions,
					message: typeof ev.message === "string" ? ev.message : prev?.message,
					waitingInput: true,
					pending: true,
				}));
			} else if (kind === "provider-progress") {
				setOauthState(prev =>
					prev
						? {
								...prev,
								message: typeof ev.message === "string" ? ev.message : prev.message,
							}
						: null,
				);
			}
		});
	}, [client]);

	const loadCredentialsFor = useCallback(
		async (providerId: string): Promise<void> => {
			try {
				const rows = await client.rpc<DaemonCredentialRow[]>("providers.credentials", { providerId });
				const list = Array.isArray(rows) ? rows : [];
				setCredentials(list);
				const nextNotes: Record<number, string> = {};
				for (const row of list) nextNotes[row.id] = row.note ?? "";
				setNoteDrafts(nextNotes);
			} catch {
				setCredentials([]);
			}
		},
		[client],
	);

	const refreshCatalog = async (): Promise<void> => {
		if (syncState === "loading") return;
		if (syncTimerRef.current !== null) clearTimeout(syncTimerRef.current);
		setSyncState("loading");
		setStatusMsg("");
		try {
			await client.rpc("models.refreshRuntime", {});
			await loadProviders();
			onCatalogChanged?.();
			hapticSemantic("confirm");
			setSyncState("success");
		} catch {
			hapticSemantic("error");
			setSyncState("error");
		}
		syncTimerRef.current = setTimeout(() => {
			setSyncState("idle");
			syncTimerRef.current = null;
		}, 2200);
	};

	const openConfigure = (entry: MobileProviderEntry): void => {
		setDrawerTarget({
			id: entry.id,
			loginId: entry.loginId,
			name: entry.name,
			isNew: false,
			isCustom: entry.isCustom,
			canLogin: entry.canLogin,
		});
		setCustomId(entry.id);
		setApiKeyDraft("");
		setShowSecret(false);
		setBaseUrlDraft(entry.baseUrl);
		setApiProtocol(entry.api === "anthropic-messages" ? "anthropic-messages" : "openai-completions");
		setModelIdDraft(entry.sampleModels[0] ?? "");
		setTestState("idle");
		setTestMsg("");
		setFormError("");
		setStatusMsg("");
		setCredentials(null);
		if (entry.configured) void loadCredentialsFor(entry.id);
	};

	const openAddCustom = (): void => {
		setDrawerTarget({ id: "", loginId: "", name: "", isNew: true, isCustom: true, canLogin: false });
		setCustomId("");
		setApiKeyDraft("");
		setShowSecret(false);
		setBaseUrlDraft("");
		setApiProtocol("openai-completions");
		setModelIdDraft("");
		setTestState("idle");
		setTestMsg("");
		setFormError("");
		setStatusMsg("");
		setCredentials(null);
	};

	const closeDrawer = (): void => {
		setDrawerTarget(null);
		setApiKeyDraft("");
		setShowSecret(false);
		setFormError("");
		setTestState("idle");
		setTestMsg("");
		setCredentials(null);
	};

	const startOAuthLogin = async (loginId: string): Promise<void> => {
		setOauthInput("");
		setOauthCopied(false);
		setOauthState({ providerId: loginId, pending: true, message: t("shell.modelsUsage.oauthWaiting") });
		try {
			await client.rpc("providers.login", { providerId: loginId });
			setOauthState(prev => (prev?.providerId === loginId ? null : prev));
			setStatusMsg(t("shell.modelsUsage.oauthSuccess"));
			hapticSemantic("confirm");
			await loadProviders();
			onCatalogChanged?.();
		} catch (err) {
			hapticSemantic("error");
			setOauthState(prev =>
				prev?.providerId === loginId
					? { ...prev, pending: false, message: err instanceof Error ? err.message : String(err) }
					: prev,
			);
		}
	};

	const submitOAuthInput = async (): Promise<void> => {
		if (!oauthState || !oauthInput.trim()) return;
		try {
			await client.rpc("providers.loginInput", { providerId: oauthState.providerId, value: oauthInput.trim() });
			setOauthInput("");
			setOauthState(prev => (prev ? { ...prev, waitingInput: false } : null));
		} catch (err) {
			setOauthState(prev => (prev ? { ...prev, message: err instanceof Error ? err.message : String(err) } : null));
		}
	};

	const cancelOAuthLogin = async (): Promise<void> => {
		if (!oauthState) return;
		const id = oauthState.providerId;
		try {
			await client.rpc("providers.loginCancel", { providerId: id });
		} catch {
			// Closing UI even if login already finished.
		}
		setOauthState(null);
	};

	const handleTestConnection = async (): Promise<void> => {
		const urlTrimmed = baseUrlDraft.trim();
		const keyTrimmed = apiKeyDraft.trim();
		const modelTrimmed = modelIdDraft.trim();
		if (!urlTrimmed || !keyTrimmed || !modelTrimmed) {
			setFormError(t("shell.modelsUsage.providerTestNeedKey"));
			return;
		}
		setTestState("loading");
		setTestMsg("");
		setFormError("");
		try {
			await client.rpc("providers.testConnection", {
				baseUrl: urlTrimmed,
				apiKey: keyTrimmed,
				api: apiProtocol,
				modelId: modelTrimmed,
			});
			setTestState("success");
			setTestMsg(t("shell.modelsUsage.providerTestOk"));
			hapticSemantic("confirm");
		} catch (err) {
			setTestState("error");
			setTestMsg(
				t("shell.modelsUsage.providerTestFail", { reason: err instanceof Error ? err.message : String(err) }),
			);
			hapticSemantic("error");
		}
	};

	const handleDeleteCustom = async (): Promise<void> => {
		if (!drawerTarget || !drawerTarget.isCustom || drawerTarget.isNew) return;
		try {
			await client.rpc("models.remove", { providerName: drawerTarget.id });
			closeDrawer();
			setStatusMsg(t("shell.modelsUsage.providerDeleted"));
			hapticSemantic("confirm");
			await loadProviders();
			onCatalogChanged?.();
		} catch (err) {
			setFormError(err instanceof Error ? err.message : String(err));
		}
	};

	const handleSaveNote = async (providerId: string, credentialId: number): Promise<void> => {
		try {
			await client.rpc("providers.setCredentialNote", {
				providerId,
				credentialId,
				note: noteDrafts[credentialId] ?? "",
			});
			await loadCredentialsFor(providerId);
			hapticSemantic("confirm");
		} catch (err) {
			setFormError(err instanceof Error ? err.message : String(err));
		}
	};

	const handleLogout = async (providerId: string, name: string, credentialId?: number): Promise<void> => {
		try {
			await client.rpc("providers.logout", {
				providerId,
				...(credentialId !== undefined ? { credentialId } : {}),
			});
			await loadCredentialsFor(providerId);
			await loadProviders();
			onCatalogChanged?.();
			setStatusMsg(t("shell.modelsUsage.providerLoggedOut", { name }));
		} catch (err) {
			setFormError(err instanceof Error ? err.message : String(err));
		}
	};

	const handleSaveProvider = async (): Promise<void> => {
		if (!drawerTarget || saving) return;
		const targetId = (drawerTarget.isNew ? customId : drawerTarget.id).trim();
		const keyTrimmed = apiKeyDraft.trim();
		const urlTrimmed = baseUrlDraft.trim();
		const modelTrimmed = modelIdDraft.trim();

		if (drawerTarget.isNew && !PROVIDER_ID_RE.test(targetId)) {
			setFormError(t("shell.modelsUsage.providerNeedId"));
			return;
		}
		if (urlTrimmed !== "" && !/^https?:\/\//i.test(urlTrimmed)) {
			setFormError(t("shell.modelsUsage.providerInvalidUrl"));
			return;
		}
		if (keyTrimmed === "" && urlTrimmed === "") {
			setFormError(t("shell.modelsUsage.providerNeedInput"));
			return;
		}

		setSaving(true);
		setFormError("");
		try {
			if (urlTrimmed !== "" || drawerTarget.isNew) {
				const modelId = modelTrimmed || "default";
				await client.rpc("models.add", {
					provider: {
						name: targetId,
						...(urlTrimmed !== "" ? { baseUrl: urlTrimmed } : {}),
						...(keyTrimmed !== "" ? { apiKey: keyTrimmed } : {}),
						api: apiProtocol,
						models: [{ id: modelId, name: modelId }],
					},
				});
			} else if (keyTrimmed !== "") {
				await client.rpc("providers.importApiKey", {
					providerId: targetId,
					apiKey: keyTrimmed,
				});
			}
			// Clear secret immediately in memory; never log it.
			setApiKeyDraft("");
			setShowSecret(false);
			setDrawerTarget(null);
			setStatusMsg(t("shell.modelsUsage.providerSaved"));
			hapticSemantic("confirm");
			await loadProviders();
			onCatalogChanged?.();
		} catch (err) {
			hapticSemantic("error");
			setFormError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};

	const filtered = useMemo(() => {
		const list = entries ?? [];
		const q = query.trim().toLowerCase();
		if (q === "") return list;
		return list.filter(
			item =>
				item.name.toLowerCase().includes(q) ||
				item.id.toLowerCase().includes(q) ||
				item.sampleModels.some(m => m.toLowerCase().includes(q)),
		);
	}, [entries, query]);

	const configuredList = useMemo(() => filtered.filter(item => item.configured), [filtered]);
	const availableList = useMemo(() => filtered.filter(item => !item.configured), [filtered]);

	return (
		<div className="mmu-panel" data-models-usage-panel="providers">
			<div className="mmu-toolbar">
				<div className="mmu-search-field">
					<Search size={14} className="mmu-search-ico" aria-hidden="true" />
					<input
						type="search"
						className="mmu-search-input"
						data-providers-search="true"
						value={query}
						onChange={event => setQuery(event.target.value)}
						placeholder={t("shell.modelsUsage.providersSearchPlaceholder")}
						aria-label={t("shell.modelsUsage.providersSearchPlaceholder")}
					/>
					{query !== "" && (
						<button
							type="button"
							className="mmu-search-clear"
							aria-label={t("shell.settingsSearchClear")}
							onClick={() => setQuery("")}
						>
							<X size={13} aria-hidden="true" />
						</button>
					)}
				</div>
				<div className="mmu-toolbar-actions">
					<button
						type="button"
						className="mmu-pill-btn"
						data-refresh-catalog-btn="true"
						data-sync-state={syncState}
						disabled={syncState === "loading"}
						onClick={() => void refreshCatalog()}
						{...pressableProps()}
					>
						{syncState === "success" ? (
							<Check size={14} aria-hidden="true" />
						) : syncState === "error" ? (
							<AlertCircle size={14} aria-hidden="true" />
						) : (
							<RefreshCw size={14} className={syncState === "loading" ? "lr-spin" : ""} aria-hidden="true" />
						)}
						<span>
							{syncState === "loading"
								? t("shell.modelsUsage.refreshingCatalog")
								: syncState === "success"
									? t("shell.modelsUsage.catalogRefreshed")
									: syncState === "error"
										? t("shell.modelsUsage.catalogRefreshFailed")
										: t("shell.modelsUsage.refreshCatalog")}
						</span>
					</button>
					<button
						type="button"
						className="mmu-pill-btn mmu-pill-btn--accent"
						data-add-custom-provider="true"
						onClick={openAddCustom}
						{...pressableProps()}
					>
						<Plus size={14} aria-hidden="true" />
						<span>{t("shell.modelsUsage.providerAddCustom")}</span>
					</button>
				</div>
			</div>

			<div className="mmu-status-slot" role="status" aria-live="polite">
				{statusMsg !== "" && (
					<span className="mmu-status-ok" data-providers-status="true">
						<Check size={13} aria-hidden="true" />
						<span>{statusMsg}</span>
					</span>
				)}
			</div>

			{oauthState && (
				<section className="mmu-oauth-panel" data-provider-oauth-panel="true" role="dialog">
					<div className="mmu-drawer-head">
						<div className="mmu-drawer-title-wrap">
							<LogIn size={15} aria-hidden="true" />
							<h4 className="mmu-drawer-title">
								{t("shell.modelsUsage.oauthTitle", { name: oauthState.providerId })}
							</h4>
						</div>
						<button
							type="button"
							className="mmu-icon-close"
							aria-label={t("shell.modelsUsage.oauthCancel")}
							onClick={() => void cancelOAuthLogin()}
						>
							<X size={15} aria-hidden="true" />
						</button>
					</div>
					{oauthState.userCode && (
						<div className="mmu-oauth-code-row">
							<span className="mmu-field-label">{t("shell.modelsUsage.oauthCodeLabel")}</span>
							<code className="mmu-oauth-code">{oauthState.userCode}</code>
							<button
								type="button"
								className="mmu-pill-btn"
								onClick={() => void navigator.clipboard?.writeText(oauthState.userCode ?? "").catch(() => {})}
							>
								<Copy size={13} aria-hidden="true" />
								<span>{t("shell.modelsUsage.oauthCopyCode")}</span>
							</button>
						</div>
					)}
					{oauthState.instructions && <p className="mmu-field-hint">{oauthState.instructions}</p>}
					{oauthState.message && <p className="mmu-field-hint">{oauthState.message}</p>}
					{oauthState.waitingInput && (
						<div className="mmu-account-note-row">
							<input
								type="text"
								className="mmu-input"
								data-oauth-code-input="true"
								value={oauthInput}
								onChange={event => setOauthInput(event.target.value)}
								placeholder={t("shell.modelsUsage.oauthPastePlaceholder")}
							/>
							<button type="button" className="mmu-btn mmu-btn--primary" onClick={() => void submitOAuthInput()}>
								{t("shell.modelsUsage.oauthSubmit")}
							</button>
						</div>
					)}
					<div className="mmu-drawer-actions">
						{oauthState.url && (
							<>
								<button
									type="button"
									className="mmu-btn mmu-btn--secondary"
									onClick={() => {
										void navigator.clipboard?.writeText(oauthState.url ?? "").catch(() => {});
										setOauthCopied(true);
										setTimeout(() => setOauthCopied(false), 1600);
									}}
								>
									<Copy size={13} aria-hidden="true" />
									<span>
										{oauthCopied ? t("shell.modelsUsage.oauthCopied") : t("shell.modelsUsage.oauthCopyLink")}
									</span>
								</button>
								<a
									className="mmu-btn mmu-btn--primary"
									href={oauthState.launchUrl ?? oauthState.url}
									target="_blank"
									rel="noreferrer"
								>
									<ExternalLink size={13} aria-hidden="true" />
									<span>{t("shell.modelsUsage.oauthOpenLink")}</span>
								</a>
							</>
						)}
						<button type="button" className="mmu-btn mmu-btn--secondary" onClick={() => void cancelOAuthLogin()}>
							{t("shell.modelsUsage.oauthCancel")}
						</button>
					</div>
				</section>
			)}

			{drawerTarget && (
				<section
					className="mmu-config-drawer"
					data-provider-config-drawer="true"
					role="dialog"
					aria-label={
						drawerTarget.isNew
							? t("shell.modelsUsage.providerDrawerNewTitle")
							: t("shell.modelsUsage.providerDrawerTitle", { name: drawerTarget.name })
					}
				>
					<div className="mmu-drawer-head">
						<div className="mmu-drawer-title-wrap">
							<KeyRound size={15} aria-hidden="true" />
							<h4 className="mmu-drawer-title">
								{drawerTarget.isNew
									? t("shell.modelsUsage.providerDrawerNewTitle")
									: t("shell.modelsUsage.providerDrawerTitle", { name: drawerTarget.name })}
							</h4>
						</div>
						<button type="button" className="mmu-icon-close" aria-label={t("shell.close")} onClick={closeDrawer}>
							<X size={15} aria-hidden="true" />
						</button>
					</div>

					<form
						className="mmu-drawer-form"
						onSubmit={event => {
							event.preventDefault();
							void handleSaveProvider();
						}}
					>
						{drawerTarget.isNew && (
							<label className="mmu-field">
								<span className="mmu-field-label">{t("shell.modelsUsage.providerIdLabel")}</span>
								<input
									type="text"
									className="mmu-input"
									data-provider-id-input="true"
									value={customId}
									onChange={event => {
										setFormError("");
										setCustomId(event.target.value);
									}}
									placeholder={t("shell.modelsUsage.providerIdPlaceholder")}
									autoComplete="off"
								/>
							</label>
						)}

						<label className="mmu-field">
							<span className="mmu-field-label">{t("shell.modelsUsage.providerApiKeyLabel")}</span>
							<div className="mmu-secret-wrap">
								<input
									type={showSecret ? "text" : "password"}
									className="mmu-input mmu-input--secret"
									data-provider-apikey-input="true"
									value={apiKeyDraft}
									onChange={event => {
										setFormError("");
										setApiKeyDraft(event.target.value);
									}}
									placeholder={t("shell.modelsUsage.providerApiKeyPlaceholder")}
									autoComplete="new-password"
									spellCheck={false}
								/>
								<button
									type="button"
									className="mmu-secret-toggle"
									data-provider-secret-toggle="true"
									aria-label={
										showSecret
											? t("shell.modelsUsage.providerToggleKeyHide")
											: t("shell.modelsUsage.providerToggleKeyShow")
									}
									aria-pressed={showSecret}
									onClick={() => setShowSecret(prev => !prev)}
								>
									<MorphIcon
										icon={showSecret ? EyeOffIconData : EyeIconData}
										size={15}
										spring="snappy"
										reducedMotion="user"
									/>
								</button>
							</div>
							<small className="mmu-field-hint">{t("shell.modelsUsage.providerApiKeyHint")}</small>
						</label>

						<label className="mmu-field">
							<span className="mmu-field-label">{t("shell.modelsUsage.providerBaseUrlLabel")}</span>
							<input
								type="url"
								className="mmu-input"
								data-provider-baseurl-input="true"
								value={baseUrlDraft}
								onChange={event => {
									setFormError("");
									setBaseUrlDraft(event.target.value);
								}}
								placeholder={t("shell.modelsUsage.providerBaseUrlPlaceholder")}
								autoComplete="off"
							/>
							<small className="mmu-field-hint">{t("shell.modelsUsage.providerBaseUrlHint")}</small>
						</label>

						{(drawerTarget.isNew || baseUrlDraft.trim() !== "") && (
							<>
								<div className="mmu-field">
									<span className="mmu-field-label">{t("shell.modelsUsage.providerApiProtocolLabel")}</span>
									<Segmented
										ariaLabel={t("shell.modelsUsage.providerApiProtocolLabel")}
										value={apiProtocol}
										options={[
											{ value: "openai-completions", label: t("shell.modelsUsage.providerProtocolOpenAI") },
											{
												value: "anthropic-messages",
												label: t("shell.modelsUsage.providerProtocolAnthropic"),
											},
										]}
										onChange={next => setApiProtocol(next as "openai-completions" | "anthropic-messages")}
									/>
								</div>
								<label className="mmu-field">
									<span className="mmu-field-label">{t("shell.modelsUsage.providerModelIdLabel")}</span>
									<input
										type="text"
										className="mmu-input"
										data-provider-modelid-input="true"
										value={modelIdDraft}
										onChange={event => {
											setFormError("");
											setModelIdDraft(event.target.value);
										}}
										placeholder={t("shell.modelsUsage.providerModelIdPlaceholder")}
										autoComplete="off"
									/>
								</label>
							</>
						)}

						{!drawerTarget.isNew && credentials !== null && (
							<div className="mmu-accounts-box" data-provider-accounts="true">
								<div className="mmu-drawer-head">
									<span className="mmu-field-label">
										<Users size={12} aria-hidden="true" /> {t("shell.modelsUsage.providerAccountsBtn")} ·{" "}
										{credentials.length}
									</span>
									{credentials.length > 0 && (
										<button
											type="button"
											className="mmu-link-btn"
											onClick={() => void handleLogout(drawerTarget.id, drawerTarget.name)}
										>
											{t("shell.modelsUsage.providerLogoutAll")}
										</button>
									)}
								</div>
								{credentials.length === 0 ? (
									<span className="mmu-field-hint">{t("shell.modelsUsage.providerAccountsEmpty")}</span>
								) : (
									credentials.map(cred => (
										<div key={cred.id} className="mmu-account-row">
											<div className="mmu-account-head">
												<span>{cred.accountLabel}</span>
												<button
													type="button"
													className="mmu-link-btn"
													onClick={() => void handleLogout(drawerTarget.id, drawerTarget.name, cred.id)}
												>
													{t("shell.modelsUsage.providerRemoveAccount")}
												</button>
											</div>
											<div className="mmu-account-note-row">
												<input
													type="text"
													className="mmu-input"
													value={noteDrafts[cred.id] ?? ""}
													onChange={event =>
														setNoteDrafts(prev => ({ ...prev, [cred.id]: event.target.value }))
													}
													placeholder={t("shell.modelsUsage.providerNotePlaceholder")}
												/>
												<button
													type="button"
													className="mmu-pill-btn"
													onClick={() => void handleSaveNote(drawerTarget.id, cred.id)}
												>
													{t("shell.modelsUsage.providerNoteSave")}
												</button>
											</div>
										</div>
									))
								)}
							</div>
						)}

						{testMsg !== "" && (
							<p className={testState === "error" ? "mmu-form-error" : "mmu-status-ok"} role="status">
								{testMsg}
							</p>
						)}

						{formError !== "" && (
							<p className="mmu-form-error" role="alert" data-provider-form-error="true">
								{formError}
							</p>
						)}

						<div className="mmu-drawer-actions">
							{drawerTarget.isCustom && !drawerTarget.isNew && (
								<button
									type="button"
									className="mmu-btn mmu-btn--danger"
									data-provider-delete-btn="true"
									onClick={() => void handleDeleteCustom()}
								>
									<Trash2 size={13} aria-hidden="true" />
									<span>{t("shell.modelsUsage.providerDeleteBtn")}</span>
								</button>
							)}
							{(drawerTarget.isNew || baseUrlDraft.trim() !== "") && (
								<button
									type="button"
									className="mmu-btn mmu-btn--secondary"
									data-provider-test-btn="true"
									disabled={testState === "loading"}
									onClick={() => void handleTestConnection()}
								>
									{testState === "loading"
										? t("shell.modelsUsage.providerTesting")
										: t("shell.modelsUsage.providerTestBtn")}
								</button>
							)}
							{drawerTarget.canLogin && (
								<button
									type="button"
									className="mmu-btn mmu-btn--secondary"
									data-provider-oauth-btn="true"
									onClick={() => void startOAuthLogin(drawerTarget.loginId)}
								>
									<LogIn size={13} aria-hidden="true" />
									<span>{t("shell.modelsUsage.providerOAuthLoginBtn")}</span>
								</button>
							)}
							<button type="button" className="mmu-btn mmu-btn--secondary" onClick={closeDrawer}>
								{t("shell.modelsUsage.providerCancel")}
							</button>
							<button
								type="submit"
								className="mmu-btn mmu-btn--primary"
								data-provider-save-btn="true"
								disabled={saving}
							>
								{saving ? t("shell.modelsUsage.providerSaving") : t("shell.modelsUsage.providerSave")}
							</button>
						</div>
					</form>
				</section>
			)}

			{entries === null ? (
				<div className="mmu-empty">{t("shell.modelsUsage.loading")}</div>
			) : filtered.length === 0 ? (
				<div className="mmu-empty">{t("shell.modelsUsage.providersEmpty")}</div>
			) : (
				<>
					{configuredList.length > 0 && (
						<div className="mmu-group" data-providers-group="configured">
							<div className="mmu-group-label">
								{t("shell.modelsUsage.providersConfiguredGroup")} · {configuredList.length}
							</div>
							<div className="mmu-card-list">
								{configuredList.map(item => (
									<div
										key={item.id}
										className="mmu-provider-row"
										data-provider-row={item.id}
										data-provider-configured="true"
									>
										<div className="mmu-provider-lead">
											<span className="mmu-brand-badge" aria-hidden="true">
												<ModelBrandIcon provider={item.id} modelId={item.sampleModels[0] ?? ""} size={18} />
											</span>
											<div className="mmu-provider-copy">
												<div className="mmu-provider-name-line">
													<span className="mmu-provider-name">{item.name}</span>
													<span className="mmu-badge mmu-badge--ok">
														{item.isCustom
															? t("shell.modelsUsage.providerStatusCustom")
															: t("shell.modelsUsage.providerStatusConfigured")}
													</span>
												</div>
												<div className="mmu-provider-meta">
													<span>{item.id}</span>
													{item.modelCount > 0 && (
														<span>
															· {t("shell.modelsUsage.providerModelsCount", { count: item.modelCount })}
														</span>
													)}
													{item.baseUrl !== "" && (
														<span className="mmu-provider-url">· {item.baseUrl}</span>
													)}
												</div>
											</div>
										</div>
										<div className="mmu-row-actions">
											{item.canLogin && !item.configured && (
												<button
													type="button"
													className="mmu-pill-btn"
													data-provider-login={item.loginId}
													disabled={!item.available}
													onClick={() => void startOAuthLogin(item.loginId)}
													{...pressableProps()}
												>
													{t("shell.modelsUsage.providerOAuthLoginBtn")}
												</button>
											)}
											<button
												type="button"
												className="mmu-pill-btn"
												data-provider-configure={item.id}
												onClick={() => openConfigure(item)}
												{...pressableProps()}
											>
												{t("shell.modelsUsage.providerConfigure")}
											</button>
										</div>
									</div>
								))}
							</div>
						</div>
					)}

					{availableList.length > 0 && (
						<div className="mmu-group" data-providers-group="available">
							<div className="mmu-group-label">
								{t("shell.modelsUsage.providersAvailableGroup")} · {availableList.length}
							</div>
							<div className="mmu-card-list">
								{availableList.map(item => (
									<div
										key={item.id}
										className="mmu-provider-row"
										data-provider-row={item.id}
										data-provider-configured="false"
									>
										<div className="mmu-provider-lead">
											<span className="mmu-brand-badge" aria-hidden="true">
												<ModelBrandIcon provider={item.id} modelId={item.sampleModels[0] ?? ""} size={18} />
											</span>
											<div className="mmu-provider-copy">
												<div className="mmu-provider-name-line">
													<span className="mmu-provider-name">{item.name}</span>
													<span className="mmu-badge mmu-badge--muted">
														{t("shell.modelsUsage.providerStatusAvailable")}
													</span>
												</div>
												<div className="mmu-provider-meta">
													<span>{item.id}</span>
													{item.modelCount > 0 && (
														<span>
															· {t("shell.modelsUsage.providerModelsCount", { count: item.modelCount })}
														</span>
													)}
												</div>
											</div>
										</div>
										<div className="mmu-row-actions">
											{item.canLogin && !item.configured && (
												<button
													type="button"
													className="mmu-pill-btn"
													data-provider-login={item.loginId}
													disabled={!item.available}
													onClick={() => void startOAuthLogin(item.loginId)}
													{...pressableProps()}
												>
													{t("shell.modelsUsage.providerOAuthLoginBtn")}
												</button>
											)}
											<button
												type="button"
												className="mmu-pill-btn"
												data-provider-configure={item.id}
												onClick={() => openConfigure(item)}
												{...pressableProps()}
											>
												{t("shell.modelsUsage.providerConfigure")}
											</button>
										</div>
									</div>
								))}
							</div>
						</div>
					)}
				</>
			)}

			<MobileSyncPanel
				client={client}
				onSynced={() => {
					void loadProviders();
					onCatalogChanged?.();
				}}
			/>
		</div>
	);
}

/** Subpage 2: Default & Role Models (`默认与角色模型`) — configures `default`, `smol`, `slow`
 *  strictly in `provider/id` format via `GuiSelect` + thinking effort level, persisted live. */
function MobileRoleModelsView({
	client,
	onRolesChanged,
}: {
	client: SessionClient;
	onRolesChanged?(): void;
}): ReactNode {
	const [models, setModels] = useState<MobileRoleModelItem[] | null>(null);
	const [roleModels, setRoleModels] = useState<Record<string, string>>({});
	const [resolvedRoles, setResolvedRoles] = useState<
		Record<string, { id: string; name?: string; efforts?: string[] } | null>
	>({});
	const [saveState, setSaveState] = useState<Record<string, SyncActionState>>({});
	const [saveError, setSaveError] = useState<string>("");

	const loadRoles = useCallback(async (): Promise<void> => {
		const [availRes, listRes, settingsRes] = await Promise.allSettled([
			client.rpc<DaemonAvailableModel[]>("models.listAvailable", {}),
			client.rpc<DaemonAvailableModel[]>("models.list", {}),
			client.rpc<{
				modelRoles?: Record<string, string>;
				resolvedRoleModels?: Record<string, { id: string; name?: string; efforts?: string[] } | null>;
			}>("settings.get", { keys: ["modelRoles", "resolvedRoleModels"] }),
		]);

		const rawModels =
			availRes.status === "fulfilled" && Array.isArray(availRes.value) && availRes.value.length > 0
				? availRes.value
				: listRes.status === "fulfilled" && Array.isArray(listRes.value)
					? listRes.value
					: [];

		const seen = new Set<string>();
		const normalized: MobileRoleModelItem[] = [];
		const pushModel = (id: string, name: string | undefined, provider: string | undefined, efforts?: string[]) => {
			const fullId = normalizeProviderModelId(id, provider);
			if (fullId === "" || seen.has(fullId)) return;
			seen.add(fullId);
			const resolvedProvider = fullId.slice(0, fullId.indexOf("/"));
			normalized.push({
				id: fullId,
				name: name?.trim() || fullId.slice(fullId.indexOf("/") + 1),
				provider: resolvedProvider,
				efforts: Array.isArray(efforts) ? efforts : [],
			});
		};

		for (const row of rawModels) {
			pushModel(row.id, row.name, row.provider, row.efforts);
		}
		for (const hostModel of client.hostModels ?? []) {
			pushModel(hostModel.id, hostModel.name, hostModel.provider);
		}

		setModels(normalized);
		if (settingsRes.status === "fulfilled") {
			setRoleModels(settingsRes.value?.modelRoles ?? {});
			setResolvedRoles(settingsRes.value?.resolvedRoleModels ?? {});
		}
	}, [client]);

	useEffect(() => {
		void loadRoles();
	}, [loadRoles]);

	const persistRoles = async (roleKey: string, nextRoles: Record<string, string>): Promise<void> => {
		setRoleModels(nextRoles);
		setSaveError("");
		setSaveState(prev => ({ ...prev, [roleKey]: "loading" }));
		try {
			await client.rpc("settings.set", { key: "modelRoles", value: nextRoles });
			try {
				const refreshed = await client.rpc<{
					resolvedRoleModels?: Record<string, { id: string; name?: string; efforts?: string[] } | null>;
				}>("settings.get", { keys: ["resolvedRoleModels"] });
				if (refreshed?.resolvedRoleModels) setResolvedRoles(refreshed.resolvedRoleModels);
			} catch {
				// Resolved lookup is best-effort after a successful save.
			}
			hapticSemantic("confirm");
			setSaveState(prev => ({ ...prev, [roleKey]: "success" }));
			onRolesChanged?.();
		} catch (err) {
			hapticSemantic("error");
			setSaveState(prev => ({ ...prev, [roleKey]: "error" }));
			setSaveError(err instanceof Error ? err.message : String(err));
		}
	};

	const modelIndex = useMemo(() => {
		const map = new Map<string, MobileRoleModelItem>();
		for (const item of models ?? []) map.set(item.id, item);
		return map;
	}, [models]);

	const buildModelOptions = useCallback(
		(currentModel: string): SelectOption<string>[] => {
			const list: SelectOption<string>[] = [{ value: "", label: t("shell.modelsUsage.roleAutoOption") }];
			const seen = new Set<string>();
			for (const item of models ?? []) {
				seen.add(item.id);
				list.push({
					value: item.id,
					label: `${item.name} (${item.id})`,
					group: item.provider,
					leading: <ModelBrandIcon provider={item.provider} modelId={item.id} size={14} />,
				});
			}
			if (currentModel !== "" && !seen.has(currentModel) && PROVIDER_MODEL_ID_RE.test(currentModel)) {
				const provider = currentModel.slice(0, currentModel.indexOf("/"));
				list.push({
					value: currentModel,
					label: currentModel,
					group: provider,
					leading: <ModelBrandIcon provider={provider} modelId={currentModel} size={14} />,
				});
			}
			return list;
		},
		[models],
	);

	const buildEffortOptions = useCallback((efforts: readonly string[]): SelectOption<string>[] => {
		const ladder = efforts.length > 0 ? efforts : [...DEFAULT_EFFORT_LADDER];
		const unique = new Set<string>(["inherit", "auto", "off", ...ladder]);
		return [...unique].map(level => ({
			value: level,
			label: EFFORT_LABEL_KEY[level] ? t(EFFORT_LABEL_KEY[level]) : level,
		}));
	}, []);

	if (models === null) {
		return <div className="mmu-empty">{t("shell.modelsUsage.loading")}</div>;
	}

	return (
		<div className="mmu-panel" data-models-usage-panel="role-models">
			{models.length === 0 && <div className="mmu-banner-note">{t("shell.modelsUsage.noModelsAvailable")}</div>}

			{saveError !== "" && (
				<p className="mmu-form-error" role="alert">
					{saveError}
				</p>
			)}

			<div className="mmu-role-list">
				{MOBILE_MODEL_ROLES.map(role => {
					const rawValue = roleModels[role.key] ?? "";
					const { model, level } = splitRoleValue(rawValue);
					const resolved = resolvedRoles[role.key];
					const activeModelId = model || resolved?.id || "";
					const activeProvider = activeModelId.includes("/")
						? activeModelId.slice(0, activeModelId.indexOf("/"))
						: "";
					const supportedEfforts = resolved?.efforts ?? modelIndex.get(activeModelId)?.efforts ?? [];
					const currentEffort = level ?? "inherit";
					const roleSaveState = saveState[role.key] ?? "idle";

					const onModelChange = (nextModel: string): void => {
						const next = { ...roleModels };
						if (nextModel === "") {
							delete next[role.key];
						} else {
							const nextEfforts = modelIndex.get(nextModel)?.efforts ?? [];
							const clampedLevel =
								currentEffort !== "inherit" &&
								currentEffort !== "auto" &&
								currentEffort !== "off" &&
								nextEfforts.length > 0 &&
								!nextEfforts.includes(currentEffort)
									? "inherit"
									: currentEffort;
							next[role.key] = joinRoleValue(nextModel, clampedLevel);
						}
						void persistRoles(role.key, next);
					};

					const onEffortChange = (nextEffort: string): void => {
						const targetModel = model || resolved?.id || "";
						if (targetModel === "" || !PROVIDER_MODEL_ID_RE.test(targetModel)) return;
						const next = {
							...roleModels,
							[role.key]: joinRoleValue(targetModel, nextEffort),
						};
						void persistRoles(role.key, next);
					};

					return (
						<section key={role.key} className="mmu-role-card" data-role-card={role.key}>
							<div className="mmu-role-head">
								<div className="mmu-role-title-wrap">
									<span className="mmu-role-tag">{role.tag}</span>
									<h4 className="mmu-role-title">{t(role.titleKey)}</h4>
								</div>
								<span className="mmu-role-save-slot" role="status" aria-live="polite">
									{roleSaveState === "loading" && (
										<span className="mmu-role-state mmu-role-state--busy">
											{t("shell.modelsUsage.roleSaving")}
										</span>
									)}
									{roleSaveState === "success" && (
										<span className="mmu-role-state mmu-role-state--ok" data-role-saved={role.key}>
											<Check size={12} aria-hidden="true" />
											<span>{t("shell.modelsUsage.roleSaved")}</span>
										</span>
									)}
								</span>
							</div>

							<p className="mmu-role-desc">{t(role.descKey)}</p>

							{activeModelId !== "" && (
								<div className="mmu-role-resolved" data-role-resolved={role.key}>
									<ModelBrandIcon provider={activeProvider} modelId={activeModelId} size={14} />
									<span className="mmu-role-resolved-label">{t("shell.modelsUsage.roleResolvedPrefix")}</span>
									<code className="mmu-role-resolved-id">{activeModelId}</code>
								</div>
							)}

							<div className="mmu-role-controls">
								<div className="mmu-role-control" data-role-model-select={role.key}>
									<span className="mmu-control-label">{t("shell.modelsUsage.roleModelLabel")}</span>
									<GuiSelect
										className="mmu-select"
										ariaLabel={`${t(role.titleKey)} ${t("shell.modelsUsage.roleModelLabel")}`}
										value={model}
										options={buildModelOptions(model)}
										onChange={onModelChange}
									/>
								</div>

								<div className="mmu-role-control mmu-role-control--effort" data-role-effort-select={role.key}>
									<span className="mmu-control-label">{t("shell.modelsUsage.roleEffortLabel")}</span>
									<GuiSelect
										className="mmu-select"
										ariaLabel={`${t(role.titleKey)} ${t("shell.modelsUsage.roleEffortLabel")}`}
										value={currentEffort}
										options={buildEffortOptions(supportedEfforts)}
										disabled={activeModelId === ""}
										onChange={onEffortChange}
									/>
								</div>
							</div>
						</section>
					);
				})}
			</div>
		</div>
	);
}

/** Subpage 3: Usage & Quota (`使用统计`) — KPI tiles, `7天 / 30天 / 全部` range switcher,
 *  top-model horizontal bars, and subscription quota progress bars. */
function MobileUsageStatsView({ client }: { client: SessionClient }): ReactNode {
	const locale = useLocale();
	const [range, setRange] = useState<UsageRangeKey>("30d");
	const [data, setData] = useState<UsageSummaryData | null>(null);
	const [refreshState, setRefreshState] = useState<SyncActionState>("idle");
	const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current);
		};
	}, []);

	const loadUsage = useCallback(
		async (nextRange: UsageRangeKey, manual = false): Promise<void> => {
			if (manual) {
				if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current);
				setRefreshState("loading");
			}
			const ledgerRange = nextRange === "all" ? "12m" : nextRange;
			const statsRange = nextRange === "all" ? "1y" : nextRange;
			const [dashRes, overviewRes, byModelRes, reportsRes] = await Promise.allSettled([
				client.rpc<RawStatsDashboard>("stats.dashboard", { range: statsRange }),
				client.rpc<RawLedgerOverview>("usage.overview", { range: ledgerRange }),
				client.rpc<RawLedgerByModel>("usage.byModel", { range: ledgerRange }),
				client.rpc<RawUsageReports>("usage.reports", {}),
			]);

			const anyFulfilled =
				dashRes.status === "fulfilled" ||
				overviewRes.status === "fulfilled" ||
				byModelRes.status === "fulfilled" ||
				reportsRes.status === "fulfilled";

			setData(
				normalizeUsageData(
					dashRes.status === "fulfilled" ? dashRes.value : null,
					overviewRes.status === "fulfilled" ? overviewRes.value : null,
					byModelRes.status === "fulfilled" ? byModelRes.value : null,
					reportsRes.status === "fulfilled" ? reportsRes.value : null,
				),
			);

			if (manual) {
				setRefreshState(anyFulfilled ? "success" : "error");
				resetTimerRef.current = setTimeout(() => {
					setRefreshState("idle");
					resetTimerRef.current = null;
				}, 2000);
			}
		},
		[client],
	);

	useEffect(() => {
		void loadUsage(range);
	}, [loadUsage, range]);

	const bookEquiv = useMemo(
		() => (data && data.totalTokens > 0 ? formatTokenBookEquivalent(data.totalTokens, locale) : null),
		[data, locale],
	);

	return (
		<div className="mmu-panel" data-models-usage-panel="usage">
			<div className="mmu-usage-controls">
				<Segmented
					className="mmu-range-seg"
					ariaLabel={t("shell.modelsUsage.usageTitle")}
					value={range}
					options={[
						{ value: "7d", label: t("shell.modelsUsage.range7d") },
						{ value: "30d", label: t("shell.modelsUsage.range30d") },
						{ value: "all", label: t("shell.modelsUsage.rangeAll") },
					]}
					onChange={next => setRange(next as UsageRangeKey)}
				/>
				<button
					type="button"
					className="mmu-pill-btn"
					data-usage-refresh-btn="true"
					disabled={refreshState === "loading"}
					onClick={() => void loadUsage(range, true)}
					{...pressableProps()}
				>
					{refreshState === "success" ? (
						<Check size={14} aria-hidden="true" />
					) : (
						<RefreshCw size={14} className={refreshState === "loading" ? "lr-spin" : ""} aria-hidden="true" />
					)}
					<span>{t("shell.modelsUsage.usageRefresh")}</span>
				</button>
			</div>

			{data === null ? (
				<div className="mmu-empty">{t("shell.modelsUsage.loading")}</div>
			) : (
				<>
					{/* KPI Summary Tiles */}
					<div className="mmu-kpi-grid" data-usage-kpi-grid="true">
						<div className="mmu-kpi-tile" data-kpi="tokens">
							<span className="mmu-kpi-label">{t("shell.modelsUsage.kpiTokens")}</span>
							<span className="mmu-kpi-value">{formatCompactCount(data.totalTokens)}</span>
							{data.totalRequests > 0 && (
								<span className="mmu-kpi-sub">
									{t("shell.modelsUsage.kpiRequests", { count: formatCompactCount(data.totalRequests) })}
								</span>
							)}
						</div>
						<div className="mmu-kpi-tile" data-kpi="cache">
							<span className="mmu-kpi-label">{t("shell.modelsUsage.kpiCacheHit")}</span>
							<span className="mmu-kpi-value">
								{data.cacheHitRate !== null ? `${(data.cacheHitRate * 100).toFixed(1)}%` : "—"}
							</span>
						</div>
						<div className="mmu-kpi-tile" data-kpi="cost">
							<span className="mmu-kpi-label">{t("shell.modelsUsage.kpiCost")}</span>
							<span className="mmu-kpi-value">{formatEstimatedCost(data.estimatedCost)}</span>
						</div>
					</div>

					{bookEquiv && (
						<div className="mmu-book-callout">
							<Sparkles size={14} aria-hidden="true" />
							<span>{bookEquiv.text}</span>
						</div>
					)}

					{/* Top Models Horizontal Usage Bars */}
					<section className="mmu-section-card" data-usage-top-models="true">
						<div className="mmu-section-head">
							<BarChart3 size={15} aria-hidden="true" />
							<h4>{t("shell.modelsUsage.topModelsTitle")}</h4>
						</div>
						{data.topModels.length === 0 ? (
							<p className="mmu-empty-inline">{t("shell.modelsUsage.topModelsEmpty")}</p>
						) : (
							<div className="mmu-bar-list">
								{data.topModels.map(row => (
									<div key={row.id} className="mmu-bar-row" data-usage-model-bar={row.id}>
										<div className="mmu-bar-meta">
											<span className="mmu-bar-model">
												<ModelBrandIcon provider={row.provider} modelId={row.id} size={14} />
												<span className="mmu-bar-model-id">{row.id}</span>
											</span>
											<span className="mmu-bar-numbers">
												<strong>{formatCompactCount(row.tokens)}</strong>
												<span>{row.sharePct.toFixed(1)}%</span>
											</span>
										</div>
										<div className="mmu-bar-track" aria-hidden="true">
											<span
												className="mmu-bar-fill"
												style={{ width: `${Math.max(4, Math.min(100, row.sharePct))}%` }}
											/>
										</div>
									</div>
								))}
							</div>
						)}
					</section>

					{/* Subscription Quota Progress Bars (when reported by daemon) */}
					{data.quotas.length > 0 && (
						<section className="mmu-section-card" data-usage-quotas="true">
							<div className="mmu-section-head">
								<Cpu size={15} aria-hidden="true" />
								<h4>{t("shell.modelsUsage.quotasTitle")}</h4>
							</div>
							<div className="mmu-quota-list">
								{data.quotas.map(card => (
									<div key={`${card.provider}-${card.accountLabel}`} className="mmu-quota-card">
										<div className="mmu-quota-card-head">
											<ModelBrandIcon provider={card.provider} modelId="" size={15} />
											<span className="mmu-quota-provider">{card.provider}</span>
											{card.accountLabel !== "" && (
												<span className="mmu-quota-account">{card.accountLabel}</span>
											)}
										</div>
										{card.limits.map(limit => {
											const tone = limit.usedPct >= 90 ? "err" : limit.usedPct >= 70 ? "warn" : "ok";
											const etaMs =
												limit.resetsAtMs !== null && limit.resetsAtMs > Date.now()
													? limit.resetsAtMs - Date.now()
													: null;
											return (
												<div key={limit.id} className="mmu-quota-row" data-quota-limit={limit.id}>
													<div className="mmu-bar-meta">
														<span className="mmu-quota-label">{limit.label}</span>
														<span className="mmu-bar-numbers">
															<strong>
																{t("shell.modelsUsage.quotaUsedPct", {
																	pct: Math.round(limit.usedPct),
																})}
															</strong>
															{etaMs !== null && (
																<span>
																	{t("shell.modelsUsage.quotaResetIn", {
																		eta: formatShortEta(etaMs, locale),
																	})}
																</span>
															)}
														</span>
													</div>
													<div className="mmu-bar-track" aria-hidden="true">
														<span
															className={`mmu-bar-fill mmu-bar-fill--${tone}`}
															style={{ width: `${Math.max(2, Math.min(100, limit.usedPct))}%` }}
														/>
													</div>
												</div>
											);
										})}
									</div>
								))}
							</div>
						</section>
					)}
				</>
			)}
		</div>
	);
}

/** First-class Mobile「模型与用量」detail panel (Providers / Default & Role Models / Usage & Quota). */
export function MobileModelsUsagePanel({
	section,
	client,
	onOpenLocalLinux,
	onOpenComputers,
	onDataChanged,
}: {
	section: ModelsUsageSection;
	client?: SessionClient | null;
	onOpenLocalLinux?(): void;
	onOpenComputers?(): void;
	onDataChanged?(): void;
}): ReactNode {
	if (!client) {
		return <OfflineModelsCard onOpenLocalLinux={onOpenLocalLinux} onOpenComputers={onOpenComputers} />;
	}
	if (section === "providers") {
		return <MobileProvidersView client={client} onCatalogChanged={onDataChanged} />;
	}
	if (section === "role-models") {
		return <MobileRoleModelsView client={client} onRolesChanged={onDataChanged} />;
	}
	return <MobileUsageStatsView client={client} />;
}
