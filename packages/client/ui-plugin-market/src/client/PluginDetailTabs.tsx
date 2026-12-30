import { t, useScrollShadow } from "@musepi/client-core";
import { SlidingIndicator } from "@musepi/client-ui-primitives";
import { type ReactNode, useRef } from "react";
import {
	nextTabIndex,
	PLUGIN_TAB_LABEL_KEYS,
	type PluginDetailTab,
	type PluginDetailTabId,
} from "./plugin-detail-tabs";

/**
 * Shared horizontal tab strip for plugin detail dialogs
 * (`PluginDetailDialog`, `PluginPackageDialog`, `MarketplaceDetailDialog`).
 * Uses `SlidingIndicator` for the shared GPU-composited active pill transition.
 */
export function PluginDetailTabs({
	idPrefix,
	tabs,
	activeTab,
	onSelect,
	ariaLabel,
}: {
	idPrefix: "gui-ext" | "gui-pkg" | "gui-mp";
	tabs: readonly PluginDetailTab[];
	activeTab: PluginDetailTabId;
	onSelect(tab: PluginDetailTabId): void;
	ariaLabel: string;
}): ReactNode {
	const listRef = useRef<HTMLDivElement | null>(null);
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	useScrollShadow(listRef);

	if (tabs.length <= 1) return null;

	return (
		<div ref={listRef} className="gui-plugin-tabs" role="tablist" aria-label={ariaLabel}>
			<SlidingIndicator containerRef={listRef} activeKey={activeTab} variant="pill" />
			{tabs.map((tab, index) => {
				const selected = tab.id === activeTab;
				return (
					<button
						key={tab.id}
						ref={el => {
							tabRefs.current[index] = el;
						}}
						type="button"
						role="tab"
						id={`${idPrefix}-tab-${tab.id}`}
						aria-selected={selected}
						aria-controls={`${idPrefix}-panel-${tab.id}`}
						tabIndex={selected ? 0 : -1}
						className={`gui-plugin-tab${selected ? " gui-plugin-tab--active" : ""}`}
						onClick={() => onSelect(tab.id)}
						onKeyDown={e => {
							const next = nextTabIndex(index, e.key, tabs.length);
							if (next === null) return;
							e.preventDefault();
							onSelect(tabs[next]!.id);
							tabRefs.current[next]?.focus();
						}}
					>
						<span>{t(PLUGIN_TAB_LABEL_KEYS[tab.id])}</span>
						{tab.count !== undefined && <span className="gui-plugin-tab-count">{tab.count}</span>}
						{tab.alert && (
							<span
								className={`gui-plugin-tab-alert${tab.alertTone === "warn" ? " gui-plugin-tab-alert--warn" : ""}`}
								aria-hidden="true"
							/>
						)}
					</button>
				);
			})}
		</div>
	);
}
