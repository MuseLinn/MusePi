import type {
	EditorMark,
	MentionPreview,
	ReferencePopPreview,
} from "@musepi/client-core/src/components/composer/composer-editor-types";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import {
	extensionDescription,
	extensionDisplayName,
	type ExtensionRegistryData,
	useExtensionRegistry,
} from "@musepi/client-core/src/lib/slot-registry";
import { useLocale } from "@musepi/client-locale/use-locale";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { AtBotEntry } from "@musepi/client-ui-composer/src/composer/completion-menus";
import { resolveMentionChip } from "@musepi/client-ui-composer/src/composer/mention-token";
import type { ReferencedPlugin, ReferencedRule } from "@musepi/client-ui-composer/src/composer/session-references";
import {
	HL_CLASS,
	parseHighlightSpans,
	type ReferenceLabelResolvers,
} from "@musepi/client-ui-composer/src/composer/token-spans";
import type { ComposerAttachment } from "@musepi/client-ui-composer/src/composer/use-attachments";
import { createElement, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

const BOT_FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/** Session id → title for the chips a `@history://` token paints. Cached for
 *  the process: a title changes when someone renames a session, which is not
 *  worth a re-fetch per keystroke. */
export interface CachedPluginRef extends ReferencedPlugin {
	version?: string;
}

export interface CachedRuleRef extends ReferencedRule {
	level?: string;
	subtitle?: string;
}

export interface CachedResourceRef {
	uri: string;
	name: string;
	serverName: string;
	description?: string;
}

export interface ContextRuleRow {
	path: string;
	name: string;
	rel: string;
	level: string;
	depth?: number;
}

const sessionTitles = new Map<string, string>();
const pluginRefs = new Map<string, CachedPluginRef>();
const ruleRefs = new Map<string, CachedRuleRef>();
const resourceRefs = new Map<string, CachedResourceRef>();

/** Title the send-time `<referenced_sessions>` block uses for a session id —
 *  the same cache the @ menu and the chip resolver already fill. */
export function lookupSessionTitle(id: string): string | undefined {
	return sessionTitles.get(id);
}

/** Plugin metadata used by inline chip labels, hover popovers, and send-time
 *  `<referenced_plugins>` blocks. */
export function lookupPluginRef(id: string): CachedPluginRef | undefined {
	return pluginRefs.get(id);
}

/** Rule metadata used by inline chip labels, hover popovers, and send-time
 *  `<referenced_rules>` blocks. */
export function lookupRuleRef(id: string): CachedRuleRef | undefined {
	return ruleRefs.get(id);
}

export function seedPluginRef(ref: CachedPluginRef): void {
	const id = ref.id.trim();
	if (!id) return;
	pluginRefs.set(id, { ...ref, id, name: ref.name.trim() || id });
}

export function seedRuleRef(ref: CachedRuleRef): void {
	const id = ref.id.trim();
	if (!id) return;
	ruleRefs.set(id, { ...ref, id, name: ref.name.trim() || id });
}

export function seedResourceRef(ref: CachedResourceRef): void {
	const uri = ref.uri.trim();
	if (!uri) return;
	resourceRefs.set(uri, { ...ref, uri });
}

/** Collect deduplicated plugin candidates from the shared extension registry. */
export function collectPluginRefs(
	registry: ExtensionRegistryData | null | undefined,
	locale: string,
): CachedPluginRef[] {
	const out: CachedPluginRef[] = [];
	const seen = new Set<string>();
	for (const ext of registry?.extensions ?? []) {
		if (ext.state === "shadowed") continue;
		const id = (ext.packageName || ext.id || ext.name || "").trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const name = extensionDisplayName(ext, locale);
		const desc = extensionDescription(ext, locale)?.trim() || ext.description?.trim() || undefined;
		const entry: CachedPluginRef = {
			id,
			name,
			...(desc ? { description: desc } : {}),
			...(ext.version ? { version: ext.version } : {}),
		};
		seedPluginRef(entry);
		out.push(entry);
	}
	return out;
}

/** Collect deduplicated rule candidates from `context.list` and plugin rule declarations. */
export function collectRuleRefs(
	contextFiles: readonly ContextRuleRow[] | undefined,
	registry: ExtensionRegistryData | null | undefined,
	locale: string,
): CachedRuleRef[] {
	const out: CachedRuleRef[] = [];
	const seen = new Set<string>();
	const relCounts = new Map<string, number>();
	for (const file of contextFiles ?? []) {
		const key = file.rel && file.rel !== file.name ? file.rel : file.name;
		relCounts.set(key, (relCounts.get(key) ?? 0) + 1);
	}
	for (const file of contextFiles ?? []) {
		const preferred = file.rel && file.rel !== file.name ? file.rel : file.name;
		const id = (relCounts.get(preferred) ?? 0) > 1 ? file.path : preferred;
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const entry: CachedRuleRef = {
			id,
			name: file.name,
			filePath: file.path,
			level: file.level,
			subtitle: file.rel && file.rel !== file.name ? file.rel : file.path,
		};
		seedRuleRef(entry);
		out.push(entry);
	}
	for (const ext of registry?.extensions ?? []) {
		if (ext.state === "shadowed") continue;
		const pluginName = extensionDisplayName(ext, locale);
		const pluginId = ext.packageName || ext.id || ext.name;
		const details = ext.declared?.ruleDetails ?? [];
		if (details.length > 0) {
			for (const detail of details) {
				const id = `${pluginId}:${detail.name}`;
				if (seen.has(id)) continue;
				seen.add(id);
				const entry: CachedRuleRef = {
					id,
					name: detail.name,
					pluginName,
					subtitle: detail.filePath ?? pluginName,
					...(detail.filePath ? { filePath: detail.filePath } : {}),
					...(detail.description ? { description: detail.description } : {}),
				};
				seedRuleRef(entry);
				out.push(entry);
			}
		} else {
			for (const ruleName of ext.declared?.items.rules ?? []) {
				const id = `${pluginId}:${ruleName}`;
				if (seen.has(id)) continue;
				seen.add(id);
				const entry: CachedRuleRef = {
					id,
					name: ruleName,
					pluginName,
					subtitle: pluginName,
				};
				seedRuleRef(entry);
				out.push(entry);
			}
		}
	}
	return out;
}

/** Seed a known display title (e.g. from a sidebar session drag payload) so a
 *  dropped `@history://<id>` chip paints its title immediately before the list
 *  RPC finishes or refreshes. */
export function seedSessionTitle(id: string, title: string | undefined): void {
	const trimmedId = id.trim();
	const trimmedTitle = title?.trim();
	if (!trimmedId || !trimmedTitle || trimmedTitle === trimmedId) return;
	sessionTitles.set(trimmedId, trimmedTitle);
}

interface SessionListRow {
	id: string;
	/** Authoritative display title from the daemon (`session.list.title`,
	 *  the same `sessionRowTitle` the sidebar reads). */
	title?: string;
	cwd?: string;
}

interface TitleRpc {
	request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

interface SessionTreeNode {
	entry: { id: string; label?: string };
	label?: string;
	children: SessionTreeNode[];
}

/** Last path segment of a session cwd — `/` and `\` both split (session cwds
 *  are native paths, so a Windows workspace is `D:\…\MusePi`, not `/`-joined). */
function cwdBasename(cwd: string | undefined): string | undefined {
	return cwd?.split(/[\\/]/).filter(Boolean).at(-1);
}

/** Merge `session.list` rows and `session.tree` nodes into an id→title map.
 *
 * The LIST carries the title the sidebar shows (`title`); the tree adds labels
 * for rows the list may omit (sessions from a removed workspace, or a row that
 * only exists in the tree). Reading both — instead of discarding
 * `row.title` — is what keeps a chip from falling back to `01a2401e` when the
 * tree fetch alone comes up short. Pure so it can be tested without an RPC. */
export function buildSessionTitleMap(
	list: readonly SessionListRow[] | undefined,
	tree: readonly SessionTreeNode[] | undefined,
): Map<string, string> {
	const treeLabels = new Map<string, string>();
	const walk = (nodes: readonly SessionTreeNode[]): void => {
		for (const node of nodes) {
			const label = node.entry.label ?? node.label;
			if (label) treeLabels.set(node.entry.id, label);
			walk(node.children ?? []);
		}
	};
	walk(Array.isArray(tree) ? tree : []);
	const titles = new Map<string, string>();
	for (const row of Array.isArray(list) ? list : []) {
		// `||`, not `??`: a blank title (`"   "`) must not shadow the cwd
		// basename — an empty string is "no title", not a title.
		const label = treeLabels.get(row.id) || row.title?.trim() || cwdBasename(row.cwd);
		if (label) titles.set(row.id, label);
	}
	// Tree-only sessions (a row the list omitted) still get a label.
	for (const [id, label] of treeLabels) {
		if (!titles.has(id)) titles.set(id, label);
	}
	return titles;
}

/**
 * Resolve a referenced session's title, fetching the list + tree once on
 * demand. Until the fetch lands the chip falls back to the id slice, so the
 * text never renders as a raw `history://` URL while titles load.
 */
function useSessionTitles(rpc: TitleRpc | null | undefined, text: string): (sessionId: string) => string | undefined {
	const [version, setVersion] = useState(0);
	const enabled = text.includes("history://");
	useEffect(() => {
		if (!rpc || !enabled) return;
		let cancelled = false;
		void Promise.all([
			rpc.request<SessionListRow[]>("session.list", {}).catch(() => []),
			rpc.request<SessionTreeNode[]>("session.tree", {}).catch(() => []),
		]).then(([list, tree]) => {
			if (cancelled) return;
			for (const [id, label] of buildSessionTitleMap(list, tree)) sessionTitles.set(id, label);
			setVersion(v => v + 1);
		});
		return () => {
			cancelled = true;
		};
	}, [rpc, enabled]);
	return useCallback((sessionId: string) => sessionTitles.get(sessionId), [version]);
}

/**
 * Desktop token semantics stay in the desktop package: this hook turns the
 * text + staged chips into the generic `EditorMark[]` the shared CodeMirror
 * editor paints, and supplies the hover resolver. Mobile can pass an empty or
 * its own marks list without depending on this module.
 */

/** The label an attachment chip shows.
 *
 * The DOCUMENT keeps the language-neutral token (`@image1`); only this paint is
 * localized, so switching language never rewrites a draft or a sent message.
 * A bare ordinal token paints `<Image> 1`; a name token (hand-typed, or a chip
 * that went away) paints the name itself. */
function mentionChipLabel(kind: "image" | "file", tokenBody: string): string {
	const noun = t(kind === "image" ? "composer.refImage" : "composer.refFile");
	const ordinal = /([1-9]\d*)$/.exec(tokenBody)?.[1];
	return ordinal === undefined ? tokenBody : `${noun} ${ordinal}`;
}

function useRuleFilesOnDemand(rpc: TitleRpc | null | undefined, text: string): readonly ContextRuleRow[] | undefined {
	const [rows, setRows] = useState<readonly ContextRuleRow[] | undefined>(undefined);
	const enabled = text.includes("rule://");
	useEffect(() => {
		if (!rpc || !enabled || rows !== undefined) return;
		let cancelled = false;
		void rpc
			.request<{ contexts?: ContextRuleRow[] }>("context.list", {})
			.then(res => {
				if (!cancelled) setRows(Array.isArray(res?.contexts) ? res.contexts : []);
			})
			.catch(() => {
				if (!cancelled) setRows([]);
			});
		return () => {
			cancelled = true;
		};
	}, [rpc, enabled, rows]);
	return rows;
}

function buildReferencePop(
	ref: NonNullable<ReturnType<typeof parseHighlightSpans>[number]["reference"]>,
): ReferencePopPreview | undefined {
	if (ref.kind === "plugin") {
		const id = ref.refId ?? ref.label;
		const meta = pluginRefs.get(id);
		return {
			kind: "plugin",
			title: meta?.name ?? ref.label,
			badge: meta?.version ? `v${meta.version}` : t("general.atGroupPlugins"),
			subtitle: id,
			...(meta?.description ? { description: meta.description } : {}),
		};
	}
	if (ref.kind === "rule") {
		const id = ref.refId ?? ref.label;
		const meta = ruleRefs.get(id);
		const badge = meta?.pluginName
			? meta.pluginName
			: meta?.level === "global" || meta?.level === "user" || meta?.level === "native"
				? t("tools.skillFilterUser")
				: meta?.level
					? t("tools.skillFilterProject")
					: t("general.atGroupRules");
		return {
			kind: "rule",
			title: meta?.name ?? ref.label,
			badge,
			...(meta?.filePath || meta?.subtitle ? { subtitle: meta?.filePath || meta?.subtitle } : {}),
			...(meta?.description ? { description: meta.description } : {}),
		};
	}
	if (ref.kind === "session") {
		const id = ref.refId;
		const title = id ? sessionTitles.get(id) : undefined;
		if (!title && !id) return undefined;
		return {
			kind: "session",
			title: title || ref.label,
			badge: t("general.atGroupSessions"),
			...(id ? { subtitle: id } : {}),
		};
	}
	if (ref.kind === "resource") {
		const uri = ref.refId;
		const meta = uri ? resourceRefs.get(uri) : undefined;
		return {
			kind: "resource",
			title: meta?.name ?? ref.label,
			badge: meta?.serverName || t("general.atGroupResources"),
			...(uri ? { subtitle: `mcp://${uri}` } : {}),
			...(meta?.description ? { description: meta.description } : {}),
		};
	}
	return undefined;
}

export function useComposerMarks(
	text: string,
	attachments: readonly ComposerAttachment[],
	rpc?: TitleRpc | null,
	bots?: readonly AtBotEntry[],
	botPhotos?: Record<string, string>,
): { marks: EditorMark[]; resolveMention(name: string): MentionPreview | null } {
	// The chip label is localized, so a locale switch has to repaint the marks:
	// `t()` is read at build time and the memo below would otherwise keep the
	// previous language's labels.
	const locale = useLocale();
	const sessionTitle = useSessionTitles(rpc, text);
	const needsRegistry = text.includes("plugin://") || text.includes("rule://");
	const registry = useExtensionRegistry(needsRegistry ? (rpc as never) : null);
	const contextRules = useRuleFilesOnDemand(rpc, text);
	const refResolvers = useMemo<ReferenceLabelResolvers>(() => {
		if (needsRegistry) {
			collectPluginRefs(registry, locale);
			collectRuleRefs(contextRules, registry, locale);
		}
		return {
			pluginTitle: id => pluginRefs.get(id)?.name,
			ruleTitle: id => ruleRefs.get(id)?.name,
		};
	}, [needsRegistry, registry, contextRules, locale]);
	const botsByName = useMemo(() => {
		const map = new Map<string, AtBotEntry>();
		for (const bot of bots ?? []) {
			const key = bot.name.trim().toLowerCase();
			if (key && !map.has(key)) map.set(key, bot);
		}
		return map;
	}, [bots]);
	const resolveBot = useCallback((name: string): boolean => botsByName.has(name.trim().toLowerCase()), [botsByName]);
	const resolveMention = useCallback(
		(name: string): MentionPreview | null => {
			const hit = resolveMentionChip(name, attachments);
			if (!hit) return null;
			return {
				kind: hit.chip.kind,
				name: hit.chip.name,
				size: hit.chip.size,
				dataUrl: hit.chip.dataUrl || undefined,
			};
		},
		[attachments],
	);
	const marks = useMemo<EditorMark[]>(
		() =>
			parseHighlightSpans(
				text,
				resolveMention,
				sessionTitle,
				botsByName.size > 0 ? resolveBot : undefined,
				refResolvers,
			).map(span => {
				if (span.kind === "reference" && span.reference) {
					// A path, history://, plugin://, rule://, or mcp:// reference reads
					// as an icon+label chip; the document keeps the literal token.
					const referencePop = buildReferencePop(span.reference);
					return {
						from: span.start,
						to: span.end,
						className: HL_CLASS.reference,
						revealAs: { label: span.reference.label, kind: span.reference.kind },
						...(referencePop ? { referencePop } : {}),
					};
				}
				if (span.kind === "bot") {
					const rawName = text.slice(span.start + 1, span.end);
					const bot = botsByName.get(rawName.trim().toLowerCase());
					if (bot) {
						const face = botFace(bot, BOT_FACE_IDS);
						const photoSrc = botPhotos?.[bot.id];
						const iconKey = `${bot.id}:${bot.avatar ?? ""}:${bot.color ?? ""}:${face.faceColor ?? ""}:${face.material ?? ""}:${photoSrc ? "p" : ""}`;
						return {
							from: span.start,
							to: span.end,
							className: HL_CLASS.reference,
							revealAs: {
								label: bot.name,
								kind: "bot",
								tint: bot.color,
								iconKey,
								renderIcon: container => {
									const root = createRoot(container);
									root.render(
										createElement(AgentAvatar, {
											state: "listening",
											size: 15,
											seed: face.seed,
											preset: face.preset,
											style: face.style,
											tint: bot.color,
											ink: face.faceColor,
											material: face.material,
											photoSrc,
										}),
									);
									return () => {
										queueMicrotask(() => root.unmount());
									};
								},
							},
						};
					}
				}
				if (span.kind !== "mention") {
					return { from: span.start, to: span.end, className: HL_CLASS[span.kind] };
				}
				// An attachment mention is the SAME chip as a reference: the `@` is
				// syntax the document still needs, so the widget replaces the whole
				// token with icon+label instead of hiding the sigil and painting the
				// remainder as text. One widget for every reference is what keeps
				// their metrics, baseline and hover behaviour from drifting apart.
				//
				// The label is LOCALIZED at paint time. The document keeps the
				// language-neutral token (`@image1`), so switching language
				// repaints the chip without rewriting the draft.
				const mentionName = text.slice(span.start + 1, span.end);
				const hit = resolveMention(mentionName);
				const kind = hit?.kind ?? "file";
				return {
					from: span.start,
					to: span.end,
					className: HL_CLASS.reference,
					mentionName,
					revealAs: { label: mentionChipLabel(kind, mentionName), kind },
				};
			}),
		[text, resolveMention, sessionTitle, botsByName, resolveBot, botPhotos, refResolvers, locale],
	);
	return { marks, resolveMention };
}
