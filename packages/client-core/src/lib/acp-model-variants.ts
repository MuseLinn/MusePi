/**
 * Pure helper for collapsing flat ACP model lists into base model families
 * with selectable effort variants (modeled after Orca's `AcpModelVariantFamilies`).
 *
 * Conservative by design: a trailing effort token (`-low`, `-medium`, `-high`,
 * `-xhigh`, `-max`, `-minimal`, or `/low`..`/max`, or ` (low)`..` (max)`) is
 * folded ONLY when at least two distinct variants share the exact same base id.
 * Singleton ids like `gpt-5` or `foo-max` pass through untouched.
 */

export interface AcpModelEntry {
	readonly id: string;
	readonly label: string;
}

export interface AcpModelEffortVariant {
	readonly effort: string;
	readonly modelId: string;
	readonly label: string;
}

export interface AcpModelFamily {
	readonly id: string;
	readonly label: string;
	/** Concrete model ids ordered by canonical effort ladder when folded;
	 *  length 1 for unfolded singleton models. */
	readonly variants: readonly AcpModelEffortVariant[];
	readonly folded: boolean;
}

const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_RANK = new Map<string, number>(EFFORT_ORDER.map((e, i) => [e, i]));

const ID_SUFFIX_RE = /^(.*?)(?:[-/](minimal|low|medium|high|xhigh|max))$/i;
const LABEL_SUFFIX_RE =
	/^(.*?)(?:\s+\((minimal|low|medium|high|xhigh|max)\)|\s+(minimal|low|medium|high|xhigh|max)|[-/](minimal|low|medium|high|xhigh|max))$/i;

function extractSuffix(id: string): { base: string; effort: string } | null {
	const match = ID_SUFFIX_RE.exec(id);
	if (!match) return null;
	const base = match[1]?.trim() ?? "";
	const effort = match[2]?.toLowerCase() ?? "";
	if (!base || !EFFORT_RANK.has(effort)) return null;
	return { base, effort };
}

function stripLabelSuffix(label: string, fallbackBase: string): string {
	const match = LABEL_SUFFIX_RE.exec(label);
	const stripped = match?.[1]?.trim();
	return stripped || fallbackBase;
}

/**
 * Collapse flat ACP models into ordered families.
 * Preserves first-seen order of each base family.
 */
export function foldAcpModelFamilies(models: readonly AcpModelEntry[]): AcpModelFamily[] {
	interface CandidateGroup {
		base: string;
		items: Array<{ entry: AcpModelEntry; effort: string }>;
	}
	const groupsByBase = new Map<string, CandidateGroup>();
	const parsed = models.map(entry => {
		const split = extractSuffix(entry.id);
		if (split) {
			let group = groupsByBase.get(split.base);
			if (!group) {
				group = { base: split.base, items: [] };
				groupsByBase.set(split.base, group);
			}
			group.items.push({ entry, effort: split.effort });
		}
		return { entry, split };
	});

	const emittedBases = new Set<string>();
	const out: AcpModelFamily[] = [];
	for (const { entry, split } of parsed) {
		if (split) {
			const group = groupsByBase.get(split.base);
			if (group && group.items.length >= 2) {
				const uniqueEfforts = new Set(group.items.map(item => item.effort));
				if (uniqueEfforts.size >= 2) {
					if (emittedBases.has(split.base)) continue;
					emittedBases.add(split.base);
					const variants = [...group.items]
						.sort((a, b) => (EFFORT_RANK.get(a.effort) ?? 99) - (EFFORT_RANK.get(b.effort) ?? 99))
						.map(item => ({
							effort: item.effort,
							modelId: item.entry.id,
							label: item.entry.label,
						}));
					const first = group.items[0]!.entry;
					out.push({
						id: split.base,
						label: stripLabelSuffix(first.label, split.base),
						variants,
						folded: true,
					});
					continue;
				}
			}
		}
		out.push({
			id: entry.id,
			label: entry.label,
			variants: [{ effort: "", modelId: entry.id, label: entry.label }],
			folded: false,
		});
	}
	return out;
}

/** Resolve the owning family and active effort for a concrete model id. */
export function splitAcpModelVariant(
	modelId: string | undefined,
	families: readonly AcpModelFamily[],
): { family: AcpModelFamily; effort: string } | null {
	if (!modelId) return null;
	for (const family of families) {
		for (const variant of family.variants) {
			if (variant.modelId === modelId) {
				return { family, effort: variant.effort };
			}
		}
	}
	return null;
}

/** Resolve a family's display label for compact readouts (e.g. SessionInfoCard). */
export function formatLocalAgentModelLabel(
	localAgent: {
		name: string;
		modelId?: string;
		currentModelId?: string;
		availableModels?: readonly AcpModelEntry[];
	},
	defaultLabel: string,
): string {
	const activeId = localAgent.currentModelId ?? localAgent.modelId;
	if (!activeId) return `${localAgent.name} (${defaultLabel})`;
	const found = localAgent.availableModels?.find(m => m.id === activeId);
	return `${localAgent.name} · ${found?.label?.trim() || activeId}`;
}
