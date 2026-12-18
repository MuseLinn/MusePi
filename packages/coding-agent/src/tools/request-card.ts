/**
 * `request_card` — ask the user to save a payment card the agent will only ever
 * have typed into a checkout page. The card number and CVC stay in the vault's
 * encrypted envelope; the tool result and `list_secrets` carry brand, last four
 * digits, expiry and holder only.
 */
import { type as arkType } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { botNameForListing } from "../bots/store";
import type { ExtensionUIContext } from "../extensibility/extensions/types";
import requestCardDescription from "../prompts/tools/request-card.md" with { type: "text" };
import {
	type AgentSecretAnswer,
	type AgentSecretRequest,
	type AgentSecretUIContext,
	getAgentSecretStore,
	type SecretCardBrand,
	type SecretCardView,
	secretBotIncludes,
	secretScopeIncludes,
	validateSecretName,
} from "../secrets/agent-store";
import type { ToolSession } from ".";
import { ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";

const requestCardSchema = arkType({
	name: arkType("string").describe("name for this card in A-Z, 0-9 and _, e.g. VISA_PERSONAL"),
	purpose: arkType("string").describe("one line explaining what the payment is for"),
	billing: arkType("string")
		.describe("optional saved contact name to use as the billing address (postal code) for this card")
		.optional(),
});

type RequestCardParams = typeof requestCardSchema.infer;

export interface RequestCardDetails {
	name: string;
	kind: "card";
	status: "available" | "saved" | "cancelled";
	brand?: SecretCardBrand;
	last4?: string;
	expMonth?: number;
	expYear?: number;
	meta?: import("./output-meta").OutputMeta;
}

export class RequestCardTool implements AgentTool<typeof requestCardSchema, RequestCardDetails> {
	readonly name = "request_card";
	readonly approval = "read" as const;
	readonly label = "Request card";
	readonly summary = "Ask the user to save a payment card; only brand, last four digits and expiry come back";
	readonly description = requestCardDescription.trim();
	readonly parameters = requestCardSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(_toolCallId: string, params: RequestCardParams): Promise<AgentToolResult<RequestCardDetails>> {
		const name = validateSecretName(params.name);
		const purpose = params.purpose.trim();
		if (purpose.length === 0) throw new ToolError("Purpose must not be empty");
		const agentDir = this.session.settings.getAgentDir();
		const store = getAgentSecretStore(agentDir);
		const cwd = this.session.cwd;
		const botId = this.session.botId?.trim() || undefined;
		const botName = botId ? (botNameForListing(botId, agentDir) ?? undefined) : undefined;

		const existing = await store.getEntry(name);
		if (existing && existing.kind !== "card") {
			throw new ToolError(`${name} is already a saved ${existing.kind}; pick another name for the card.`);
		}
		const readable = existing !== undefined && (await store.available(name));
		if (existing && readable && secretScopeIncludes(existing.scope, cwd) && secretBotIncludes(existing.bots, botId)) {
			return this.#success(name, purpose, "available", existing.card);
		}

		const ui = this.session.uiContext as (ExtensionUIContext & AgentSecretUIContext) | undefined;
		if (!ui?.requestSecret) {
			throw new ToolError(
				"This host cannot collect a card interactively. Add it from Settings → Vault, then call this again.",
			);
		}

		// Contacts the card may bind for billing: readable, in scope, granted to
		// this bot. A requested billing name that is not among them is refused
		// before the card opens, so the form can never bind a missing contact.
		const billingContacts: string[] = [];
		for (const entry of await store.list()) {
			if (entry.kind !== "contact") continue;
			if (!secretScopeIncludes(entry.scope, cwd)) continue;
			if (!secretBotIncludes(entry.bots, botId)) continue;
			if (!(await store.available(entry.name))) continue;
			billingContacts.push(entry.name);
		}
		billingContacts.sort((a, b) => a.localeCompare(b));
		let billing: string | undefined;
		if (typeof params.billing === "string" && params.billing.trim() !== "") {
			billing = params.billing.trim();
			if (!billingContacts.includes(billing)) {
				throw new ToolError(
					`No saved contact named "${billing}" is available for billing here. Ask for the card without billing, or request_contact first.`,
				);
			}
		}

		const request: AgentSecretRequest = {
			name,
			purpose,
			kind: existing && readable ? "allow" : "card",
			delivery: "env",
			workspace: cwd,
			...(botId ? { botId } : {}),
			...(botName ? { botName } : {}),
			...(billingContacts.length > 0 ? { billingContacts } : {}),
			...(billing ? { billing } : {}),
		};
		const answer: AgentSecretAnswer | undefined = await ui.requestSecret(request);
		if (!answer || answer.action === "cancel") {
			return toolResult<RequestCardDetails>({ name, kind: "card", status: "cancelled" })
				.text(`Card request for ${name} was cancelled by the user. Nothing was saved.`)
				.done();
		}
		const effective = answer.picked && answer.picked !== "" ? answer.picked : name;
		const saved = await store.getEntry(effective);
		if (!saved || saved.kind !== "card" || !(await store.available(effective))) {
			throw new ToolError(`The card ${effective} was not saved; it is still unavailable.`);
		}
		if (!secretScopeIncludes(saved.scope, cwd)) {
			throw new ToolError(`The card ${effective} is not allowed in this workspace.`);
		}
		if (!secretBotIncludes(saved.bots, botId)) {
			throw new ToolError(`The card ${effective} is not granted to this bot.`);
		}
		return this.#success(effective, purpose, answer.action === "allow" ? "available" : "saved", saved.card);
	}

	#success(
		name: string,
		purpose: string,
		status: RequestCardDetails["status"],
		card: SecretCardView | undefined,
	): AgentToolResult<RequestCardDetails> {
		const details: RequestCardDetails = {
			name,
			kind: "card",
			status,
			...(card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : {}),
		};
		const summary = card
			? `${card.brand} ending ${card.last4}, expires ${String(card.expMonth).padStart(2, "0")}/${card.expYear}`
			: "saved";
		const text =
			status === "available"
				? `Card ${name} is available for fill_card (${summary}). Use browser action "fill_card" with card "${name}" on the checkout page; each use asks the person to confirm first. You never see the card number or security code.`
				: `Saved card ${name} (${summary}). Use browser action "fill_card" with card "${name}" on the checkout page; each use asks the person to confirm first. You never see the card number or security code.`;
		return toolResult<RequestCardDetails>(details).text(text).done();
	}
}
