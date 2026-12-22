/**
 * `client_introspect` — read-only model-facing metadata introspection for
 * project-scoped extensions, token budgets, projects, and client UI deep links.
 *
 * Strictly read-only & projected:
 * - Never returns rule/skill file bodies, MCP headers, tokens, or secrets.
 * - Caps pagination at MAX_LIMIT (50) to prevent context blow-up.
 * - Every row carries a canonical `app://` deepLink so the model can guide
 *   the user straight to the right UI surface via Human-in-the-Loop cards.
 */
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolContext, AgentToolResult } from "@musepi/pi-agent-core";
import type { ToolExample } from "@musepi/pi-ai";
import type {
	DeepLinkSpec,
	ExtensionIntrospectionRow,
	ExtensionScopeLayer,
	ManagedExtensionKind,
	ProjectTokenBudgetReport,
} from "@musepi/pi-wire";
import clientIntrospectDescription from "../prompts/tools/client_introspect.md" with { type: "text" };

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

export const CLIENT_DEEP_LINK_SPECS: readonly DeepLinkSpec[] = [
	{
		kind: "settings",
		pattern: "app://settings/<section>[#<group>]",
		description: "Open the settings shell at a specific section and optional group.",
	},
	{
		kind: "project",
		pattern: "app://project/<projectId>[/<tab>]",
		description: "Open project settings (tabs: general, roots, extensions, budget).",
	},
	{
		kind: "plugin",
		pattern: "app://plugin/<id>[?project=<projectId>&tab=<tab>]",
		description: "Open plugin details in the capability center.",
	},
	{
		kind: "skill",
		pattern: "app://skill/<name>[?project=<projectId>]",
		description: "Open a skill detail drawer in the capability center.",
	},
	{
		kind: "mcp",
		pattern: "app://mcp/<serverName>[?project=<projectId>]",
		description: "Open connectors/MCP settings focused on one server.",
	},
	{
		kind: "panel",
		pattern: "app://panel/<panelId>[?focus=1]",
		description: "Reveal a right-hand or built-in tool panel.",
	},
	{
		kind: "session",
		pattern: "app://session/<sessionId>[#<entryId>]",
		description: "Switch to a conversation and optionally jump to one entry.",
	},
	{
		kind: "view",
		pattern: "app://view/<dest>",
		description: "Switch top-level view (chat, board, pr, tasks, capability, notifications, new-chat).",
	},
	{
		kind: "file",
		pattern: "file://<abs-path>[#L<start>[-L<end>]]",
		description: "Open a local file in the preview panel with optional line anchor.",
	},
] as const;

export interface ProjectSummaryRow {
	id: string;
	name: string;
	root: string;
	additionalDirCount: number;
	deepLink: string;
}

export interface ClientIntrospectHandle {
	listExtensions(options?: {
		projectId?: string;
		kind?: ManagedExtensionKind;
		scope?: ExtensionScopeLayer;
		enabled?: boolean;
		query?: string;
	}): Promise<ExtensionIntrospectionRow[]>;
	getBudget(options?: { projectId?: string; workspaceFilter?: string }): Promise<ProjectTokenBudgetReport>;
	listProjects(): Promise<ProjectSummaryRow[]>;
}

const clientIntrospectSchema = type({
	action: type('"list_extensions" | "get_budget" | "list_routes" | "list_projects"').describe(
		"read-only introspection query to run",
	),
	"projectId?": type("string").describe("optional project id; defaults to the active session project"),
	"kind?": type('"rule" | "skill" | "plugin" | "mcp" | "hook"').describe("filter extensions by kind"),
	"scope?": type('"builtin" | "global" | "project"').describe("filter extensions by source scope"),
	"enabled?": type("boolean").describe("filter extensions by effective enabled state"),
	"query?": type("string").describe("case-insensitive substring match against id, name, or description"),
	"workspaceFilter?": type("string").describe("optional workspace directory filter for get_budget"),
	"offset?": type("number").describe("zero-based pagination offset (default 0)"),
	"limit?": type("number").describe("max rows to return (1-50, default 25)"),
});

type ClientIntrospectParams = typeof clientIntrospectSchema.infer;

export interface ClientIntrospectToolDetails {
	action: string;
	count: number;
	total?: number;
	overBudget?: boolean;
}

const MAX_DESCRIPTION_LEN = 80;

/** Project any raw row strictly down to safe, compact introspection fields. */
export function projectIntrospectionRow(row: ExtensionIntrospectionRow): ExtensionIntrospectionRow {
	const rawDesc = typeof row.description === "string" ? row.description.replace(/\s+/g, " ").trim() : "";
	const description =
		rawDesc.length > MAX_DESCRIPTION_LEN ? `${rawDesc.slice(0, MAX_DESCRIPTION_LEN - 1)}…` : rawDesc || undefined;
	return {
		id: row.id,
		kind: row.kind,
		name: row.name,
		scope: row.scope,
		effectiveScope: row.effectiveScope,
		enabled: Boolean(row.enabled),
		budgetStatus: row.budgetStatus,
		tokenEstimate: Math.max(0, Math.round(row.tokenEstimate)),
		deepLink: row.deepLink,
		...(description ? { description } : {}),
	};
}

