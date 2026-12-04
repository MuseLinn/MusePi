import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import type { RpcClient } from "../../lib/rpc";
import { CompactionThresholdRowEditor } from "../composer/compaction-threshold-editor";
import { type SchemaItem, SchemaSettings } from "../SchemaSettings";
import { TaskCardStylePreview } from "../settings-rows/task-card-style-preview";

/** Schema-driven settings tab: fetches settings.schema + current values
 *  from the daemon and renders every item via {@link SchemaSettings}.
 *  Changes are optimistic settings.set calls (reverted on failure). */
export function SchemaTabSection({
	rpc,
	tabs,
	groups,
	excludeGroups,
	excludeKeys,
	excludePrefixes,
	conditions,
	onChanged,
}: {
	rpc: RpcClient | null;
	tabs: string[];
	/** Optional ui.group filter: when set, only items in these groups
	 * render (e.g. the voice page selects the "Speech" group within its
	 * dedicated voice tab). */
	groups?: readonly string[];
	/** Optional ui.group exclude: items in these groups are skipped even
	 * when no `groups` include filter is set, so a page can suppress a
	 * group owned by another settings surface. */
	excludeGroups?: readonly string[];
	/** Optional key exclude: individual settings keys are skipped even when
	 * their group renders (e.g. the tools tab excludes `computer.glow` —
	 * the browser & desktop tab owns a live-apply custom row for it). */
	excludeKeys?: readonly string[];
	/** Optional key-prefix exclude: every key starting with one of these
	 * prefixes is skipped (e.g. the voice page drops all `stt.` rows when
	 * the 语音输入 plugin unit is disabled — the page is plugin-driven). */
	excludePrefixes?: readonly string[];
	/** Condition evaluators that need GUI-side state (plugin registry, …)
	 *  not present in the fetched settings values. Memoize at the call site. */
	conditions?: Record<string, (values: Record<string, unknown>) => boolean>;
	/** Notified after a setting write succeeds, for pages with live state. */
	onChanged?: (key: string, value: unknown) => void;
}): ReactNode {
	const [schema, setSchema] = useState<SchemaItem[] | null>(null);
	const [values, setValues] = useState<Record<string, unknown>>({});
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, SchemaItem[]>>("settings.schema", { tabs })
			.then(async res => {
				if (!alive) return;
				const all = (res[tabs[0] ?? ""] ?? []) as SchemaItem[];
				// `groups`/`excludeGroups` name a schema `ui.group` id and the
				// comparison is exact, so a misspelling ("images" for "Images")
				// matched nothing: the group rendered empty on one page while its
				// rows leaked into the other. A name no row declares is a
				// call-site mistake — reported, never silently empty.
				//
				// Only meaningful once rows arrive: an older daemon (or a tab whose
				// plugin unit is unloaded) answers with nothing, and "no rows" there
				// says nothing about the filter name.
				const declared = new Set(all.map(i => i.ui?.group).filter((group): group is string => !!group));
				if (all.length > 0) {
					for (const name of [...(groups ?? []), ...(excludeGroups ?? [])]) {
						if (declared.has(name)) continue;
						throw new Error(
							`SchemaTabSection: group "${name}" is not declared by any ${tabs.join(", ")} setting (declared: ${[...declared].join(", ")})`,
						);
					}
				}
				const items = groups
					? all.filter(i => i.ui?.group !== undefined && groups.includes(i.ui.group))
					: excludeGroups
						? all.filter(i => i.ui?.group === undefined || !excludeGroups.includes(i.ui.group))
						: all;
				const filtered = excludeKeys ? items.filter(i => !excludeKeys.includes(i.key)) : items;
				const byPrefix = excludePrefixes
					? filtered.filter(i => !excludePrefixes.some(p => i.key.startsWith(p)))
					: filtered;
				setSchema(byPrefix);
				const vals = await rpc.request<Record<string, unknown>>("settings.get", { keys: byPrefix.map(i => i.key) });
				if (alive) {
					setValues(vals ?? {});
					setError(null);
				}
			})
			.catch(err => alive && setError(err instanceof Error ? err.message : String(err)));
		return () => {
			alive = false;
		};
	}, [rpc, tabs, groups, excludeGroups, excludeKeys, excludePrefixes]);
	const onChange = (key: string, value: unknown): void => {
		if (!rpc) return;
		// Optimistic flip; revert on failure.
		setValues(prev => ({ ...prev, [key]: value }));
		void rpc
			.request("settings.set", { key, value })
			.then(() => {
				setError(null);
				onChanged?.(key, value);
			})
			.catch(err => {
				setValues(prev => {
					const next = { ...prev };
					delete next[key];
					return next;
				});
				setError(err instanceof Error ? err.message : String(err));
			});
	};
	return (
		<SchemaSettings
			items={schema ?? []}
			values={values}
			onChange={onChange}
			error={error}
			conditions={conditions}
			renderExtra={(key, value, commit) =>
				key === "display.taskCardStyle" ? (
					<TaskCardStylePreview value={value} onPick={style => commit("display.taskCardStyle", style)} />
				) : key === "compaction.modelThresholds" ? (
					<CompactionThresholdRowEditor
						value={value}
						onCommit={next => commit("compaction.modelThresholds", next)}
					/>
				) : null
			}
		/>
	);
}
