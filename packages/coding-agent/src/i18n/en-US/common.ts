// ============================================================
// MusePi en-US locale - English source strings for the TUI.
//
// Keys are namespaced ("<domain>.<name>"); values are the English
// text shown for en-US. Regenerated from scripts/i18n-key-migration.json
// (the namespaced-key migration's old-literal -> new-key map); do not
// hand-edit entries that exist in the migration map.
// ============================================================

import type { TranslationMap } from "../index.ts";

export const common: TranslationMap = {
	"common.allEnabled": "all enabled",
	"common.apply": "Apply",
	"common.commonCancel": "common.cancel",
	"common.commonClear": "common.clear",
	"common.commonClose": "common.close",
	"common.commonCopy": "common.copy",
	"common.commonDisabled": "common.disabled",
	"common.commonEnabled": "common.enabled",
	"common.commonError": "common.error",
	"common.commonFilter": "common.filter",
	"common.commonLoading": "common.loading",
	"common.commonNo": "common.no",
	"common.commonOff": "common.off",
	"common.commonOn": "common.on",
	"common.commonPaste": "common.paste",
	"common.commonSave": "common.save",
	"common.commonSearch": "common.search",
	"common.commonSuccess": "common.success",
	"common.commonWarning": "common.warning",
	Approve: "Approve",
	Deny: "Deny",
	"Allow tool": "Allow tool",
	Command: "Command",
	File: "File",
	Action: "Action",
	Agent: "Agent",
	Name: "Name",
	Task: "Task",
	Path: "Path",
	Query: "Query",
	Tool: "Tool",
	URL: "URL",
	Server: "Server",
	Reason: "Reason",
	"Origin: MCP server tool": "Origin: MCP server tool",
	"Allow computer use to access": "Allow computer use to access",
	"Allow for this session": "Allow for this session",
	"Always allow": "Always allow",
	"Always deny": "Always deny",
	"New feature: computer use": "New feature: computer use",
	"Got it": "Got it",
	"Not now": "Not now",
	"Computer access lets the agent observe this app and send it input while the task runs. This decision is separate from tool approval.":
		"Computer access lets the agent observe this app and send it input while the task runs. This decision is separate from tool approval.",
	"Computer use can observe desktop apps and send input. You will be asked to approve each app before the agent accesses it; pressing Stop ends the run. In computer settings you can switch this feature off.":
		"Computer use can observe desktop apps and send input. You will be asked to approve each app before the agent accesses it; pressing Stop ends the run. In computer settings you can switch this feature off.",
	"common.commonYes": "common.yes",
	"common.loaded": "loaded",
	"common.oneTime": "one-at-a-time",
	"common.text": "(session default)",
	"common.text2": "(unset)",
	"common.text3": "(current)",
	"common.text4": "(none)",
	"common.tipUseHelp.info": "Tip: Use /help to see all commands",
	"common.unknown": "unknown",
	"common.useAgentsBrowse": "Use /agents to browse",
	"common.useAgentsManage": "Use /agents to manage",
	"Reviewing {0}…": "Reviewing {0}…",
	"Reviewing {0} ({1})…": "Reviewing {0} ({1})…",
	Review: "Review",
	"Review suggested deny": "Review suggested deny",
	"low risk": "low risk",
	"medium risk": "medium risk",
	"high risk": "high risk",
	"critical risk": "critical risk",
	"The risk review approved this action once.": "The risk review approved this action once.",
	"The approval policy denied this action.": "The approval policy denied this action.",
	"This kind of request is always yours to decide.": "This kind of request is always yours to decide.",
	"A hard safety rule denied this action.": "A hard safety rule denied this action.",
	"This is a high-risk action without enough trusted user authorization.":
		"This is a high-risk action without enough trusted user authorization.",
	"The action or its context is not completely known, so it needs your review.":
		"The action or its context is not completely known, so it needs your review.",
	"The target or destination of this action could not be confirmed, so it needs your review.":
		"The target or destination of this action could not be confirmed, so it needs your review.",
	"The evidence contains protected information that cannot be sent to the review model.":
		"The evidence contains protected information that cannot be sent to the review model.",
	"The action is too large for automatic review.": "The action is too large for automatic review.",
	"No usable approval model is configured.": "No usable approval model is configured.",
	"The approval model failed or did not finish its review.":
		"The approval model failed or did not finish its review.",
	"The approval model returned an invalid response.": "The approval model returned an invalid response.",
	"The automatic review timed out.": "The automatic review timed out.",
	"The conversation changed during the review.": "The conversation changed during the review.",
	"The action evidence changed during the review.": "The action evidence changed during the review.",
	"The approval was cancelled.": "The approval was cancelled.",
	"The automatic review was withdrawn.": "The automatic review was withdrawn.",
};
