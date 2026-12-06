/**
 * `learn` — the lesson the agent decided to keep.
 *
 * This is the tool the musemem backend actually writes through, and it had no
 * renderer: its result fell through to the generic tool card, so what a reader saw
 * was "learn" and a blob of text. In a transcript that runs for hours, "it saved
 * something" is one of the few lines whose content a person might actually want to
 * check — a wrong lesson keeps steering every later conversation.
 *
 * Modelled on the reference client's memory event row: an icon, a short label, and
 * the fact itself, with the scope shown only when it is not the ordinary one.
 *
 * The label distinguishes the three outcomes the tool can report, because they
 * mean different things to a reader:
 *
 * - **saved** — the lesson is in memory now;
 * - **already there** — the write found an identical entry; nothing changed;
 * - **failed** — the model thought it saved something and did not.
 *
 * Collapsing those into one green chip is how a person ends up trusting a memory
 * that was never written.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { Badge, ResultText } from "../parts";
import type { ToolRenderer, ToolRenderProps, ToolResultLike } from "../types";
import { normalizeWs, resultTextOf, str, truncate } from "../util";

/** The scope, when it is not the default. `project` is what a plain learn does. */
function scopeLabel(scope: string | null): string | null {
	if (!scope || scope === "project") return null;
	if (scope === "thread") return t("tools.memoryScopeThread");
	if (scope === "global") return t("tools.memoryScopeGlobal");
	return scope;
}

/** The tool's own confirmation line, when it has one. */
function resultLine(result: ToolResultLike | undefined): string {
	if (!result || result.isError === true) return "";
	return resultTextOf(result).trim();
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const memory = normalizeWs(str(args.memory) ?? "");
	const scope = scopeLabel(str(args.scope));
	const failed = result?.isError === true;
	// "Already there" is not an error and not a change: the tool says so in its
	// result text, and a reader needs to see that the write was a no-op.
	const line = resultLine(result);
	const unchanged = !failed && /already|unchanged|identical/i.test(line);
	const tone = failed ? "err" : unchanged ? "warn" : "accent";
	const label = failed ? t("tools.learnFailed") : unchanged ? t("tools.learnUnchanged") : t("tools.learnSaved");
	return (
		<>
			<Badge tone={tone}>{label}</Badge>
			{scope ? (
				<>
					{/* The host puts this whole summary inside one `tv-sum` span, so
					 * without an explicit separator the badge, the scope and the lesson
					 * run together into one sentence — a reader cannot tell where the
					 * status ends and the fact begins. */}
					<span className="tv-faint" aria-hidden="true">
						{" · "}
					</span>
					<span className="tv-faint">{scope}</span>
				</>
			) : null}
			{memory ? (
				<>
					<span className="tv-faint" aria-hidden="true">
						{" · "}
					</span>
					<span className="tv-trunc">{truncate(memory, 90)}</span>
				</>
			) : null}
		</>
	);
}

function Body({ args, result }: ToolRenderProps): ReactNode {
	const memory = str(args.memory) ?? "";
	const context = str(args.context);
	const skill = args.skill && typeof args.skill === "object" ? (args.skill as { name?: unknown }) : null;
	const skillName = skill ? (str(skill.name) ?? "") : "";
	return (
		<>
			{memory ? <div className="tv-learn-lesson">{memory}</div> : null}
			{context ? <div className="tv-faint">{context}</div> : null}
			{skillName ? <Badge tone="accent">{t("tools.learnSkill", { name: skillName })}</Badge> : null}
			{/* The tool's own confirmation, when it has one worth reading — an error
			 * message in particular, which a badge alone would hide. */}
			{result?.isError === true ? <ResultText result={result} maxLines={4} /> : null}
		</>
	);
}

export const learnRenderer: ToolRenderer = { Summary, Body };
