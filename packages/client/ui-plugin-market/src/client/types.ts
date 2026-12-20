import type { LucideIcon } from "lucide-react";
import {
	Activity,
	BookOpen,
	Boxes,
	Braces,
	ChartNoAxesColumn,
	Clapperboard,
	Cloud,
	Container,
	Cpu,
	CreditCard,
	Database,
	Eraser,
	FileText,
	FlaskConical,
	Gamepad2,
	GitBranch,
	Globe,
	HardDrive,
	Layers,
	ListChecks,
	MessageSquare,
	MonitorCog,
	MonitorPlay,
	Network,
	Package,
	Palette,
	PenTool,
	Plug,
	Puzzle,
	Search,
	ShieldCheck,
	Siren,
	Wallet,
	Wrench,
} from "lucide-react";

/**
 * Plugin entry shape consumed by the GUI. Mirrors the wire-side
 * MarketplacePluginEntry from `@musepi/pi-coding-agent/extensibility/plugins/marketplace`,
 * trimmed to the fields the card renders. Keeping this local (rather than
 * importing from the coding-agent package) avoids dragging the agent
 * runtime into the browser bundle — the client-core is a peer over a
 * WebSocket and shouldn't carry the host's plugin discovery layer.
 *
 * `icon` may name a vector icon (`"lucide:wrench"` or `"wrench"`), carry an
 * http(s)/file artwork URI, or be a declared text glyph (emoji, symbol).
 * `MarketplaceEntryIcon` renders artwork as an image and a glyph as itself;
 * identifiers resolve through the keyword table below. The resolver alone
 * (no renderer) falls back to Lucide for anything it cannot name.
 */
export interface MarketplaceCardEntry {
	name: string;
	version?: string;
	description?: string;
	author?: string;
	category?: string;
	tags?: readonly string[];
	homepage?: string;
	repository?: string;
	license?: string;
	/** Optional lucide icon name (`"lucide:wrench"` or `"wrench"`). */
	icon?: string;
	/** True when the plugin is already installed locally. */
	installed?: boolean;
	/** Effective enablement of the active install. */
	enabled?: boolean;
	/** Scope of the active install; project shadows user. */
	installedScope?: "user" | "project" | null;
	/** Version of the active install (project scope shadowing user). */
	installedVersion?: string;
	/** Catalog version is newer than the active install. */
	updateAvailable?: boolean;
	/**
	 * Newest version known for this plugin (catalog version or the newest
	 * published tag the daemon has read). The update badge's target version:
	 * the catalog string alone lags upstream releases, and the detail dialog
	 * already offers the tags — this is what lets the card agree with it.
	 */
	latestVersion?: string;
	/**
	 * True for a plugin that ships with the app (bundled inventory) rather
	 * than a marketplace catalog entry. Such entries only ever appear as
	 * collection members: they are already present, cannot be installed or
	 * removed through the market, and have no marketplace detail to open.
	 */
	bundled?: boolean;
	/**
	 * Versions the plugin's repository publishes, newest first (detail only).
	 * Always contains the catalog and installed versions; a repository with no
	 * tags therefore yields the single version the catalog names.
	 */
	versions?: readonly string[];
	/** Catalog now resolves to a different source than the installed copy. */
	sourceChanged?: boolean;
	/**
	 * Where the catalog resolves now (`repo` or `repo (dir)`), shown by the
	 * reinstall confirmation. Present with {@link sourceChanged}.
	 */
	source?: string;
	/** True while an install/remove/upgrade request is in flight. */
	busy?: boolean;
	/** Total installs across the marketplace; omit if unknown. */
	installs?: number;
	/** Marketplace display name; used by the grid for grouping. */
	marketplace?: string;
	/**
	 * False for a plugin found by GitHub topic: the tag is its author's own
	 * claim and nobody read the code. Absent means the entry came from a
	 * catalog this project curates, so it needs no warning.
	 */
	reviewed?: boolean;
	/** `owner/repo` for a discovered plugin, which is what it installs by. */
	repo?: string;
	/** Star count, shown for discovered plugins to help judge a stranger. */
	stars?: number;
}

