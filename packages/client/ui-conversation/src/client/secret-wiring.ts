import {
	type SecretAnswer,
	type SecretRequest,
	secretHttpFromPayload,
} from "@musepi/client-core/src/components/SecretCard";
import type { SecretAnswerParams, SecretRequestPayload } from "@musepi/pi-wire";

/**
 * Shared secret-card wiring for the main chat and side sessions.
 *
 * Both views consume the same `secret-request` push and answer through the
 * same `secret.answer` RPC. Keeping the wire payload → card contract and the
 * card answer → RPC params conversions here stops the two surfaces from
 * drifting apart as the wire gains fields.
 */

const SECRET_KINDS: ReadonlySet<SecretRequestPayload["kind"]> = new Set(["fill", "allow", "login", "card", "contact"]);

const SECRET_DELIVERIES = new Set(["env", "file", "http"]);

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

/** Keep only string entries of a wire list; non-arrays yield `undefined`. */
function stringList(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.filter((item): item is string => typeof item === "string");
}

/** Validate the optional login extra-field declarations, preserving payload order. */
function loginExtraFields(value: unknown): Array<{ label: string; hidden?: boolean }> | undefined {
	if (!Array.isArray(value)) return undefined;
	const fields: Array<{ label: string; hidden?: boolean }> = [];
	for (const raw of value) {
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
		const field = raw as { label?: unknown; hidden?: unknown };
		if (!nonEmptyString(field.label)) continue;
		fields.push({
			label: field.label,
			...(typeof field.hidden === "boolean" ? { hidden: field.hidden } : {}),
		});
	}
	return fields;
}

/**
 * Map a `secret-request` push onto the card contract.
 *
 * Returns `undefined` when the payload lacks the fields every card needs or
 * carries an unknown `kind`, so a malformed push is ignored without throwing.
 * Optional fields are forwarded only when present and well-formed; an unknown
 * delivery falls back to `"env"`, and HTTP metadata survives only when the
 * delivery is `"http"` and the block validates.
 */
export function secretRequestFromPayload(raw: unknown): SecretRequest | undefined {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
	const payload = raw as Partial<Record<keyof SecretRequestPayload, unknown>>;
	if (
		typeof payload.requestId !== "string" ||
		typeof payload.name !== "string" ||
		typeof payload.purpose !== "string" ||
		!SECRET_KINDS.has(payload.kind as SecretRequestPayload["kind"])
	) {
		return undefined;
	}
	const kind = payload.kind as SecretRequestPayload["kind"];
	const delivery = payload.delivery === "file" ? "file" : payload.delivery === "http" ? "http" : "env";
	const http = delivery === "http" ? secretHttpFromPayload(payload.http) : undefined;
	const extraFields = loginExtraFields(payload.extraFields);
	const alsoOn = stringList(payload.alsoOn);
	const billingContacts = stringList(payload.billingContacts);
	const alternatives: SecretRequest["alternatives"] =
		Array.isArray(payload.alternatives) && payload.alternatives.length > 0
			? (payload.alternatives as SecretRequest["alternatives"])
			: undefined;
	return {
		requestId: payload.requestId,
		name: payload.name,
		purpose: payload.purpose,
		kind,
		delivery,
		...(http ? { http } : {}),
		...(typeof payload.site === "string" ? { site: payload.site } : {}),
		...(typeof payload.helpUrl === "string" ? { helpUrl: payload.helpUrl } : {}),
		...(typeof payload.providerHint === "string" ? { providerHint: payload.providerHint } : {}),
		...(billingContacts !== undefined ? { billingContacts } : {}),
		...(typeof payload.billing === "string" ? { billing: payload.billing } : {}),
		...(alternatives !== undefined ? { alternatives } : {}),
		...(nonEmptyString(payload.botId) ? { botId: payload.botId } : {}),
		...(nonEmptyString(payload.botName) ? { botName: payload.botName } : {}),
		...(extraFields !== undefined && extraFields.length > 0 ? { extraFields } : {}),
		...(alsoOn !== undefined && alsoOn.length > 0 ? { alsoOn } : {}),
	};
}

/**
 * Map a card answer onto `secret.answer` params.
 *
 * Only fields the card actually filled are sent: an omitted `bots`,
 * `delivery`, `http`, `scope` or `picked` keeps the pending request's value
 * (or the stored entry's) on the daemon side. `http` is re-validated so an
 * answer can never widen the request's injection metadata.
 */
export function secretAnswerToParams(answer: SecretAnswer): SecretAnswerParams {
	const delivery =
		answer.delivery !== undefined && SECRET_DELIVERIES.has(answer.delivery) ? answer.delivery : undefined;
	const http = answer.http !== undefined ? secretHttpFromPayload(answer.http) : undefined;
	return {
		requestId: answer.requestId,
		action: answer.action,
		...(answer.value !== undefined ? { value: answer.value } : {}),
		...(answer.scope !== undefined ? { scope: answer.scope } : {}),
		...(delivery !== undefined ? { delivery } : {}),
		...(http !== undefined ? { http } : {}),
		...(answer.login !== undefined ? { login: answer.login } : {}),
		...(answer.card !== undefined ? { card: answer.card } : {}),
		...(answer.contact !== undefined ? { contact: answer.contact } : {}),
		...(answer.bots !== undefined ? { bots: answer.bots } : {}),
		...(answer.picked !== undefined ? { picked: answer.picked } : {}),
	};
}
