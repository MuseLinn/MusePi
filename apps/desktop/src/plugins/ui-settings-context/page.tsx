import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { SlidingNumber } from "@musepi/client-core/src/lib/sliding-number";
import { Icon, InspectorCard, LiquidPrismGauge, StatTile } from "@musepi/client-ui-primitives";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import { DirectoryListEditor } from "@musepi/client-ui-settings-form/src/client/DirectoryListEditor";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { pickDirectory } from "../../lib/electron";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

/**
 * Live Hero Card for Settings → 上下文: visualizes the auto-compaction
 * horizon inside MusePi's signature LiquidPrismGauge so users grasp their
 * context budget & workspace roots at a glance without reading paragraphs.
 */
function ContextSettingsHero({ rpc, dirCount }: { rpc: RpcClient | null; dirCount: number }): ReactNode {
	const [compactionEnabled, setCompactionEnabled] = useState(true);
	const [thresholdPercent, setThresholdPercent] = useState(85);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown>>("settings.get", {
					keys: ["compaction.enabled", "compaction.thresholdPercent"],
				})
				.then(values => {
					if (!alive || !values) return;
					if (typeof values["compaction.enabled"] === "boolean") {
						setCompactionEnabled(values["compaction.enabled"]);
					}
					const rawPct = values["compaction.thresholdPercent"];
					if (typeof rawPct === "number" && Number.isFinite(rawPct)) {
						setThresholdPercent(Math.min(98, Math.max(40, Math.round(rawPct))));
					}
				})
				.catch(() => {});
		};
		load();
		const onChanged = (): void => load();
		window.addEventListener("musepi:settings-changed", onChanged);
		return () => {
			alive = false;
			window.removeEventListener("musepi:settings-changed", onChanged);
		};
	}, [rpc]);

	const tone = !compactionEnabled
		? "neutral"
		: thresholdPercent >= 90
			? "hot"
			: thresholdPercent >= 85
				? "ok"
				: "warn";

	return (
		<InspectorCard
			variant="hero"
			tone={tone}
			icon={<Icon name="donut-chart" className="h-3.5 w-3.5" />}
			title={t("settings.contextWindow2")}
			meta={
				<span className="gui-ctx-threshold-pill tabular-nums">
					<i className="gui-ctx-threshold-dash" aria-hidden="true" />
					{thresholdPercent}%
				</span>
			}
			className="mb-4"
		>
			<div className="flex flex-wrap items-center gap-4 pt-0.5">
				<LiquidPrismGauge
					percent={compactionEnabled ? thresholdPercent : null}
					threshold={thresholdPercent}
					size={74}
					label={t("settings.contextWindow2")}
					valueNode={compactionEnabled ? <SlidingNumber value={thresholdPercent} /> : undefined}
					secondaryValue={String(dirCount)}
					secondaryLabel="dirs"
				/>
				<div className="grid min-w-[180px] flex-1 grid-cols-2 gap-2">
					<StatTile
						layout="stacked"
						dotTone={compactionEnabled ? "success" : "warn"}
						value={compactionEnabled ? `${thresholdPercent}%` : "OFF"}
						label={t("settings.contextWindow2")}
					/>
					<StatTile layout="stacked" dotTone="input" value={dirCount} label={t("settings.workspaceDirectories")} />
				</div>
			</div>
		</InspectorCard>
	);
}

/**
 * Settings → 上下文: the global default roots every new session inherits.
 *
 * Project-level directories are edited in the project dialog; this block is
 * intentionally the only global list so the two scopes do not blur. The
 * schema row for the same key is excluded below to avoid a second editor.
 */
function WorkspaceDirectoriesSection({
	rpc,
	onCountChange,
}: {
	rpc: RpcClient | null;
	onCountChange?: (count: number) => void;
}): ReactNode {
	const [directories, setDirectories] = useState<string[] | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", { keys: ["workspace.additionalDirectories"] })
			.then(values => {
				if (!alive) return;
				const raw = values?.["workspace.additionalDirectories"];
				const next = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
				setDirectories(next);
				onCountChange?.(next.length);
			})
			.catch(failure => {
				if (alive) setError(failure instanceof Error ? failure.message : String(failure));
			});
		return () => {
			alive = false;
		};
	}, [rpc, onCountChange]);

	const commit = async (next: string[]): Promise<void> => {
		if (!rpc) return;
		const previous = directories ?? [];
		setDirectories(next);
		onCountChange?.(next.length);
		setSaving(true);
		setError(null);
		try {
			await rpc.request("settings.set", { key: "workspace.additionalDirectories", value: next });
		} catch (failure) {
			setDirectories(previous);
			onCountChange?.(previous.length);
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setSaving(false);
		}
	};

	return (
		<section className="gui-settings-group">
			<div className="gui-settings-group-label">{t("settings.workspaceDirectories")}</div>
			<div className="gui-settings-group-card">
				<p className="gui-settings-directories-desc">{t("settings.workspaceDirectoriesDescription")}</p>
				<div className="gui-settings-directories">
					{directories === null ? (
						<p className="gui-directory-empty">{t("settings.loading2")}</p>
					) : (
						<DirectoryListEditor
							directories={directories}
							disabled={saving}
							max={64}
							emptyHint={t("settings.workspaceDirectoriesEmpty")}
							onChange={next => void commit(next)}
							onPick={() => pickDirectory()}
						/>
					)}
					{error && (
						<p className="gui-project-dialog-error" role="alert">
							{error}
						</p>
					)}
				</div>
			</div>
		</section>
	);
}

/** Settings → 上下文: TUI context-tab parity (general/compaction/
 *  TTSR/experimental groups), schema driven. */
export default function ContextSettingsPage({ rpc }: SlotProps): ReactNode {
	const [dirCount, setDirCount] = useState(0);
	return (
		<>
			<ContextSettingsHero rpc={rpc ?? null} dirCount={dirCount} />
			<WorkspaceDirectoriesSection rpc={rpc ?? null} onCountChange={setDirCount} />
			<SchemaTabSection rpc={rpc ?? null} tabs={["context"]} excludeKeys={["workspace.additionalDirectories"]} />
		</>
	);
}
