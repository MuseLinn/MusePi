/**
 * Project provider metadata into read-only, env-safe names.
 *
 * Naming: `OP_` / `BW_` / `BWS_` + slug of the item title, plus `_FIELD` for
 * extra fields. Names fit the local secret pattern `[A-Z][A-Z0-9_]{0,63}`
 * (capped at 63), local names win conflicts, and a colliding provider entry
 * gets a stable suffix from the first six characters of its item id.
 */

import { PROVIDER_LABELS, type ProviderItemMeta, type ProviderKind } from "./types";

export const PROVIDER_PREFIX: Readonly<Record<ProviderKind, string>> = {
	onepassword: "OP",
	bitwarden: "BW",
	"bitwarden-secrets": "BWS",
};

export const MAX_PROJECTED_NAME_LENGTH = 63;

export interface ProjectedSource {
	readonly provider: ProviderKind;
	readonly label: string;
	readonly vault?: string;
}

export interface ProjectedLoginView {
	readonly site: string;
	readonly hosts: readonly string[];
	readonly exactHost: boolean;
	readonly username: string;
	readonly hasTotp: boolean;
}

export interface ProjectedProviderEntry {
	/** Tool-facing env-safe unique name (`OP_ …`). */
	readonly name: string;
	readonly provider: ProviderKind;
	readonly providerLabel: string;
	readonly providerItemId: string;
	/** Provider-local unique name passed to `CredentialProvider.read`. */
	readonly providerItemName: string;
	readonly title: string;
	readonly kind: "secret" | "login";
	/** Extra field label; undefined for the main value / login. */
	readonly field?: string;
	readonly vault?: string;
	readonly source: ProjectedSource;
	readonly readOnly: true;
	readonly readable: boolean;
	readonly login?: ProjectedLoginView;
}

export interface ProjectProviderOptions {
	/** Names owned by local entries (or other providers); these always win. */
	readonly reservedLocalNames?: ReadonlySet<string>;
}

function sanitizePart(value: string): string {
	const normalized = value
		.toUpperCase()
		.replace(/[^A-Z0-9]+/gu, "_")
		.replace(/^_+/u, "")
		.replace(/_+/gu, "_")
		.replace(/_+$/u, "");
	return normalized;
}

/** ASCII env-safe slug; non-ASCII/empty titles fall back to `fallback`. */
export function providerNameSlug(value: string, fallback: string): string {
	const slug = sanitizePart(value);
	return slug === "" ? fallback : slug;
}

function itemSuffix(itemId: string): string {
	const cleaned = itemId.replace(/[^A-Za-z0-9]/gu, "").toUpperCase();
	return (cleaned.slice(0, 6) || "000000").padEnd(6, "0");
}

function fitName(base: string, suffix?: string): string {
	if (suffix === undefined || suffix === "") {
		return base.slice(0, MAX_PROJECTED_NAME_LENGTH).replace(/_+$/u, "");
	}
	const tail = `_${suffix}`;
	const headMax = Math.max(1, MAX_PROJECTED_NAME_LENGTH - tail.length);
	const head = base.slice(0, headMax).replace(/_+$/u, "");
	return `${head}${tail}`;
}

function allocateName(base: string, itemId: string, used: Set<string>, reserved: ReadonlySet<string>): string {
	const taken = (name: string): boolean => used.has(name) || reserved.has(name);
	if (!taken(base)) return base;
	const token = itemSuffix(itemId);
	let candidate = fitName(base, token);
	let counter = 2;
	while (taken(candidate)) {
		candidate = fitName(base, `${token}${counter}`);
		counter++;
	}
	return candidate;
}

/**
 * Project all metadata entries of one provider. Output order follows sorted
 * item ids so collision suffixes are deterministic regardless of upstream
 * list ordering.
 */
export function projectProviderItems(
	kind: ProviderKind,
	label: string,
	items: readonly ProviderItemMeta[],
	options: ProjectProviderOptions = {},
): ProjectedProviderEntry[] {
	const reserved = options.reservedLocalNames ?? new Set<string>();
	const used = new Set<string>();
	const prefix = PROVIDER_PREFIX[kind];
	const providerLabel = label.trim() === "" ? PROVIDER_LABELS[kind] : label;
	const out: ProjectedProviderEntry[] = [];
	const sorted = [...items].sort((left, right) => left.id.localeCompare(right.id));
	for (const item of sorted) {
		const titleSlug = providerNameSlug(item.title, "ITEM");
		const mainBase = fitName(`${prefix}_${titleSlug}`);
		const mainName = allocateName(mainBase, item.id, used, reserved);
		used.add(mainName);
		const source: ProjectedSource = {
			provider: kind,
			label: providerLabel,
			...(item.vault ? { vault: item.vault } : {}),
		};
		if (item.kind === "login") {
			out.push({
				name: mainName,
				provider: kind,
				providerLabel,
				providerItemId: item.id,
				providerItemName: item.name,
				title: item.title,
				kind: "login",
				...(item.vault ? { vault: item.vault } : {}),
				source,
				readOnly: true,
				readable: item.readable,
				login: {
					site: item.site ?? "",
					hosts: [...(item.hosts ?? [])],
					exactHost: item.exactHost === true,
					username: item.username ?? "",
					hasTotp: item.hasTotp === true,
				},
			});
			continue;
		}
		out.push({
			name: mainName,
			provider: kind,
			providerLabel,
			providerItemId: item.id,
			providerItemName: item.name,
			title: item.title,
			kind: "secret",
			...(item.vault ? { vault: item.vault } : {}),
			source,
			readOnly: true,
			readable: item.readable,
		});
		const fields = [...new Set(item.fields.map(field => field.trim()).filter(Boolean))].sort((left, right) =>
			left.localeCompare(right),
		);
		for (const field of fields) {
			const fieldSlug = providerNameSlug(field, "FIELD");
			const base = fitName(`${prefix}_${titleSlug}_${fieldSlug}`);
			const name = allocateName(base, item.id, used, reserved);
			used.add(name);
			out.push({
				name,
				provider: kind,
				providerLabel,
				providerItemId: item.id,
				providerItemName: item.name,
				title: item.title,
				kind: "secret",
				field,
				...(item.vault ? { vault: item.vault } : {}),
				source,
				readOnly: true,
				readable: item.readable,
			});
		}
	}
	return out;
}
