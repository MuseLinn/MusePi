import type { AuthStorage, DisabledCredentialSummary, UsageReport } from "@musepi/pi-ai";
import {
	collectStoredAccounts,
	collectUnreportedAccounts,
	computeReloginDeadlines,
	isActionableDisable,
	selectReportableAccounts,
} from "../usage-shared";
import type { DaemonService } from "./types";
import {
	DAY_MS,
	groupRows,
	heatmapRows,
	hourKeyOf,
	mondayOf,
	presetRange,
	spanOf,
	spanRange,
	summarizeRows,
	usageLedgerFor,
	type UsageRange,
} from "./usage-ledger";

/**
 * UsageService — 订阅用量面板（L2 宿主服务，P1 首批抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `usage.reports`（可选 sessionId；TUI /usage parity）。
 * - 输出：用量报告池 + 面板 gap 上下文（未上报账户/禁用凭据墓碑/
 *   re-login 期限）+ 可选 activeAccount（仅会话路径）。
 * - 生命周期：无状态，无 start/stop 副作用；凭据再校验为 best-effort，
 *   不向上抛。
 *
 * 从 server.ts 巨型 switch 的 `usage.reports` case 原样搬移
 * （P1 纪律：纯搬移不改行为，docs/review/0.5.0-m2-daemon-host-layering.md §5）。
 * 会话/注册表访问以结构接口注入（host access），保持服务对
 * DaemonSessionHost 无传递依赖、可单测。
 */

/** 活跃会话的用量相关切面（结构类型，避免 import DaemonSessionHost）。 */
export interface UsageLiveSession {
	agentSession: {
		sessionId: string;
		model?: { provider?: string } | undefined;
		fetchUsageReports(): Promise<UsageReport[] | null | undefined>;
		modelRegistry: { authStorage: AuthStorage };
	};
}

export interface UsageRegistryAccess {
	authStorage: AuthStorage;
	getProviderBaseUrl?(provider: string): string | undefined;
}

export interface UsageServiceHostAccess {
	get(sessionId: string): UsageLiveSession | undefined;
	ensureRegistry(): Promise<UsageRegistryAccess | null>;
	ensureOwnerUsageBackfilled?(ledgerPath?: string): Promise<void>;
	/** Optional official-CLI subscription quota reports from LocalAgentsService. */
	localQuotaReports?(opts?: { refresh?: boolean }): Promise<UsageReport[]>;
}

export interface UsageReportsParams {
	sessionId?: string;
	refresh?: boolean;
}

export interface UsageReportsResult {
	reports: UsageReport[];
	unreportedAccounts: ReturnType<typeof collectUnreportedAccounts>;
	disabledCredentials: DisabledCredentialSummary[];
	reloginDeadlines: ReturnType<typeof computeReloginDeadlines>;
	activeAccount?: { provider: string; accountId?: string; email?: string };
}

export interface UsageLedgerParams {
	range?: string;
	from?: string;
	to?: string;
	now?: number;
	/** `usage.modelDetail` only: the full `provider/model-id` ledger key. */
	model?: string;
}

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function resolveUsageRange(params: UsageLedgerParams): { range: UsageRange; now: number } {
	const now = typeof params.now === "number" && Number.isFinite(params.now) ? params.now : Date.now();
	if (params.from !== undefined || params.to !== undefined) {
		if (!params.from || !params.to || !DAY_KEY_PATTERN.test(params.from) || !DAY_KEY_PATTERN.test(params.to)) {
			throw new Error("usage range: from and to must be YYYY-MM-DD day keys");
		}
		return { range: spanRange(params.from, params.to), now };
	}
	const preset = presetRange(params.range ?? "30d");
	if (!preset) throw new Error(`usage range: unknown range "${params.range}"`);
	return { range: preset, now };
}

function tagReportSource(report: UsageReport, source: "builtin" | "local-cli"): UsageReport {
	const meta = report.metadata ?? {};
	if (meta.source === "builtin" || meta.source === "local-cli") return report;
	return { ...report, metadata: { ...meta, source } };
}

function reportDedupeKey(report: UsageReport): string {
	const meta = report.metadata ?? {};
	const source = typeof meta.source === "string" ? meta.source : "builtin";
	const route = typeof meta.route === "string" ? meta.route : "";
	const accountId = typeof meta.accountId === "string" ? meta.accountId : "";
	const email = typeof meta.email === "string" ? meta.email : "";
	const profileId = typeof meta.profileId === "string" ? meta.profileId : "";
	return `${source}\0${report.provider}\0${route}\0${profileId}\0${accountId}\0${email}`;
}

