/**
 * Tool renderer slot registry: one keyed slot per wire tool name. Keys are
 * current wire names; aliases keep old transcript names renderable. Built-in
 * and extension views occupy the same keyed slots, and unknown tools fall back
 * to the generic JSON renderer.
 */
import { tLoose } from "../i18n/index.js";
import { TOOL_RENDER_CARD_LABELS } from "./card-tools";
import { genericRenderer } from "./generic";
import { bindToolViewSlotRegistrar, type ClientToolViewPlugin, mountClientToolViewPlugin } from "./slots";
import { agnesVideoGenRenderer } from "./tools/agnes-video-gen";
import { askRenderer } from "./tools/ask";
import { astEditRenderer } from "./tools/ast-edit";
import { astGrepRenderer } from "./tools/ast-grep";
import { bashRenderer } from "./tools/bash";
import { boardToolviewPlugin } from "./tools/board";
import { botTeamRenderer } from "./tools/bot-team";
import { browserRenderer } from "./tools/browser";
import { computerRenderer } from "./tools/computer";
import { debugRenderer } from "./tools/debug";
import { editRenderer } from "./tools/edit";
import { evalRenderer } from "./tools/eval";
import { fetchRenderer } from "./tools/fetch";
import { generateImageRenderer } from "./tools/generate-image";
import { githubRenderer } from "./tools/github";
import { globRenderer } from "./tools/glob";
import { goalRenderer } from "./tools/goal";
import { grepRenderer } from "./tools/grep";
import { imageGallerySlotPlugin, imageSearchToolviewPlugin } from "./tools/image-search";
import { inspectImageRenderer } from "./tools/inspect-image";
import { ircRenderer } from "./tools/irc";
import { jobRenderer } from "./tools/job";
import { knowledgeRenderer } from "./tools/knowledge";
import { libraryRenderer } from "./tools/library";
import { lspRenderer } from "./tools/lsp";
import { learnRenderer } from "./tools/memory-learn";
import { recallRenderer } from "./tools/memory-recall";
import { reflectRenderer } from "./tools/memory-reflect";
import { retainRenderer } from "./tools/memory-retain";
import { notifyUserRenderer } from "./tools/notify-user";
import { peerToolRenderer } from "./tools/peer";
import { pluginManagerRenderer } from "./tools/plugin-manager";
import { pluginsRenderer } from "./tools/plugins";
import { presentRenderer } from "./tools/present";
import { readRenderer } from "./tools/read";
import { reportToolIssueRenderer } from "./tools/report-tool-issue";
import { resolveRenderer } from "./tools/resolve";
import { runCodeRenderer } from "./tools/run-code";
import { scheduleTaskRenderer } from "./tools/schedule-task";
import { selectToolsRenderer } from "./tools/select-tools";
import { taskRenderer } from "./tools/task";
import { todoRenderer } from "./tools/todo";
import { vibeRenderer } from "./tools/vibe";
import { waitForScriptRenderer } from "./tools/wait-for-script";
import { webSearchRenderer } from "./tools/web-search";
import { widgetRenderer } from "./tools/widget";
import { writeRenderer } from "./tools/write";
import { yieldRenderer } from "./tools/yield";
import type { ToolRenderer } from "./types";

/**
 * `tool.call.toolview` keyed slot: one renderer per wire tool name. Built-in
 * views and extension-contributed views register through the same functions;
 * a registration occupies the key (single semantics) and its disposer restores
 * the previous occupant. `ToolView` resolves every card through this one table,
 * so extensions never take a second dispatch path.
 */
const toolViewSlots = new Map<string, { renderer: ToolRenderer; owner: number }>();

/** Per-key registration stack: the top entry occupies the slot, the entries
 *  below are the views it replaced. Releases remove their own entry, so an
 *  out-of-order release never resurrects a stale view above a newer one. */
const toolViewStacks = new Map<string, Array<{ renderer: ToolRenderer; owner: number }>>();
let slotOwnerSeq = 0;

