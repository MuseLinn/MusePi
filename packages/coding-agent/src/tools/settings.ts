/**
 * `settings` tool — let the model see this app's settings and their
 * effective values in the current session.
 *
 * Read-only by design: changing settings is the person's action (panel),
 * and several keys gate security-sensitive behaviour. The tool exists so
 * a bot (or workbench agent) can answer configuration questions from
 * fact instead of guessing — including lane-forced values (a bot
 * session's effective `memory.backend` is musemem even when the global
 * setting says otherwise, because `Settings.get` reads the session clone).
 *
 * Credential values are never returned: `isCredential` (the schema's own
 * predicate, shared with the panel masking and CLI redaction) decides,
 * and the row reports the fact without the content.
 */
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { getDefault, isCredential, SETTINGS_SCHEMA } from "../config/settings-schema";
import settingsDescription from "../prompts/tools/settings.md" with { type: "text" };
import type { ToolSession } from "./contract";

const settingsSchema = type({
	action: type('"list" | "search" | "get"').describe("operation to apply"),
	"query?": type("string").describe("case-insensitive text for action=search (key, label, or description)"),
	"key?": type("string").describe("exact setting key for action=get, as list reports it"),
});
type SettingsParams = typeof settingsSchema.infer;

export interface SettingsToolDetails {
	action: string;
	count: number;
	rows?: Array<{ key: string; value: unknown; configured: boolean }>;
}

const MAX_ROWS = 250;
const MAX_VALUE_CHARS = 200;

function safeValue(key: string, value: unknown): unknown {
	if (isCredential(key)) return "[redacted]";
	if (typeof value === "string") return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
	if (Array.isArray(value)) {
		const slice = value.slice(0, 20);
		return slice.length < value.length ? [...slice, `…(+${value.length - slice.length} more)`] : value;
	}
	if (value !== null && typeof value === "object") {
		const json = JSON.stringify(value);
		return json.length > MAX_VALUE_CHARS ? `${json.slice(0, MAX_VALUE_CHARS)}…` : value;
	}
	return value;
}

interface SettingsRow {
	key: string;
	label: string;
	description?: string;
	type?: string;
	value: unknown;
	configured: boolean;
	default?: unknown;
}

export class SettingsTool implements AgentTool<typeof settingsSchema, SettingsToolDetails> {
	readonly name = "settings";
	readonly label = "Settings";
	readonly strict = true;
	readonly approval = "read" as const;
	readonly description = settingsDescription;
	readonly parameters = settingsSchema;

	constructor(private readonly session: ToolSession) {}

	#rows(): SettingsRow[] {
		const settings = this.session.settings;
		const rows: SettingsRow[] = [];
		const seen = new Set<string>();
		for (const [key, descriptor] of Object.entries(SETTINGS_SCHEMA)) {
			seen.add(key);
			const ui = (descriptor as { ui?: { label?: string; description?: string } }).ui;
			rows.push({
				key,
				label: ui?.label ?? key,
				...(ui?.description ? { description: ui.description } : {}),
				type: (descriptor as { type?: string }).type,
				value: safeValue(key, settings.get(key as never)),
				configured: settings.isConfigured(key as never),
				default: safeValue(key, getDefault(key)),
			});
		}
		// Extension-contributed settings live on the session, not the schema.
		const ext = (this.session as { extensionSettings?: Map<string, { setting: Record<string, unknown> }> })
			.extensionSettings;
		if (ext) {
			for (const [key, entry] of ext) {
				if (seen.has(key)) continue;
				const setting = entry.setting as { label?: string; description?: string; type?: string };
				rows.push({
					key,
					label: setting.label ?? key,
					...(setting.description ? { description: setting.description } : {}),
					type: setting.type,
					value: safeValue(key, settings.get(key as never)),
					configured: settings.isConfigured(key as never),
				});
			}
		}
		rows.sort((a, b) => a.key.localeCompare(b.key));
		return rows;
	}

	async execute(_toolCallId: string, params: SettingsParams): Promise<AgentToolResult<SettingsToolDetails>> {
		const rows = this.#rows();
		if (params.action === "get") {
			const key = params.key?.trim();
			if (!key) throw new Error("get requires key");
			const row = rows.find(r => r.key === key);
			if (!row) {
				return {
					content: [{ type: "text", text: `Unknown setting: ${key}` }],
					details: { action: params.action, count: 0 },
				};
			}
			return {
				content: [{ type: "text", text: JSON.stringify(row, null, 2) }],
				details: {
					action: params.action,
					count: 1,
					rows: [{ key: row.key, value: row.value, configured: row.configured }],
				},
			};
		}
		const query = params.action === "search" ? (params.query ?? "").trim().toLowerCase() : "";
		const filtered = query
			? rows.filter(r => `${r.key}\n${r.label}\n${r.description ?? ""}`.toLowerCase().includes(query))
			: rows;
		const capped = filtered.slice(0, MAX_ROWS);
		const text =
			capped
				.map(r => `- ${r.key} = ${JSON.stringify(r.value)}${r.configured ? "" : " (default)"} — ${r.label}`)
				.join("\n") +
			(filtered.length > capped.length ? `\n…(+${filtered.length - capped.length} more; narrow with search)` : "");
		return {
			content: [{ type: "text", text: text || "(no matching settings)" }],
			details: {
				action: params.action,
				count: capped.length,
				rows: capped.map(r => ({ key: r.key, value: r.value, configured: r.configured })),
			},
		};
	}
}
