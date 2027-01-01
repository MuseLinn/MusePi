import { t } from "@musepi/client-core";
import type {
	ClientExtensionSnapshot,
	ClientExtensionStatus,
} from "@musepi/client-core/src/lib/client-extension-loader";
import {
	retryClientExtension,
	summarizeSlotError,
	useClientExtensionLoader,
} from "@musepi/client-core/src/lib/slot-host-engine";
import { Card } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useMemo, useState } from "react";

function statusLabelOf(status: ClientExtensionStatus): string {
	switch (status) {
		case "idle":
			return t("tools.clientExtStatusIdle");
		case "loading":
			return t("tools.clientExtStatusLoading");
		case "active":
			return t("tools.clientExtStatusActive");
		case "error":
			return t("tools.clientExtStatusError");
	}
}

function matchesQuery(plugin: ClientExtensionSnapshot, query: string): boolean {
	if (!query) return true;
	const needle = query.toLowerCase();
	if (plugin.name.toLowerCase().includes(needle)) return true;
	if (plugin.id.toLowerCase().includes(needle)) return true;
	if (plugin.kind.toLowerCase().includes(needle)) return true;
	if (plugin.status.toLowerCase().includes(needle)) return true;
	if (plugin.error?.toLowerCase().includes(needle)) return true;
	return plugin.pages.some(page => page.toLowerCase().includes(needle));
}

export interface ClientExtensionsSectionProps {
	searchQuery?: string;
}

/**
 * Live browser Cordis extension runtime section inside Capability Center → Plugins.
 * Surfaces per-plugin `idle` / `loading` / `active` / `error` status from
 * `useClientExtensionLoader()` and triggers isolated single-plugin retries via
 * `retryClientExtension(id)` without disturbing healthy siblings.
 */
export function ClientExtensionsSection({ searchQuery = "" }: ClientExtensionsSectionProps): ReactNode {
	const snapshot = useClientExtensionLoader();
	const [retryingIds, setRetryingIds] = useState<ReadonlySet<string>>(() => new Set());

	const visiblePlugins = useMemo(() => {
		const trimmed = searchQuery.trim();
		return snapshot.plugins.filter(plugin => matchesQuery(plugin, trimmed));
	}, [snapshot.plugins, searchQuery]);

	const handleRetry = useCallback((id: string): void => {
		setRetryingIds(prev => {
			if (prev.has(id)) return prev;
			const next = new Set(prev);
			next.add(id);
			return next;
		});
		void retryClientExtension(id).finally(() => {
			setRetryingIds(prev => {
				if (!prev.has(id)) return prev;
				const next = new Set(prev);
				next.delete(id);
				return next;
			});
		});
	}, []);

	if (visiblePlugins.length === 0) return null;

	return (
		<section className="gui-ext-group gui-client-ext-section" aria-label={t("tools.clientExtensionsHeading")}>
			<div className="gui-client-ext-head">
				<span className="gui-client-ext-title">{t("tools.clientExtensionsHeading")}</span>
				<span className="gui-client-ext-count">{visiblePlugins.length}</span>
			</div>
			<div className="gui-plugin-cards">
				{visiblePlugins.map(plugin => {
					const retrying = retryingIds.has(plugin.id) || plugin.status === "loading";
					const errorSummary = plugin.error ? summarizeSlotError(plugin.error, 120) : null;
					return (
						<Card
							key={plugin.id}
							className="gui-plugin-card gui-client-ext-card"
							data-client-ext-id={plugin.id}
							data-client-ext-status={plugin.status}
						>
							<div className="gui-client-ext-main">
								<div className="gui-client-ext-name-row">
									<span className="gui-client-ext-name" title={plugin.id}>
										{plugin.name}
									</span>
									<span className="gui-client-ext-kind">{plugin.kind}</span>
								</div>
								{plugin.pages.length > 0 && (
									<div className="gui-client-ext-meta">
										{t("tools.clientExtPagesLabel", { pages: plugin.pages.join(", ") })}
									</div>
								)}
								{plugin.status === "error" && errorSummary && (
									<div className="gui-client-ext-error" title={plugin.error ?? undefined}>
										{errorSummary}
									</div>
								)}
							</div>
							<div className="gui-client-ext-actions">
								<span className="gui-client-ext-status" data-status={plugin.status}>
									{statusLabelOf(plugin.status)}
								</span>
								{plugin.status === "error" && (
									<button
										type="button"
										className="gui-client-ext-retry"
										disabled={retrying}
										onClick={() => handleRetry(plugin.id)}
									>
										{retrying ? t("tools.clientExtRetrying") : t("tools.clientExtRetry")}
									</button>
								)}
							</div>
						</Card>
					);
				})}
			</div>
		</section>
	);
}