function mergeUsageReports(builtin: UsageReport[], local: UsageReport[]): UsageReport[] {
	const merged: UsageReport[] = [];
	const seen = new Set<string>();
	for (const report of builtin) {
		const tagged = tagReportSource(report, "builtin");
		const key = reportDedupeKey(tagged);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(tagged);
	}
	for (const report of local) {
		const tagged = tagReportSource(report, "local-cli");
		const key = reportDedupeKey(tagged);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(tagged);
	}
	return merged;
}

export class UsageService implements DaemonService {
	readonly key = "usage";
	readonly routes = {
		"usage.reports": "reports",
		"usage.overview": "overview",
		"usage.byOwner": "byOwner",
		"usage.byModel": "byModel",
		"usage.byProvider": "byProvider",
		"usage.modelDetail": "modelDetail",
		"usage.heatmap": "heatmap",
	} as const;

	readonly #host: UsageServiceHostAccess;
	readonly #ledgerPath: string | undefined;
	readonly #now: (() => number) | undefined;

	constructor(host: UsageServiceHostAccess, deps: { ledgerPath?: string; now?: () => number } = {}) {
		this.#host = host;
		this.#ledgerPath = deps.ledgerPath;
		this.#now = deps.now;
	}

	#ledger() {
		return usageLedgerFor(this.#ledgerPath);
	}

	#resolve(params: UsageLedgerParams): { range: UsageRange; now: number } {
		const resolved = resolveUsageRange(params);
		return { range: resolved.range, now: this.#now ? this.#now() : resolved.now };
	}

