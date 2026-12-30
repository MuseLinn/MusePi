import type { RpcClient } from "@musepi/client-core";
import {
	loadMarketplaceDetailPreference,
	type MarketplaceCardAction,
	type MarketplaceCardEntry,
	type MarketplaceCategoryOption,
	MarketplaceGrid,
	saveMarketplaceDetailPreference,
	t,
	useLocale,
} from "@musepi/client-core";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import { MARKETPLACE_COLLECTIONS } from "@musepi/client-core/src/lib/marketplace-collections";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { extensionDescription, useExtensionRegistry } from "@musepi/client-core/src/lib/slot-registry";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import {
	MarketplaceDetailDialog,
	type MarketplaceDetailEntry,
} from "@musepi/client-ui-plugin-market/src/client/MarketplaceDetailDialog";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

/**
 * Convert a GitHub-topic discovered card into a `plugins.install` git spec.
 * Returns `null` for curated/custom marketplace entries that belong to `marketplace.*`.
 */
export function resolveTopicInstallSpec(entry: Pick<MarketplaceCardEntry, "marketplace" | "repo">): string | null {
	if (entry.marketplace !== "github-topic" || !entry.repo) return null;
	const trimmed = entry.repo.trim();
	return trimmed ? `github:${trimmed}` : null;
}

const TOPIC_INSTALL_TIMEOUT_MS = 180_000;

async function installViaPluginRpc(rpc: RpcClient, spec: string): Promise<{ version?: string }> {
	let installId = "";
	let unlisten: (() => void) | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const done = new Promise<{ version?: string }>((resolve, reject) => {
			timer = setTimeout(() => reject(new Error(`Timed out installing ${spec}`)), TOPIC_INSTALL_TIMEOUT_MS);
			unlisten = onDaemonEvent(rpc, "plugins.install.state", event => {
				const payload = event.payload as
					{ type?: string; installId?: string; state?: string; message?: string; version?: string } | undefined;
				if (!payload || !installId || payload.installId !== installId) return;
				if (payload.state === "done") resolve({ version: payload.version });
				else if (payload.state === "failed") reject(new Error(payload.message || `Failed to install ${spec}`));
				else if (payload.state === "cancelled") reject(new Error(`Cancelled installing ${spec}`));
			});
		});
		const started = await rpc.request<{ installId: string }>("plugins.install", { spec });
		installId = started?.installId ?? "";
		if (!installId) throw new Error(`plugins.install returned no installId for ${spec}`);
		return await done;
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		unlisten?.();
	}
}

/** Browse, install and inspect marketplace plugins. The detail dialog reads
 * complete metadata through marketplace.detail; only its plugin id is persisted
 * in the renderer, while the daemon owns the persistent source clone. */
