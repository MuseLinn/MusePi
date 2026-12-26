import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { getCredential } from './credential-store';
import { PrefsStore } from './prefs';

const TAG: string = 'MuseDaemonRpc';
const DOMAIN: number = 0x0000;

/** PrefsStore key storing an optional direct daemon WebSocket URL override. */
export const DAEMON_DIRECT_WS_PREF_KEY: string = 'daemonDirectWsUrl';

/** Default JSON-RPC request timeout in milliseconds. */
export const DEFAULT_RPC_TIMEOUT_MS: number = 12000;

/** Core model role keys managed in HarmonyOS Default & Role Models. */
export const CORE_MODEL_ROLES: string[] = ['default', 'smol', 'slow'];

/** Thinking effort ladder mirroring daemon splitThinkingSuffix + inherit/auto. */
export const ROLE_THINK_EFFORTS: string[] = [
	'inherit',
	'auto',
	'off',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
];

/** Concrete thinking suffixes accepted on stored `provider/id:level` selectors. */
const STORABLE_THINK_SUFFIXES: string[] = [
	'auto',
	'inherit',
	'off',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
];

/** Parsed target for direct daemon JSON-RPC over WebSocket. */
export interface DaemonConnectionTarget {
	wsUrl: string;
	label: string;
	kind: string;
	token: string;
}

/** Split representation of `provider/id[:level]`. */
export interface RoleModelParts {
	model: string;
	level: string;
}

/** Normalized provider entry merged from `providers.list` + `models.listCustom`. */
export interface DaemonProviderItem {
	id: string;
	name: string;
	kind: string;
	configured: boolean;
	available: boolean;
	loggedIn: boolean;
	modelCount: number;
	sampleModels: string[];
	baseUrl: string;
	isCustom: boolean;
}

/** Normalized model option from `models.listAvailable` / `models.list`. */
export interface DaemonModelOption {
	selector: string;
	id: string;
	name: string;
	provider: string;
	providerLabel: string;
	reasoning: boolean;
	vision: boolean;
	efforts: string[];
	defaultLevel: string;
	isDefault: boolean;
}

/** Normalized role assignment row for `default`, `smol`, and `slow`. */
export interface DaemonRoleSummary {
	role: string;
	rawValue: string;
	modelSelector: string;
	thinkingLevel: string;
	resolvedModelId: string;
	resolvedModelName: string;
	efforts: string[];
	source: string;
}

/** Per-model usage proportion row parsed from `stats.dashboard`. */
export interface DaemonUsageModelRow {
	key: string;
	provider: string;
	model: string;
	totalTokens: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	cost: number;
	requests: number;
	sharePct: number;
}

/** Single subscription quota limit bar parsed from `usage.reports`. */
export interface DaemonQuotaLimitItem {
	id: string;
	label: string;
	usedPct: number;
	resetText: string;
}

/** Subscription quota report for one provider account. */
export interface DaemonQuotaReportItem {
	provider: string;
	accountLabel: string;
	planLabel: string;
	limits: DaemonQuotaLimitItem[];
}

/** Normalized usage + quota snapshot for the HarmonyOS Usage Hero page. */
export interface DaemonUsageSnapshot {
	range: string;
	totalTokens: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	cacheHitPct: number | null;
	totalCost: number;
	totalRequests: number;
	sessionCount: number;
	models: DaemonUsageModelRow[];
	quotas: DaemonQuotaReportItem[];
	fetchedAtMs: number;
}

/** Bundle returned when loading Role Models configuration. */
export interface DaemonRolesBundle {
	roles: DaemonRoleSummary[];
	rawRoles: Record<string, string>;
	models: DaemonModelOption[];
}

/** Result of refreshing runtime catalog from daemon (`models.refreshRuntime`). */
export interface DaemonCatalogRefreshResult {
	refreshed: boolean;
	providerCount: number;
	modelCount: number;
}

interface PendingRpcCall {
	resolve: (value: Object | null) => void;
	reject: (err: Error) => void;
	timerId: number;
}

interface JsonRpcRequestFrame {
	jsonrpc: string;
	id: number;
	method: string;
	params: Object;
}

interface EmptyRpcParams {
}

interface ImportApiKeyParams {
	providerId: string;
	apiKey: string;
}

interface CustomModelEntryPayload {
	id: string;
	name: string;
}

interface CustomProviderPayload {
	name: string;
	baseUrl: string;
	apiKey?: string;
	api: string;
	models: CustomModelEntryPayload[];
}

interface AddProviderParams {
	provider: CustomProviderPayload;
}

interface SettingsGetParams {
	keys: string[];
}

interface SettingsSetRoleParams {
	key: string;
	value: Record<string, string>;
}

interface StatsDashboardParams {
	range: string;
}

interface SavedHostEntry {
	id: string;
	label: string;
	subtitle: string;
}