/** Built-in views, one module per action family. They register exactly like
 *  extension views — the import list above is the built-in contribution set. */
function makeBuiltinToolViews(): Readonly<Record<string, ToolRenderer>> {
	return {
		agnes_video_gen: agnesVideoGenRenderer,
		generate_video: agnesVideoGenRenderer,
		ask: askRenderer,
		ast_edit: astEditRenderer,
		ast_grep: astGrepRenderer,
		bash: bashRenderer,
		browser: browserRenderer,
		puppeteer: browserRenderer,
		computer: computerRenderer,
		debug: debugRenderer,
		edit: editRenderer,
		apply_patch: editRenderer,
		eval: evalRenderer,
		run_code: runCodeRenderer,
		js: evalRenderer,
		python: evalRenderer,
		notebook: evalRenderer,
		cordis_define: pluginsRenderer,
		cordis_inspect: pluginsRenderer,
		cordis_inspect_list: pluginsRenderer,
		cordis_inspect_query: pluginsRenderer,
		cordis_inspect_self: pluginsRenderer,
		cordis_run: pluginsRenderer,
		cordis_stop: pluginsRenderer,
		cordis_undefine: pluginsRenderer,
		ext_define: pluginsRenderer,
		ext_inspect: pluginsRenderer,
		ext_run: pluginsRenderer,
		ext_stop: pluginsRenderer,
		ext_undefine: pluginsRenderer,
		extension_load: pluginsRenderer,
		extension_reload: pluginsRenderer,
		extension_rollback: pluginsRenderer,
		extension_status: pluginsRenderer,
		extension_validate: pluginsRenderer,
		extensions_list: pluginsRenderer,
		fetch: fetchRenderer,
		glob: globRenderer,
		find: globRenderer,
		generate_image: generateImageRenderer,
		github: githubRenderer,
		goal: goalRenderer,
		inspect_image: inspectImageRenderer,
		// The peer tools, one verb each; `peerToolRenderer` maps the name back to the
		// `op` the messaging card reads.
		send_message: peerToolRenderer,
		list_agents: peerToolRenderer,
		check_inbox: peerToolRenderer,
		// Hub-era name: transcripts recorded before the peer split carry
		// `irc` with an explicit `op`; the messaging renderer reads that shape.
		irc: ircRenderer,
		// The bot team's verbs, one card: discovery, creation, group posting and
		// the private message/profile pair that predates them.
		manage_bot_profile: botTeamRenderer,
		message_bot: botTeamRenderer,
		list_bots: botTeamRenderer,
		create_bot: botTeamRenderer,
		create_group: botTeamRenderer,
		update_group: botTeamRenderer,
		group_todo: botTeamRenderer,
		group_task: botTeamRenderer,
		read_group_chat: botTeamRenderer,
		delete_bot: botTeamRenderer,
		archive_bot: botTeamRenderer,
		delete_group: botTeamRenderer,
		leave_group: botTeamRenderer,
		list_bot_templates: botTeamRenderer,
		post_to_group: botTeamRenderer,
		list_bot_models: botTeamRenderer,
		update_bot: botTeamRenderer,
		delegate_bot: botTeamRenderer,
		check_work: botTeamRenderer,
		cancel_work: botTeamRenderer,
		ask_delegator: botTeamRenderer,
		answer_work: botTeamRenderer,
		abandon_work: botTeamRenderer,
		resume_work: botTeamRenderer,
		stop_bot: botTeamRenderer,
		// The job tools, one verb each; same card.
		job_list: jobRenderer,
		job_kill: jobRenderer,
		job_output: jobRenderer,
		// Hub-era names (job.tsx aliases): recorded calls carry `op`/`poll`/
		// `cancel` arg shapes the renderer still reads.
		job: jobRenderer,
		await: jobRenderer,
		poll: jobRenderer,
		cancel_job: jobRenderer,
		// Process supervision is generic by design: its details are launch-shaped, not
		// messaging-shaped.
		process: genericRenderer,
		lsp: lspRenderer,
		learn: learnRenderer,
		recall: recallRenderer,
		reflect: reflectRenderer,
		retain: retainRenderer,
		read: readRenderer,
		report_tool_issue: reportToolIssueRenderer,
		schedule_task: scheduleTaskRenderer,
		resolve: resolveRenderer,
		reject: resolveRenderer,
		propose: resolveRenderer,
		grep: grepRenderer,
		search: grepRenderer,
		select_tools: selectToolsRenderer,
		task: taskRenderer,
		knowledge: knowledgeRenderer,
		library: libraryRenderer,
		notify_user: notifyUserRenderer,
		plugin_manager: pluginManagerRenderer,
		plugin_market: pluginManagerRenderer,
		present: presentRenderer,
		todo: todoRenderer,
		vibe_spawn: vibeRenderer,
		vibe_send: vibeRenderer,
		vibe_wait: vibeRenderer,
		vibe_kill: vibeRenderer,
		vibe_list: vibeRenderer,
		wait_for_script: waitForScriptRenderer,
		web_search: webSearchRenderer,
		write: writeRenderer,
		widget: widgetRenderer,
		yield: yieldRenderer,
	};
}

