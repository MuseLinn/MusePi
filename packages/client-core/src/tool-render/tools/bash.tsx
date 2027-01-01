/** `bash` — shell command execution: prompt line with env prefix, badges, output tail. */
import type { ReactNode } from "react";
import { ShellCommand } from "../../components/transcript/ShellCommand";
import { t } from "../../i18n/index.js";
import { Badge, Badges, InvalidArg, ResultImages, ResultText, Row } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, display, homePath, isRecord, normalizeWs, num, resultTextOf, str, truncate } from "../util";

/** Values safe to show unquoted in a `NAME=value` shell prefix. */
const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

/** Footer appended by the bash tool when long output was spilled to an artifact. */
const ARTIFACT_NOTICE = /\[raw output: artifact:\/\/([\w-]+)\]/;

function quoteShellEnvValue(v: string): string {
	const escaped = v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
	return `"${escaped}"`;
}

function envPrefix(env: Record<string, unknown>): string {
	const parts: string[] = [];
	for (const k in env) {
		const v = display(env[k]);
		parts.push(`${k}=${SHELL_SAFE.test(v) ? v : quoteShellEnvValue(v)}`);
	}
	return parts.join(" ");
}

interface BashAsyncDetails {
	state: string;
	jobId: string | null;
}

function asyncDetailsOf(details: Record<string, unknown> | null): BashAsyncDetails | null {
	if (!details || !isRecord(details.async)) return null;
	const state = str(details.async.state);
	return state ? { state, jobId: str(details.async.jobId) } : null;
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const command = args.command === undefined ? "…" : str(args.command);
	if (command === null) return <InvalidArg what="command" />;
	const text = truncate(normalizeWs(command) || "…", 80);
	return result?.isError ? <span className="tv-err-text">{text}</span> : <span>{text}</span>;
}

function Body({ args, result, host }: ToolRenderProps): ReactNode {
	const command = args.command === undefined ? "…" : str(args.command);
	const prefix = isRecord(args.env) ? envPrefix(args.env) : "";
	const cwd = str(args.cwd);
	const head = num(args.head);
	const tail = num(args.tail);

	const details = detailsRecord(result);
	const exitCode = num(details?.exitCode);
	const wallTimeMs = num(details?.wallTimeMs);
	const timeoutSeconds = num(args.timeout) ?? num(details?.timeoutSeconds);
	const requestedTimeoutSeconds = num(details?.requestedTimeoutSeconds);
	const job = asyncDetailsOf(details);
	const minimization = isRecord(details?.minimization) ? details.minimization : null;
	const minimizationFilter = str(minimization?.filter);
	const inputBytes = num(minimization?.inputBytes);
	const outputBytes = num(minimization?.outputBytes);
	const savingsPct =
		inputBytes !== null && outputBytes !== null && inputBytes > 0
			? Math.max(0, Math.min(100, ((inputBytes - outputBytes) / inputBytes) * 100))
			: null;
	const artifactId = str(minimization?.artifactId) ?? ARTIFACT_NOTICE.exec(resultTextOf(result))?.[1] ?? null;

	const stats: string[] = [];
	if (wallTimeMs !== null) {
		stats.push(
			wallTimeMs < 1000
				? t("tools.wallMsWithMs", { ms: String(Math.round(wallTimeMs)) })
				: t("tools.wallSWithSecs", { secs: (wallTimeMs / 1000).toFixed(1) }),
		);
	}
	if (requestedTimeoutSeconds !== null && requestedTimeoutSeconds !== timeoutSeconds) {
		stats.push(t("tools.requestedTimeoutSClampedWithSecs", { secs: String(requestedTimeoutSeconds) }));
	}
	if (job?.jobId) stats.push(t("tools.jobWithId", { id: job.jobId }));
	if (minimizationFilter && savingsPct !== null) {
		stats.push(t("tools.minimizedWithPctAndFilter", { pct: savingsPct.toFixed(1), filter: minimizationFilter }));
	}
	if (artifactId) stats.push(t("tools.artifactWithId", { id: artifactId }));
	const openArtifact = artifactId && host?.openArtifact ? () => host.openArtifact?.(artifactId) : null;

	return (
		<>
			<div className="tv-cmd">
				<span className="tv-cmd-prompt">$</span>
				<span className="tv-cmd-text">
					{prefix && <span className="tv-cmd-env">{`${prefix} `}</span>}
					{command === null ? (
						<InvalidArg what="command" />
					) : (
						<ShellCommand command={command} cwd={cwd ?? undefined} />
					)}
				</span>
			</div>
			<Badges
				items={[
					cwd && <Badge>{t("tools.cwdWithCwd", { cwd: homePath(cwd) })}</Badge>,
					timeoutSeconds !== null && (
						<Badge>{t("tools.timeoutSWithSecs", { secs: String(timeoutSeconds) })}</Badge>
					),
					args.pty === true && <Badge tone="accent">{t("tools.pty")}</Badge>,
					!job && args.async === true && <Badge tone="accent">{t("tools.async")}</Badge>,
					head !== null && <Badge>{t("tools.headWithCount", { count: String(head) })}</Badge>,
					tail !== null && <Badge>{t("tools.tailWithCount", { count: String(tail) })}</Badge>,
					exitCode !== null && exitCode !== 0 && (
						<Badge tone="err">{t("tools.exitWithCode", { code: String(exitCode) })}</Badge>
					),
					job && (
						<Badge tone={job.state === "failed" ? "err" : job.state === "running" ? "accent" : "ok"}>
							{t("tools.async")} {job.state}
						</Badge>
					),
				]}
			/>
			<ResultImages result={result} />
			<ResultText result={result} maxLines={12} />
			{(stats.length > 0 || openArtifact) && (
				<Row>
					{stats.join(" · ")}
					{openArtifact && (
						<button type="button" className="tv-expand" onClick={openArtifact}>
							{t("tools.viewRawOutput")}
						</button>
					)}
				</Row>
			)}
		</>
	);
}

export const bashRenderer: ToolRenderer = { Summary, Body };
