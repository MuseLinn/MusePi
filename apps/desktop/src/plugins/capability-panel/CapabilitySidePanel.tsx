import { t } from "@musepi/client-core";
import {
	type CapabilityTab,
	emitCapabilityNavAction,
	readCapabilityNav,
	subscribeCapabilityNav,
} from "@musepi/client-core/src/lib/capability-nav";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import { Icon, type IconName } from "@musepi/client-ui-primitives";
import { type ReactNode, useState, useSyncExternalStore } from "react";

/**
 * Capability-center SECOND-TIER PANEL — shares the rail sidebar slot and
 * header rhythm with the home session list and Bot lane: destination title
 * (`能力中心`) sits beside the fold toggle with a compact `+` action button,
 * and a `useSlidingThumb` wash glides smoothly between `技能` / `插件` /
 * `插件市场` rows.
 */

interface CapabilityEntry {
	id: CapabilityTab;
	label: string;
	icon: IconName;
	/** Installed/plugin count badge; the marketplace has no count. */
	count: number | null;
}

export function CapabilitySidePanel({
	width,
	collapsed,
}: {
	/** Optional geometry override; plugin mounts inherit the CSS variable. */
	width?: number | string;
	collapsed?: boolean;
}): ReactNode {
	const nav = useSyncExternalStore(subscribeCapabilityNav, readCapabilityNav, readCapabilityNav);
	const [query, setQuery] = useState("");

	const entries: CapabilityEntry[] = [
		{ id: "skills", label: t("tools.skillsTab"), icon: "sparkling", count: nav.skillsCount },
		{ id: "plugins", label: t("settings.plugins"), icon: "plug", count: nav.pluginsCount },
		{ id: "marketplace", label: t("peer.marketplace"), icon: "plug-2", count: null },
	];

	const q = query.trim().toLowerCase();
	const visible = q ? entries.filter(entry => entry.label.toLowerCase().includes(q)) : entries;
	const activeVisible = visible.some(entry => entry.id === nav.tab) ? nav.tab : null;
	const navThumb = useSlidingThumb(activeVisible);

	// Capsule form: add plus the three tab glyphs, selected ringed.
	if (collapsed) {
		return (
			<aside
				className="gui-pane-side gui-pane-side--immersive gui-pane-side--collapsed gui-capability-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
				style={{ width: "var(--gui-side-capsule-w)" }}
				aria-label={t("tools.capabilityCenter")}
			>
				<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
				<div className="gui-side-capsule">
					<span className="gui-sidebar-toggle-seat" aria-hidden="true" />
					<button
						type="button"
						className="gui-side-capsule-btn"
						title={t("tools.capabilityPanelAdd")}
						aria-label={t("tools.capabilityPanelAdd")}
						onClick={() => emitCapabilityNavAction({ type: "add" })}
					>
						<Icon name="add" className="h-4 w-4" />
					</button>
					<span className="gui-side-capsule-sep" aria-hidden="true" />
					{entries.map(entry => (
						<button
							key={entry.id}
							type="button"
							className={`gui-side-capsule-btn${nav.tab === entry.id ? " gui-side-capsule-btn--active" : ""}`}
							title={entry.label}
							aria-label={entry.label}
							aria-selected={nav.tab === entry.id}
							onClick={() => emitCapabilityNavAction({ type: "select", tab: entry.id })}
						>
							<Icon name={entry.icon} className="h-4 w-4" />
						</button>
					))}
				</div>
			</aside>
		);
	}

	return (
		<aside
			className="gui-pane-side gui-pane-side--immersive gui-capability-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
			style={width === undefined ? undefined : { width }}
			aria-label={t("tools.capabilityCenter")}
		>
			<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
			<div className="gui-side-panel-head gui-bot-head gui-capability-head">
				<span className="gui-bot-head-title">{t("tools.capabilityCenter")}</span>
				<div className="gui-bot-head-actions">
					<button
						type="button"
						className="gui-side-panel-primary gui-capability-head-add"
						title={t("tools.capabilityPanelAdd")}
						aria-label={t("tools.capabilityPanelAdd")}
						onClick={() => emitCapabilityNavAction({ type: "add" })}
					>
						<Icon name="add" className="h-3.5 w-3.5" />
					</button>
				</div>
			</div>
			<div className="gui-side-panel-tools gui-capability-search-row">
				<label className="gui-side-panel-search">
					<Icon name="search" className="h-3.5 w-3.5 shrink-0" />
					<input
						value={query}
						onChange={event => setQuery(event.target.value)}
						placeholder={t("settings.search")}
						aria-label={t("tools.capabilityPanelSearch")}
					/>
				</label>
			</div>
			<div className="gui-side-panel-scroll" onScroll={navThumb.onScroll}>
				{visible.length === 0 ? (
					<div className="gui-side-panel-empty">
						<div className="gui-side-panel-empty-title">{t("tools.capabilityPanelNoMatches")}</div>
					</div>
				) : (
					<div className="gui-side-panel-section gui-capability-nav-list" role="tablist" ref={navThumb.setRoot}>
						<div className="gui-side-panel-section-title">
							<Icon name="star" className="h-3.5 w-3.5 shrink-0" />
							<span>{t("tools.capabilityPanelBrowse")}</span>
							<span className="gui-side-panel-count">{visible.length}</span>
						</div>
						<span className="gui-slide-thumb" ref={navThumb.thumbRef} aria-hidden="true" />
						{visible.map(entry => {
							const active = nav.tab === entry.id;
							return (
								<button
									key={entry.id}
									type="button"
									role="tab"
									data-capability-tab={entry.id}
									data-thumb-active={active ? "" : undefined}
									aria-selected={active}
									className={`gui-side-panel-row${active ? " gui-side-panel-row--active" : ""}`}
									onClick={() => emitCapabilityNavAction({ type: "select", tab: entry.id })}
								>
									<Icon name={entry.icon} className="gui-side-panel-row-meta h-3.5 w-3.5 shrink-0" />
									<span className="gui-side-panel-row-label">{entry.label}</span>
									{entry.count !== null && <span className="gui-side-panel-count">{entry.count}</span>}
								</button>
							);
						})}
					</div>
				)}
			</div>
		</aside>
	);
}