/**
 * Built-in slots install lazily, on first dispatch, not at module
 * evaluation. The eager `Object.entries(BUILTIN_TOOL_VIEWS)` loop read every
 * renderer binding while this module could still be mid-initialization:
 * several tool modules reach the registry through the client-core barrel
 * (primitives' Disclosure → DialogFrame → barrel → here), so an entry that
 * imported a tool module first evaluated this body against a
 * `browserRenderer` still in TDZ and crashed the whole chunk. Building the
 * map on first use — when every import has settled — removes the
 * evaluation-order dependency entirely.
 */
let builtinsInstalled = false;
let builtinToolViewsCache: Readonly<Record<string, ToolRenderer>> | null = null;
const builtinPluginToolNames = new Set<string>();
function builtinToolViews(): Readonly<Record<string, ToolRenderer>> {
	builtinToolViewsCache ??= makeBuiltinToolViews();
	return builtinToolViewsCache;
}
const builtinToolviewsPlugin: ClientToolViewPlugin = {
	name: "toolviews-builtin",
	inject: ["slots"],
	apply(ctx): void {
		ctx.slots.inject("tool.call.toolview", function* () {
			for (const [key, renderer] of Object.entries(builtinToolViews())) {
				yield ctx.slots.register({ name: "tool.call.toolview", key }, renderer);
			}
		});
	},
};
function builtinClientPlugins(): readonly ClientToolViewPlugin[] {
	return [builtinToolviewsPlugin, imageGallerySlotPlugin, imageSearchToolviewPlugin, boardToolviewPlugin];
}
function ensureBuiltins(): void {
	if (builtinsInstalled) return;
	builtinsInstalled = true;
	bindToolViewSlotRegistrar(registerToolViewSlot);
	for (const plugin of builtinClientPlugins()) {
		mountClientToolViewPlugin(plugin);
	}
	for (const key of toolViewSlots.keys()) {
		builtinPluginToolNames.add(key);
	}
}

function settleSlot(key: string): void {
	const stack = toolViewStacks.get(key);
	const top = stack?.[stack.length - 1];
	if (top !== undefined) {
		toolViewSlots.set(key, top);
		return;
	}
	const builtin = builtinToolViews()[key];
	if (builtin !== undefined) toolViewSlots.set(key, { renderer: builtin, owner: 0 });
	else toolViewSlots.delete(key);
}

/**
 * Occupy one tool's view slot. The returned disposer removes this registration
 * and settles the slot on the newest surviving registration (or the built-in
 * view), so a reloaded extension set never leaves a stale card behind.
 */