function clampPage(offset: number | undefined, limit: number | undefined): { offset: number; limit: number } {
	const safeOffset = Number.isFinite(offset) && (offset ?? 0) > 0 ? Math.floor(offset!) : 0;
	const safeLimit = Number.isFinite(limit) ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit!))) : DEFAULT_LIMIT;
	return { offset: safeOffset, limit: safeLimit };
}

function jsonText(payload: unknown): string {
	return JSON.stringify(payload, null, 2);
}

export class ClientIntrospectTool implements AgentTool<typeof clientIntrospectSchema, ClientIntrospectToolDetails> {
	readonly name = "client_introspect";
	readonly requiresDurableIntent = false;
	readonly label = "Client Introspect";
	readonly strict = true;
	readonly approval = "read" as const;
	readonly description = clientIntrospectDescription;
	readonly parameters = clientIntrospectSchema;
	readonly examples: readonly ToolExample<ClientIntrospectParams>[] = [
		{ caption: "List navigable client UI routes", call: { action: "list_routes" } },
		{ caption: "Check active project token budget", call: { action: "get_budget" } },
		{ caption: "Find installed plugins", call: { action: "list_extensions", kind: "plugin", limit: 20 } },
	];

	async execute(
		_toolCallId: string,
		params: ClientIntrospectParams,
		_signal?: AbortSignal,
		_onUpdate?: unknown,
		ctx?: AgentToolContext,
	): Promise<AgentToolResult<ClientIntrospectToolDetails>> {
		if (params.action === "list_routes") {
			return {
				content: [{ type: "text", text: jsonText({ ok: true, routes: CLIENT_DEEP_LINK_SPECS }) }],
				details: { action: params.action, count: CLIENT_DEEP_LINK_SPECS.length },
			};
		}

		const handle = ctx?.clientIntrospect;
		if (!handle) {
			return {
				content: [
					{
						type: "text",
						text: jsonText({
							ok: false,
							error: "client introspection needs a running daemon host",
							hint: "You can still emit documented app:// links from action=list_routes.",
						}),
					},
				],
				details: { action: params.action, count: 0 },
			};
		}

		if (params.action === "list_projects") {
			const projects = await handle.listProjects();
			const { offset, limit } = clampPage(params.offset, params.limit);
			const page = projects.slice(offset, offset + limit);
			return {
				content: [
					{
						type: "text",
						text: jsonText({ ok: true, total: projects.length, offset, limit, projects: page }),
					},
				],
				details: { action: params.action, count: page.length, total: projects.length },
			};
		}

		if (params.action === "get_budget") {
			const report = await handle.getBudget({
				...(params.projectId ? { projectId: params.projectId } : {}),
				...(params.workspaceFilter ? { workspaceFilter: params.workspaceFilter } : {}),
			});
			const compact = {
				ok: true,
				projectId: report.projectId,
				workspaceFilter: report.workspaceFilter,
				approximate: report.approximate,
				overBudget: report.overBudget,
				budgets: report.budgets,
				rules: report.rules,
				extensions: report.extensions,
				skills: report.skills,
				mcp: report.mcp,
				demotedItems: report.demotedItems.slice(0, MAX_LIMIT).map(item => ({
					id: item.id,
					kind: item.kind,
					scope: item.scope,
					fullTokens: item.fullTokens,
					activeTokens: item.activeTokens,
					deepLink: item.deepLink,
				})),
				excludedItems: report.excludedItems.slice(0, MAX_LIMIT).map(item => ({
					id: item.id,
					kind: item.kind,
					scope: item.scope,
					fullTokens: item.fullTokens,
					deepLink: item.deepLink,
				})),
				deepLink: report.projectId ? `app://project/${report.projectId}/budget` : "app://settings/context",
				...(report.promptNotice ? { promptNotice: report.promptNotice } : {}),
			};
			return {
				content: [{ type: "text", text: jsonText(compact) }],
				details: {
					action: params.action,
					count: report.demotedItems.length + report.excludedItems.length,
					overBudget: report.overBudget,
				},
			};
		}

		const rawRows = await handle.listExtensions({
			...(params.projectId ? { projectId: params.projectId } : {}),
			...(params.kind ? { kind: params.kind } : {}),
			...(params.scope ? { scope: params.scope } : {}),
			...(typeof params.enabled === "boolean" ? { enabled: params.enabled } : {}),
			...(params.query ? { query: params.query } : {}),
		});
		const { offset, limit } = clampPage(params.offset, params.limit);
		const page = rawRows.slice(offset, offset + limit).map(projectIntrospectionRow);
		return {
			content: [
				{
					type: "text",
					text: jsonText({ ok: true, total: rawRows.length, offset, limit, extensions: page }),
				},
			],
			details: { action: params.action, count: page.length, total: rawRows.length },
		};
	}
}