/**
 * Card-click handler. The host-side {@link MarketplaceGrid} surfaces
 * install/remove via {@link onInstall}/onRemove, and click for the
 * default action (open detail). Use `kind: "open" | "install" | "remove"`
 * to disambiguate which affordance fired.
 */
export interface MarketplaceCardAction {
	kind: "open" | "install" | "remove" | "upgrade";
	entry: MarketplaceCardEntry;
	/**
	 * Version chosen in the detail dialog. Omitted means the catalog's
	 * current version, which is the only option when the repository
	 * publishes no tags.
	 */
	targetVersion?: string;
	/** Optional DOM element the open transition should morph from (e.g. a collection sheet row). */
	originEl?: HTMLElement | null;
	/** Optional synchronous callback run inside the View Transition update (e.g. closing the collection sheet). */
	onTransitionUpdate?: () => void;
}

/**
 * Versions that are actually ahead of the installed one, newest first.
 *
 * The list arrives sorted (see the daemon's `marketplace.detail`), so the
 * installed version's position is the whole comparison — the browser never
 * needs a second, drifting copy of the version comparator. When the installed
 * version is absent from the list every entry is a candidate.
 */
export function upgradableVersions(
	versions: readonly string[] | undefined,
	installedVersion: string | undefined,
): string[] {
	if (versions === undefined || versions.length === 0) return [];
	const installedIndex = installedVersion === undefined ? -1 : versions.indexOf(installedVersion);
	return installedIndex === -1 ? [...versions] : versions.slice(0, installedIndex);
}

/** One custom marketplace source as served by `marketplace.sources.list`. */
export interface MarketplaceSource {
	name: string;
	sourceType: "github" | "git" | "url" | "local";
	sourceUri: string;
	addedAt: string;
	updatedAt: string;
}

/**
 * Vector icon resolution for the GUI. The terminal keeps its emoji table
 * (`coding-agent/extensibility/plugins/marketplace/icon-resolver`); the
 * desktop card renders lucide components so every entry shares one stroke
 * weight and palette. Category icons double as the named-icon vocabulary,
 * which keeps `icon: "lucide:security"` and `category: "security"` aligned.
 */
const CATEGORY_ICONS: Readonly<Record<string, LucideIcon>> = {
	security: ShieldCheck,
	testing: FlaskConical,
	data: ChartNoAxesColumn,
	ai: Cpu,
	web: Globe,
	devops: Container,
	database: Database,
	productivity: ListChecks,
	messaging: MessageSquare,
	finance: Wallet,
	design: Palette,
	media: Clapperboard,
	docs: BookOpen,
	game: Gamepad2,
	search: Search,
	storage: HardDrive,
	monitoring: Activity,
	network: Network,
	utility: Wrench,
	integration: Plug,
};

/** Common lucide names an author may write after `lucide:`. */
const NAMED_ICONS: Readonly<Record<string, LucideIcon>> = {
	...CATEGORY_ICONS,
	activity: Activity,
	book: BookOpen,
	bookopen: BookOpen,
	boxes: Boxes,
	braces: Braces,
	chart: ChartNoAxesColumn,
	chartnoaxescolumn: ChartNoAxesColumn,
	clapperboard: Clapperboard,
	cloud: Cloud,
	code: Braces,
	container: Container,
	cpu: Cpu,
	creditcard: CreditCard,
	database: Database,
	docs: BookOpen,
	eraser: Eraser,
	filetext: FileText,
	flask: FlaskConical,
	flaskconical: FlaskConical,
	gamepad: Gamepad2,
	git: GitBranch,
	gitbranch: GitBranch,
	globe: Globe,
	harddrive: HardDrive,
	layers: Layers,
	listchecks: ListChecks,
	message: MessageSquare,
	messagesquare: MessageSquare,
	monitorcog: MonitorCog,
	monitorplay: MonitorPlay,
	network: Network,
	package: Package,
	palette: Palette,
	pentool: PenTool,
	plug: Plug,
	puzzle: Puzzle,
	search: Search,
	shield: ShieldCheck,
	shieldcheck: ShieldCheck,
	siren: Siren,
	wallet: Wallet,
	wrench: Wrench,
};

