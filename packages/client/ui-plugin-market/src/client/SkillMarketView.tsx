import type { RpcClient } from "@musepi/client-core";
import {
	isTopModal,
	Markdown,
	SearchField,
	Segmented,
	t,
	type TranslationKey,
	useModalFocus,
} from "@musepi/client-core";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import { pickDirectory } from "@musepi/client-core/src/lib/electron";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	type InstalledMarketIndex,
	type InstalledMarketLike,
	marketEntryInstalled,
	rememberSkillMarketIcons,
} from "@musepi/client-core/src/lib/skill-market";
import { Card, GuiSelect, Icon, ScrollFloatingHeader } from "@musepi/client-ui-primitives";
import { formatBytes } from "@musepi/pi-utils/format";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * 技能市场 · 发现 (capability center → 技能 tab, 设计稿 frame 01).
 *
 * Reads the remote catalog through the four `skills.marketplace.*` RPCs —
 * SkillHub is the primary source (icons, stars, downloads, categories) and
 * skills.sh contributes search hits with a GitHub `installUrl` each. Card
 * actions route by what the entry carries:
 *
 *   - skills.sh entry (installUrl present) → one click runs
 *     `skills.install {url}` straight from the card;
 *   - SkillHub entry (no git source exposed) → opens the add dialog
 *     prefilled with the catalog homepage so the user confirms/edits the
 *     source before installing.
 *
 * Nothing here needs a registry entry, which is why this view is NOT
 * `MarketplaceGrid` (that one serves user-added *plugin* sources and
 * renders empty until a user registers one).
 *
 * Failure model: a dead catalog surfaces as a non-blocking banner; the
 * surviving half still renders. See `skills/marketplace-client.ts`.
 */

interface SkillEntry {
	id: string;
	source: "skillhub" | "skills.sh";
	slug: string;
	name: string;
	description: string;
	descriptionZh?: string;
	author?: string;
	category?: string;
	iconUrl?: string;
	stars?: number;
	downloads?: number;
	installs?: number;
	version?: string;
	homepage?: string;
	verified?: boolean;
	installUrl?: string;
	/** skills.sh: publisher repo (`owner/repo`); slug is the repo-relative folder. */
	repo?: string;
}

interface SkillCategory {
	key: string;
	name: string;
	nameEn?: string;
}

interface MarketPage {
	entries: SkillEntry[];
	total: number;
	liveSources: string[];
	failures: string[];
}

type SourceFilter = "all" | "skillhub" | "skills.sh";
type SortKey = "downloads" | "stars" | "installs";

/** 安装状态机（daemon M2-2.2）暴露给 GUI 的状态集合。 */
type InstallEventState =
	"inspecting" | "downloading" | "verifying" | "awaiting-approval" | "installing" | "done" | "failed" | "cancelled";

/** 本视图一次只跟一个安装（卡片角标锁）。状态经 marketplace.install.state
 *  事件推进，install RPC 只拿 installId（daemon 15s RPC 超时装不下大包）。 */
interface ActiveInstall {
	/** 卡片锁定 id（catalog entry id）。 */
	id: string;
	/** daemon 状态机记录 id（cancel/approve 的钥匙）。 */
	installId: string;
	entry: SkillEntry;
	state: InstallEventState;
	kind?: string;
	message?: string;
	scripts?: string[];
}

const INSTALL_STATE_LABEL_KEYS: Record<Exclude<InstallEventState, "done" | "failed" | "cancelled">, TranslationKey> = {
	inspecting: "general.skillMarketInstallState",
	downloading: "general.skillMarketInstallStateDownloading",
	verifying: "general.skillMarketInstallStateVerifying",
	installing: "general.skillMarketInstallStateInstalling",
	"awaiting-approval": "general.skillMarketInstallStateAwaitingApproval",
};

const PAGE_SIZE = 16;
const FEATURED_SIZE = 4;
const SKILLS_SH_QUICK_QUERIES = ["react", "nextjs", "testing", "ui", "supabase", "lark"] as const;
const MAX_TOOLTIP_CHARS = 160;

/** Normalize whitespace and cap native `title` tooltips so multi-kilobyte
 *  catalog descriptions never expand into viewport-height OS popups. */
export function clampTooltipText(raw: string, maxChars = MAX_TOOLTIP_CHARS): string {
	const normalized = raw.replace(/\s+/g, " ").trim();
	if (!normalized || maxChars <= 0) return "";
	const chars = Array.from(normalized);
	if (chars.length <= maxChars) return normalized;
	return `${chars.slice(0, maxChars).join("").trimEnd()}…`;
}

function safeExternalUrl(raw?: string): string | null {
	if (!raw) return null;
	try {
		const parsed = new URL(raw.trim());
		return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
	} catch {
		return null;
	}
}

function urlHostname(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

type AuditTone = "safe" | "warn" | "danger" | "neutral";

function classifyAuditTone(status?: string, statusText?: string): AuditTone {
	const text = `${status ?? ""} ${statusText ?? ""}`.trim().toLowerCase();
	if (!text) return "neutral";
	if (/(?:critical|malicious|danger|unsafe|blocked|high[\s_-]?risk|高危|恶意|危险|阻断)/.test(text)) {
		return "danger";
	}
	if (/(?:no[\s_-]?risk|risk[\s_-]?free|无风险|安全|passed|clean|safe|\bok\b|通过|未发现)/.test(text)) {
		return "safe";
	}
	if (/(?:warn|medium|suspicious|risk|注意|可疑|中危|风险)/.test(text)) {
		return "warn";
	}
	return "neutral";
}

/** Compact 1,284-style number for the result-count line. */
function fmtCount(n: number): string {
	if (!Number.isFinite(n)) return "0";
	return n.toLocaleString("en-US");
}

/** §5u 弹层契约（SkillDrawer 同款）：Escape 在 document 捕获阶段接管、
 *  打开时焦点进弹窗、关闭时还原；关闭先播 140ms 退场动画，180ms 定时器
 *  再通知父级卸载（prefers-reduced-motion 立即关）。返回的 ref 挂弹窗
 *  容器（tabIndex=-1 收焦点）。 */
function useDialogLifecycle(onClose: () => void): {
	closing: boolean;
	dialogRef: React.RefObject<HTMLDivElement | null>;
	requestClose(): void;
} {
	const [closing, setClosing] = useState(false);
	const dialogRef = useRef<HTMLDivElement | null>(null);
	const closingRef = useRef(false);
	const timerRef = useRef<number | null>(null);

	const requestClose = useCallback((): void => {
		if (closingRef.current) return;
		closingRef.current = true;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			onClose();
			return;
		}
		setClosing(true);
		timerRef.current = window.setTimeout(onClose, 180);
	}, [onClose]);

	useEffect(() => {
		const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const onKey = (e: KeyboardEvent): void => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				requestClose();
			}
		};
		document.addEventListener("keydown", onKey, true);
		const raf = requestAnimationFrame(() => dialogRef.current?.focus());
		return () => {
			document.removeEventListener("keydown", onKey, true);
			cancelAnimationFrame(raf);
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
			prevActive?.focus();
		};
	}, [requestClose]);

	return { closing, dialogRef, requestClose };
}

