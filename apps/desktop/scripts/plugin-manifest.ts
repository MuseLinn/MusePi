/**
 * Slot declarations lifted from a plugin's entry module at build time.
 *
 * The daemon assembles every surface from the build manifest instead of mounting
 * each plugin's cordis fiber at boot, so a declaration that never reaches the
 * manifest is a surface that silently never mounts. Both halves below exist to
 * keep that from being a matter of care:
 *
 * - a register call declares more than its slot (order, availability), and a
 *   dropped field changes behaviour rather than presentation — an `on-demand`
 *   tab becomes a permanent rail entry;
 * - one plugin owns several surfaces, so declarations accumulate per entry
 *   module instead of replacing each other.
 */

export interface DeclaredSlot {
	slot: string;
	moduleUrl: string;
	label?: string;
	order?: number;
	id?: string;
	/** Keyed-seat dispatch key (entryKey analog). */
	key?: string;
	/** chat.node multi-key spelling, lifted like `key` for the manifest path. */
	entryKinds?: string[];
	availability?: string;
	/** Settings-page nav identity (dsh `settings.section` owner options). */
	icon?: string;
	keywords?: string[];
}

/** The manifest row a declaration compiles down to. */
export interface ManifestDeclaration {
	slot: string;
	file: string;
	css?: string;
	label?: string;
	order?: number;
	id?: string;
	key?: string;
	entryKinds?: string[];
	availability?: string;
	icon?: string;
	keywords?: string[];
}

/** Every `register({...})` in a plugin entry module, read from its source.
 *
 *  A register call is a literal object, so its fields can be lifted without
 *  evaluating the module. A plugin that computes its slot at runtime simply
 *  yields no row here and keeps the daemon's load path. */
export function parseDeclaredSlots(source: string): DeclaredSlot[] {
	const rows: DeclaredSlot[] = [];
	for (const match of source.matchAll(/register\(\{([^}]*)\}\)/g)) {
		const body = match[1] ?? "";
		const slot = /slot:\s*"([^"]+)"/.exec(body)?.[1];
		const moduleUrl = /moduleUrl:\s*"\.\/([^"]+)"/.exec(body)?.[1];
		if (slot === undefined || moduleUrl === undefined) continue;
		const label = /label:\s*"([^"]+)"/.exec(body)?.[1];
		const order = /order:\s*(-?\d+)/.exec(body)?.[1];
		const availability = /availability:\s*"([^"]+)"/.exec(body)?.[1];
		const id = /(?:^|[\s,{])id:\s*"([^"]+)"/.exec(body)?.[1];
		const key = /(?:^|[\s,{])key:\s*"([^"]+)"/.exec(body)?.[1];
		const entryKindsRaw = /entryKinds:\s*\[([^\]]*)\]/.exec(body)?.[1];
		const entryKinds = entryKindsRaw
			? [...entryKindsRaw.matchAll(/"([^"]+)"/g)].map(match => match[1] as string)
			: undefined;
		const icon = /icon:\s*"([^"]+)"/.exec(body)?.[1];
		const keywordsRaw = /keywords:\s*\[([^\]]*)\]/.exec(body)?.[1];
		const keywords = keywordsRaw
			? [...keywordsRaw.matchAll(/"([^"]+)"/g)].map(match => match[1] as string)
			: undefined;
		rows.push({
			slot,
			moduleUrl: `./${moduleUrl}`,
			...(label ? { label } : {}),
			...(order ? { order: Number(order) } : {}),
			...(id ? { id } : {}),
			...(key ? { key } : {}),
			...(entryKinds && entryKinds.length > 0 ? { entryKinds } : {}),
			...(availability ? { availability } : {}),
			...(icon ? { icon } : {}),
			...(keywords && keywords.length > 0 ? { keywords } : {}),
		});
	}
	return rows;
}

/** One rail destination a plugin entry registers as a literal object. */
export interface DeclaredDestination {
	id: string;
	label: string;
	icon: string;
	morphIcon?: { idle: string; current: string };
	panelId?: string;
	keepsLane?: boolean;
	order?: number;
}

/** The manifest row one destination declaration compiles down to. */
export type ManifestDestination = DeclaredDestination;

/** Blank out JS comments while keeping strings intact, so a commented-out
 *  example registration is not lifted into the manifest. */
function stripJsComments(source: string): string {
	let out = "";
	let quote: string | null = null;
	for (let i = 0; i < source.length; i++) {
		const ch = source[i] as string;
		const next = source[i + 1];
		if (quote !== null) {
			out += ch;
			if (ch === "\\") {
				if (next !== undefined) out += next;
				i += 1;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			quote = ch;
			out += ch;
			continue;
		}
		if (ch === "/" && next === "/") {
			while (i < source.length && source[i] !== "\n") {
				out += " ";
				i += 1;
			}
			if (i < source.length) out += "\n";
			continue;
		}
		if (ch === "/" && next === "*") {
			out += "  ";
			i += 2;
			while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
				out += source[i] === "\n" ? "\n" : " ";
				i += 1;
			}
			if (i < source.length) out += "  ";
			i += 1;
			continue;
		}
		out += ch;
	}
	return out;
}

