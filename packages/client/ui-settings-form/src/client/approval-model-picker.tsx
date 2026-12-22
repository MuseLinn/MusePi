/**
 * The approval-model picker: `approval.model`'s dedicated control.
 *
 * The stored value keeps its four-state semantics untouched ("" follow
 * session model / "none" always ask / "@role" / "provider/model"); this
 * control only changes how a value is CHOSEN. Options are the two
 * built-in stances, the model-role aliases (built-ins first, then any
 * extra keys the daemon's `modelRoles` record defines), and the catalog
 * models grouped by provider — the same `models.listAvailable` source
 * the bot model menu reads. A stored value the catalog no longer lists
 * stays selectable as itself, so a retired model or deleted role never
 * reads as unconfigured or gets silently rewritten.
 *
 * Dedicated-control route (the schema form's `renderExtra` seam): the
 * schema's static `ui.options` cannot carry a live catalog, and this
 * form has no dynamic-options source, so the field mounts here instead
 * of becoming a select with a stale frozen list.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { GuiSelect, type SelectOption } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useMemo, useState } from "react";

interface CatalogModelRow {
	id: string;
	name?: string;
	provider: string;
	providerLabel?: string;
	kind?: "chat" | "image" | "video" | "decision";
}

/** Built-in role order; user-defined `modelRoles` keys follow in record order. */
const BUILTIN_ROLES = ["smol", "default", "slow"] as const;

export function approvalModelOptions(
	value: string,
	modelRoles: Record<string, string> | undefined,
	models: readonly CatalogModelRow[],
): SelectOption<string>[] {
	const options: SelectOption<string>[] = [
		{ value: "", label: t("settings.approvalModelFollow") },
		{ value: "none", label: t("settings.approvalModelNone") },
	];
	const roleNames = [
		...BUILTIN_ROLES,
		...Object.keys(modelRoles ?? {}).filter(name => !(BUILTIN_ROLES as readonly string[]).includes(name)),
	];
	for (const role of roleNames) {
		options.push({ value: `@${role}`, label: `@${role}`, group: t("settings.approvalModelRoles") });
	}
	const decisionModels = models.filter(model => model.kind === "decision");
	const regularModels = models.filter(model => model.kind !== "decision");
	for (const model of decisionModels) {
		if (!model.id || !model.provider) continue;
		const baseGroup = model.providerLabel || model.provider;
		options.push({
			value: `${model.provider}/${model.id}`,
			label: model.name ?? model.id,
			group: `${baseGroup} · Decision`,
		});
	}
	for (const model of regularModels) {
		if (!model.id || !model.provider) continue;
		options.push({
			value: `${model.provider}/${model.id}`,
			label: model.name ?? model.id,
			group: model.providerLabel || model.provider,
		});
	}
	// Keep a stored value outside the current lists selectable as itself.
	if (value !== "" && !options.some(option => option.value === value)) {
		options.push({ value, label: value });
	}
	return options;
}

export function ApprovalModelPicker({
	value,
	modelRoles,
	rpc,
	onPick,
}: {
	value: string;
	modelRoles?: Record<string, string>;
	rpc: RpcClient | null;
	onPick(value: string): void;
}): ReactNode {
	const [models, setModels] = useState<CatalogModelRow[]>([]);
	// The tab fetch only carries this tab's keys, so `modelRoles` may not be
	// among them: fall back to reading the record directly (built-ins still
	// list when the read fails).
	const [fetchedRoles, setFetchedRoles] = useState<Record<string, string> | undefined>(undefined);
	useEffect(() => {
		if (!rpc || modelRoles !== undefined) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", { keys: ["modelRoles"] })
			.then(res => {
				if (!alive) return;
				const record = res?.modelRoles;
				if (record && typeof record === "object") setFetchedRoles(record as Record<string, string>);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, modelRoles]);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<CatalogModelRow[]>("models.listAvailable", { includeDecision: true })
			.then(rows => {
				if (alive) setModels(Array.isArray(rows) ? rows : []);
			})
			.catch(() => {
				// Catalog unreachable: follow/none/roles still work; a stored
				// model value stays echoed by approvalModelOptions.
			});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const options = useMemo(
		() => approvalModelOptions(value, modelRoles ?? fetchedRoles, models),
		[value, modelRoles, fetchedRoles, models],
	);

	return (
		<GuiSelect
			className="gui-settings-select !w-auto max-w-[240px]"
			value={value}
			ariaLabel={t("settings.approvalModel")}
			onChange={onPick}
			options={options}
		/>
	);
}