const KEYWORD_ICONS: ReadonlyArray<readonly [RegExp, LucideIcon]> = [
	[/^github/, GitBranch],
	[/^playwright|^puppeteer|^selenium/, MonitorPlay],
	[/^chrome[-_]?devtools/, MonitorCog],
	[/^aws|^gcp|^google[-_]?cloud|^azure/, Cloud],
	[/^docker/, Container],
	[/^kubernetes|^k8s/, Boxes],
	[/^terraform/, Layers],
	[/^postgres|^psql|^mysql|^sqlite|^mongo|^redis/, Database],
	[/^stripe/, CreditCard],
	[/^slack|^discord/, MessageSquare],
	[/^notion/, FileText],
	[/^figma/, PenTool],
	[/^linear|^jira/, ListChecks],
	[/^sentry/, Siren],
	[/^grafana|^prometheus/, Activity],
	[/^openai|^anthropic|^claude|^gemini|^ollama/, Cpu],
	[/mcp/, Plug],
	[/skill/, Puzzle],
	[/lsp/, Braces],
	[/^lint|^eslint|^prettier|^format/, Eraser],
	[/test|^jest|^pytest|^vitest/, FlaskConical],
	[/doc|^mdx|^markdown/, BookOpen],
];

const NEUTRAL_ICON = Package;

/**
 * Design-system content marker (M3.7d): a marketplace package declares
 * itself a design-system pack by setting its catalog `category` or one of
 * its `tags` to one of these values (case-insensitive). Exact match after
 * lowercasing + trimming — `design` alone is deliberately NOT a marker
 * (too broad: icons/UI kits also categorize as design). Wire-compatible:
 * pure derivation over existing catalog fields, no daemon change.
 */
const DESIGN_SYSTEM_MARKERS: readonly string[] = ["design-system", "design system", "design_system", "designsystem"];

/**
 * True when a marketplace catalog entry declares design-system content —
 * the capability center renders a 「设计体系」 badge on those cards so
 * design-system packs are discoverable in the market tab.
 */
export function hasDesignSystemContent(entry: Pick<MarketplaceCardEntry, "category" | "tags">): boolean {
	const haystack = [entry.category ?? "", ...(entry.tags ?? [])].map(v => v.trim().toLowerCase());
	return haystack.some(v => (DESIGN_SYSTEM_MARKERS as readonly string[]).includes(v));
}

/**
 * Resolve the best vector icon for an entry: recognized explicit name →
 * category → keyword scan → neutral package. An explicit value that reads
 * as an icon identifier (for example `tabler:test-pipe`) also gets a
 * keyword pass before the category fallback. This is also the fallback for
 * emoji, arbitrary glyphs, and artwork that fails to load.
 */
export function resolveCardIcon(entry: Pick<MarketplaceCardEntry, "icon" | "name" | "category" | "tags">): LucideIcon {
	if (entry.icon) {
		const raw = entry.icon.trim().toLowerCase();
		const named = NAMED_ICONS[raw.replace(/^lucide:/, "").replace(/[\s_-]/g, "")];
		if (named !== undefined) return named;
		if (/^[a-z0-9][a-z0-9:-]*$/.test(raw)) {
			for (const [pattern, icon] of KEYWORD_ICONS) {
				if (pattern.test(raw)) return icon;
			}
		}
	}
	if (entry.category) {
		const cat = CATEGORY_ICONS[entry.category.toLowerCase()];
		if (cat !== undefined) return cat;
	}
	const needle = `${entry.name} ${(entry.tags ?? []).join(" ")}`.toLowerCase();
	for (const [pattern, icon] of KEYWORD_ICONS) {
		if (pattern.test(needle)) return icon;
	}
	return NEUTRAL_ICON;
}