export function MarketplaceView({
	rpc,
	onApplyPrompt,
	searchQuery,
	onSearchQueryChange,
	selectedCategory,
	onCategoryChange,
	extraCategories,
	extraSections,
	extraHasMatches,
	onRefreshExtra,
}: {
	rpc: RpcClient | null;
	onApplyPrompt?: (text: string) => void;
	searchQuery?: string;
	onSearchQueryChange?: (value: string) => void;
	selectedCategory?: string | null;
	onCategoryChange?: (category: string | null) => void;
	extraCategories?: readonly MarketplaceCategoryOption[];
	extraSections?: ReactNode;
	extraHasMatches?: boolean;
	onRefreshExtra?: () => void;
}): ReactNode {
	const [detail, setDetail] = useState<MarketplaceDetailEntry | null>(() => loadMarketplaceDetailPreference());
	const [detailError, setDetailError] = useState<string | null>(null);
	const [detailLoading, setDetailLoading] = useState(false);
	const [toggleBusy, setToggleBusy] = useState(false);
	const [activeAction, setActiveAction] = useState<"install" | "upgrade" | "remove" | null>(null);
	/**
	 * Last full detail per plugin (`name@marketplace`). Opening a plugin whose
	 * detail was already read paints that copy instantly while the fetch
	 * revalidates in the background — previously every open showed only the
	 * card's short text until the daemon answered, which read as "no content
	 * until refresh".
	 */
	const detailCacheRef = useRef(new Map<string, MarketplaceDetailEntry>());
	const lastDetailRef = useRef<MarketplaceDetailEntry | null>(null);
	if (detail) lastDetailRef.current = detail;
	const shownDetail = detail ?? lastDetailRef.current;
	const { confirm } = useConfirm();

	useEffect(() => {
		saveMarketplaceDetailPreference(
			detail ? { name: detail.name, marketplace: detail.marketplace ?? "default" } : null,
		);
	}, [detail]);

	useEffect(() => {
		if (!rpc || !detail) return;
		// GitHub-topic candidates are not backed by a registered marketplace source;
		// their metadata is already loaded from `marketplace.topic`.
		if (detail.marketplace === "github-topic") {
			setDetailError(null);
			setDetailLoading(false);
			return;
		}
		const key = `${detail.name}@${detail.marketplace ?? "default"}`;
		let active = true;
		setDetailError(null);
		// A cached copy is already on screen: revalidate silently. Without one
		// the dialog must say it is loading instead of looking empty.
		setDetailLoading(!detailCacheRef.current.has(key));
		void rpc
			.request("marketplace.detail", { name: detail.name, marketplace: detail.marketplace ?? "default" })
			.then(result => {
				if (!active) return;
				const full = result as MarketplaceDetailEntry;
				detailCacheRef.current.set(key, full);
				setDetail(full);
			})
			.catch((error: unknown) => {
				if (active) setDetailError(error instanceof Error ? error.message : String(error));
			})
			.finally(() => {
				if (active) setDetailLoading(false);
			});
		return () => {
			active = false;
		};
	}, [rpc, detail?.name, detail?.marketplace]);

	/**
	 * Bundled (first-party) plugins as collection-only entries. Curated sets
	 * are composed of these short extension names alongside marketplace
	 * plugins; before this pool existed every native set silently dropped
	 * below two resolvable members and vanished, leaving only the two
	 * third-party catalog plugins to curate from.
	 */
	const locale = useLocale();
	const registryData = useExtensionRegistry(rpc);
	const bundledEntries = useMemo<MarketplaceCardEntry[]>(() => {
		if (!registryData) return [];
		const out: MarketplaceCardEntry[] = [];
		for (const item of registryData.extensions ?? []) {
			if (item.kind !== "plugin-module") continue;
			if (item.builtin !== true && item.source?.level !== "native") continue;
			out.push({
				name: item.name,
				description: extensionDescription(item, locale),
				icon: item.icon,
				version: item.version,
				installed: item.state !== "discovered",
				enabled: item.state === "active",
				marketplace: "bundled",
				bundled: true,
			});
		}
		return out;
	}, [registryData, locale]);

	/** The card the detail dialog grew out of, for the reverse move on close. */
	const detailOrigin = useRef<HTMLElement | null>(null);

	const closeDetail = (): void => {
		let target = detailOrigin.current;
		if (!target?.isConnected && detail) {
			target =
				[...document.querySelectorAll<HTMLElement>("[data-marketplace-card]")].find(
					el => el.dataset.marketplaceCard === detail.name,
				) ?? null;
		}
		morphSurfaceBack(document.querySelector(".gui-marketplace-detail"), target, "marketplace-detail", () =>
			setDetail(null),
		);
	};

	const handleAction = async (action: MarketplaceCardAction): Promise<void> => {
		if (!rpc) return;
		if (action.kind === "open") {
			// Bundled collection members have no marketplace detail (the sheet
			// renders them as labels; this guards any other entry point).
			if (action.entry.bundled === true) {
				action.onTransitionUpdate?.();
				return;
			}
			const origin = action.originEl?.isConnected
				? action.originEl
				: ([...document.querySelectorAll<HTMLElement>("[data-marketplace-card]")].find(
						el => el.dataset.marketplaceCard === action.entry.name,
					) ?? null);
			detailOrigin.current = origin;
			const cached = detailCacheRef.current.get(`${action.entry.name}@${action.entry.marketplace ?? "default"}`);
			morphSurfaceFrom(origin, "marketplace-detail", () => {
				action.onTransitionUpdate?.();
				setDetail(cached ?? action.entry);
			});
			return;
		}
		const name = action.entry.name;
		const marketplace = action.entry.marketplace ?? "default";

		if (action.kind === "install") {
			const topicSpec = resolveTopicInstallSpec(action.entry);
			const version = action.entry.version;
			const ok = await confirm(
				version !== undefined && version.length > 0
					? t("peer.marketplaceInstallConfirmWithVersion", { name, version, source: topicSpec ?? marketplace })
					: t("peer.marketplaceInstallConfirm", { name, source: topicSpec ?? marketplace }),
				t("peer.pluginInstall"),
			);
			if (!ok) return;
			setActiveAction("install");
			setDetailError(null);
			try {
				let installedVersion = version;
				if (topicSpec !== null) {
					const result = await installViaPluginRpc(rpc, topicSpec);
					if (result.version) installedVersion = result.version;
				} else {
					await rpc.request("marketplace.install", { name, marketplace, expectedVersion: version });
				}
				detailCacheRef.current.delete(`${name}@${marketplace}`);
				if (detail?.name === name && detail.marketplace === marketplace) {
					setDetail(current =>
						current ? { ...current, installed: true, enabled: true, installedVersion } : current,
					);
				}
			} catch (error: unknown) {
				setDetailError(error instanceof Error ? error.message : String(error));
				throw error;
			} finally {
				setActiveAction(null);
			}
			return;
		}

		if (action.kind === "remove") {
			const version = action.entry.installedVersion;
			const ok = await confirm(
				version !== undefined && version.length > 0
					? t("peer.marketplaceRemoveConfirmWithVersion", { name, version, source: marketplace })
					: t("peer.marketplaceRemoveConfirm", { name, source: marketplace }),
				t("peer.pluginRemove"),
				{ destructive: true },
			);
			if (!ok) return;
			setActiveAction("remove");
			setDetailError(null);
			try {
				await rpc.request("marketplace.remove", {
					name,
					marketplace,
					scope: action.entry.installedScope ?? undefined,
				});
				detailCacheRef.current.delete(`${name}@${marketplace}`);
				if (detail?.name === name && detail.marketplace === marketplace) {
					setDetail(current =>
						current ? { ...current, installed: false, enabled: undefined, installedVersion: undefined } : current,
					);
				}
			} catch (error: unknown) {
				setDetailError(error instanceof Error ? error.message : String(error));
				throw error;
			} finally {
				setActiveAction(null);
			}
			return;
		}

		// A card upgrade carries no explicit choice, but the entry may know a
		// newer published tag than the catalog string (`latestVersion`, warmed
		// from the daemon's tag cache). Upgrade to that tag explicitly —
		// otherwise the daemon would install the catalog checkout and record
		// its stale version, leaving the update badge lit. No drift guard is
		// sent for it: the tag's existence is re-validated daemon-side, and
		// comparing it against the catalog version would always mismatch.
		const latestTarget =
			action.targetVersion === undefined &&
			action.entry.latestVersion !== undefined &&
			action.entry.latestVersion !== action.entry.version
				? action.entry.latestVersion
				: undefined;
		const effectiveTarget = action.targetVersion ?? latestTarget;
		const ok = await confirm(
			action.entry.sourceChanged === true
				? t("marketplace.replaceConfirm", {
						name,
						// The marketplace name is already part of the plugin ID, so
						// only the resolved repository says what changed.
						source: action.entry.source ?? marketplace,
						version: effectiveTarget ?? action.entry.version ?? "?",
					})
				: t("peer.marketplaceUpgradeConfirm", {
						name,
						from: action.entry.installedVersion ?? "?",
						to: effectiveTarget ?? action.entry.version ?? "?",
						source: marketplace,
					}),
			t("peer.pluginUpgrade"),
		);
		if (!ok) return;
		setActiveAction("upgrade");
		setDetailError(null);
		try {
			await rpc.request("marketplace.upgrade", {
				pluginId: `${name}@${marketplace}`,
				scope: action.entry.installedScope ?? undefined,
				// Version choice and the drift guard travel together: the user picked
				// a specific version, so a catalog that moved must not be installed.
				...(action.targetVersion !== undefined
					? { targetVersion: action.targetVersion, expectedVersion: action.entry.version }
					: latestTarget !== undefined
						? { targetVersion: latestTarget }
						: {}),
				// Only sent when the source itself changed, i.e. after the user
				// confirmed replacing the plugin rather than updating it.
				...(action.entry.sourceChanged === true ? { replace: true } : {}),
			});
			detailCacheRef.current.delete(`${name}@${marketplace}`);
			if (detail?.name === name && detail.marketplace === marketplace) {
				const nextVersion = effectiveTarget ?? action.entry.version;
				setDetail(current =>
					current
						? { ...current, installedVersion: nextVersion, latestVersion: nextVersion, updateAvailable: false }
						: current,
				);
			}
		} catch (error: unknown) {
			setDetailError(error instanceof Error ? error.message : String(error));
			throw error;
		} finally {
			setActiveAction(null);
		}
	};

	const handleUpgradeAll = async (count: number): Promise<void> => {
		if (!rpc) return;
		const ok = await confirm(t("peer.marketplaceUpgradeAllConfirm", { count }), t("peer.pluginUpgrade"));
		if (!ok) return;
		await rpc.request("marketplace.upgrade", { all: true });
	};

	const handleToggleEnabled = async (enabled: boolean): Promise<void> => {
		if (!rpc || !detail) return;
		const previous = detail.enabled;
		setToggleBusy(true);
		setDetail(current => (current ? { ...current, enabled } : current));
		try {
			await rpc.request("plugins.setEnabled", { name: detail.name, enabled });
			detailCacheRef.current.delete(`${detail.name}@${detail.marketplace ?? "default"}`);
		} catch (error) {
			setDetail(current => (current ? { ...current, enabled: previous } : current));
			setDetailError(error instanceof Error ? error.message : String(error));
		} finally {
			setToggleBusy(false);
		}
	};

	const client = rpc ? { rpc: <T,>(m: string, p?: unknown): Promise<T> => rpc.request<T>(m, p) } : null;

	return (
		<div className="gui-ext-marketplace">
			<MarketplaceGrid
				client={client}
				collections={MARKETPLACE_COLLECTIONS}
				collectionEntries={bundledEntries}
				onAction={handleAction}
				onUpgradeAll={handleUpgradeAll}
				searchQuery={searchQuery}
				onSearchQueryChange={onSearchQueryChange}
				selectedCategory={selectedCategory}
				onCategoryChange={onCategoryChange}
				extraCategories={extraCategories}
				extraSections={extraSections}
				extraHasMatches={extraHasMatches}
				onRefreshExtra={onRefreshExtra}
			/>
			<MarketplaceDetailDialog
				open={detail !== null}
				entry={shownDetail}
				busy={toggleBusy || activeAction !== null}
				activeAction={activeAction}
				loading={detailLoading}
				error={detailError}
				onClose={closeDetail}
				onAction={handleAction}
				onToggleEnabled={handleToggleEnabled}
				onApplyPrompt={onApplyPrompt}
			/>
		</div>
	);
}
