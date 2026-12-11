/**
 * Cards for the bot team's verbs (`list_bots`, `create_bot`, `create_group`,
 * `post_to_group`, plus the older `message_bot` / `manage_bot_profile`).
 *
 * These tools answer with one JSON text block, which the generic card rendered
 * as a raw dump — in a lane whose tool cards are hidden by default except on
 * failure, that made every bot-team failure a wall of braces and every success
 * invisible. The summary names the target from the CALL args (it exists before
 * any result does); the body parses the result JSON into rows: who is on the
 * team, who was created, who answered in the room. A refusal (`error` in the
 * payload, which is how these tools report their own gates) renders as a
 * warning note, because in the bot lane a failed call is shown on purpose.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { Badge, Note, ResultText, Row } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { isRecord, resultTextOf, str, truncate } from "../util";

function parsedResult(props: ToolRenderProps): Record<string, unknown> | null {
	const text = resultTextOf(props.result)?.trim();
	if (!text?.startsWith("{")) return null;
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : null;
	} catch {
		return null;
	}
}

function Summary(props: ToolRenderProps): ReactNode {
	const { name, args } = props;
	switch (name) {
		case "list_bots": {
			// The label already says 查看队伍; the summary carries the counts
			// once the result is in, not the same words twice.
			const parsed = parsedResult(props);
			const bots = Array.isArray(parsed?.bots) ? parsed.bots.length : 0;
			const groups = Array.isArray(parsed?.groups) ? parsed.groups.length : 0;
			return parsed ? (
				<span>{t("tools.botRosterSummary", { bots: String(bots), groups: String(groups) })}</span>
			) : null;
		}
		case "create_bot": {
			const label = str(args.name);
			return <span>{label ? t("tools.botCreatingNamed", { name: label }) : t("tools.botCreating")}</span>;
		}
		case "create_group": {
			// No count: the creator joins automatically, so args.members.length
			// undercounts the room it creates.
			const label = str(args.name);
			return <span>{label ? t("tools.botCreatingGroupNamed", { name: label }) : t("tools.botCreatingGroup")}</span>;
		}
		case "update_group": {
			const group = str(args.group);
			return <span>{group ? t("tools.botUpdatingGroupNamed", { name: group }) : t("tools.toolUpdateGroup")}</span>;
		}
		case "read_group_chat": {
			const group = str(args.group);
			return <span>{group ? t("tools.botReadingGroupNamed", { name: group }) : t("tools.toolReadGroupChat")}</span>;
		}
		case "group_task": {
			const group = str(args.group);
			const action = str(args.action);
			return (
				<span>
					{group ? t("tools.botGroupTaskNamed", { name: group }) : t("tools.toolGroupTask")}
					{action ? ` · ${action}` : ""}
				</span>
			);
		}
		case "group_todo": {
			const group = str(args.group);
			const action = str(args.action);
			return (
				<span>
					{group ? t("tools.botGroupTodoNamed", { name: group }) : t("tools.toolGroupTodo")}
					{action ? ` · ${action}` : ""}
				</span>
			);
		}
		case "delete_bot": {
			const bot = str(args.bot);
			return <span>{bot ? t("tools.botDeletingNamed", { name: bot }) : t("tools.toolDeleteBot")}</span>;
		}
		case "archive_bot": {
			const bot = str(args.bot);
			return <span>{bot ? t("tools.botArchivingNamed", { name: bot }) : t("tools.toolArchiveBot")}</span>;
		}
		case "delete_group": {
			const group = str(args.group);
			return <span>{group ? t("tools.botDeletingGroupNamed", { name: group }) : t("tools.toolDeleteGroup")}</span>;
		}
		case "leave_group": {
			const group = str(args.group);
			return <span>{group ? t("tools.botLeavingGroupNamed", { name: group }) : t("tools.toolLeaveGroup")}</span>;
		}
		case "list_bot_templates":
			return <span>{t("tools.botListingTemplates")}</span>;
		case "post_to_group": {
			const group = str(args.group);
			return <span>{group ? t("tools.botPostingToNamed", { name: group }) : t("tools.botPostingToGroup")}</span>;
		}
		case "message_bot": {
			const to = str(args.to);
			const mode = str(args.mode);
			return (
				<span>
					{to ? t("tools.botMessagingNamed", { name: to }) : t("tools.botMessaging")}
					{mode ? ` · ${mode}` : ""}
				</span>
			);
		}
		case "list_bot_models":
			return <span>{t("tools.botListingModels")}</span>;
		case "update_bot": {
			const bot = str(args.bot);
			return <span>{bot ? t("tools.botUpdatingBotNamed", { name: bot }) : t("tools.toolUpdateBot")}</span>;
		}
		case "delegate_bot": {
			const to = str(args.to);
			return <span>{to ? t("tools.botDelegatingTo", { name: to }) : t("tools.toolDelegateBot")}</span>;
		}
		case "check_work": {
			const workId = str(args.workId);
			return <span>{workId ? t("tools.botCheckingWorkNamed", { id: workId }) : t("tools.botCheckingWork")}</span>;
		}
		case "cancel_work": {
			const workId = str(args.workId);
			return <span>{workId ? t("tools.botCancellingWork", { id: workId }) : t("tools.toolCancelWork")}</span>;
		}
		case "ask_delegator":
			return <span>{t("tools.botAskingBack")}</span>;
		case "answer_work": {
			const workId = str(args.workId);
			return <span>{workId ? t("tools.botAnsweringWorkNamed", { id: workId }) : t("tools.toolAnswerWork")}</span>;
		}
		case "abandon_work": {
			const workId = str(args.workId);
			return <span>{workId ? t("tools.botAbandoningWorkNamed", { id: workId }) : t("tools.toolAbandonWork")}</span>;
		}
		case "resume_work": {
			const workId = str(args.workId);
			return <span>{workId ? t("tools.botResumingWorkNamed", { id: workId }) : t("tools.toolResumeWork")}</span>;
		}
		case "stop_bot": {
			const bot = str(args.bot);
			return <span>{bot ? t("tools.botStoppingNamed", { name: bot }) : t("tools.toolStopBot")}</span>;
		}
		case "manage_bot_profile": {
			const action = str(args.action);
			const name = str(args.name);
			return (
				<span>
					{action === "get"
						? t("tools.botProfileReading")
						: name
							? t("tools.botProfileRenamingTo", { name })
							: t("tools.botProfileUpdating")}
				</span>
			);
		}
		default:
			return <span>{name}</span>;
	}
}

function botRows(value: unknown): ReactNode {
	if (!Array.isArray(value)) return null;
	return value.map((entry, index) => {
		if (!isRecord(entry)) return null;
		const name = str(entry.name) ?? str(entry.id) ?? "";
		const marks = [
			entry.self === true ? t("tools.botSelf") : null,
			entry.main === true ? t("tools.botMainMark") : null,
			str(entry.title),
			entry.archived === true ? t("tools.botArchivedMark") : null,
		].filter((part): part is string => part !== null && part !== "");
		return (
			<Row key={index} k={name}>
				{str(entry.id) ?? ""}
				{marks.length > 0 ? ` · ${marks.join(" · ")}` : ""}
				{str(entry.description) ? <span className="tv-faint"> — {str(entry.description)}</span> : null}
			</Row>
		);
	});
}

function groupRows(value: unknown): ReactNode {
	if (!Array.isArray(value)) return null;
	return value.map((entry, index) => {
		if (!isRecord(entry)) return null;
		const names = Array.isArray(entry.memberNames)
			? entry.memberNames.filter((part): part is string => typeof part === "string")
			: [];
		return (
			<Row key={index} k={str(entry.name) ?? str(entry.id) ?? ""}>
				{names.join("、") || (str(entry.id) ?? "")}
				{entry.dm === true ? (
					<>
						{" "}
						<Badge>{t("tools.botDirectMark")}</Badge>
					</>
				) : null}
			</Row>
		);
	});
}

function Body(props: ToolRenderProps): ReactNode {
	const parsed = parsedResult(props);
	if (!parsed) return <ResultText result={props.result} />;
	const error = str(parsed.error);
	if (error) return <Note tone="warn">{error}</Note>;

	switch (props.name) {
		case "list_bots":
			return (
				<div className="tv-list">
					{botRows(parsed.bots)}
					{groupRows(parsed.groups)}
				</div>
			);
		case "create_bot": {
			const bot = isRecord(parsed.bot) ? parsed.bot : null;
			return (
				<>
					<div className="tv-list">
						<Row k={str(bot?.name) ?? ""}>{str(bot?.botId) ?? ""}</Row>
					</div>
					{str(parsed.warning) ? <Note tone="warn">{str(parsed.warning)}</Note> : null}
					{str(parsed.hint) ? <Note>{str(parsed.hint)}</Note> : null}
				</>
			);
		}
		case "create_group": {
			const group = isRecord(parsed.group) ? parsed.group : null;
			const members = Array.isArray(group?.memberIds) ? group.memberIds : [];
			return (
				<>
					<div className="tv-list">
						<Row k={str(group?.name) ?? ""}>
							{members.filter((part): part is string => typeof part === "string").join("、")}
						</Row>
					</div>
					{str(parsed.hint) ? <Note>{str(parsed.hint)}</Note> : null}
				</>
			);
		}
		case "update_group": {
			const group = isRecord(parsed.group) ? parsed.group : null;
			const members = Array.isArray(group?.memberIds) ? group.memberIds : [];
			return (
				<>
					<div className="tv-list">
						<Row k={str(group?.name) ?? ""}>
							{members.filter((part): part is string => typeof part === "string").join("、")}
						</Row>
					</div>
					{str(parsed.hint) ? <Note>{str(parsed.hint)}</Note> : null}
				</>
			);
		}
		case "delete_bot": {
			const bot = isRecord(parsed.bot) ? parsed.bot : null;
			return (
				<>
					<div className="tv-list">
						<Row k={str(bot?.name) ?? ""}>{str(bot?.botId) ?? ""}</Row>
					</div>
					{str(parsed.hint) ? <Note>{str(parsed.hint)}</Note> : null}
				</>
			);
		}
		case "read_group_chat": {
			const roomLines = Array.isArray(parsed.lines) ? parsed.lines : [];
			return (
				<div className="tv-list">
					{roomLines.map((entry, index) =>
						isRecord(entry) ? (
							<Row key={index} k={str(entry.speaker) ?? ""}>
								{truncate(str(entry.text) ?? "", 240)}
							</Row>
						) : null,
					)}
				</div>
			);
		}
		case "group_task": {
			const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
			return (
				<div className="tv-list">
					{tasks.map((entry, index) => {
						if (!isRecord(entry)) return null;
						const mark = entry.status === "done" ? "[x]" : entry.status === "doing" ? "[~]" : "[ ]";
						return (
							<Row key={index} k={mark}>
								{truncate(str(entry.title) ?? "", 240)}
								{str(entry.progress) ? (
									<span className="tv-faint"> — {truncate(str(entry.progress) ?? "", 120)}</span>
								) : null}
							</Row>
						);
					})}
				</div>
			);
		}
		case "group_todo": {
			const todos = Array.isArray(parsed.todos) ? parsed.todos : [];
			return (
				<div className="tv-list">
					{todos.map((entry, index) =>
						isRecord(entry) ? (
							<Row key={index} k={entry.done === true ? "[x]" : "[ ]"}>
								{truncate(str(entry.text) ?? "", 240)}
							</Row>
						) : null,
					)}
				</div>
			);
		}
		case "archive_bot": {
			const bot = isRecord(parsed.bot) ? parsed.bot : null;
			return (
				<>
					<div className="tv-list">
						<Row k={str(bot?.name) ?? ""}>{bot?.archived === true ? t("tools.botArchivedMark") : ""}</Row>
					</div>
					{str(parsed.hint) ? <Note>{str(parsed.hint)}</Note> : null}
				</>
			);
		}
		case "delete_group": {
			const group = isRecord(parsed.group) ? parsed.group : null;
			return (
				<>
					<div className="tv-list">
						<Row k={str(group?.name) ?? ""}>{str(group?.groupId) ?? ""}</Row>
					</div>
					{str(parsed.hint) ? <Note>{str(parsed.hint)}</Note> : null}
				</>
			);
		}
		case "leave_group": {
			const group = isRecord(parsed.group) ? parsed.group : null;
			const members = Array.isArray(group?.memberIds) ? group.memberIds : [];
			return (
				<div className="tv-list">
					<Row k={str(group?.name) ?? ""}>
						{members.filter((part): part is string => typeof part === "string").join("、")}
					</Row>
				</div>
			);
		}
		case "list_bot_templates": {
			const templates = Array.isArray(parsed.templates) ? parsed.templates : [];
			return (
				<div className="tv-list">
					{templates.map((entry, index) =>
						isRecord(entry) ? (
							<Row key={index} k={str(entry.id) ?? ""}>
								{str(entry.name) ?? ""}
								{entry.builtin === true ? ` · ${t("tools.botBuiltinMark")}` : ""}
								{str(entry.description) ? <span className="tv-faint"> — {str(entry.description)}</span> : null}
							</Row>
						) : null,
					)}
				</div>
			);
		}
		case "post_to_group": {
			const spoke = Array.isArray(parsed.spoke) ? parsed.spoke : [];
			const failed = Array.isArray(parsed.failed) ? parsed.failed : [];
			return (
				<div className="tv-list">
					{spoke.map((entry, index) =>
						isRecord(entry) ? (
							<Row key={index} k={str(entry.name) ?? str(entry.botId) ?? ""}>
								{truncate(str(entry.text) ?? "", 240)}
							</Row>
						) : null,
					)}
					{failed.map((entry, index) =>
						isRecord(entry) ? (
							<Row key={`f${index}`} k={str(entry.name) ?? str(entry.botId) ?? ""}>
								<span className="tv-err-text">{str(entry.reason) ?? ""}</span>
							</Row>
						) : null,
					)}
					{str(parsed.skipped) ? (
						<Row k="">
							<span className="tv-faint">{str(parsed.skipped)}</span>
						</Row>
					) : null}
				</div>
			);
		}
		case "message_bot": {
			const reply = str(parsed.reply);
			const to = isRecord(parsed.to) ? parsed.to : null;
			return (
				<>
					<div className="tv-list">
						<Row k={str(to?.name) ?? str(args0(props)?.to) ?? ""}>
							{str(parsed.mode) ?? ""}
							{parsed.woke === true ? t("tools.botWokeSuffix") : t("tools.botSilentSuffix")}
						</Row>
					</div>
					{reply ? <p className="tv-progress-update">{truncate(reply, 600)}</p> : null}
				</>
			);
		}
		case "list_bot_models": {
			const models = Array.isArray(parsed.models) ? parsed.models : [];
			return (
				<div className="tv-list">
					{models.slice(0, 30).map((entry, index) =>
						isRecord(entry) ? (
							<Row key={index} k={str(entry.ref) ?? str(entry.id) ?? ""}>
								{str(entry.name) ?? ""}
							</Row>
						) : null,
					)}
					{models.length > 30 ? (
						<Row k="">
							<span className="tv-faint">{`+${models.length - 30}`}</span>
						</Row>
					) : null}
				</div>
			);
		}
		case "update_bot": {
			const bot = isRecord(parsed.bot) ? parsed.bot : null;
			return (
				<>
					<div className="tv-list">
						<Row k={str(bot?.name) ?? ""}>{str(bot?.botId) ?? ""}</Row>
					</div>
					{str(parsed.warning) ? <Note tone="warn">{str(parsed.warning)}</Note> : null}
				</>
			);
		}
		case "delegate_bot": {
			const work = isRecord(parsed.work) ? parsed.work : null;
			return (
				<div className="tv-list">
					<Row k={str(work?.id) ?? ""}>{str(work?.status) ?? ""}</Row>
					{str(parsed.hint) ? (
						<Row k="">
							<span className="tv-faint">{str(parsed.hint)}</span>
						</Row>
					) : null}
				</div>
			);
		}
		case "check_work": {
			const one = isRecord(parsed.work) ? parsed.work : null;
			const many = Array.isArray(parsed.works) ? parsed.works : one ? [one] : [];
			return (
				<div className="tv-list">
					{many.map((entry, index) =>
						isRecord(entry) ? (
							<Row key={index} k={str(entry.workId) ?? str(entry.id) ?? ""}>
								{str(entry.status) ?? ""}
								{str(entry.reply) ? ` · ${truncate(str(entry.reply) ?? "", 80)}` : ""}
								{str(entry.error) ? <span className="tv-err-text">{` · ${str(entry.error)}`}</span> : null}
							</Row>
						) : null,
					)}
				</div>
			);
		}
		case "cancel_work": {
			const work = isRecord(parsed.work) ? parsed.work : null;
			return (
				<div className="tv-list">
					<Row k={str(work?.workId) ?? ""}>{str(work?.status) ?? ""}</Row>
				</div>
			);
		}
		case "ask_delegator": {
			const reply = str(parsed.reply);
			return reply ? <p className="tv-progress-update">{truncate(reply, 600)}</p> : null;
		}
		case "answer_work":
		case "abandon_work":
		case "resume_work": {
			const work = isRecord(parsed.work) ? parsed.work : null;
			return (
				<div className="tv-list">
					<Row k={str(work?.workId) ?? ""}>{str(work?.status) ?? ""}</Row>
				</div>
			);
		}
		case "stop_bot": {
			const bot = isRecord(parsed.bot) ? parsed.bot : null;
			const stoppedWorks = typeof bot?.stoppedWorks === "number" ? bot.stoppedWorks : 0;
			return (
				<div className="tv-list">
					<Row k={str(bot?.name) ?? ""}>{stoppedWorks > 0 ? String(stoppedWorks) : ""}</Row>
				</div>
			);
		}
		case "manage_bot_profile": {
			const name = str(parsed.name);
			return (
				<div className="tv-list">
					<Row k={name ?? ""}>
						{str(parsed.avatar) ?? ""}
						{str(parsed.color) ? ` · ${str(parsed.color)}` : ""}
					</Row>
				</div>
			);
		}
		default:
			return <ResultText result={props.result} />;
	}
}

function args0(props: ToolRenderProps): Record<string, unknown> | null {
	return isRecord(props.args) ? props.args : null;
}

/** One card for every bot-team verb: the team look. */
export const botTeamRenderer: ToolRenderer = { Summary, Body };