	async #ensureBackfilled(): Promise<void> {
		try {
			await this.#host.ensureOwnerUsageBackfilled?.(this.#ledgerPath);
		} catch {
			// Backfill is best-effort; never block usage reads.
		}
	}

	/** Hourly-ledger trend for one range: per-bucket sums + span total +
	 *  the previous same-length span's token total (the delta the page
	 *  shows beside the total). */
	async overview(params: UsageLedgerParams = {}) {
		await this.#ensureBackfilled();
		const { range, now } = this.#resolve(params);
		const span = spanOf(range, now);
		const rows = this.#ledger().rows(span.before, span.to);
		return summarizeRows(rows, range, now);
	}

	/** Current-span totals grouped by owner (bot / workbench / room). */
	async byOwner(params: UsageLedgerParams = {}) {
		await this.#ensureBackfilled();
		const { range, now } = this.#resolve(params);
		const span = spanOf(range, now);
		const rows = this.#ledger().rows(span.before, span.to);
		return { range, owners: groupRows(rows, range, now, "owner") };
	}

	/** Current-span totals grouped by provider (#W360 item 3). */
	async byProvider(params: UsageLedgerParams = {}) {
		await this.#ensureBackfilled();
		const { range, now } = this.#resolve(params);
		const span = spanOf(range, now);
		const rows = this.#ledger().rows(span.before, span.to);
		return { range, providers: groupRows(rows, range, now, "provider") };
	}

	/** Current-span totals grouped by model (`provider/model-id`). */
	async byModel(params: UsageLedgerParams = {}) {
		await this.#ensureBackfilled();
		const { range, now } = this.#resolve(params);
		const span = spanOf(range, now);
		const rows = this.#ledger().rows(span.before, span.to);
		return { range, models: groupRows(rows, range, now, "model") };
	}

	/** One model's drill-down over the current span: its bucket series and
	 *  span total (the trend + metrics), plus the same rows grouped by
	 *  owner (the per-bot share) — `byOwner`/`byModel` each collapse the
	 *  other dimension away, so the detail view needs this cross-filter,
	 *  computed from the same ledger rows with the same bucket assignment
	 *  (`summarizeRows`/`groupRows` over the model-filtered rows). */
	async modelDetail(params: UsageLedgerParams = {}) {
		if (!params.model) throw new Error("usage modelDetail: model (provider/model-id) is required");
		await this.#ensureBackfilled();
		const { range, now } = this.#resolve(params);
		const span = spanOf(range, now);
		// Exact ledger key wins; a bare-id suffix match keeps the detail
		// reachable when a caller's provider label is not the ledger's
		// machine id (the dashboard's provider is display-shaped).
		const bare = params.model.includes("/") ? params.model.slice(params.model.lastIndexOf("/") + 1) : params.model;
		const rows = this.#ledger()
			.rows(span.before, span.to)
			.filter(row => row.model === params.model || row.model.slice(row.model.lastIndexOf("/") + 1) === bare);
		const summary = summarizeRows(rows, range, now);
		return {
			range,
			model: params.model,
			total: summary.total,
			buckets: summary.buckets,
			owners: groupRows(rows, range, now, "owner"),
		};
	}

	/** 53 Monday-weeks of daily totals ending at the current week. */
	async heatmap(params: UsageLedgerParams = {}) {
		await this.#ensureBackfilled();
		const now = this.#now ? this.#now() : typeof params.now === "number" ? params.now : Date.now();
		const firstMonday = mondayOf(now) - 52 * 7 * DAY_MS;
		const rows = this.#ledger().rows(hourKeyOf(firstMonday), hourKeyOf(now));
		return { weeks: heatmapRows(rows, now) };
	}

	async reports(params: UsageReportsParams): Promise<UsageReportsResult> {
		const live = params.sessionId ? this.#host.get(params.sessionId) : undefined;
		if (params.sessionId && !live) throw new Error("No active session");
		// TUI /usage parity coverage: the report pool plus every gap the text
		// panel shows — ○ accounts with no usage data, ✗ disabled credential
		// tombstones, ⚠ OAuth re-login deadlines. Attribution and selection are
		// shared with the TUI (daemon/usage-shared.ts) so the two surfaces
		// can't drift apart.
		const gapContext = async (storage: AuthStorage, reports: UsageReport[]) => {
			const accounts = selectReportableAccounts(
				collectStoredAccounts(storage),
				provider => storage.usageProviderFor(provider) !== undefined,
			);
			// Best-effort revalidate (TUI runUsageCommand parity): a
			// just-logged-in credential must not render as a stale duplicate
			// from the disk cache.
			try {
				await storage.revalidateCredentials();
			} catch {
				// Stale identities beat no output.
			}
			let disabledCredentials: DisabledCredentialSummary[] = [];
			try {
				disabledCredentials = (await storage.listDisabledCredentials()).filter(summary =>
					isActionableDisable(summary, accounts),
				);
			} catch {
				// Usage output must not fail because tombstone listing did.
			}
			return {
				unreportedAccounts: collectUnreportedAccounts(reports, accounts),
				disabledCredentials,
				reloginDeadlines: computeReloginDeadlines(accounts, Date.now()),
			};
		};
		const loadLocal = async (): Promise<UsageReport[]> => {
			if (!this.#host.localQuotaReports) return [];
			try {
				return (await this.#host.localQuotaReports({ refresh: params.refresh })) ?? [];
			} catch {
				// Local CLI quota probes are best-effort; never block built-in reports.
				return [];
			}
		};
		if (!live) {
			// Session-less path (empty-state composer): bootstrap the
			// daemon-level registry like models.list / auth.list do and fetch
			// from its auth storage. The antigravity sandbox special-case is
			// session-settings-driven, so it stays on the session path.
			const registry = await this.#host.ensureRegistry();
			if (!registry) {
				const localOnly = await loadLocal();
				if (localOnly.length === 0) throw new Error("No model registry yet");
				return {
					reports: mergeUsageReports([], localOnly),
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
				};
			}
			const [builtinReports, localReports] = await Promise.all([
				registry.authStorage.fetchUsageReports({
					baseUrlResolver: provider => registry.getProviderBaseUrl?.(provider),
				}),
				loadLocal(),
			]);
			const builtin = builtinReports ?? [];
			const gaps = await gapContext(registry.authStorage, builtin);
			return { reports: mergeUsageReports(builtin, localReports), ...gaps };
		}
		const [builtinReports, localReports] = await Promise.all([live.agentSession.fetchUsageReports(), loadLocal()]);
		const builtin = builtinReports ?? [];
		const gaps = await gapContext(live.agentSession.modelRegistry.authStorage, builtin);
		// TUI /usage parity: resolve the credential this session is actually
		// using so the GUI can mark the active account (●) the way the TUI
		// panel does.
		const provider = live.agentSession.model?.provider;
		let activeAccount: UsageReportsResult["activeAccount"];
		if (provider) {
			const identity = live.agentSession.modelRegistry.authStorage.getOAuthAccountIdentity(
				provider,
				live.agentSession.sessionId,
			);
			if (identity) {
				activeAccount = {
					provider,
					...(identity.accountId ? { accountId: identity.accountId } : {}),
					...(identity.email ? { email: identity.email } : {}),
				};
			}
		}
		return {
			reports: mergeUsageReports(builtin, localReports),
			...gaps,
			...(activeAccount ? { activeAccount } : {}),
		};
	}
}
