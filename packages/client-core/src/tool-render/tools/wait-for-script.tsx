/**
 * `wait_for_script` — supervise background `run_code` scripts (`wait` / `status` / `kill`).
 *
 * Reuses `StatusEventList`, `OutputLogRow`, `DroppedSubCallsNotice`, and output
 * sanitization from `run-code.tsx` so settled background script results match
 * foreground `run_code` cards without duplicate markup.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { fmtDuration } from "../../lib/format";
import type { Tone } from "../parts";
import { Badge, Badges, InvalidArg, Kv, KvGrid, Note, Output, ResultImages, ResultVideos } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, num, resultTextOf, str, truncate } from "../util";
import {
	DroppedSubCallsNotice,
	OutputLogRow,
	sanitizeRunCodeOutput,
	StatusEventList,
	stripWallTimeFooter,
} from "./run-code";

type ScriptAction = "wait" | "status" | "kill";
type ScriptStatus = "running" | "done" | "error" | "killed";

function parseAction(raw: unknown): ScriptAction | null {
	return raw === "wait" || raw === "status" || raw === "kill" ? raw : null;
}

function parseStatus(raw: unknown): ScriptStatus | null {
	return raw === "running" || raw === "done" || raw === "error" || raw === "killed" ? raw : null;
}

function actionLabel(action: ScriptAction): string {
	switch (action) {
		case "wait":
			return t("tools.waitForScriptActionWait");
		case "status":
			return t("tools.waitForScriptActionStatus");
		case "kill":
			return t("tools.waitForScriptActionKill");
	}
}

function statusMeta(status: ScriptStatus): { text: string; tone: Tone } {
	switch (status) {
		case "running":
			return { text: t("tools.waitForScriptStatusRunning"), tone: "accent" };
		case "done":
			return { text: t("tools.waitForScriptStatusDone"), tone: "ok" };
		case "error":
			return { text: t("tools.waitForScriptStatusError"), tone: "err" };
		case "killed":
			return { text: t("tools.waitForScriptStatusKilled"), tone: "warn" };
	}
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const action = parseAction(args.action);
	const scriptId = str(details?.scriptId) ?? str(args.scriptId);
	const title = str(details?.title)?.trim() ?? "";
	const status = parseStatus(details?.status);
	const durationMs = num(details?.durationMs);
	const exitCode = num(details?.exitCode);
	const statusInfo = status ? statusMeta(status) : null;
	const actionTone: Tone = action === "kill" ? "warn" : "accent";
	const metaBadges = [
		durationMs !== null && durationMs >= 0 ? fmtDuration(durationMs) : null,
		exitCode !== null && exitCode !== 0 ? t("tools.exitWithCode", { code: String(exitCode) }) : null,
	].filter(Boolean);
	return (
		<>
			{action ? <Badge tone={actionTone}>{actionLabel(action)}</Badge> : <InvalidArg what="action" />}
			{title ? (
				<>
					{" "}
					<span>{truncate(title, 64)}</span>
				</>
			) : scriptId ? (
				<>
					{" "}
					<span className="tv-path">{truncate(scriptId, 24)}</span>
				</>
			) : null}
			{statusInfo ? (
				<>
					{" "}
					<Badge tone={statusInfo.tone}>{statusInfo.text}</Badge>
				</>
			) : null}
			{metaBadges.length > 0 ? " " : null}
			<Badges items={metaBadges} />
		</>
	);
}

function Body({ args, result, host }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const action = parseAction(args.action);
	const scriptId = str(details?.scriptId) ?? str(args.scriptId);
	const timeout = num(args.timeout);
	const status = parseStatus(details?.status);
	const durationMs = num(details?.durationMs);
	const exitCode = num(details?.exitCode);
	const errorText = str(details?.error);
	const outputLogPath = str(details?.outputLogPath);
	const truncated = details?.truncated === true;
	const totalSubCalls = num(details?.totalSubCalls);
	const droppedSubCalls = num(details?.droppedSubCalls);
	const isError = result?.isError === true || status === "error" || (exitCode !== null && exitCode !== 0);
	const rawText = resultTextOf(result);
	const outputText = sanitizeRunCodeOutput(stripWallTimeFooter(rawText, durationMs !== null && durationMs >= 0));
	const showOutputText = Boolean(outputText && (!errorText || outputText.trim() !== errorText.trim()));
	const statusInfo = status ? statusMeta(status) : null;

	return (
		<div className="tv-cells">
			{(scriptId || action || statusInfo || timeout !== null) && (
				<KvGrid>
					<Kv k={t("tools.waitForScriptId")}>{scriptId ? <span className="tv-path">{scriptId}</span> : null}</Kv>
					<Kv k={t("tools.op")}>{action ? actionLabel(action) : null}</Kv>
					<Kv k={t("tools.status")}>
						{statusInfo ? <Badge tone={statusInfo.tone}>{statusInfo.text}</Badge> : null}
					</Kv>
					<Kv k={t("tools.timeout")}>{timeout !== null ? `${timeout}s` : null}</Kv>
				</KvGrid>
			)}
			{errorText ? <Note tone="err">{sanitizeRunCodeOutput(errorText)}</Note> : null}
			<ResultImages result={result} />
			<ResultVideos result={result} />
			<DroppedSubCallsNotice droppedSubCalls={droppedSubCalls} totalSubCalls={totalSubCalls} />
			<StatusEventList details={details} host={host} />
			{showOutputText ? <Output text={outputText} maxLines={16} error={isError} /> : null}
			{truncated ? <div className="tv-muted">{t("tools.outputTruncated")}</div> : null}
			{outputLogPath ? <OutputLogRow path={outputLogPath} host={host} /> : null}
		</div>
	);
}

export const waitForScriptRenderer: ToolRenderer = { Summary, Body };
