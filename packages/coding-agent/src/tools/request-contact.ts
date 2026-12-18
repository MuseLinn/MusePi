/**
 * `request_contact` — ask the user to save a contact / address for web forms.
 * The nine fields stay in the vault's encrypted envelope; the tool result and
 * `list_secrets` carry only name + whether an address, phone or email exists.
 */
import { type as arkType } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { botNameForListing } from "../bots/store";
import type { ExtensionUIContext } from "../extensibility/extensions/types";
import requestContactDescription from "../prompts/tools/request-contact.md" with { type: "text" };
import {
	type AgentSecretAnswer,
	type AgentSecretRequest,
	type AgentSecretUIContext,
	getAgentSecretStore,
	type SecretContactView,
	secretBotIncludes,
	secretScopeIncludes,
	validateSecretName,
} from "../secrets/agent-store";
import type { ToolSession } from ".";
import { ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";

const requestContactSchema = arkType({
	name: arkType("string").describe("name for this contact in A-Z, 0-9 and _, e.g. HOME_ADDRESS"),
	purpose: arkType("string").describe("one line explaining which form this contact is for"),
});

type RequestContactParams = typeof requestContactSchema.infer;

export interface RequestContactDetails {
	name: string;
	kind: "contact";
	status: "available" | "saved" | "cancelled";
	contact?: SecretContactView;
	meta?: import("./output-meta").OutputMeta;
}

export class RequestContactTool implements AgentTool<typeof requestContactSchema, RequestContactDetails> {
	readonly name = "request_contact";
	readonly approval = "read" as const;
	readonly label = "Request contact";
	readonly summary =
		"Ask the user to save a contact or address; only name and has-address/phone/email flags come back";
	readonly description = requestContactDescription.trim();
	readonly parameters = requestContactSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(_toolCallId: string, params: RequestContactParams): Promise<AgentToolResult<RequestContactDetails>> {
		const name = validateSecretName(params.name);
		const purpose = params.purpose.trim();
		if (purpose.length === 0) throw new ToolError("Purpose must not be empty");
		const agentDir = this.session.settings.getAgentDir();
		const store = getAgentSecretStore(agentDir);
		const cwd = this.session.cwd;
		const botId = this.session.botId?.trim() || undefined;
		const botName = botId ? (botNameForListing(botId, agentDir) ?? undefined) : undefined;

		const existing = await store.getEntry(name);
		if (existing && existing.kind !== "contact") {
			throw new ToolError(`${name} is already a saved ${existing.kind}; pick another name for the contact.`);
		}
		const readable = existing !== undefined && (await store.available(name));
		if (existing && readable && secretScopeIncludes(existing.scope, cwd) && secretBotIncludes(existing.bots, botId)) {
			return this.#success(name, "available", existing.contact);
		}

		const ui = this.session.uiContext as (ExtensionUIContext & AgentSecretUIContext) | undefined;
		if (!ui?.requestSecret) {
			throw new ToolError(
				"This host cannot collect a contact interactively. Add it from Settings → Vault, then call this again.",
			);
		}
		const request: AgentSecretRequest = {
			name,
			purpose,
			kind: existing && readable ? "allow" : "contact",
			delivery: "env",
			workspace: cwd,
			...(botId ? { botId } : {}),
			...(botName ? { botName } : {}),
		};
		const answer: AgentSecretAnswer | undefined = await ui.requestSecret(request);
		if (!answer || answer.action === "cancel") {
			return toolResult<RequestContactDetails>({ name, kind: "contact", status: "cancelled" })
				.text(`Contact request for ${name} was cancelled by the user. Nothing was saved.`)
				.done();
		}
		const effective = answer.picked && answer.picked !== "" ? answer.picked : name;
		const saved = await store.getEntry(effective);
		if (!saved || saved.kind !== "contact" || !(await store.available(effective))) {
			throw new ToolError(`The contact ${effective} was not saved; it is still unavailable.`);
		}
		if (!secretScopeIncludes(saved.scope, cwd)) {
			throw new ToolError(`The contact ${effective} is not allowed in this workspace.`);
		}
		if (!secretBotIncludes(saved.bots, botId)) {
			throw new ToolError(`The contact ${effective} is not granted to this bot.`);
		}
		return this.#success(effective, answer.action === "allow" ? "available" : "saved", saved.contact);
	}

	#success(
		name: string,
		status: RequestContactDetails["status"],
		contact: SecretContactView | undefined,
	): AgentToolResult<RequestContactDetails> {
		const details: RequestContactDetails = {
			name,
			kind: "contact",
			status,
			...(contact ? { contact } : {}),
		};
		const parts: string[] = [];
		if (contact?.name) parts.push(contact.name);
		if (contact?.hasAddress) parts.push("address");
		if (contact?.hasPhone) parts.push("phone");
		if (contact?.hasEmail) parts.push("email");
		const summary = parts.length > 0 ? parts.join(" · ") : "saved";
		const text =
			status === "available"
				? `Contact ${name} is available for fill_contact (${summary}). Use browser action "fill_contact" with contact "${name}"; each use asks the person to confirm first. You never see the stored field values.`
				: `Saved contact ${name} (${summary}). Use browser action "fill_contact" with contact "${name}"; each use asks the person to confirm first. You never see the stored field values.`;
		return toolResult<RequestContactDetails>(details).text(text).done();
	}
}
