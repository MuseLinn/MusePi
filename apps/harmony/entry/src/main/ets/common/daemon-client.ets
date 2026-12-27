import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { getCredential } from './credential-store';
import { PrefsStore } from './prefs';

const TAG: string = 'MuseDaemonRpc';
const DOMAIN: number = 0x0000;

/** PrefsStore key storing an optional direct daemon WebSocket URL override. */
export const DAEMON_DIRECT_WS_PREF_KEY: string = 'daemonDirectWsUrl';
export const DAEMON_DIRECT_CRED_KEY: string = 'musepi.daemon.directLink';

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
	loginId: string;
	name: string;
	kind: string;
	configured: boolean;
	available: boolean;
	loggedIn: boolean;
	canLogin: boolean;
	modelCount: number;
	sampleModels: string[];
	baseUrl: string;
	apiProtocol: string;
	isCustom: boolean;
}

/** Stored multi-account credential row returned by `providers.credentials`. */
export interface DaemonCredentialItem {
	id: number;
	accountLabel: string;
	note: string;
}

/** Streaming OAuth event emitted during `providers.login`. */
export interface DaemonProviderEvent {
	kind: string;
	providerId: string;
	url: string;
	launchUrl: string;
	userCode: string;
	instructions: string;
	message: string;
}

/** Non-secret sync status snapshot returned by `sync.status`. */
export interface DaemonSyncStatus {
	configured: boolean;
	backend: string;
	target: string;
	branch: string;
	prefix: string;
	username: string;
	hasToken: boolean;
	hasPassphrase: boolean;
	secretBackend: string;
	includeProviders: boolean;
	includeApiKeys: boolean;
	includeOAuth: boolean;
	includeSettings: boolean;
	providerSettingsHere: boolean;
	localOnlyProviders: string[];
	followServer: boolean;
	lastSyncedAt: string;
	hasUndo: boolean;
}

export interface DaemonSyncPartPlan {
	part: string;
	action: string;
	replaces: boolean;
	added: number;
	updated: number;
	removed: number;
}

export interface DaemonSyncPlan {
	token: string;
	remoteExists: boolean;
	remoteVersion: string;
	willApplyLocal: boolean;
	willWriteRemote: boolean;
	parts: DaemonSyncPartPlan[];
	warnings: string[];
}