export function registerToolViewSlot(key: string, renderer: ToolRenderer): () => void {
	ensureBuiltins();
	const entry = { renderer, owner: ++slotOwnerSeq };
	const stack = toolViewStacks.get(key) ?? [];
	stack.push(entry);
	toolViewStacks.set(key, stack);
	settleSlot(key);
	return () => {
		const current = toolViewStacks.get(key);
		if (current === undefined) return;
		const index = current.indexOf(entry);
		if (index < 0) return;
		current.splice(index, 1);
		settleSlot(key);
	};
}

export function resolveToolRenderer(name: string): ToolRenderer {
	ensureBuiltins();
	return toolViewSlots.get(name)?.renderer ?? genericRenderer;
}

/**
 * Card head title: the tool's action name ("运行命令", "加载扩展"). The card's
 * status chrome (spinner / dot) carries running-vs-finished, so the title never
 * prefixes a repeated "正在使用 / Using" verb; the argument summary beside it is
 * the variable part the user actually reads. An explicit `label` (the extension
 * override) wins over the renderer's own `labelKey`, which wins over the
 * wire-name entry in {@link TOOL_RENDER_CARD_LABELS} — the last one is what
 * keeps shared renderers (browser/puppeteer, eval/js/python/notebook, …) titled
 * by the wire tool that was actually called. Renderers with none of these
 * (unknown wire names, extension views that declare no label) keep the raw wire
 * name — the pre-title behavior — so an unrecognized tool never gets a
 * misleading localized identity.
 */
export function toolCallTitle(name: string, renderer: ToolRenderer): string {
	const explicit = renderer.label;
	const labelKey = renderer.labelKey ?? TOOL_RENDER_CARD_LABELS[name];
	let label: string | null = null;
	if (explicit !== undefined && explicit.length > 0) label = explicit;
	else if (labelKey !== undefined) label = tLoose(labelKey);
	if (label !== null && label.length > 0) return label;
	// No label of its own: make the wire name readable rather than printing it raw.
	return readableToolName(name);
}

/**
 * A wire tool name as something a reader can scan.
 *
 * An unknown tool used to keep its raw wire name, which for an MCP server looks like
 * `mcp__foo__search_threads` — an identifier in the middle of prose. The reference
 * client derives words from the name instead (`read_image` → "Read image") and falls
 * back to a generic phrase only when nothing readable remains.
 *
 * Deliberately conservative: it only reshapes the name, never invents a meaning. A
 * tool called `foo` reads "Foo", not "Foo something".
 */
export function readableToolName(name: string): string {
	const trimmed = name.trim();
	if (trimmed.length === 0) return name;
	// An MCP tool carries its server and method: `mcp__server__method`. The method is
	// the part that says what happened; the server is context the card already has
	// room for elsewhere.
	const withoutServer = trimmed.replace(/^mcp__[^_]*(?:__|_)/i, "");
	const spaced = withoutServer
		// camelCase and PascalCase → words
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		// Separators → spaces
		.replace(/[_\-.:]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (spaced.length === 0) return trimmed;
	// Only the first character is raised; the rest keeps whatever shape the name had,
	// so `toolCallTitle` becomes "Tool call title" and not "Tool Call Title".
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Wire tool names with a builtin card renderer (the built-in contribution
 *  set). The canonical sorted inventory lives in `card-tools.ts`; the registry
 *  test guards the two against drift. */
export function builtinRendererToolNames(): string[] {
	ensureBuiltins();
	return [...new Set([...Object.keys(builtinToolViews()), ...builtinPluginToolNames])];
}

/** One restore per currently registered extension view. */
const extensionSlotRestores = new Map<string, () => void>();

/** Replace the extension-contributed view set (GUI extensions.list
 *  `toolViews`, compiled modules blob-imported at runtime). Each key occupies
 *  the same slot a built-in view uses; clearing restores the built-in view. */
export function registerExternalToolRenderers(renderers: Record<string, ToolRenderer>): void {
	for (const restore of extensionSlotRestores.values()) restore();
	extensionSlotRestores.clear();
	for (const [key, renderer] of Object.entries(renderers)) {
		extensionSlotRestores.set(key, registerToolViewSlot(key, renderer));
	}
}