export function SkillMarketView({ rpc, onInstalled }: { rpc: RpcClient | null; onInstalled?(): void }): ReactNode {
	const [source, setSource] = useState<SourceFilter>("all");
	const [category, setCategory] = useState<string>("");
	const [sortBy, setSortBy] = useState<SortKey>("downloads");
	const [keyword, setKeyword] = useState("");
	const [page, setPage] = useState(1);
	// null = 关闭;对象 = 打开对话框并预填(卡片带入目录来源,裸按钮空表)。
	const [addPrefill, setAddPrefill] = useState<{ url?: string; name?: string } | null>(null);
	// 卡片点击预览（信息先览，再决定安装）——与 addPrefill 互斥的两层弹窗。
	const [previewEntry, setPreviewEntry] = useState<SkillEntry | null>(null);
	// 已安装判定与已安装图标回退共享同一份小写名集合 + 市场图标缓存
	// （lib/skill-market）：name/slug 双键判定，装完即翻「已安装」。
	const [installedNames, setInstalledNames] = useState<ReadonlySet<string>>(new Set());
	// 来源身份：两目录同名时只让“实际安装的那个来源”显示已安装。
	const [installedMarkets, setInstalledMarkets] = useState<InstalledMarketIndex>(new Map());

	const { confirm } = useConfirm();

	const [pageData, setPageData] = useState<MarketPage | null>(null);
	const [featured, setFeatured] = useState<SkillEntry[]>([]);
	const [categories, setCategories] = useState<SkillCategory[]>([]);
	const [loading, setLoading] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	// 底部状态栏 (设计稿 01): 已启用 / 已停用 / 来源市场数;installedNames
	// 同时驱动卡片上的「已安装」态 —— 装完即回读,不用等重新挂载。
	const [installed, setInstalled] = useState({ enabled: 0, disabled: 0 });
	// 一键安装的状态机句柄：busy 锁卡片 + 事件推进 state（M2-2.2）。
	// notice 是顶部非阻塞提示条(成功 2.5s 自动消退,失败驻留到下一次操作),
	// actions 是提示条内的按钮（重试/批准脚本等）。
	const [active, setActive] = useState<ActiveInstall | null>(null);
	const [notice, setNotice] = useState<{
		ok: boolean;
		text: string;
		actions?: { label: string; onClick(): void }[];
	} | null>(null);
	const busyId = active?.id ?? null;
	// 换一批 rotates the featured window: the daemon returns a ranked list
	// and the UI shows FEATURED_SIZE of it starting at this offset.
	const [featuredOffset, setFeaturedOffset] = useState(0);

	const refreshInstalled = useCallback((): void => {
		if (!rpc) return;
		void rpc
			.request<{
				skills: { name?: string; ignored?: boolean; market?: { source: string; slug?: string } }[];
			}>("skills.list", {})
			.then(res => {
				const rows = res?.skills ?? [];
				setInstalled({
					enabled: rows.filter(s => !s.ignored).length,
					disabled: rows.filter(s => s.ignored).length,
				});
				setInstalledNames(new Set(rows.map(s => (s.name ?? "").toLowerCase()).filter(Boolean)));
				const markets = new Map<string, InstalledMarketLike>();
				for (const row of rows) {
					const source = row.market?.source;
					if (source !== "skillhub" && source !== "skills.sh" && source !== "git") continue;
					const record: InstalledMarketLike = {
						source,
						...(row.market?.slug ? { slug: row.market.slug } : {}),
					};
					if (row.name) markets.set(row.name.toLowerCase(), record);
					if (row.market?.slug) markets.set(row.market.slug.toLowerCase(), record);
				}
				setInstalledMarkets(markets);
			})
			.catch(() => {});
	}, [rpc]);

	const isInstalled = useCallback(
		(entry: SkillEntry): boolean => marketEntryInstalled(entry, installedNames, installedMarkets),
		[installedNames, installedMarkets],
	);

	// 成功提示自动消退;失败提示驻留(用户需要读完原因)。
	useEffect(() => {
		if (!notice?.ok) return;
		const id = window.setTimeout(() => setNotice(null), 2500);
		return () => window.clearTimeout(id);
	}, [notice]);

	// Categories + featured load once; they are catalog-level, not query-level.
	useEffect(() => {
		refreshInstalled();
	}, [refreshInstalled]);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<{ categories: SkillCategory[] }>("skills.marketplace.categories", {})
			.then(res => alive && setCategories(res?.categories ?? []))
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<{ entries: SkillEntry[] }>("skills.marketplace.featured", { pageSize: FEATURED_SIZE * 4 })
			.then(res => {
				if (!alive) return;
				rememberSkillMarketIcons(res?.entries ?? []);
				setFeatured(res?.entries ?? []);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	// The grid query. Any filter change resets paging to 1 — keeping the old
	// page would silently show an out-of-range (empty) window.
	const effectiveSort: SortKey = source === "skills.sh" ? "installs" : sortBy;
	const load = useCallback((): void => {
		if (!rpc) return;
		if (source === "skills.sh" && keyword.trim().length < 2) {
			setPageData({ entries: [], total: 0, liveSources: [], failures: [] });
			setLoadError(null);
			setLoading(false);
			return;
		}
		setLoading(true);
		void rpc
			.request<MarketPage>("skills.marketplace.query", {
				keyword: keyword.trim() || undefined,
				category: source === "skills.sh" ? undefined : category || undefined,
				sources: source === "all" ? undefined : [source],
				sortBy: effectiveSort,
				pageSize: PAGE_SIZE,
				page,
			})
			.then(res => {
				rememberSkillMarketIcons(res?.entries ?? []);
				setPageData(res ?? null);
				setLoadError(null);
			})
			.catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
			.finally(() => setLoading(false));
	}, [rpc, keyword, category, source, effectiveSort, page]);

	useEffect(() => {
		// Debounce the keyword so typing does not fire one RPC per keystroke.
		const id = setTimeout(load, 250);
		return () => clearTimeout(id);
	}, [load]);

	const isSkillsShIdle = source === "skills.sh" && keyword.trim().length < 2;
	const showFeatured = source !== "skills.sh" && !keyword.trim() && !category;
	const shownFeatured = useMemo(
		() => (showFeatured ? featured.slice(featuredOffset, featuredOffset + FEATURED_SIZE) : []),
		[showFeatured, featured, featuredOffset],
	);
	const featuredIds = useMemo(() => new Set(shownFeatured.map(entry => entry.id)), [shownFeatured]);
	const entries = useMemo(() => {
		const raw = pageData?.entries ?? [];
		if (!showFeatured || featuredIds.size === 0 || page !== 1) return raw;
		return raw.filter(entry => !featuredIds.has(entry.id));
	}, [pageData, showFeatured, featuredIds, page]);
	const total = pageData?.total ?? 0;
	const failures = useMemo(() => {
		const all = [...(pageData?.failures ?? [])];
		return all.length > 0 ? all.join(" · ") : null;
	}, [pageData]);
	const hasMore = page * PAGE_SIZE < total;
	const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

	/**
	 * 一键安装 —— 走 `skills.marketplace.install` 的状态机路由：RPC 立即
	 * 返回 installId，进度经 marketplace.install.state 事件推进（下面的
	 * 订阅）——旧的一次性动作在 15s RPC 超时下装不完大包，也看不见失败
	 * 语义（断网/取消/脚本拦截）。装完回读 skills.list，卡片就地翻
	 * 「已安装」，父级同步「我安装的 N」计数。
	 */
	const installEntry = useCallback(
		async (entry: SkillEntry): Promise<void> => {
			if (!rpc || busyId) return;
			// 已安装的前置拦截：角标已翻绿✓，这里再挡一次竞态双击。
			if (marketEntryInstalled(entry, installedNames, installedMarkets)) return;
			// The same name installed from another source: overwrite is a real
			// replacement, so ask before discarding the current folder.
			const nameTaken = marketEntryInstalled(entry, installedNames);
			if (nameTaken) {
				const ok = await confirm(
					t("general.skillMarketReplaceConfirm", { name: entry.name }),
					t("general.skillMarketInstall"),
					{ destructive: true },
				);
				if (!ok) return;
			}
			if (entry.source === "skills.sh" && !entry.repo) {
				setNotice({
					ok: false,
					text: t("general.skillMarketInstallFailedWithName", { name: entry.name, msg: "no repo" }),
				});
				return;
			}
			setNotice(null);
			void rpc
				.request<{ ok: boolean; installId: string }>("skills.marketplace.install", {
					source: entry.source,
					slug: entry.slug,
					...(entry.repo ? { repo: entry.repo } : {}),
					// Recorded in the provenance sidecar so the update check has
					// something to compare for SkillHub installs.
					...(entry.version ? { version: entry.version } : {}),
					...(nameTaken ? { overwrite: true } : {}),
				})
				.then(res => {
					setActive({
						id: entry.id,
						installId: res?.installId ?? "",
						entry,
						state: "inspecting",
					});
				})
				.catch((e: unknown) => {
					const msg = e instanceof Error ? e.message : String(e);
					setNotice({ ok: false, text: t("general.skillMarketInstallFailedWithName", { name: entry.name, msg }) });
				});
		},
		[rpc, busyId, installedNames, installedMarkets, confirm],
	);

	// 订阅 daemon 全局事件：只认本视图发起的那笔安装（installId 对账）。
	useEffect(() => {
		if (!rpc) return;
		const unlisten = onDaemonEvent(rpc, "marketplace.install.state", event => {
			const payload = event.payload as
				| {
						type?: string;
						installId?: string;
						state?: InstallEventState;
						kind?: string;
						message?: string;
						scripts?: string[];
				  }
				| undefined;
			if (!payload?.installId) return;
			setActive(prev =>
				prev && prev.installId === payload.installId
					? {
							...prev,
							state: payload.state ?? prev.state,
							kind: payload.kind,
							message: payload.message,
							scripts: payload.scripts,
						}
					: prev,
			);
		});
		return unlisten;
	}, [rpc]);

	// 状态机终态处理：done/cancelled/failed 都收敛回空闲（卡片解锁），
	// 失败驻留语义文案 + 重试；done 走既有回读三连。
	useEffect(() => {
		if (!active) return;
		if (active.state === "done") {
			setNotice({ ok: true, text: t("tools.skillInstalledWithName", { name: active.entry.name }) });
			setActive(null);
			refreshInstalled();
			onInstalled?.();
			return;
		}
		if (active.state === "cancelled") {
			setNotice({ ok: true, text: t("general.skillMarketInstallCancelled", { name: active.entry.name }) });
			setActive(null);
			return;
		}
		if (active.state === "failed") {
			if (active.kind === "conflict") {
				// 重复安装同一技能：语义态而非错误 —— 卡片就地翻「已安装」
				// （daemon 已落盘，回读让角标/底部计数立即对齐），不报错误条。
				setNotice({
					ok: true,
					text: t("general.skillMarketAlreadyInstalledWithName", { name: active.entry.name }),
				});
				setActive(null);
				refreshInstalled();
				onInstalled?.();
				return;
			}
			const text =
				active.kind === "network"
					? t("general.skillMarketInstallFailed", { msg: active.message ?? "" })
					: active.kind === "script-declined"
						? t("general.skillMarketInstallFailedScriptDeclined")
						: t("general.skillMarketInstallFailedWithName", {
								name: active.entry.name,
								msg: active.message ?? active.kind ?? "",
							});
			const entry = active.entry;
			setNotice({
				ok: false,
				text,
				actions: [{ label: t("general.skillMarketInstallRetry"), onClick: () => installEntry(entry) }],
			});
			setActive(null);
		}
	}, [active, refreshInstalled, onInstalled, installEntry]);

	const cancelInstall = useCallback((): void => {
		if (!rpc || !active) return;
		void rpc.request("skills.marketplace.cancel", { installId: active.installId }).catch(() => {});
	}, [rpc, active]);

	const approveInstall = useCallback(
		(ok: boolean): void => {
			if (!rpc || !active) return;
			void rpc.request("skills.marketplace.approve", { installId: active.installId, approve: ok }).catch(() => {});
		},
		[rpc, active],
	);

	return (
		<div className="gui-skill-market">
			{/* 工具行 (设计稿 01):搜索 → 全部来源下拉 → 热门优先下拉 → + 添加技能 */}
			<ScrollFloatingHeader>
				<div className="gui-skill-market-bar">
					<SearchField
						className="gui-skill-market-search"
						value={keyword}
						onChange={value => {
							setKeyword(value);
							setPage(1);
						}}
						placeholder={t("general.skillMarketSearch")}
					/>
					{/* Frosted GuiSelect (规范下拉): replaces the native <select>. */}
					<GuiSelect<SourceFilter>
						value={source}
						onChange={v => {
							setSource(v);
							setPage(1);
						}}
						ariaLabel={t("general.skillMarketSource")}
						options={[
							{ value: "all", label: t("general.skillMarketSourceAll") },
							{ value: "skillhub", label: t("general.skillMarketSourceSkillhub") },
							{ value: "skills.sh", label: t("general.skillMarketSourceSkills") },
						]}
					/>
					<GuiSelect<SortKey>
						value={effectiveSort}
						onChange={v => {
							setSortBy(v);
							setPage(1);
						}}
						disabled={source === "skills.sh"}
						ariaLabel={t("general.skillMarketSort")}
						options={
							source === "skills.sh"
								? [{ value: "installs", label: t("general.skillMarketSortInstalls") }]
								: [
										{ value: "downloads", label: t("general.skillMarketSortDownloads") },
										{ value: "stars", label: t("general.skillMarketSortStars") },
										{ value: "installs", label: t("general.skillMarketSortInstalls") },
									]
						}
					/>
					<button type="button" className="gui-skill-market-add" onClick={() => setAddPrefill({})}>
						<Icon name="add" className="h-3.5 w-3.5 shrink-0" />
						{t("general.addSkill")}
					</button>
				</div>
			</ScrollFloatingHeader>

			{failures ? (
				<div className="gui-skill-market-warn">{t("general.skillMarketOffline", { msg: failures })}</div>
			) : null}
			{loadError ? <div className="gui-skill-market-warn">{loadError}</div> : null}
			{notice && (
				<div
					className={`gui-skill-market-note${notice.ok ? " gui-skill-market-note--ok" : " gui-skill-market-note--err"}`}
				>
					{notice.text}
					{notice.actions?.map(a => (
						<button key={a.label} type="button" className="gui-skill-market-page" onClick={a.onClick}>
							{a.label}
						</button>
					))}
				</div>
			)}
			{active && active.state !== "failed" && active.state !== "done" && active.state !== "cancelled" ? (
				<div className="gui-skill-market-note">
					{active.state === "awaiting-approval" ? (
						<>
							{t("general.skillMarketInstallScripts", { count: String(active.scripts?.length ?? 0) })}{" "}
							<button type="button" className="gui-skill-market-page" onClick={() => approveInstall(true)}>
								{t("general.skillMarketInstallApprove")}
							</button>{" "}
							<button type="button" className="gui-skill-market-page" onClick={() => approveInstall(false)}>
								{t("general.skillMarketInstallDecline")}
							</button>{" "}
							<button type="button" className="gui-skill-market-page" onClick={cancelInstall}>
								{t("general.skillMarketInstallCancel")}
							</button>
						</>
					) : (
						<>
							{t("general.skillMarketInstallProgress", {
								name: active.entry.name,
								state: t(INSTALL_STATE_LABEL_KEYS[active.state]),
							})}{" "}
							<button type="button" className="gui-skill-market-page" onClick={cancelInstall}>
								{t("general.skillMarketInstallCancel")}
							</button>
						</>
					)}
				</div>
			) : null}

			{shownFeatured.length > 0 ? (
				<section className="gui-skill-market-section">
					<div className="gui-skill-market-section-h">
						<Icon name="sparkling" className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
						<span className="gui-skill-market-section-title">{t("general.skillMarketFeatured")}</span>
						<button
							type="button"
							className="gui-skill-market-link"
							onClick={() => setFeaturedOffset(o => (o + FEATURED_SIZE) % Math.max(featured.length, 1))}
						>
							{t("general.skillMarketShuffle")}
						</button>
					</div>
					<div className="gui-skill-market-featured">
						{shownFeatured.map(e => (
							<FeaturedCard
								key={e.id}
								entry={e}
								installed={isInstalled(e)}
								busy={busyId === e.id}
								onInstall={() => installEntry(e)}
								onCancel={cancelInstall}
								onOpen={() => setPreviewEntry(e)}
							/>
						))}
					</div>
				</section>
			) : null}

			<section className={`gui-skill-market-section${isSkillsShIdle ? " gui-skill-market-section--grow" : ""}`}>
				<div className="gui-skill-market-section-h">
					<span className="gui-skill-market-section-title">
						{isSkillsShIdle ? t("general.skillMarketSourceSkills") : t("general.skillMarketRecommended")}
					</span>
					<span className="gui-skill-market-count">
						{isSkillsShIdle
							? t("general.skillMarketSearchOnlyBadge")
							: t("general.skillMarketSummary", {
									sources: String(pageData?.liveSources?.length ?? 0),
									total: fmtCount(total),
								})}
					</span>
				</div>
				{source !== "skills.sh" && (
					<div className="gui-skill-market-chips">
						<button
							type="button"
							className={`gui-skill-market-chip${category === "" ? " gui-skill-market-chip--on" : ""}`}
							onClick={() => {
								setCategory("");
								setPage(1);
							}}
						>
							{t("general.skillMarketAllCategories")}
						</button>
						{categories.map(c => (
							<button
								key={c.key}
								type="button"
								className={`gui-skill-market-chip${category === c.key ? " gui-skill-market-chip--on" : ""}`}
								onClick={() => {
									setCategory(c.key);
									setPage(1);
								}}
							>
								{c.name}
							</button>
						))}
					</div>
				)}
				{entries.length === 0 && !loading ? (
					isSkillsShIdle ? (
						<div className="gui-skill-market-search-empty">
							<span className="gui-skill-market-search-empty-icon" aria-hidden="true">
								<Icon name="search" className="h-5 w-5" />
							</span>
							<p className="gui-skill-market-search-empty-hint">{t("general.skillMarketSearchSkillsMin")}</p>
							<div className="gui-skill-market-search-empty-quick">
								<span className="gui-skill-market-search-empty-label">
									{t("general.skillMarketSearchSkillsQuick")}
								</span>
								<div className="gui-skill-market-search-empty-chips">
									{SKILLS_SH_QUICK_QUERIES.map(q => (
										<button
											key={q}
											type="button"
											className="gui-skill-market-chip"
											onClick={() => {
												setKeyword(q);
												setPage(1);
											}}
										>
											{q}
										</button>
									))}
								</div>
							</div>
						</div>
					) : (
						<div className="gui-skill-market-note">{t("general.skillMarketEmpty")}</div>
					)
				) : (
					<div className="gui-skill-market-grid">
						{entries.map(e => (
							<SkillCard
								key={e.id}
								entry={e}
								installed={isInstalled(e)}
								busy={busyId === e.id}
								onInstall={() => installEntry(e)}
								onCancel={cancelInstall}
								onOpen={() => setPreviewEntry(e)}
							/>
						))}
					</div>
				)}
				{maxPage > 1 ? (
					<div className="gui-skill-market-pager">
						<button
							type="button"
							className="gui-skill-market-page"
							disabled={page <= 1}
							onClick={() => setPage(p => Math.max(1, p - 1))}
						>
							{t("general.prevPage")}
						</button>
						<span className="gui-skill-market-page-n">
							{page} / {maxPage}
						</span>
						<button
							type="button"
							className="gui-skill-market-page"
							disabled={!hasMore}
							onClick={() => setPage(p => p + 1)}
						>
							{t("general.nextPage")}
						</button>
					</div>
				) : null}
			</section>

			{/* 底部状态栏 (设计稿 01):已启用 N · 已停用 M · 来源 K 个市场 */}
			<div className="gui-skill-market-status">
				{isSkillsShIdle
					? t("general.skillMarketStatusNoSource", {
							enabled: String(installed.enabled),
							disabled: String(installed.disabled),
						})
					: t("general.skillMarketStatus", {
							enabled: String(installed.enabled),
							disabled: String(installed.disabled),
							sources: String(pageData?.liveSources?.length ?? 0),
						})}
			</div>

			{addPrefill ? (
				<AddSkillDialog
					rpc={rpc}
					initialUrl={addPrefill.url ?? ""}
					initialName={addPrefill.name ?? ""}
					onClose={() => setAddPrefill(null)}
					onDone={name => {
						setNotice({ ok: true, text: t("tools.skillInstalledWithName", { name }) });
						refreshInstalled();
						onInstalled?.();
					}}
				/>
			) : null}
			{previewEntry ? (
				<SkillPreviewDialog
					rpc={rpc}
					entry={previewEntry}
					installed={isInstalled(previewEntry)}
					busy={busyId === previewEntry.id}
					onInstall={() => installEntry(previewEntry)}
					onClose={() => setPreviewEntry(null)}
				/>
			) : null}
		</div>
	);
}

/** Colored initial tile: the catalogs ship icons for some skills only, and a
 *  missing remote image must not leave an empty hole in the card.
 *  `size` 只有抽屉头部用到（40px，与「我安装的」技能详情同尺寸）。 */
function SkillGlyph({ entry, size }: { entry: SkillEntry; size?: number }): ReactNode {
	const [broken, setBroken] = useState(false);
	const box = size ? { width: size, height: size } : undefined;
	if (entry.iconUrl && !broken) {
		return (
			<img
				className={`gui-skill-market-glyph${size ? " gui-skill-market-glyph--lg" : ""}`}
				src={entry.iconUrl}
				alt=""
				loading="lazy"
				style={box}
				onError={() => setBroken(true)}
			/>
		);
	}
	const hue = (entry.slug.charCodeAt(0) * 37) % 360;
	return (
		<span
			className={`gui-skill-market-glyph gui-skill-market-glyph--fallback${size ? " gui-skill-market-glyph--lg" : ""}`}
			style={{ background: `oklch(0.28 0.06 ${hue})`, color: `oklch(0.96 0.015 ${hue})`, ...box }}
		>
			{entry.name.slice(0, 1)}
		</span>
	);
}

/**
 * 卡片右上角的动作角标,四个状态互斥:
 *   已安装 → 绿色对勾,不可再点;
 *   安装中 → 转圈,点击发取消(状态机 cancel,半成品由 daemon 清理);
 *   失败后回到可安装;
 *   可安装 → 有 installUrl(skills.sh 带 GitHub 源)一键装,没有
 *   (SkillHub 目录项)打开预填对话框让用户确认来源后再装。
 */
function CardAddButton({
	entry,
	installed,
	busy,
	onInstall,
	onCancel,
	onOpen,
}: {
	entry: SkillEntry;
	installed: boolean;
	busy: boolean;
	onInstall(): void;
	onCancel(): void;
	onOpen(): void;
}): ReactNode {
	if (installed) {
		return (
			<button
				type="button"
				className="gui-skill-market-plus gui-skill-market-plus--done"
				disabled
				title={t("general.skillMarketInstalled")}
			>
				<Icon name="check" className="h-3.5 w-3.5" />
			</button>
		);
	}
	if (busy) {
		return (
			<button
				type="button"
				className="gui-skill-market-plus"
				title={t("general.skillMarketInstallCancel")}
				onClick={ev => {
					ev.stopPropagation();
					onCancel();
				}}
			>
				<Icon name="loader" className="gui-skill-market-plus-spin h-3.5 w-3.5" />
			</button>
		);
	}
	return (
		<button
			type="button"
			className="gui-skill-market-plus"
			title={t("general.addSkill")}
			onClick={ev => {
				// 角标动作不冒泡到卡片主体的预览点击。
				ev.stopPropagation();
				if (entry.installUrl || entry.source) onInstall();
				else onOpen();
			}}
		>
			<Icon name="add" className="h-3.5 w-3.5" />
		</button>
	);
}

function FeaturedCard({
	entry,
	installed,
	busy,
	onInstall,
	onCancel,
	onOpen,
}: {
	entry: SkillEntry;
	installed: boolean;
	busy: boolean;
	onInstall(): void;
	onCancel(): void;
	onOpen(): void;
}): ReactNode {
	return (
		<Card
			as="article"
			variant="interactive"
			padding="sm"
			className="gui-plugin-card gui-skill-pcard gui-skill-pcard--featured"
			onClick={onOpen}
			title={clampTooltipText(entry.descriptionZh || entry.description || entry.name)}
			role="button"
			tabIndex={0}
			onKeyDown={ev => {
				if (ev.target !== ev.currentTarget) return;
				if (ev.key === "Enter" || ev.key === " ") {
					ev.preventDefault();
					onOpen();
				}
			}}
		>
			<div className="gui-plugin-card-icon">
				<SkillGlyph entry={entry} />
			</div>
			<div className="gui-plugin-card-content">
				<div className="gui-plugin-card-name">{entry.name}</div>
				<div className="gui-plugin-card-desc">{entry.descriptionZh || entry.description || "—"}</div>
				{entry.author ? (
					<div className="gui-plugin-card-foot">
						<span className="gui-skill-market-meta">{entry.author}</span>
					</div>
				) : null}
			</div>
			<div className="gui-plugin-card-actions">
				<CardAddButton
					entry={entry}
					installed={installed}
					busy={busy}
					onInstall={onInstall}
					onCancel={onCancel}
					onOpen={onOpen}
				/>
			</div>
		</Card>
	);
}

function SkillCard({
	entry,
	installed,
	busy,
	onInstall,
	onCancel,
	onOpen,
}: {
	entry: SkillEntry;
	installed: boolean;
	busy: boolean;
	onInstall(): void;
	onCancel(): void;
	onOpen(): void;
}): ReactNode {
	const hasDescription = Boolean((entry.descriptionZh || entry.description || "").trim());
	const descText = hasDescription
		? entry.descriptionZh || entry.description
		: entry.author
			? t("general.skillMarketFromSource", { source: entry.author })
			: "";
	const meta: string[] = [];
	if (entry.author && hasDescription) meta.push(entry.author);
	if (typeof entry.stars === "number") meta.push(`★ ${fmtCount(entry.stars)}`);
	if (typeof entry.downloads === "number") meta.push(`↓ ${fmtCount(entry.downloads)}`);
	if (typeof entry.installs === "number" && !entry.downloads) meta.push(`↓ ${fmtCount(entry.installs)}`);
	return (
		<Card
			as="article"
			variant="interactive"
			padding="sm"
			className="gui-plugin-card gui-skill-pcard"
			onClick={onOpen}
			title={clampTooltipText(
				entry.descriptionZh || entry.description || (entry.author ? `${entry.name} (${entry.author})` : entry.name),
			)}
			role="button"
			tabIndex={0}
			onKeyDown={ev => {
				if (ev.target !== ev.currentTarget) return;
				if (ev.key === "Enter" || ev.key === " ") {
					ev.preventDefault();
					onOpen();
				}
			}}
		>
			<div className="gui-plugin-card-icon">
				<SkillGlyph entry={entry} />
			</div>
			<div className="gui-plugin-card-content">
				<div className="gui-plugin-card-name gui-skill-pcard-head">
					<span className="gui-skill-pcard-title">{entry.name}</span>
					{entry.version ? <span className="gui-skill-pcard-ver">v{entry.version}</span> : null}
				</div>
				{descText ? (
					<div className={`gui-plugin-card-desc${hasDescription ? "" : " gui-skill-pcard-source-desc"}`}>
						{descText}
					</div>
				) : null}
				<div className="gui-plugin-card-foot">
					{entry.verified ? (
						<span className="gui-skill-market-badge">{t("general.skillMarketVerified")}</span>
					) : null}
					<span className="gui-skill-market-meta">{meta.join(" · ")}</span>
				</div>
			</div>
			<div className="gui-plugin-card-actions">
				<CardAddButton
					entry={entry}
					installed={installed}
					busy={busy}
					onInstall={onInstall}
					onCancel={onCancel}
					onOpen={onOpen}
				/>
			</div>
		</Card>
	);
}

/**
 * 「+ 添加技能」对话框 (设计稿 01 的按钮落点):卡片没有可直接安装的
 * 来源(Git URL)时在此确认/编辑后走 `skills.install` —— 与 TUI 扩展
 * 中心的「从 Git 安装」同一条 daemon 契约 `{url, name?, overwrite?}`。
 * 卡片有 installUrl 时不经过这里,角标一键安装。名称冲突不是死错误:
 * 就地给出「覆盖安装」重试(GitInstallCard 同款动线)。
 */
function AddSkillDialog({
	rpc,
	initialUrl,
	initialName,
	onClose,
	onDone,
}: {
	rpc: RpcClient | null;
	initialUrl: string;
	initialName: string;
	onClose(): void;
	onDone(name: string): void;
}): ReactNode {
	const [mode, setMode] = useState<"git" | "local">(initialUrl ? "git" : "git");
	const [url, setUrl] = useState(initialUrl);
	const [localPath, setLocalPath] = useState("");
	const [name, setName] = useState(initialName);
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<{ text: string; canOverwrite: boolean } | null>(null);
	const { closing, dialogRef, requestClose } = useDialogLifecycle(onClose);

	const sourceValue = mode === "local" ? localPath.trim() : url.trim();

	const chooseLocalFolder = async (): Promise<void> => {
		const picked = await pickDirectory();
		if (picked) {
			setLocalPath(picked);
			setErr(null);
		}
	};

	const install = (overwrite: boolean): void => {
		if (!rpc || !sourceValue || busy) return;
		setBusy(true);
		setErr(null);
		void rpc
			.request<{ ok: boolean; name: string }>("skills.install", {
				...(mode === "local" ? { localPath: sourceValue } : { url: sourceValue }),
				...(name.trim() ? { name: name.trim() } : {}),
				...(overwrite ? { overwrite: true } : {}),
			})
			.then(res => {
				onDone(res?.name ?? (name.trim() || sourceValue));
				requestClose();
			})
			.catch((e: unknown) => {
				const text = e instanceof Error ? e.message : String(e);
				setErr({ text, canOverwrite: /exist|conflict|overwrite/i.test(text) });
				setBusy(false);
			});
	};

	return (
		<div
			className={`gui-skill-market-dialog-backdrop${closing ? " gui-skill-market-dialog-backdrop--closing" : ""}`}
			role="presentation"
			onClick={requestClose}
		>
			<div
				ref={dialogRef}
				tabIndex={-1}
				className="gui-skill-market-dialog"
				role="dialog"
				aria-label={t("general.addSkill")}
				onClick={ev => ev.stopPropagation()}
			>
				<div className="gui-skill-market-dialog-h">{t("general.addSkill")}</div>
				<Segmented<"git" | "local">
					value={mode}
					onChange={next => {
						setMode(next);
						setErr(null);
					}}
					ariaLabel={t("general.addSkill")}
					options={[
						{ value: "git", label: t("general.skillMarketAddGitTab") },
						{ value: "local", label: t("general.skillMarketAddLocalTab") },
					]}
				/>
				{mode === "git" ? (
					<input
						className="gui-skill-market-dialog-input"
						value={url}
						autoFocus
						spellCheck={false}
						placeholder={t("general.skillMarketAddUrl")}
						onChange={ev => setUrl(ev.target.value)}
						onKeyDown={ev => {
							if (ev.key === "Enter") install(false);
						}}
					/>
				) : (
					<div className="gui-skill-market-local-row">
						<input
							className="gui-skill-market-dialog-input"
							value={localPath}
							autoFocus
							spellCheck={false}
							placeholder={t("general.skillMarketAddLocalPath")}
							onChange={ev => setLocalPath(ev.target.value)}
							onKeyDown={ev => {
								if (ev.key === "Enter") install(false);
							}}
						/>
						<button type="button" className="gui-skill-market-page" onClick={() => void chooseLocalFolder()}>
							{t("general.skillMarketPickFolder")}
						</button>
					</div>
				)}
				<input
					className="gui-skill-market-dialog-input"
					value={name}
					spellCheck={false}
					placeholder={t("tools.optionalNameOverride")}
					onChange={ev => setName(ev.target.value)}
					onKeyDown={ev => {
						if (ev.key === "Enter") install(false);
					}}
				/>
				{err ? <div className="gui-skill-market-warn">{err.text}</div> : null}
				<div className="gui-skill-market-dialog-f">
					{err?.canOverwrite && (
						<button type="button" className="gui-skill-market-page" disabled={busy} onClick={() => install(true)}>
							{t("tools.overwriteInstall")}
						</button>
					)}
					<button type="button" className="gui-skill-market-page" onClick={requestClose}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className="gui-skill-market-add"
						disabled={busy || !sourceValue}
						onClick={() => install(false)}
					>
						{busy ? t("tools.installing") : t("general.addSkill")}
					</button>
				</div>
			</div>
		</div>
	);
}

/** SkillHub 详情 RPC 的形状（只取 GUI 渲染用到的字段）。 */
interface PreviewDetail {
	latestVersion?: string;
	description?: string;
	descriptionZh?: string;
	files?: { path: string; size: number }[];
	security?: { status?: string; statusText?: string; reportUrl?: string }[];
}

type PreviewTab = "overview" | "content" | "security";

/** 文件清单封顶：SkillHub 条目最多带 72 个文件，全量平铺只剩噪音。 */
const PREVIEW_FILE_LIMIT = 40;

/** 卡片点击的信息先览 —— 与「我安装的」技能详情（`SkillDrawer`）同一套
 *  外壳：`gui-cap-drawer*` 右下 480px 玻璃抽屉、头部字形 + 名称 + meta、
 *  动作行、tab 条、键值组。两侧共用同一族 class 而不是各写一份样式，两个
 *  入口才不会各自漂移。portal 到 body：能力中心面板内有 backdrop-filter
 *  祖先，会改掉 position:fixed 的包含块，就地渲染的弹层会锚在面板而不是
 *  视口（抽屉对不齐、遮罩也盖不住侧栏）。
 *  两个来源各取所长：
 *  - skills.sh：daemon 从发布者仓库直读 SKILL.md 正文（搜索接口不带描述，
 *    正文预览补上「看不到内容」的缺口），这里按 Markdown 渲染；
 *  - SkillHub：详情 RPC（版本 + 文件清单 + 安全审计）。
 *  动作行的安装与卡片角标同一条 `skills.marketplace.install` 路由。
 *  导出供契约测试挂载（预览描述的"加载完成不得比加载中少"渲染契约）。 */
export function SkillPreviewDialog({
	rpc,
	entry,
	installed,
	busy,
	onInstall,
	onClose,
}: {
	rpc: RpcClient | null;
	entry: SkillEntry;
	installed: boolean;
	busy: boolean;
	onInstall(): void;
	onClose(): void;
}): ReactNode {
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [markdown, setMarkdown] = useState<string | null>(null);
	const [previewDescription, setPreviewDescription] = useState<string | null>(null);
	const [detail, setDetail] = useState<PreviewDetail | null>(null);
	const [tab, setTab] = useState<PreviewTab>("overview");
	const [closing, setClosing] = useState(false);
	const drawerRef = useModalFocus<HTMLDivElement>(true);
	const closeTimerRef = useRef<number | null>(null);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		setLoading(true);
		setError(null);
		setMarkdown(null);
		setPreviewDescription(null);
		setDetail(null);
		setTab("overview");
		void rpc
			.request<{ content?: string | null; description?: string; detail?: unknown }>("skills.marketplace.preview", {
				source: entry.source,
				slug: entry.slug,
				...(entry.repo ? { repo: entry.repo } : {}),
			})
			.then(res => {
				if (!alive) return;
				if (entry.source === "skills.sh") {
					setMarkdown(res?.content ?? null);
					setPreviewDescription(res?.description ?? null);
				} else {
					setDetail((res?.detail ?? null) as PreviewDetail | null);
				}
			})
			.catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
			.finally(() => alive && setLoading(false));
		return () => {
			alive = false;
		};
	}, [rpc, entry]);

	// §5u 退场梯：卡片 140ms 出场，宿主多留 40ms —— 180ms 定时器拥有卸载。
	const requestClose = useCallback((): void => {
		if (closing) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			onClose();
			return;
		}
		setClosing(true);
		closeTimerRef.current = window.setTimeout(onClose, 180);
	}, [closing, onClose]);

	useEffect(
		() => () => {
			if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
		},
		[],
	);

	// Escape 只归栈顶抽屉（与 SkillDrawer 同一条共享栈契约）。
	const requestCloseRef = useRef(requestClose);
	requestCloseRef.current = requestClose;
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			const drawer = drawerRef.current;
			if (event.key !== "Escape" || !drawer || !isTopModal(drawer)) return;
			event.preventDefault();
			event.stopPropagation();
			requestCloseRef.current();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [drawerRef]);

	// 描述粘住：detail 拉回的更全描述优先，回落搜索条目自带的描述；只在
	// 概览 tab 渲染一处 —— 加载完成不得比加载中信息更少，detail 与 entry
	// 同文也不得重复两段。
	const description =
		detail?.descriptionZh ||
		detail?.description ||
		previewDescription ||
		entry.descriptionZh ||
		entry.description ||
		"";
	const version = detail?.latestVersion || entry.version;
	const files = detail?.files ?? [];
	const security = detail?.security ?? [];
	const sourceLabel =
		entry.source === "skillhub" ? t("general.skillMarketSourceSkillhub") : t("general.skillMarketSourceSkills");
	const metaText = [sourceLabel, entry.author].filter(Boolean).join(" · ");
	const downloads = entry.downloads ?? entry.installs;
	// 内容 tab 对两个来源是不同东西：skills.sh 给 SKILL.md 正文，SkillHub 只给文件清单。
	const tabItems: { id: PreviewTab; label: string; count?: number }[] = [
		{ id: "overview", label: t("tools.skillTabOverview") },
		{
			id: "content",
			label: entry.source === "skills.sh" ? t("tools.skillTabSkillmd") : t("general.skillMarketPreviewFiles"),
			...(entry.source !== "skills.sh" && files.length > 0 ? { count: files.length } : {}),
		},
	];
	if (security.length > 0) {
		tabItems.push({
			id: "security",
			label: t("general.skillMarketPreviewSecurity"),
			count: security.length,
		});
	}
	const homepageUrl = safeExternalUrl(entry.homepage);

	return createPortal(
		<div
			className={`gui-cap-drawer-root${closing ? " gui-cap-drawer-root--closing" : ""}`}
			role="dialog"
			aria-modal="true"
			aria-label={entry.name}
		>
			<div className="gui-cap-drawer-backdrop" onClick={requestClose} />
			<div ref={drawerRef} className="gui-cap-drawer gui-skill-market-preview" tabIndex={-1}>
				<div className="gui-cap-drawer-head gui-skill-market-preview-head">
					<SkillGlyph entry={entry} size={44} />
					<div className="gui-cap-drawer-titles">
						<div className="gui-cap-drawer-name">{entry.name}</div>
						<div className="gui-cap-drawer-meta">
							<span className="gui-cap-drawer-meta-text">{metaText}</span>
							{entry.verified ? (
								<span className="gui-skill-market-badge">{t("general.skillMarketVerified")}</span>
							) : null}
						</div>
					</div>
					<button
						type="button"
						className="gui-cap-drawer-close"
						aria-label={t("settings.close")}
						onClick={requestClose}
					>
						<Icon name="close" className="h-4 w-4" />
					</button>
				</div>
				<div className="gui-cap-drawer-actions gui-skill-market-preview-actions">
					{installed ? (
						<button
							type="button"
							className="gui-btn gui-cap-drawer-primary gui-skill-market-preview-cta"
							disabled
						>
							<Icon name="check" className="h-3.5 w-3.5" /> {t("general.skillMarketInstalled")}
						</button>
					) : (
						<button
							type="button"
							className="gui-btn gui-cap-drawer-primary gui-skill-market-preview-cta"
							disabled={busy}
							onClick={onInstall}
						>
							<Icon name="download" className="h-3.5 w-3.5" />
							{busy ? t("tools.installing") : t("general.skillMarketInstall")}
						</button>
					)}
					{homepageUrl ? (
						<a
							className="gui-btn gui-skill-market-preview-link"
							href={homepageUrl}
							target="_blank"
							rel="noreferrer"
						>
							<Icon name="global" className="h-3.5 w-3.5" />
							{t("general.skillMarketHomepage")}
						</a>
					) : null}
				</div>
				{error ? <div className="gui-ext-plugins-error">{error}</div> : null}
				<div className="gui-cap-drawer-tabs gui-skill-market-preview-tabs" role="tablist">
					{tabItems.map(item => (
						<button
							key={item.id}
							type="button"
							role="tab"
							aria-selected={tab === item.id}
							className={`gui-cap-drawer-tab${tab === item.id ? " gui-cap-drawer-tab--on" : ""}`}
							onClick={() => setTab(item.id)}
						>
							<span>{item.label}</span>
							{typeof item.count === "number" ? (
								<span className="gui-skill-market-tab-count">{item.count}</span>
							) : null}
						</button>
					))}
				</div>
				<div className="gui-cap-drawer-body gui-skill-market-preview-body">
					{tab === "overview" ? (
						<div className="gui-cap-drawer-overview">
							{description ? (
								<section className="gui-skill-market-section">
									<div className="gui-cap-drawer-section">{t("tools.skillOverviewSummary")}</div>
									<p className="gui-cap-drawer-section-text" data-skill-summary>
										{description}
									</p>
								</section>
							) : null}
							<section className="gui-skill-market-section">
								<div className="gui-cap-drawer-section">{t("tools.skillKvSourceGroup")}</div>
								<div className="gui-skill-market-kv-card">
									<div className="gui-cap-drawer-kv">
										<span className="gui-cap-drawer-kv-key">{t("tools.skillKvSource")}</span>
										<span className="gui-cap-drawer-kv-val">{sourceLabel}</span>
										<span className="gui-cap-drawer-kv-key">{t("general.skillMarketPreviewVersion")}</span>
										<span className="gui-cap-drawer-kv-val">{version ? `v${version}` : "—"}</span>
										{entry.author ? (
											<>
												<span className="gui-cap-drawer-kv-key">
													{t("general.skillMarketPreviewAuthor")}
												</span>
												<span className="gui-cap-drawer-kv-val">{entry.author}</span>
											</>
										) : null}
										{typeof entry.stars === "number" ? (
											<>
												<span className="gui-cap-drawer-kv-key">
													{t("general.skillMarketPreviewStars")}
												</span>
												<span className="gui-cap-drawer-kv-val">{fmtCount(entry.stars)}</span>
											</>
										) : null}
										{typeof downloads === "number" ? (
											<>
												<span className="gui-cap-drawer-kv-key">
													{t("general.skillMarketPreviewDownloads")}
												</span>
												<span className="gui-cap-drawer-kv-val">{fmtCount(downloads)}</span>
											</>
										) : null}
									</div>
								</div>
							</section>
						</div>
					) : null}
					{tab === "content" ? (
						loading ? (
							<p className="gui-skill-market-note">{t("general.skillMarketPreviewLoading")}</p>
						) : entry.source === "skills.sh" ? (
							markdown ? (
								<div className="gui-plugin-readme">
									<Markdown text={markdown} allowHtml />
								</div>
							) : (
								<p className="gui-skill-market-note">{t("general.skillMarketPreviewNone")}</p>
							)
						) : files.length > 0 ? (
							<div className="gui-skill-market-preview-files">
								<div className="gui-cap-drawer-section">
									{t("general.skillMarketPreviewFiles")} · {files.length}
								</div>
								<ul>
									{files.slice(0, PREVIEW_FILE_LIMIT).map(f => (
										<li key={f.path}>
											<span className="gui-skill-market-preview-path">{f.path}</span>
											{f.size > 0 ? (
												<span className="gui-skill-market-preview-size">{formatBytes(f.size)}</span>
											) : null}
										</li>
									))}
									{files.length > PREVIEW_FILE_LIMIT ? <li>…</li> : null}
								</ul>
							</div>
						) : (
							<p className="gui-skill-market-note">{t("general.skillMarketPreviewNone")}</p>
						)
					) : null}
					{tab === "security" ? (
						<div className="gui-skill-audit-list">
							{security.map((s, i) => {
								const label = s.statusText ?? s.status ?? "—";
								const tone = classifyAuditTone(s.status, s.statusText);
								const reportHref = safeExternalUrl(s.reportUrl);
								return (
									<div key={i} className={`gui-skill-audit-card gui-skill-audit-card--${tone}`}>
										<div className="gui-skill-audit-status">
											<span className={`gui-skill-audit-badge gui-skill-audit-badge--${tone}`}>
												<Icon
													name={tone === "safe" ? "shield" : "alert"}
													className="h-3.5 w-3.5 shrink-0"
												/>
												<span>{label}</span>
											</span>
											{reportHref ? (
												<span className="gui-skill-audit-host" title={urlHostname(reportHref)}>
													{urlHostname(reportHref)}
												</span>
											) : null}
										</div>
										{reportHref ? (
											<a className="gui-skill-audit-link" href={reportHref} target="_blank" rel="noreferrer">
												{t("general.skillMarketAuditReport")}
											</a>
										) : null}
									</div>
								);
							})}
						</div>
					) : null}
				</div>
			</div>
		</div>,
		document.body,
	);
}