/** Split `provider/model[:level]` into selector + thinking level (`inherit` when omitted). */
export function splitRoleModelValue(raw: string): RoleModelParts {
	const trimmed = raw.trim();
	if (trimmed === '') {
		return { model: '', level: 'inherit' };
	}
	const colon = trimmed.lastIndexOf(':');
	if (colon > 0) {
		const suffix = trimmed.slice(colon + 1).toLowerCase();
		if (STORABLE_THINK_SUFFIXES.indexOf(suffix) >= 0) {
			return {
				model: trimmed.slice(0, colon),
				level: suffix,
			};
		}
	}
	return { model: trimmed, level: 'inherit' };
}

/** Rebuild `provider/model[:level]`; `inherit` strips the suffix (desktop/TUI parity). */
export function joinRoleModelValue(model: string, level: string): string {
	const cleanModel = model.trim();
	if (cleanModel === '') {
		return '';
	}
	const cleanLevel = level.trim().toLowerCase();
	if (cleanLevel === '' || cleanLevel === 'inherit') {
		return cleanModel;
	}
	if (STORABLE_THINK_SUFFIXES.indexOf(cleanLevel) >= 0) {
		return `${cleanModel}:${cleanLevel}`;
	}
	return cleanModel;
}

/** Strict `provider/id` validation (never bare model ids, never whitespace). */
export function isValidProviderModelId(selector: string): boolean {
	const parts = splitRoleModelValue(selector);
	const clean = parts.model.trim();
	if (clean === '' || /\s/.test(clean)) {
		return false;
	}
	const slash = clean.indexOf('/');
	if (slash <= 0 || slash >= clean.length - 1) {
		return false;
	}
	const provider = clean.slice(0, slash);
	const modelId = clean.slice(slash + 1);
	return provider.length > 0 && modelId.length > 0;
}

/** Mask an API key for display so full secrets never appear on screen or in logs. */
export function maskApiKey(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === '') {
		return '';
	}
	if (trimmed.length <= 8) {
		return '••••••••';
	}
	const prefix = trimmed.slice(0, 4);
	const suffix = trimmed.slice(trimmed.length - 4);
	return `${prefix}••••${suffix}`;
}

/** Redact common API key or bearer token shapes from diagnostic log text. */
export function redactSecretForLog(text: string): string {
	return text
		.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]')
		.replace(/\bsk-[A-Za-z0-9_\-]{6,}/g, 'sk-[REDACTED]')
		.replace(/("apiKey"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
		.replace(/(token=)[^&\s]+/gi, '$1[REDACTED]');
}

/** Validate and normalize a custom provider base URL (`http://` or `https://`). */
export function normalizeCustomEndpointUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
		return null;
	}
	return trimmed.replace(/\/+$/, '');
}

/** Map HarmonyOS Usage segmented range (`7d` / `30d` / `all`) to daemon `stats.dashboard` range. */
export function resolveUsageBackendRange(uiRange: string): string {
	if (uiRange === '7d') {
		return '7d';
	}
	if (uiRange === 'all') {
		return '1y';
	}
	return '30d';
}

/** Compact token formatting (`1.2B`, `4.5M`, `18.3K`, `640`). */
export function formatCompactTokens(count: number): string {
	if (!Number.isFinite(count) || count <= 0) {
		return '0';
	}
	if (count >= 1000000000) {
		return `${(count / 1000000000).toFixed(1)}B`;
	}
	if (count >= 1000000) {
		return `${(count / 1000000).toFixed(1)}M`;
	}
	if (count >= 1000) {
		return `${(count / 1000).toFixed(1)}K`;
	}
	return `${Math.round(count)}`;
}

/** Format estimated USD cost cleanly (`$0.0042`, `$0.125`, `$12.40`). */
export function formatUsageCost(cost: number): string {
	if (!Number.isFinite(cost) || cost <= 0) {
		return '$0.00';
	}
	if (cost < 0.01) {
		return `$${cost.toFixed(4)}`;
	}
	if (cost < 1) {
		return `$${cost.toFixed(3)}`;
	}
	return `$${cost.toFixed(2)}`;
}

/** Cache-hit rate percentage: `cacheRead / (input + cacheRead) * 100`. */
export function computeCacheHitPct(inputTokens: number, cacheReadTokens: number): number | null {
	const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0);
	const safeCache = Math.max(0, Number.isFinite(cacheReadTokens) ? cacheReadTokens : 0);
	const denom = safeIn + safeCache;
	if (denom <= 0) {
		return null;
	}
	return Math.round((safeCache / denom) * 1000) / 10;
}