export interface DaemonSyncProbeResult {
	ok: boolean;
	exists: boolean;
	message: string;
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

export interface DaemonApprovalRuleItem {
	tool: string;
	policy: string;
}

export interface DaemonApprovalSnapshot {
	mode: string;
	entries: DaemonApprovalRuleItem[];
}

export interface DaemonPresetItem {
	id: string;
	label: string;
	description: string;
	isBuiltin: boolean;
}

export interface DaemonPresetsBundle {
	defaultId: string;
	presets: DaemonPresetItem[];
}

export interface DaemonMemoryEntryItem {
	id: string;
	text: string;
	scope: string;
	pinned: boolean;
}

export interface DaemonMemoryBundle {
	supported: boolean;
	backend: string;
	entries: DaemonMemoryEntryItem[];
}

export interface DaemonPluginPackageItem {
	name: string;
	version: string;
	enabled: boolean;
	description: string;
}

export interface DaemonConnectorItem {
	id: string;
	name: string;
	description: string;
	kind: string;
	enabled: boolean;
	readOnly: boolean;
	status: string;
	tokenSet: boolean;
}

export interface DaemonMcpServerItem {
	name: string;
	transport: string;
	target: string;
	source: string;
}

export interface DaemonMcpProbeResult {
	ok: boolean;
	message: string;
	toolCount: number;
}

interface ApprovalRuleSetParams {
	tool: string;
	policy: string;
}

interface ApprovalRuleRemoveParams {
	tool: string;
}

interface SettingsSetStringParams {
	key: string;
	value: string;
}

interface PresetIdParams {
	id: string;
}

interface MemoryEditParams {
	op: string;
	id: string;
	text?: string;
}

interface MemoryClearParams {
	scope?: string;
}

interface PluginEnabledParams {
	name: string;
	enabled: boolean;
}

interface ConnectorEnabledParams {
	id: string;
	enabled: boolean;
}

export interface DaemonConnectorToggleResult {
	ok: boolean;
	needsAuth: boolean;
	needsTokenConfig: boolean;
	needsApproval: boolean;
	status: string;
}

interface ConnectorReadOnlyParams {
	id: string;
	readOnly: boolean;
}

interface McpServerNameParams {
	name: string;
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

interface ProviderIdParams {
	providerId: string;
}

interface ProviderLoginInputParams {
	providerId: string;
	value: string;
}

interface ProviderLogoutParams {
	providerId: string;
	credentialId?: number;
}

interface ProviderNoteParams {
	providerId: string;
	credentialId: number;
	note: string;
}

interface TestConnectionParams {
	baseUrl: string;
	apiKey: string;
	api: string;
	modelId: string;
}

interface RemoveProviderParams {
	providerName: string;
}

export interface DaemonSyncConfigureParams {
	backend: string;
	target: string;
	branch?: string;
	prefix?: string;
	username?: string;
	includeProviders: boolean;
	includeApiKeys: boolean;
	includeOAuth: boolean;
	includeSettings: boolean;
	providerSettingsHere: boolean;
	localOnlyProviders: string[];
	followServer: boolean;
	token?: string;
	passphrase?: string;
	rememberPassphrase: boolean;
}

interface SyncSecretInputParams {
	token?: string;
	passphrase?: string;
	expectedToken?: string;
	force?: boolean;
}

interface SyncProbeParams {
	backend: string;
	target: string;
	branch?: string;
	prefix?: string;
	username?: string;
	token?: string;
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
	const labelTrim = currentHostLabel.trim();
	const isExplicitRemoteLabel =
		labelTrim !== '' &&
		!labelTrim.startsWith('127.0.0.1') &&
		!labelTrim.startsWith('localhost') &&
		labelTrim.indexOf('Local Linux') < 0 &&
		labelTrim.indexOf('本机') < 0;
	if (!isExplicitRemoteLabel && localRunning && localWsUrl.trim() !== '') {
		const localTarget = resolveDaemonTargetFromDirectLink(localWsUrl, '127.0.0.1 (Local Linux)');
		if (localTarget !== null) {
			return localTarget;
		}
	}
	const credDirect = (await getCredential(DAEMON_DIRECT_CRED_KEY)) ?? '';
	const savedDirect = credDirect.trim() !== ''
		? credDirect.trim()
		: PrefsStore.get(DAEMON_DIRECT_WS_PREF_KEY, '').trim();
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
	if (localRunning && localWsUrl.trim() !== '') {
		const localTarget = resolveDaemonTargetFromDirectLink(localWsUrl, '127.0.0.1 (Local Linux)');
		if (localTarget !== null) {
			return localTarget;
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
			const loginKind = readStr(row, 'loginKind', 'oauth');
			const rowCanLogin = loginKind !== 'api-key';
			if (existing !== undefined) {
				existing.loggedIn = existing.loggedIn || loggedIn;
				existing.available = existing.available || available;
				if (!existing.canLogin && rowCanLogin) {
					existing.loginId = id;
				}
				existing.canLogin = existing.canLogin || rowCanLogin;
			} else {
				byKey.set(key, {
					id: key,
					loginId: id,
					name: name,
					kind: loginKind,
					configured: loggedIn,
					available: available,
					loggedIn: loggedIn,
					canLogin: rowCanLogin,
					modelCount: 0,
					sampleModels: [],
					baseUrl: '',
					apiProtocol: 'openai-completions',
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
					loginId: id,
					name: name,
					kind: 'api-key',
					configured: configured,
					available: true,
					loggedIn: false,
					canLogin: false,
					modelCount: modelCount,
					sampleModels: sampleModels,
					baseUrl: '',
					apiProtocol: 'openai-completions',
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
				const apiProtocol = readStr(entry, 'api').trim() || 'openai-completions';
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
					existing.apiProtocol = apiProtocol;
					if (modelIds.length > existing.modelCount) {
						existing.modelCount = modelIds.length;
					}
					if (modelIds.length > 0 && existing.sampleModels.length === 0) {
						existing.sampleModels = modelIds.slice(0, 5);
					}
				} else {
					byKey.set(nameKey, {
						id: nameKey,
						loginId: nameKey,
						name: label,
						kind: 'custom',
						configured: true,
						available: true,
						loggedIn: false,
						canLogin: false,
						modelCount: modelIds.length,
						sampleModels: modelIds.slice(0, 5),
						baseUrl: baseUrl,
						apiProtocol: apiProtocol,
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
	private providerEventHandler: ((ev: DaemonProviderEvent) => void) | null = null;

	setProviderEventHandler(handler: ((ev: DaemonProviderEvent) => void) | null): void {
		this.providerEventHandler = handler;
	}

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
		const eventKind = readStr(rec, 'kind', readStr(rec, 'event', ''));
		if (eventKind.startsWith('provider-') && this.providerEventHandler !== null) {
			const payloadRec = asRecord(rec['payload']) ?? rec;
			this.providerEventHandler({
				kind: eventKind,
				providerId: readStr(payloadRec, 'providerId'),
				url: readStr(payloadRec, 'url'),
				launchUrl: readStr(payloadRec, 'launchUrl'),
				userCode: readStr(payloadRec, 'userCode'),
				instructions: readStr(payloadRec, 'instructions'),
				message: readStr(payloadRec, 'message'),
			});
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
		const effectiveTimeoutMs = method === 'session.create' ? Math.max(timeoutMs, 45000) : timeoutMs;
		return new Promise<Object | null>((resolve: (v: Object | null) => void, reject: (e: Error) => void): void => {
			const timerId = setTimeout((): void => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(new Error(`RPC timeout: ${method}`));
				}
			}, effectiveTimeoutMs);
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
		apiProtocol: string = 'openai-completions',
	): Promise<boolean> {
		const cleanName = providerName.trim();
		const normalizedUrl = normalizeCustomEndpointUrl(baseUrl);
		const cleanModel = modelId.trim();
		const cleanApi = apiProtocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-completions';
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
				api: cleanApi,
				models: [modelRow],
			}
			: {
				name: cleanName,
				baseUrl: normalizedUrl,
				api: cleanApi,
				models: [modelRow],
			};
		const payload: AddProviderParams = { provider: providerObj };
		await this.request('models.add', payload);
		hilog.info(DOMAIN, TAG, 'saved custom provider %{public}s endpoint', cleanName);
		return true;
	}

	/** Test connectivity against an OpenAI/Anthropic-compatible endpoint without saving it. */
	async testProviderConnection(
		baseUrl: string,
		apiKey: string,
		apiProtocol: string,
		modelId: string,
	): Promise<boolean> {
		const payload: TestConnectionParams = {
			baseUrl: baseUrl.trim(),
			apiKey: apiKey.trim(),
			api: apiProtocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-completions',
			modelId: modelId.trim(),
		};
		await this.request('providers.testConnection', payload, 20000);
		return true;
	}

	/** Delete a custom provider definition (`models.remove`). */
	async removeCustomProvider(providerName: string): Promise<boolean> {
		const payload: RemoveProviderParams = { providerName: providerName.trim() };
		await this.request('models.remove', payload);
		return true;
	}

	/** List stored multi-account credentials for a provider (`providers.credentials`). */
	async listProviderCredentials(providerId: string): Promise<DaemonCredentialItem[]> {
		const payload: ProviderIdParams = { providerId: providerId.trim() };
		const raw = await this.request('providers.credentials', payload);
		if (!Array.isArray(raw)) {
			return [];
		}
		const out: DaemonCredentialItem[] = [];
		for (const item of raw as Object[]) {
			const rec = asRecord(item);
			if (rec === null) {
				continue;
			}
			const idVal = readNum(rec, 'id', -1);
			if (idVal < 0) {
				continue;
			}
			out.push({
				id: idVal,
				accountLabel: readStr(rec, 'accountLabel', `#${idVal}`),
				note: readStr(rec, 'note'),
			});
		}
		return out;
	}

	/** Update the user label/note on a stored credential (`providers.setCredentialNote`). */
	async setProviderCredentialNote(providerId: string, credentialId: number, note: string): Promise<boolean> {
		const payload: ProviderNoteParams = {
			providerId: providerId.trim(),
			credentialId: credentialId,
			note: note,
		};
		await this.request('providers.setCredentialNote', payload);
		return true;
	}

	/** Remove one credential (when `credentialId >= 0`) or all credentials for a provider. */
	async logoutProvider(providerId: string, credentialId: number = -1): Promise<boolean> {
		const payload: ProviderLogoutParams = credentialId >= 0
			? { providerId: providerId.trim(), credentialId: credentialId }
			: { providerId: providerId.trim() };
		await this.request('providers.logout', payload);
		return true;
	}

	/** Start interactive OAuth login flow (`providers.login`). */
	async startProviderLogin(providerId: string): Promise<boolean> {
		const payload: ProviderIdParams = { providerId: providerId.trim() };
		await this.request('providers.login', payload, 300000);
		return true;
	}

	/** Submit pasted OAuth code or callback URL (`providers.loginInput`). */
	async submitProviderLoginInput(providerId: string, inputVal: string): Promise<boolean> {
		const payload: ProviderLoginInputParams = {
			providerId: providerId.trim(),
			value: inputVal.trim(),
		};
		await this.request('providers.loginInput', payload);
		return true;
	}

	/** Cancel an in-flight OAuth login flow (`providers.loginCancel`). */
	async cancelProviderLogin(providerId: string): Promise<boolean> {
		const payload: ProviderIdParams = { providerId: providerId.trim() };
		await this.request('providers.loginCancel', payload);
		return true;
	}

	private parseSyncStatus(raw: Object | null): DaemonSyncStatus {
		const rec = asRecord(raw);
		if (rec === null) {
			return {
				configured: false,
				backend: 'github',
				target: '',
				branch: '',
				prefix: '',
				username: '',
				hasToken: false,
				hasPassphrase: false,
				secretBackend: '',
				includeProviders: true,
				includeApiKeys: true,
				includeOAuth: false,
				includeSettings: true,
				providerSettingsHere: false,
				localOnlyProviders: [],
				followServer: false,
				lastSyncedAt: '',
				hasUndo: false,
			};
		}
		return {
			configured: readBool(rec, 'configured', false),
			backend: readStr(rec, 'backend', 'github'),
			target: readStr(rec, 'target'),
			branch: readStr(rec, 'branch'),
			prefix: readStr(rec, 'prefix'),
			username: readStr(rec, 'username'),
			hasToken: readBool(rec, 'hasToken', false),
			hasPassphrase: readBool(rec, 'hasPassphrase', false),
			secretBackend: readStr(rec, 'secretBackend'),
			includeProviders: readBool(rec, 'includeProviders', true),
			includeApiKeys: readBool(rec, 'includeApiKeys', true),
			includeOAuth: readBool(rec, 'includeOAuth', false),
			includeSettings: readBool(rec, 'includeSettings', true),
			providerSettingsHere: readBool(rec, 'providerSettingsHere', false),
			localOnlyProviders: readStrArray(rec, 'localOnlyProviders'),
			followServer: readBool(rec, 'followServer', false),
			lastSyncedAt: readStr(rec, 'lastSyncedAt'),
			hasUndo: readBool(rec, 'hasUndo', false),
		};
	}

	async syncStatus(): Promise<DaemonSyncStatus> {
		const empty: EmptyRpcParams = {};
		return this.parseSyncStatus(await this.request('sync.status', empty));
	}

	async syncConfigure(params: DaemonSyncConfigureParams): Promise<DaemonSyncStatus> {
		return this.parseSyncStatus(await this.request('sync.configure', params));
	}

	async syncTestRemote(
		backend: string,
		target: string,
		branch: string,
		prefix: string,
		username: string,
		token: string,
	): Promise<DaemonSyncProbeResult> {
		const payload: SyncProbeParams = {
			backend: backend,
			target: target.trim(),
			branch: branch.trim() !== '' ? branch.trim() : undefined,
			prefix: prefix.trim() !== '' ? prefix.trim() : undefined,
			username: username.trim() !== '' ? username.trim() : undefined,
			token: token.trim() !== '' ? token.trim() : undefined,
		};
		const rec = asRecord(await this.request('sync.testRemote', payload, 20000));
		return {
			ok: rec !== null ? readBool(rec, 'ok', false) : false,
			exists: rec !== null ? readBool(rec, 'exists', false) : false,
			message: rec !== null ? readStr(rec, 'message', readStr(rec, 'detail')) : '',
		};
	}

	async syncPreview(token: string = '', passphrase: string = ''): Promise<DaemonSyncPlan> {
		const payload: SyncSecretInputParams = {};
		if (token.trim() !== '') {
			payload.token = token.trim();
		}
		if (passphrase.trim() !== '') {
			payload.passphrase = passphrase.trim();
		}
		const rec = asRecord(await this.request('sync.preview', payload, 30000));
		const parts: DaemonSyncPartPlan[] = [];
		const partsObj = rec !== null ? asRecord(rec['parts']) : null;
		const keys: string[] = ['providers', 'apiKeys', 'oauth', 'settings'];
		if (partsObj !== null) {
			for (const k of keys) {
				const p = asRecord(partsObj[k]);
				if (p !== null) {
					parts.push({
						part: k,
						action: readStr(p, 'action', 'off'),
						replaces: readBool(p, 'replaces', false),
						added: readNum(p, 'added', 0),
						updated: readNum(p, 'updated', 0),
						removed: readNum(p, 'removed', 0),
					});
				}
			}
		}
		return {
			token: rec !== null ? readStr(rec, 'token') : '',
			remoteExists: rec !== null ? readBool(rec, 'remoteExists', false) : false,
			remoteVersion: rec !== null ? readStr(rec, 'remoteVersion') : '',
			willApplyLocal: rec !== null ? readBool(rec, 'willApplyLocal', false) : false,
			willWriteRemote: rec !== null ? readBool(rec, 'willWriteRemote', false) : false,
			parts: parts,
			warnings: rec !== null ? readStrArray(rec, 'warnings') : [],
		};
	}

	async syncApply(expectedToken: string, token: string = '', passphrase: string = ''): Promise<boolean> {
		const payload: SyncSecretInputParams = { expectedToken: expectedToken };
		if (token.trim() !== '') {
			payload.token = token.trim();
		}
		if (passphrase.trim() !== '') {
			payload.passphrase = passphrase.trim();
		}
		await this.request('sync.apply', payload, 45000);
		return true;
	}

	async syncUndo(force: boolean = false, passphrase: string = ''): Promise<boolean> {
		const payload: SyncSecretInputParams = { force: force };
		if (passphrase.trim() !== '') {
			payload.passphrase = passphrase.trim();
		}
		await this.request('sync.undo', payload, 30000);
		return true;
	}

	async syncDisconnect(): Promise<DaemonSyncStatus> {
		const empty: EmptyRpcParams = {};
		return this.parseSyncStatus(await this.request('sync.disconnect', empty));
	}

	async syncClearSecrets(): Promise<DaemonSyncStatus> {
		const empty: EmptyRpcParams = {};
		return this.parseSyncStatus(await this.request('sync.clearSecrets', empty));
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

	/** Read active approval mode (`always-ask | write | review | yolo`) and per-tool rules. */
	async fetchApprovalRules(): Promise<DaemonApprovalSnapshot> {
		const empty: EmptyRpcParams = {};
		const raw = await this.request('approval.rules.list', empty);
		return this.parseApprovalSnapshot(raw);
	}

	async setApprovalMode(mode: string): Promise<DaemonApprovalSnapshot> {
		const params: SettingsSetStringParams = { key: 'tools.approvalMode', value: mode };
		await this.request('settings.set', params);
		return await this.fetchApprovalRules();
	}

	async setApprovalRule(tool: string, policy: string): Promise<DaemonApprovalSnapshot> {
		const params: ApprovalRuleSetParams = { tool: tool, policy: policy };
		const raw = await this.request('approval.rules.set', params);
		return this.parseApprovalSnapshot(raw);
	}

	async removeApprovalRule(tool: string): Promise<DaemonApprovalSnapshot> {
		const params: ApprovalRuleRemoveParams = { tool: tool };
		const raw = await this.request('approval.rules.remove', params);
		return this.parseApprovalSnapshot(raw);
	}

	private parseApprovalSnapshot(raw: Object | null): DaemonApprovalSnapshot {
		const rec = asRecord(raw);
		const entries: DaemonApprovalRuleItem[] = [];
		if (rec !== null && Array.isArray(rec['entries'])) {
			for (const row of rec['entries'] as Object[]) {
				const item = asRecord(row);
				if (item === null) {
					continue;
				}
				const tool = readStr(item, 'tool');
				const policy = readStr(item, 'policy', 'prompt');
				if (tool !== '') {
					entries.push({ tool: tool, policy: policy });
				}
			}
		}
		return {
			mode: rec !== null ? readStr(rec, 'mode', 'write') : 'write',
			entries: entries,
		};
	}

	/** Read Agent presets (`presets.list` + `presets.getDefault`). */
	async fetchPresets(): Promise<DaemonPresetsBundle> {
		const empty: EmptyRpcParams = {};
		const listRaw = await this.request('presets.list', empty);
		let defaultId = '';
		try {
			const defRaw = await this.request('presets.getDefault', empty);
			const defRec = asRecord(defRaw);
			if (defRec !== null) {
				defaultId = readStr(defRec, 'id');
			}
		} catch (_e) {
			defaultId = '';
		}
		const rec = asRecord(listRaw);
		const presets: DaemonPresetItem[] = [];
		if (rec !== null && Array.isArray(rec['modes'])) {
			for (const row of rec['modes'] as Object[]) {
				const item = asRecord(row);
				if (item === null) {
					continue;
				}
				const id = readStr(item, 'id');
				if (id === '') {
					continue;
				}
				presets.push({
					id: id,
					label: readStr(item, 'label', id),
					description: readStr(item, 'description'),
					isBuiltin: readBool(item, 'builtin', readStr(item, 'source') === 'builtin'),
				});
			}
		}
		return { defaultId: defaultId, presets: presets };
	}

	async setDefaultPreset(id: string): Promise<string> {
		const params: PresetIdParams = { id: id };
		const raw = await this.request('presets.setDefault', params);
		const rec = asRecord(raw);
		return rec !== null ? readStr(rec, 'id', id) : id;
	}

	/** Read saved memory status and editable entries. */
	async fetchMemory(): Promise<DaemonMemoryBundle> {
		const empty: EmptyRpcParams = {};
		let backend = '';
		try {
			const stRaw = await this.request('memory.status', empty);
			const stRec = asRecord(stRaw);
			if (stRec !== null) {
				backend = readStr(stRec, 'backend', readStr(stRec, 'id'));
			}
		} catch (_e) {
			backend = '';
		}
		const raw = await this.request('memory.entries', empty);
		const rec = asRecord(raw);
		const entries: DaemonMemoryEntryItem[] = [];
		if (rec !== null && Array.isArray(rec['entries'])) {
			for (const row of rec['entries'] as Object[]) {
				const item = asRecord(row);
				if (item === null) {
					continue;
				}
				const id = readStr(item, 'id');
				const text = readStr(item, 'text', readStr(item, 'content'));
				if (id === '' || text === '') {
					continue;
				}
				entries.push({
					id: id,
					text: text,
					scope: readStr(item, 'scope'),
					pinned: readBool(item, 'pinned'),
				});
			}
		}
		return {
			supported: rec !== null ? readBool(rec, 'supported', false) : false,
			backend: backend,
			entries: entries,
		};
	}

	async editMemoryEntry(op: string, id: string, text?: string): Promise<void> {
		const params: MemoryEditParams = text !== undefined
			? { op: op, id: id, text: text }
			: { op: op, id: id };
		await this.request('memory.entryEdit', params);
	}

	async clearMemory(globalOnly: boolean = false): Promise<void> {
		const params: MemoryClearParams = globalOnly ? { scope: 'global' } : {};
		await this.request('memory.clear', params);
	}

	/** Read installed plugin management packages (`plugins.packages`). */
	async fetchPluginPackages(): Promise<DaemonPluginPackageItem[]> {
		const empty: EmptyRpcParams = {};
		const raw = await this.request('plugins.packages', empty);
		const rec = asRecord(raw);
		const out: DaemonPluginPackageItem[] = [];
		if (rec !== null && Array.isArray(rec['plugins'])) {
			for (const row of rec['plugins'] as Object[]) {
				const item = asRecord(row);
				if (item === null) {
					continue;
				}
				const name = readStr(item, 'name', readStr(item, 'id'));
				if (name === '') {
					continue;
				}
				out.push({
					name: name,
					version: readStr(item, 'version'),
					enabled: readBool(item, 'enabled', true),
					description: readStr(item, 'description'),
				});
			}
		}
		return out;
	}

	async setPluginEnabled(name: string, enabled: boolean): Promise<void> {
		const params: PluginEnabledParams = { name: name, enabled: enabled };
		await this.request('plugins.setEnabled', params);
	}

	/** Read connector catalog rows (`connectors.catalog.list`). */
	async fetchConnectors(): Promise<DaemonConnectorItem[]> {
		const empty: EmptyRpcParams = {};
		const raw = await this.request('connectors.catalog.list', empty);
		const rec = asRecord(raw);
		const out: DaemonConnectorItem[] = [];
		if (rec !== null && Array.isArray(rec['connectors'])) {
			for (const row of rec['connectors'] as Object[]) {
				const item = asRecord(row);
				if (item === null) {
					continue;
				}
				const id = readStr(item, 'id');
				if (id === '') {
					continue;
				}
				out.push({
					id: id,
					name: readStr(item, 'name', id),
					description: readStr(item, 'description'),
					kind: readStr(item, 'kind', 'mcp'),
					enabled: readBool(item, 'enabled', false),
					readOnly: readBool(item, 'readOnly', false),
					status: readStr(item, 'status', 'disconnected'),
					tokenSet: readBool(item, 'tokenSet', false),
				});
			}
		}
		return out;
	}

	async setConnectorEnabled(id: string, enabled: boolean): Promise<DaemonConnectorToggleResult> {
		const params: ConnectorEnabledParams = { id: id, enabled: enabled };
		const rec = asRecord(await this.request('connectors.setEnabled', params));
		return {
			ok: rec !== null ? readBool(rec, 'ok', true) : true,
			needsAuth: rec !== null ? readBool(rec, 'needsAuth', false) : false,
			needsTokenConfig: rec !== null ? readBool(rec, 'needsTokenConfig', false) : false,
			needsApproval: rec !== null ? readBool(rec, 'needsApproval', false) : false,
			status: rec !== null ? readStr(rec, 'status') : '',
		};
	}

	async setConnectorReadOnly(id: string, readOnly: boolean): Promise<void> {
		const params: ConnectorReadOnlyParams = { id: id, readOnly: readOnly };
		await this.request('connectors.setReadOnly', params);
	}

	/** Read configured & discovered MCP servers (`mcp.servers.list`). */
	async fetchMcpServers(): Promise<DaemonMcpServerItem[]> {
		const empty: EmptyRpcParams = {};
		const raw = await this.request('mcp.servers.list', empty);
		const rec = asRecord(raw);
		const out: DaemonMcpServerItem[] = [];
		if (rec !== null && Array.isArray(rec['servers'])) {
			for (const row of rec['servers'] as Object[]) {
				const item = asRecord(row);
				if (item === null) {
					continue;
				}
				const name = readStr(item, 'name');
				if (name === '') {
					continue;
				}
				out.push({
					name: name,
					transport: readStr(item, 'transport', 'http'),
					target: readStr(item, 'target'),
					source: readStr(item, 'source'),
				});
			}
		}
		return out;
	}

	async probeMcpServer(name: string): Promise<DaemonMcpProbeResult> {
		const params: McpServerNameParams = { name: name };
		const raw = await this.request('mcp.servers.probe', params, 15000);
		const rec = asRecord(raw);
		if (rec === null) {
			return { ok: false, message: 'Empty response', toolCount: 0 };
		}
		const ok = readBool(rec, 'ok', false);
		let toolCount = 0;
		if (Array.isArray(rec['toolNames'])) {
			toolCount = (rec['toolNames'] as Object[]).length;
		} else if (Array.isArray(rec['tools'])) {
			toolCount = (rec['tools'] as Object[]).length;
		} else {
			toolCount = readNum(rec, 'toolCount', 0);
		}
		const msg = ok
			? `${toolCount} tools`
			: readStr(rec, 'error', readStr(rec, 'message', 'Probe failed'));
		return { ok: ok, message: msg, toolCount: toolCount };
	}

	async removeMcpServer(name: string): Promise<void> {
		const params: McpServerNameParams = { name: name };
		await this.request('mcp.servers.remove', params);
	}
}