/** Balanced `{...}` bodies of literal object arguments to one call form. */
function literalObjectBodies(source: string, call: RegExp): string[] {
	const bodies: string[] = [];
	const clean = stripJsComments(source);
	for (const match of clean.matchAll(call)) {
		const callEnd = (match.index ?? 0) + match[0].length;
		const open = clean.indexOf("{", callEnd);
		if (open < 0 || clean.slice(callEnd, open).trim().length > 0) continue;
		let depth = 0;
		let quote: string | null = null;
		let end = -1;
		for (let i = open; i < clean.length; i++) {
			const ch = clean[i] as string;
			if (quote !== null) {
				if (ch === "\\") i += 1;
				else if (ch === quote) quote = null;
				continue;
			}
			if (ch === '"' || ch === "'" || ch === "`") {
				quote = ch;
				continue;
			}
			if (ch === "{") depth += 1;
			else if (ch === "}") {
				depth -= 1;
				if (depth === 0) {
					end = i;
					break;
				}
			}
		}
		if (end > open) bodies.push(clean.slice(open + 1, end));
	}
	return bodies;
}

/** Every literal `destinations.register({...})` / `registerDestination({...})`
 *  in a plugin entry module, read without evaluating the module. A destination
 *  computed at runtime simply yields no row and keeps the daemon's load path. */
export function parseDeclaredDestinations(source: string): DeclaredDestination[] {
	const out: DeclaredDestination[] = [];
	for (const body of literalObjectBodies(source, /(?:^|[^\w$])(?:destinations\.register|registerDestination)\s*\(/g)) {
		const id = /(?:^|[\s,{])id:\s*"([^"]+)"/.exec(body)?.[1];
		const label = /(?:^|[\s,{])label:\s*"([^"]+)"/.exec(body)?.[1];
		const icon = /(?:^|[\s,{])icon:\s*"([^"]+)"/.exec(body)?.[1];
		if (id === undefined || label === undefined || icon === undefined) continue;
		const morphIdle = /morphIcon:\s*\{\s*idle:\s*"([^"]+)"/.exec(body)?.[1];
		const morphCurrent = /morphIcon:\s*\{[^}]*current:\s*"([^"]+)"/.exec(body)?.[1];
		const panelId = /panelId:\s*"([^"]+)"/.exec(body)?.[1];
		const keepsLane = /keepsLane:\s*true\b/.test(body);
		const orderRaw = /(?:^|[\s,{])order:\s*(-?\d+)/.exec(body)?.[1];
		out.push({
			id,
			label,
			icon,
			...(morphIdle !== undefined && morphCurrent !== undefined
				? { morphIcon: { idle: morphIdle, current: morphCurrent } }
				: {}),
			...(panelId !== undefined ? { panelId } : {}),
			...(keepsLane ? { keepsLane: true } : {}),
			...(orderRaw !== undefined ? { order: Number(orderRaw) } : {}),
		});
	}
	return out;
}

/** Append the declarations one compiled surface contributes to its entry module.
 *
 *  Accumulating is the whole point: the caller visits a plugin once per surface,
 *  and replacing the array would keep only the last surface compiled — the
 *  earlier ones vanish from the manifest and never mount. */
export function mergeDeclarations(
	existing: readonly ManifestDeclaration[] | undefined,
	declared: readonly DeclaredSlot[],
	surface: { relative: string; file: string; css?: string },
): ManifestDeclaration[] {
	return [
		...(existing ?? []),
		...declared
			.filter(row => row.moduleUrl === `./${surface.relative}`)
			.map(row => ({
				slot: row.slot,
				file: surface.file,
				...(surface.css ? { css: surface.css } : {}),
				...(row.label ? { label: row.label } : {}),
				...(row.order !== undefined ? { order: row.order } : {}),
				...(row.id ? { id: row.id } : {}),
				...(row.key ? { key: row.key } : {}),
				...(row.entryKinds && row.entryKinds.length > 0 ? { entryKinds: row.entryKinds } : {}),
				...(row.availability ? { availability: row.availability } : {}),
				...(row.icon ? { icon: row.icon } : {}),
				...(row.keywords && row.keywords.length > 0 ? { keywords: row.keywords } : {}),
			})),
	];
}

/**
 * The call expressions each surface-gated verb is reached through.
 *
 * The namespaced form is the documented one, and its property is frequently
 * not the method name: `ctx.destinations.register` and `ctx.skins.register`
 * carry the verb in the namespace, `ctx.tools.registerView` renames it, and
 * `registerStatusBarSegment` / `registerMarkdownBlock` have no namespaced form
 * at all. So the mapping is written down rather than derived — a derivation
 * that guesses the property from the method name records `false` for the
 * namespaced form, and the daemon then skips that plugin at load time and its
 * surface disappears with no error. Markdown blocks are reached through
 * `ctx.slots.registerMarkdownBlock` or the flat `registerMarkdownBlock`.
 */
export const SURFACE_CALL_PATHS = {
	registerToolView: ["registerToolView", "tools.registerView"],
	registerWidget: ["registerWidget", "slots.registerWidget"],
	registerMarkdownBlock: ["registerMarkdownBlock", "slots.registerMarkdownBlock"],
	registerStatusBarSegment: ["registerStatusBarSegment"],
	registerScrollbarSkin: ["registerScrollbarSkin", "skins.register"],
	registerUiTheme: ["registerUiTheme", "ui.theme"],
	registerDestination: ["registerDestination", "destinations.register"],
} as const;

/**
 * Whether a plugin's entry module registers one of the optional surfaces, so
 * the build manifest can record it and a collector can skip a plugin that
 * declares none — and only a plugin that declares none.
 *
 * Matching is deliberately permissive within a listed path: an unanchored
 * identifier chain is enough, because a false positive costs one plugin load
 * while a false negative loses the surface.
 */
export function declaresSurface(source: string, method: keyof typeof SURFACE_CALL_PATHS): boolean {
	return SURFACE_CALL_PATHS[method].some(path =>
		new RegExp(`(?:^|[^\\w$])${path.replaceAll(".", "\\.")}\\s*\\(`).test(source),
	);
}