/** Parse a direct daemon link (`ws://`, `wss://`, or `musepi-host://`), rejecting relay `/r/` rooms. */
export function resolveDaemonTargetFromDirectLink(raw: string, label: string): DaemonConnectionTarget | null {
	const trimmed = raw.trim();
	if (trimmed === '') {
		return null;
	}
	let candidate = trimmed;
	if (/^musepi-host:\/\//i.test(candidate)) {
		const rest = candidate.slice('musepi-host://'.length);
		const isLocal = rest.startsWith('127.0.0.1') || rest.startsWith('localhost') || rest.startsWith('[::1]');
		const proto = isLocal ? 'ws://' : 'wss://';
		const slashIdx = rest.indexOf('/');
		const qIdx = rest.indexOf('?');
		if (slashIdx < 0) {
			if (qIdx >= 0) {
				candidate = `${proto}${rest.slice(0, qIdx)}/ws${rest.slice(qIdx)}`;
			} else {
				candidate = `${proto}${rest}/ws`;
			}
		} else {
			candidate = `${proto}${rest}`;
		}
	}
	if (!/^wss?:\/\//i.test(candidate)) {
		return null;
	}
	const schemeEnd = candidate.indexOf('://') + 3;
	const pathStart = candidate.indexOf('/', schemeEnd);
	const queryStart = candidate.indexOf('?', schemeEnd);
	const pathOnly = pathStart >= 0
		? (queryStart > pathStart ? candidate.slice(pathStart, queryStart) : candidate.slice(pathStart))
		: '';
	if (/^\/r\/[A-Za-z0-9_\-]{10,64}/.test(pathOnly)) {
		return null;
	}
	let token = '';
	let cleanUrl = candidate;
	if (queryStart >= 0) {
		const basePart = candidate.slice(0, queryStart);
		const queryPart = candidate.slice(queryStart + 1);
		const pairs = queryPart.split('&');
		const kept: string[] = [];
		for (const pair of pairs) {
			if (pair.startsWith('token=')) {
				token = decodeURIComponent(pair.slice(6)).trim();
			} else if (pair !== '') {
				kept.push(pair);
			}
		}
		cleanUrl = kept.length > 0 ? `${basePart}?${kept.join('&')}` : basePart;
	}
	const hostPart = pathStart >= 0
		? candidate.slice(schemeEnd, pathStart)
		: (queryStart >= 0 ? candidate.slice(schemeEnd, queryStart) : candidate.slice(schemeEnd));
	const isLoopback = hostPart.startsWith('127.0.0.1') || hostPart.startsWith('localhost');
	return {
		wsUrl: cleanUrl,
		label: label.trim() !== '' ? label.trim() : hostPart,
		kind: isLoopback ? 'local' : 'remote',
		token: token,
	};
}

/** Resolve active daemon target: Local Linux Runtime (`127.0.0.1`), saved direct URL, or Asset Store host credential. */
export async function resolveActiveDaemonTarget(
	localRunning: boolean,
	localWsUrl: string,
	savedHostsJson: string,
	currentHostLabel: string,
): Promise<DaemonConnectionTarget | null> {
	if (localRunning && localWsUrl.trim() !== '') {
		const localTarget = resolveDaemonTargetFromDirectLink(localWsUrl, '127.0.0.1 (Local Linux)');
		if (localTarget !== null) {
			return localTarget;
		}
	}
	const savedDirect = PrefsStore.get(DAEMON_DIRECT_WS_PREF_KEY, '').trim();
	if (savedDirect !== '') {
		const directTarget = resolveDaemonTargetFromDirectLink(savedDirect, currentHostLabel);
		if (directTarget !== null) {
			return directTarget;
		}
	}
	let hosts: SavedHostEntry[] = [];
	try {
		const parsed = JSON.parse(savedHostsJson) as Array<Record<string, string>>;
		if (Array.isArray(parsed)) {
			for (const row of parsed) {
				const id = typeof row['id'] === 'string' ? row['id'] : '';
				const label = typeof row['label'] === 'string' ? row['label'] : '';
				const subtitle = typeof row['subtitle'] === 'string' ? row['subtitle'] : '';
				if (id !== '') {
					hosts.push({ id: id, label: label, subtitle: subtitle });
				}
			}
		}
	} catch (_e) {
		hosts = [];
	}
	for (const host of hosts) {
		const credLink = await getCredential(`musepi.host.${host.id}.credential`);
		if (credLink !== null && credLink !== '') {
			const target = resolveDaemonTargetFromDirectLink(credLink, host.label !== '' ? host.label : currentHostLabel);
			if (target !== null) {
				return target;
			}
		}
	}
	return null;
}

function asRecord(val: Object | null | undefined): Record<string, Object> | null {
	if (val === null || val === undefined || typeof val !== 'object' || Array.isArray(val)) {
		return null;
	}
	return val as Record<string, Object>;
}

function readStr(obj: Record<string, Object>, key: string, fallback: string = ''): string {
	const v = obj[key];
	return typeof v === 'string' ? v : fallback;
}

