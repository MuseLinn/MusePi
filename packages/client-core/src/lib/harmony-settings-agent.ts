/**
 * HarmonyOS MuseSettings expects `{kind, reply, proposals, section, model, errorCode}`.
 * The mobile settings agent returns `{status, message, ...}` — this mapper is the
 * only translation between those two contracts.
 */

export interface HarmonySettingsAgentProposal {
	key: string;
	value: string;
	reason?: string;
}

export interface HarmonySettingsAgentPayload {
	kind: "proposal" | "answer" | "navigate" | "offline" | "error";
	reply: string;
	proposals: HarmonySettingsAgentProposal[];
	section: string;
	model: string;
	errorCode: string;
}

export interface MobileSettingsAgentLike {
	status: string;
	model?: string;
	reply?: string;
	message?: string;
	section?: string;
	proposals?: ReadonlyArray<{ key: string; value: string | number | boolean; reason?: string }>;
}

function stringifyProposalValue(value: string | number | boolean): string {
	if (typeof value === "boolean") return value ? "true" : "false";
	return String(value);
}

/** Serialize a mobile settings-agent result into the HarmonyOS JSON contract. */
export function serializeHarmonySettingsAgentResult(
	result: MobileSettingsAgentLike | null,
	fallbackModel: string,
): string {
	const model = (result?.model ?? fallbackModel).trim() || "auto";
	if (result === null) {
		const aborted: HarmonySettingsAgentPayload = {
			kind: "error",
			reply: "",
			proposals: [],
			section: "",
			model,
			errorCode: "aborted",
		};
		return JSON.stringify(aborted);
	}

	const status = result.status.trim().toLowerCase();
	if (status === "offline" || status === "error") {
		const payload: HarmonySettingsAgentPayload = {
			kind: status,
			reply: (result.message ?? result.reply ?? "").trim(),
			proposals: [],
			section: "",
			model,
			errorCode: status,
		};
		return JSON.stringify(payload);
	}

	const proposals: HarmonySettingsAgentProposal[] = [];
	for (const item of result.proposals ?? []) {
		const key = item.key.trim();
		if (key === "") continue;
		const proposal: HarmonySettingsAgentProposal = {
			key,
			value: stringifyProposalValue(item.value),
		};
		if (item.reason?.trim()) proposal.reason = item.reason.trim();
		proposals.push(proposal);
	}

	const section = (result.section ?? "").trim();
	const reply = (result.reply ?? result.message ?? "").trim();
	let kind: HarmonySettingsAgentPayload["kind"] = "answer";
	if (status === "proposal" && proposals.length > 0) kind = "proposal";
	else if (status === "navigate" && section !== "") kind = "navigate";

	const payload: HarmonySettingsAgentPayload = {
		kind,
		reply,
		proposals: kind === "proposal" ? proposals : [],
		section: kind === "navigate" || kind === "proposal" ? section : "",
		model,
		errorCode: "",
	};
	return JSON.stringify(payload);
}