function readNum(obj: Record<string, Object>, key: string, fallback: number = 0): number {
	const v = obj[key];
	return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function readBool(obj: Record<string, Object>, key: string, fallback: boolean = false): boolean {
	const v = obj[key];
	return typeof v === 'boolean' ? v : fallback;
}

function readStrArray(obj: Record<string, Object>, key: string): string[] {
	const v = obj[key];
	if (!Array.isArray(v)) {
		return [];
	}
	const out: string[] = [];
	for (const item of v as Object[]) {
		if (typeof item === 'string' && item !== '') {
			out.push(item);
		}
	}
	return out;
}

/** Merge `providers.list` (`{ oauth, api }`) and `models.listCustom` (`{ providers }`) into unified cards. */
export function parseProvidersListResponse(
	raw: Object | null,
	customRaw: Object | null,
): DaemonProviderItem[] {
	const byKey = new Map<string, DaemonProviderItem>();
	const storageKeyOf = new Map<string, string>();

	if (raw !== null) {
		let oauthRows: Object[] = [];
		let apiRows: Object[] = [];
		if (Array.isArray(raw)) {
			oauthRows = raw as Object[];
		} else {
			const rec = asRecord(raw);
			if (rec !== null) {
				if (Array.isArray(rec['oauth'])) {
					oauthRows = rec['oauth'] as Object[];
				}
				if (Array.isArray(rec['api'])) {
					apiRows = rec['api'] as Object[];
				}
			}
		}

		for (const item of oauthRows) {
			const row = asRecord(item);
			if (row === null) {
				continue;
			}
			const id = readStr(row, 'id').trim();
			if (id === '') {
				continue;
			}
			const storeAs = readStr(row, 'storeCredentialsAs').trim();
			const key = storeAs !== '' ? storeAs : id;
			storageKeyOf.set(id, key);
			const name = readStr(row, 'name').trim() || id;
			const available = readBool(row, 'available', true);
			const loggedIn = readBool(row, 'loggedIn', false);
			const existing = byKey.get(key);
			if (existing !== undefined) {
				existing.loggedIn = existing.loggedIn || loggedIn;
				existing.available = existing.available || available;
			} else {
				byKey.set(key, {
					id: id,
					name: name,
					kind: readStr(row, 'loginKind', 'oauth'),
					configured: loggedIn,
					available: available,
					loggedIn: loggedIn,
					modelCount: 0,
					sampleModels: [],
					baseUrl: '',
					isCustom: false,
				});
			}
		}

		for (const item of apiRows) {
			const row = asRecord(item);
			if (row === null) {
				continue;
			}
			const id = readStr(row, 'id').trim();
			if (id === '') {
				continue;
			}
			const key = storageKeyOf.get(id) ?? id;
			const name = readStr(row, 'name').trim() || id;
			const configured = readBool(row, 'configured', false);
			const modelCount = readNum(row, 'modelCount', 0);
			const sampleModels = readStrArray(row, 'models');
			const existing = byKey.get(key);
			if (existing !== undefined) {
				existing.configured = existing.configured || configured;
				existing.modelCount = Math.max(existing.modelCount, modelCount);
				if (sampleModels.length > 0) {
					existing.sampleModels = sampleModels;
				}
			} else {
				byKey.set(key, {
					id: id,
					name: name,
					kind: 'api-key',
					configured: configured,
					available: true,
					loggedIn: false,
					modelCount: modelCount,
					sampleModels: sampleModels,
					baseUrl: '',
					isCustom: false,
				});
			}
		}
	}

	const customRec = asRecord(customRaw);
	if (customRec !== null) {
		const providersObj = asRecord(customRec['providers']);
		if (providersObj !== null) {
			const names = Object.keys(providersObj);
			for (const nameKey of names) {
				const entry = asRecord(providersObj[nameKey]);
				if (entry === null) {
					continue;
				}
				const label = readStr(entry, 'label').trim() || nameKey;
				const baseUrl = readStr(entry, 'baseUrl').trim();
				const rawModels = entry['models'];
				const modelIds: string[] = [];
				if (Array.isArray(rawModels)) {
					for (const m of rawModels as Object[]) {
						const mRec = asRecord(m);
						if (mRec !== null) {
							const mid = readStr(mRec, 'id').trim();
							if (mid !== '') {
								modelIds.push(mid);
							}
						}
					}
				}
				const existing = byKey.get(nameKey);
				if (existing !== undefined) {
					existing.configured = true;
					existing.isCustom = true;
					if (baseUrl !== '') {
						existing.baseUrl = baseUrl;
					}
					if (modelIds.length > existing.modelCount) {
						existing.modelCount = modelIds.length;
					}
					if (modelIds.length > 0 && existing.sampleModels.length === 0) {
						existing.sampleModels = modelIds.slice(0, 5);
					}
				} else {
					byKey.set(nameKey, {
						id: nameKey,
						name: label,
						kind: 'custom',
						configured: true,
						available: true,
						loggedIn: false,
						modelCount: modelIds.length,
						sampleModels: modelIds.slice(0, 5),
						baseUrl: baseUrl,
						isCustom: true,
					});
				}
			}
		}
	}

	const list: DaemonProviderItem[] = [];
	byKey.forEach((item: DaemonProviderItem): void => {
		list.push(item);
	});
	list.sort((a: DaemonProviderItem, b: DaemonProviderItem): number => {
		const aActive = (a.configured || a.loggedIn) ? 1 : 0;
		const bActive = (b.configured || b.loggedIn) ? 1 : 0;
		if (bActive !== aActive) {
			return bActive - aActive;
		}
		return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
	});
	return list;
}

/** Parse `models.listAvailable` / `models.list` into `provider/id` model options. */
export function parseAvailableModelsResponse(raw: Object | null): DaemonModelOption[] {
	if (raw === null || !Array.isArray(raw)) {
		return [];
	}
	const out: DaemonModelOption[] = [];
	const seen = new Set<string>();
	for (const item of raw as Object[]) {
		const row = asRecord(item);
		if (row === null) {
			continue;
		}
		const id = readStr(row, 'id').trim();
		const provider = readStr(row, 'provider').trim();
		if (id === '') {
			continue;
		}
		const selector = id.includes('/') ? id : (provider !== '' ? `${provider}/${id}` : id);
		if (!isValidProviderModelId(selector) || seen.has(selector)) {
			continue;
		}
		seen.add(selector);
		const slash = selector.indexOf('/');
		const resolvedProvider = provider !== '' ? provider : selector.slice(0, slash);
		out.push({
			selector: selector,
			id: selector.slice(slash + 1),
			name: readStr(row, 'name').trim() || selector.slice(slash + 1),
			provider: resolvedProvider,
			providerLabel: readStr(row, 'providerLabel').trim() || resolvedProvider,
			reasoning: readBool(row, 'reasoning', false),
			vision: readBool(row, 'vision', false),
			efforts: readStrArray(row, 'efforts'),
			defaultLevel: readStr(row, 'defaultLevel'),
			isDefault: readBool(row, 'isDefault', false),
		});
	}
	return out;
}

/** Parse `settings.get` response for `modelRoles`, `resolvedRoleModels`, `modelRoleSources`. */
export function parseRoleSettingsResponse(raw: Object | null): DaemonRoleSummary[] {
	const rec = asRecord(raw);
	const modelRoles = rec !== null ? asRecord(rec['modelRoles']) : null;
	const resolvedMap = rec !== null ? asRecord(rec['resolvedRoleModels']) : null;
	const sourceMap = rec !== null ? asRecord(rec['modelRoleSources']) : null;

	const out: DaemonRoleSummary[] = [];
	for (const role of CORE_MODEL_ROLES) {
		const rawVal = modelRoles !== null ? readStr(modelRoles, role) : '';
		const parts = splitRoleModelValue(rawVal);
		const resolvedObj = resolvedMap !== null ? asRecord(resolvedMap[role]) : null;
		const resolvedId = resolvedObj !== null ? readStr(resolvedObj, 'id') : '';
		const resolvedName = resolvedObj !== null ? readStr(resolvedObj, 'name') : '';
		const efforts = resolvedObj !== null ? readStrArray(resolvedObj, 'efforts') : [];
		const source = sourceMap !== null ? readStr(sourceMap, role) : '';
		out.push({
			role: role,
			rawValue: rawVal,
			modelSelector: parts.model,
			thinkingLevel: parts.level,
			resolvedModelId: resolvedId,
			resolvedModelName: resolvedName !== '' ? resolvedName : resolvedId,
			efforts: efforts,
			source: source,
		});
	}
	return out;
}

/** Extract raw `modelRoles` string map from `settings.get` payload. */
export function extractRawModelRoles(raw: Object | null): Record<string, string> {
	const out: Record<string, string> = {};
	const rec = asRecord(raw);
	const modelRoles = rec !== null ? asRecord(rec['modelRoles']) : null;
	if (modelRoles === null) {
		return out;
	}
	for (const key of Object.keys(modelRoles)) {
		const val = modelRoles[key];
		if (typeof val === 'string' && val.trim() !== '') {
			out[key] = val.trim();
		}
	}
	return out;
}

function resolveQuotaFraction(amountRec: Record<string, Object>): number | null {
	const usedFrac = amountRec['usedFraction'];
	if (typeof usedFrac === 'number' && Number.isFinite(usedFrac)) {
		return usedFrac;
	}
	const used = amountRec['used'];
	const limit = amountRec['limit'];
	if (typeof used === 'number' && typeof limit === 'number' && limit > 0) {
		return used / limit;
	}
	const unit = readStr(amountRec, 'unit');
	if (unit === 'percent' && typeof used === 'number' && Number.isFinite(used)) {
		return used / 100;
	}
	const remFrac = amountRec['remainingFraction'];
	if (typeof remFrac === 'number' && Number.isFinite(remFrac)) {
		return Math.max(0, 1 - remFrac);
	}
	return null;
}

/** Parse `stats.dashboard` + `usage.reports` into KPIs, model share bars, and quota bars. */
export function parseUsageDashboardResponse(
	range: string,
	dashRaw: Object | null,
	reportsRaw: Object | null,
): DaemonUsageSnapshot {
	const dash = asRecord(dashRaw);
	const overall = dash !== null ? asRecord(dash['overall']) : null;

	const inputTokens = overall !== null ? readNum(overall, 'totalInputTokens', 0) : 0;
	const outputTokens = overall !== null ? readNum(overall, 'totalOutputTokens', 0) : 0;
	const cacheReadTokens = overall !== null ? readNum(overall, 'totalCacheReadTokens', 0) : 0;
	const cacheWriteTokens = overall !== null ? readNum(overall, 'totalCacheWriteTokens', 0) : 0;
	const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
	const totalCost = overall !== null ? readNum(overall, 'totalCost', 0) : 0;
	const totalRequests = overall !== null ? readNum(overall, 'totalRequests', 0) : 0;
	const sessionCount = dash !== null ? readNum(dash, 'sessionCount', 0) : 0;
	const cacheHitPct = computeCacheHitPct(inputTokens, cacheReadTokens);

	const models: DaemonUsageModelRow[] = [];
	if (dash !== null && Array.isArray(dash['byModel'])) {
		const rawModels = dash['byModel'] as Object[];
		let sumTokens = 0;
		const temp: DaemonUsageModelRow[] = [];
		for (const item of rawModels) {
			const row = asRecord(item);
			if (row === null) {
				continue;
			}
			const model = readStr(row, 'model').trim();
			const provider = readStr(row, 'provider').trim();
			if (model === '') {
				continue;
			}
			const mIn = readNum(row, 'totalInputTokens', 0);
			const mOut = readNum(row, 'totalOutputTokens', 0);
			const mCacheR = readNum(row, 'totalCacheReadTokens', 0);
			const mCacheW = readNum(row, 'totalCacheWriteTokens', 0);
			const mTotal = mIn + mOut + mCacheR + mCacheW;
			sumTokens += mTotal;
			const key = provider !== '' && !model.includes('/') ? `${provider}/${model}` : model;
			temp.push({
				key: key,
				provider: provider,
				model: model,
				totalTokens: mTotal,
				inputTokens: mIn,
				outputTokens: mOut,
				cacheReadTokens: mCacheR,
				cacheWriteTokens: mCacheW,
				cost: readNum(row, 'totalCost', 0),
				requests: readNum(row, 'totalRequests', 0),
				sharePct: 0,
			});
		}
		temp.sort((a: DaemonUsageModelRow, b: DaemonUsageModelRow): number => b.totalTokens - a.totalTokens);
		const denom = sumTokens > 0 ? sumTokens : totalTokens;
		for (const row of temp.slice(0, 8)) {
			row.sharePct = denom > 0 ? Math.min(100, Math.round((row.totalTokens / denom) * 1000) / 10) : 0;
			models.push(row);
		}
	}

	const quotas: DaemonQuotaReportItem[] = [];
	const repRec = asRecord(reportsRaw);
	if (repRec !== null && Array.isArray(repRec['reports'])) {
		for (const repObj of repRec['reports'] as Object[]) {
			const r = asRecord(repObj);
			if (r === null) {
				continue;
			}
			const provider = readStr(r, 'provider').trim();
			if (provider === '') {
				continue;
			}
			const accountRec = asRecord(r['account']);
			const accountLabel = accountRec !== null
				? (readStr(accountRec, 'email').trim() || readStr(accountRec, 'label').trim() || provider)
				: provider;
			const planLabel = accountRec !== null ? readStr(accountRec, 'plan').trim() : '';
			const limits: DaemonQuotaLimitItem[] = [];
			if (Array.isArray(r['limits'])) {
				for (const limObj of r['limits'] as Object[]) {
					const lim = asRecord(limObj);
					if (lim === null) {
						continue;
					}
					const amountRec = asRecord(lim['amount']);
					if (amountRec === null) {
						continue;
					}
					const frac = resolveQuotaFraction(amountRec);
					if (frac === null) {
						continue;
					}
					const usedPct = Math.max(0, Math.min(100, Math.round(frac * 1000) / 10));
					const windowRec = asRecord(lim['window']);
					const resetAt = windowRec !== null ? readStr(windowRec, 'resetAt').trim() : '';
					const label = readStr(lim, 'label').trim() || readStr(lim, 'id').trim() || 'Quota';
					limits.push({
						id: readStr(lim, 'id').trim() || label,
						label: label,
						usedPct: usedPct,
						resetText: resetAt,
					});
				}
			}
			if (limits.length > 0) {
				quotas.push({
					provider: provider,
					accountLabel: accountLabel,
					planLabel: planLabel,
					limits: limits,
				});
			}
		}
	}

	return {
		range: range,
		totalTokens: totalTokens,
		inputTokens: inputTokens,
		outputTokens: outputTokens,
		cacheReadTokens: cacheReadTokens,
		cacheWriteTokens: cacheWriteTokens,
		cacheHitPct: cacheHitPct,
		totalCost: totalCost,
		totalRequests: totalRequests,
		sessionCount: sessionCount,
		models: models,
		quotas: quotas,
		fetchedAtMs: Date.now(),
	};
}

/**
 * Native HarmonyOS WebSocket JSON-RPC 2.0 client (`@kit.NetworkKit`) for
 * talking directly to the MusePi daemon (Local Linux `127.0.0.1` or paired
 * direct remote desktop).
 */
export class HarmonyDaemonRpcClient {
	private socket: webSocket.WebSocket | null = null;
	private connectedUrl: string = '';
	private isOpen: boolean = false;
	private nextId: number = 1;
	private pending: Map<number, PendingRpcCall> = new Map<number, PendingRpcCall>();

	getActiveUrl(): string {
		return this.connectedUrl;
	}

	isConnected(): boolean {
		return this.isOpen && this.socket !== null;
	}

	async connect(target: DaemonConnectionTarget, timeoutMs: number = 4500): Promise<boolean> {
		if (this.isOpen && this.connectedUrl === target.wsUrl && this.socket !== null) {
			return true;
		}
		this.close();

		const ws = webSocket.createWebSocket();
		this.socket = ws;

		return new Promise<boolean>((resolve: (ok: boolean) => void): void => {
			let settled = false;
			const finish = (ok: boolean): void => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(connectTimer);
				if (ok) {
					this.isOpen = true;
					this.connectedUrl = target.wsUrl;
				} else {
					this.close();
				}
				resolve(ok);
			};

			const connectTimer = setTimeout((): void => {
				finish(false);
			}, timeoutMs);

			ws.on('open', (err: BusinessError, _value: Object): void => {
				if (err !== undefined && err !== null && err.code !== 0) {
					hilog.warn(DOMAIN, TAG, 'ws open error: %{public}d', err.code);
					finish(false);
					return;
				}
				finish(true);
			});

			ws.on('message', (err: BusinessError, value: string | ArrayBuffer): void => {
				if (err !== undefined && err !== null && err.code !== 0) {
					return;
				}
				if (typeof value === 'string') {
					this.handleIncomingFrame(value);
				}
			});

			ws.on('close', (_err: BusinessError, _value: webSocket.CloseResult): void => {
				this.isOpen = false;
				this.rejectAllPending('Daemon connection closed');
				if (!settled) {
					finish(false);
				}
			});

			ws.on('error', (err: BusinessError): void => {
				hilog.warn(DOMAIN, TAG, 'ws error: %{public}d', err !== undefined && err !== null ? err.code : -1);
				this.isOpen = false;
				this.rejectAllPending('Daemon socket error');
				if (!settled) {
					finish(false);
				}
			});

			const connectUrl = target.token !== ''
				? `${target.wsUrl}${target.wsUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(target.token)}`
				: target.wsUrl;

			try {
				ws.connect(connectUrl, (err: BusinessError, _ok: boolean): void => {
					if (err !== undefined && err !== null && err.code !== 0) {
						hilog.warn(DOMAIN, TAG, 'ws connect dispatch failed: %{public}d', err.code);
						finish(false);
					}
				});
			} catch (_e) {
				finish(false);
			}
		});
	}

	private handleIncomingFrame(raw: string): void {
		let parsed: Object | null = null;
		try {
			parsed = JSON.parse(raw) as Object;
		} catch (_e) {
			return;
		}
		const rec = asRecord(parsed);
		if (rec === null) {
			return;
		}
		const idVal = rec['id'];
		if (typeof idVal !== 'number') {
			return;
		}
		const entry = this.pending.get(idVal);
		if (entry === undefined) {
			return;
		}
		this.pending.delete(idVal);
		clearTimeout(entry.timerId);
		const errRec = asRecord(rec['error']);
		if (errRec !== null) {
			const msg = redactSecretForLog(readStr(errRec, 'message', 'RPC error'));
			entry.reject(new Error(msg));
			return;
		}
		const resultVal = rec['result'];
		entry.resolve(resultVal !== undefined ? resultVal : null);
	}

	private rejectAllPending(reason: string): void {
		this.pending.forEach((entry: PendingRpcCall): void => {
			clearTimeout(entry.timerId);
			entry.reject(new Error(reason));
		});
		this.pending.clear();
	}

	request(method: string, params: Object, timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS): Promise<Object | null> {
		const ws = this.socket;
		if (!this.isOpen || ws === null) {
			return Promise.reject(new Error('Daemon not connected'));
		}
		const id = this.nextId++;
		const frame: JsonRpcRequestFrame = {
			jsonrpc: '2.0',
			id: id,
			method: method,
			params: params,
		};
		return new Promise<Object | null>((resolve: (v: Object | null) => void, reject: (e: Error) => void): void => {
			const timerId = setTimeout((): void => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(new Error(`RPC timeout: ${method}`));
				}
			}, timeoutMs);
			this.pending.set(id, { resolve: resolve, reject: reject, timerId: timerId });
			try {
				ws.send(JSON.stringify(frame), (err: BusinessError, _ok: boolean): void => {
					if (err !== undefined && err !== null && err.code !== 0) {
						const p = this.pending.get(id);
						if (p !== undefined) {
							this.pending.delete(id);
							clearTimeout(p.timerId);
							reject(new Error(`RPC send failed (${err.code}): ${method}`));
						}
					}
				});
			} catch (e) {
				const p = this.pending.get(id);
				if (p !== undefined) {
					this.pending.delete(id);
					clearTimeout(p.timerId);
				}
				reject(new Error(redactSecretForLog(e instanceof Error ? e.message : 'RPC send error')));
			}
		});
	}

	close(): void {
		this.isOpen = false;
		this.connectedUrl = '';
		this.rejectAllPending('Connection closed');
		const ws = this.socket;
		this.socket = null;
		if (ws !== null) {
			try {
				ws.close((_err: BusinessError, _ok: boolean): void => {
					// ignore close completion
				});
			} catch (_e) {
				// already closed
			}
		}
	}

	/** Fetch unified provider list (`providers.list` + `models.listCustom`). */
	async fetchProviders(): Promise<DaemonProviderItem[]> {
		const empty: EmptyRpcParams = {};
		const listRaw = await this.request('providers.list', empty);
		let customRaw: Object | null = null;
		try {
			customRaw = await this.request('models.listCustom', empty);
		} catch (_e) {
			customRaw = null;
		}
		return parseProvidersListResponse(listRaw, customRaw);
	}

	/** Import a provider API key (`providers.importApiKey`) without logging plaintext secrets. */
	async importProviderApiKey(providerId: string, apiKey: string): Promise<boolean> {
		const cleanId = providerId.trim();
		const cleanKey = apiKey.trim();
		if (cleanId === '' || cleanKey === '') {
			throw new Error('Provider ID and API key are required');
		}
		const payload: ImportApiKeyParams = {
			providerId: cleanId,
			apiKey: cleanKey,
		};
		await this.request('providers.importApiKey', payload);
		hilog.info(DOMAIN, TAG, 'imported API key for provider %{public}s (%{public}s)', cleanId, maskApiKey(cleanKey));
		return true;
	}

	/** Register or update a custom endpoint provider (`models.add`) without logging plaintext secrets. */
	async saveCustomProviderEndpoint(
		providerName: string,
		baseUrl: string,
		apiKey: string,
		modelId: string,
	): Promise<boolean> {
		const cleanName = providerName.trim();
		const normalizedUrl = normalizeCustomEndpointUrl(baseUrl);
		const cleanModel = modelId.trim();
		if (cleanName === '' || normalizedUrl === null || cleanModel === '') {
			throw new Error('Provider name, valid endpoint URL, and model ID are required');
		}
		const modelRow: CustomModelEntryPayload = {
			id: cleanModel,
			name: cleanModel,
		};
		const cleanKey = apiKey.trim();
		const providerObj: CustomProviderPayload = cleanKey !== ''
			? {
				name: cleanName,
				baseUrl: normalizedUrl,
				apiKey: cleanKey,
				api: 'openai-completions',
				models: [modelRow],
			}
			: {
				name: cleanName,
				baseUrl: normalizedUrl,
				api: 'openai-completions',
				models: [modelRow],
			};
		const payload: AddProviderParams = { provider: providerObj };
		await this.request('models.add', payload);
		hilog.info(DOMAIN, TAG, 'saved custom provider %{public}s endpoint', cleanName);
		return true;
	}

	/** 1-tap `更新模型库` (`models.refreshRuntime` + reload providers & models). */
	async refreshModelCatalog(): Promise<DaemonCatalogRefreshResult> {
		const empty: EmptyRpcParams = {};
		const refreshRaw = await this.request('models.refreshRuntime', empty, 20000);
		const refreshRec = asRecord(refreshRaw);
		const refreshed = refreshRec !== null ? readBool(refreshRec, 'refreshed', true) : true;
		const providers = await this.fetchProviders();
		const modelsRaw = await this.request('models.listAvailable', empty);
		const models = parseAvailableModelsResponse(modelsRaw);
		return {
			refreshed: refreshed,
			providerCount: providers.length,
			modelCount: models.length,
		};
	}

	/** Fetch `default`, `smol`, `slow` role assignments and available `provider/id` models. */
	async fetchRolesAndModels(): Promise<DaemonRolesBundle> {
		const empty: EmptyRpcParams = {};
		const getParams: SettingsGetParams = {
			keys: ['modelRoles', 'resolvedRoleModels', 'modelRoleSources'],
		};
		const settingsRaw = await this.request('settings.get', getParams);
		let modelsRaw: Object | null = null;
		try {
			modelsRaw = await this.request('models.listAvailable', empty);
		} catch (_e) {
			modelsRaw = await this.request('models.list', empty);
		}
		return {
			roles: parseRoleSettingsResponse(settingsRaw),
			rawRoles: extractRawModelRoles(settingsRaw),
			models: parseAvailableModelsResponse(modelsRaw),
		};
	}

	/** Persist updated `modelRoles` (`provider/id[:level]`) to daemon and return refreshed summaries. */
	async saveRoleModels(nextRoles: Record<string, string>): Promise<DaemonRoleSummary[]> {
		const setParams: SettingsSetRoleParams = {
			key: 'modelRoles',
			value: nextRoles,
		};
		await this.request('settings.set', setParams);
		const getParams: SettingsGetParams = {
			keys: ['modelRoles', 'resolvedRoleModels', 'modelRoleSources'],
		};
		const refreshed = await this.request('settings.get', getParams);
		return parseRoleSettingsResponse(refreshed);
	}

	/** Fetch usage KPIs (`stats.sync` + `stats.dashboard`) and subscription quotas (`usage.reports`). */
	async fetchUsage(uiRange: string, syncFirst: boolean = false): Promise<DaemonUsageSnapshot> {
		const empty: EmptyRpcParams = {};
		if (syncFirst) {
			try {
				await this.request('stats.sync', empty, 15000);
			} catch (_e) {
				// Best-effort sync; proceed with existing stats
			}
		}
		const dashParams: StatsDashboardParams = {
			range: resolveUsageBackendRange(uiRange),
		};
		const dashRaw = await this.request('stats.dashboard', dashParams);
		let reportsRaw: Object | null = null;
		try {
			reportsRaw = await this.request('usage.reports', empty, 12000);
		} catch (_e) {
			reportsRaw = null;
		}
		return parseUsageDashboardResponse(uiRange, dashRaw, reportsRaw);
	}
}
