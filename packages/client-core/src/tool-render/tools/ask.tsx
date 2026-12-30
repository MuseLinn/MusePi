/** `ask` — interactive questions posed to the user mid-run. A `background`
 *  ask returns a task id instead of blocking, so its card stays a one-line
 *  header (question count + task id) until a result carries answers. */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { Badge, InvalidArg, Note, ResultText, Row } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, isRecord, normalizeWs, num, str, truncate } from "../util";

interface AskOption {
	label: string;
	description?: string;
}

interface AskQuestion {
	id: string;
	question: string;
	header?: string;
	options: AskOption[];
	multi: boolean;
	recommended?: number;
}

/** Selections made for one question (from `details` or `details.results[]`). */
interface AskAnswer {
	id?: string;
	selectedOptions: string[];
	customInput?: string;
	/** Free-text note attached to the answer (TUI row-bound / GUI question-level). */
	note?: string;
	timedOut?: boolean;
}

const STATIC_RECOMMENDED_SUFFIXES = [" (Recommended)", "（推荐）"] as const;

/** TUI appends ` (Recommended)` / ` (推荐)` / `（推荐）` to the recommended
 *  option's label before selection. Strip all known forms so selected labels
 *  match raw option labels across locales. */
function stripRecommended(label: string): string {
	for (const suffix of STATIC_RECOMMENDED_SUFFIXES) {
		if (label.endsWith(suffix)) return label.slice(0, -suffix.length);
	}
	const text = t("composer.text");
	if (text) {
		const parenSuffix = ` (${text})`;
		if (label.endsWith(parenSuffix)) return label.slice(0, -parenSuffix.length);
		const bareSuffix = ` ${text}`;
		if (label.endsWith(bareSuffix)) return label.slice(0, -bareSuffix.length);
	}
	const recommended = t("composer.recommended");
	if (recommended) {
		const recSuffix = ` (${recommended})`;
		if (label.endsWith(recSuffix)) return label.slice(0, -recSuffix.length);
	}
	return label;
}

/** Bare strings become labels; entries without a string label are dropped. */
function normalizeOptions(raw: unknown): AskOption[] {
	if (!Array.isArray(raw)) return [];
	const out: AskOption[] = [];
	for (const entry of raw) {
		if (typeof entry === "string") {
			out.push({ label: entry });
			continue;
		}
		if (!isRecord(entry)) continue;
		const label = str(entry.label);
		if (label === null) continue;
		const description = str(entry.description);
		out.push(description !== null ? { label, description } : { label });
	}
	return out;
}

/**
 * Coerce untrusted `questions` call args. Models occasionally double-encode
 * the array as a JSON string; partially streamed args can be missing fields.
 */
function normalizeQuestions(raw: unknown): AskQuestion[] {
	if (typeof raw === "string") {
		try {
			raw = JSON.parse(raw);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(raw)) return [];
	const out: AskQuestion[] = [];
	for (const entry of raw) {
		if (!isRecord(entry)) continue;
		out.push({
			id: str(entry.id) ?? "?",
			question: str(entry.question) ?? "",
			header: str(entry.header) ?? undefined,
			options: normalizeOptions(entry.options),
			multi: entry.multi === true,
			recommended: num(entry.recommended) ?? undefined,
		});
	}
	return out;
}

/** Question list from call args; tolerates the legacy single-question shape. */
function questionsOf(args: Record<string, unknown>): AskQuestion[] {
	const questions = normalizeQuestions(args.questions);
	if (questions.length > 0) return questions;
	const question = str(args.question);
	if (question === null) return [];
	return [
		{
			id: "?",
			question,
			options: normalizeOptions(args.options),
			multi: args.multi === true,
			recommended: num(args.recommended) ?? undefined,
		},
	];
}

function answerOf(rec: Record<string, unknown>): AskAnswer {
	const selectedOptions: string[] = [];
	if (Array.isArray(rec.selectedOptions)) {
		for (const entry of rec.selectedOptions) {
			const label = str(entry);
			if (label !== null) selectedOptions.push(stripRecommended(label));
		}
	}
	return {
		id: str(rec.id) ?? undefined,
		selectedOptions,
		customInput: str(rec.customInput) ?? undefined,
		note: str(rec.note) ?? undefined,
		timedOut: rec.timedOut === true,
	};
}

/**
 * Per-question answers from `result.details` — `results[]` in multi-part mode,
 * flat single-question fields otherwise. Null when the result carries no
 * usable selection data (error, cancel before details).
 */
function answersOf(details: Record<string, unknown> | null): AskAnswer[] | null {
	if (!details) return null;
	if (Array.isArray(details.results)) {
		const out: AskAnswer[] = [];
		for (const entry of details.results) if (isRecord(entry)) out.push(answerOf(entry));
		return out.length > 0 ? out : null;
	}
	if (
		details.question !== undefined ||
		details.selectedOptions !== undefined ||
		details.customInput !== undefined ||
		details.note !== undefined
	) {
		return [answerOf(details)];
	}
	return null;
}

/**
 * Rebuild renderable questions from result details when call args are
 * malformed or absent — `QuestionResult` carries question text and bare
 * option labels (no descriptions, no recommended index).
 */
function questionsFromDetails(details: Record<string, unknown>): AskQuestion[] {
	const source = Array.isArray(details.results) ? details.results : [details];
	const out: AskQuestion[] = [];
	for (const entry of source) {
		if (!isRecord(entry)) continue;
		const question = str(entry.question);
		if (question === null) continue;
		out.push({
			id: str(entry.id) ?? "?",
			question,
			options: normalizeOptions(entry.options),
			multi: entry.multi === true,
		});
	}
	return out;
}

/** Unresolved background ask: the result carries the task id, not answers. */
interface PendingBackgroundAsk {
	/** Async job id; null while the call is still streaming. */
	taskId: string | null;
}

/**
 * A `background` ask returns `{background: true, taskId}` immediately and the
 * answer arrives later through the async delivery channel. Until a result
 * carries answers the card must stay a one-line header; an answered result
 * (`results`/`selectedOptions`) renders as an ordinary Q&A. Errors keep their
 * own body so the failure text is not hidden.
 */
function pendingBackgroundAsk(
	args: Record<string, unknown>,
	result?: ToolRenderProps["result"],
): PendingBackgroundAsk | null {
	const details = detailsRecord(result);
	if (result?.isError === true) return null;
	if (details?.background !== true && args.background !== true) return null;
	if (answersOf(details)) return null;
	return { taskId: str(details?.taskId) };
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const pending = pendingBackgroundAsk(args, result);
	if (pending) {
		const count = questionsOf(args).length;
		return (
			<>
				<span>{count > 0 ? t("tools.questionWithCount", { count: String(count) }) : t("tools.askBackground")}</span>
				{pending.taskId && <Badge>{t("tools.jobWithId", { id: pending.taskId })}</Badge>}
			</>
		);
	}
	const questions = questionsOf(args);
	const first = questions[0];
	if (!first) return <InvalidArg what="questions" />;
	// Settled: the chosen answer rides the one-line header too, so a folded card
	// reads as "question → what they picked" without expanding. The full option
	// list stays behind the fold (Body).
	const answered = result ? answersOf(detailsRecord(result)) : null;
	const picked = chosenAnswer(first, answered);
	const redirected = detailsRecord(result)?.chatRedirect === true;
	return (
		<>
			<span>{truncate(normalizeWs(first.question), 70)}</span>
			{redirected && <span className="tv-warn-text"> · {t("settings.chatAbout")}</span>}
			{picked !== undefined && (
				<span className="tv-faint" aria-hidden="true">
					{" · "}
				</span>
			)}
			{picked !== undefined && <span className="tv-ok-text">{truncate(normalizeWs(picked), 40)}</span>}
			{questions.length > 1 && <Badge>{t("tools.questionWithCount", { count: String(questions.length) })}</Badge>}
		</>
	);
}

/** The answer to show on a settled question's one-line header, if any. */
function chosenAnswer(question: AskQuestion, answers: AskAnswer[] | null): string | undefined {
	if (!answers) return undefined;
	const answer = answers.find(a => a.id !== undefined && a.id === question.id) ?? answers[0];
	if (!answer) return undefined;
	if (answer.customInput !== undefined && answer.customInput.trim() !== "") return answer.customInput;
	if (answer.selectedOptions.length > 0) return answer.selectedOptions.join(", ");
	if (answer.timedOut) return t("composer.autoSelectedAfterTimeout");
	return undefined;
}

function QuestionBlock({ q, answer }: { q: AskQuestion; answer: AskAnswer | undefined }): ReactNode {
	const selected = new Set(answer?.selectedOptions);
	const headerChip = q.header?.trim();
	return (
		<div className="tv-list">
			<Row>
				{headerChip && <Badge>{headerChip}</Badge>}
				{q.question ? <span>{q.question}</span> : <InvalidArg what="question" />}
				{q.multi && <Badge>{t("composer.multi")}</Badge>}
			</Row>
			{q.options.map((opt, i) => {
				const isSelected = selected.has(stripRecommended(opt.label));
				const marker = q.multi ? (isSelected ? "■" : "□") : isSelected ? "●" : "○";
				return (
					<Row key={i} k={<span className={isSelected ? "tv-ok-text" : undefined}>{marker}</span>}>
						<span className={answer && !isSelected ? "tv-muted" : undefined}>{opt.label}</span>
						{i === q.recommended && <Badge tone="accent">{t("composer.recommended")}</Badge>}
						{opt.description && <span className="tv-muted"> — {opt.description}</span>}
					</Row>
				);
			})}
			{answer?.customInput !== undefined && (
				<Row k="✎">
					<span className="tv-ok-text">{answer.customInput}</span>
				</Row>
			)}
			{/* The note the person attached to this answer (TUI renders it too) —
			    muted so it reads as annotation, not as a second custom answer. */}
			{answer?.note !== undefined && answer.note.trim() !== "" && (
				<Row k="✎">
					<span className="tv-muted">{answer.note}</span>
				</Row>
			)}
			{answer && answer.selectedOptions.length === 0 && answer.customInput === undefined && (
				<Row k="—">
					<span className="tv-warn-text">{t("composer.noSelection")}</span>
				</Row>
			)}
			{answer?.timedOut && <Note tone="warn">{t("composer.autoSelectedAfterTimeout")}</Note>}
		</div>
	);
}

function Body({ args, result }: ToolRenderProps): ReactNode {
	if (pendingBackgroundAsk(args, result)) return null;
	const details = detailsRecord(result);
	// Chat redirect ("Chat about this"): the person declined the choices and
	// asked to talk instead — TUI parity frame: a warning note + the questions
	// that were on offer, no option list (nothing was picked).
	if (details?.chatRedirect === true) {
		const texts = (Array.isArray(details.questions) ? details.questions : [])
			.map(q => str(q))
			.filter((q): q is string => q !== null);
		return (
			<>
				<Note tone="warn">{t("settings.chatAbout")}</Note>
				{texts.map((text, i) => (
					<Row key={i}>
						<span>{text}</span>
					</Row>
				))}
			</>
		);
	}
	const answers = answersOf(details);
	let questions = questionsOf(args);
	if (questions.length === 0 && details) questions = questionsFromDetails(details);
	return (
		<>
			{questions.map((q, i) => {
				const answer = answers ? (answers.find(a => a.id !== undefined && a.id === q.id) ?? answers[i]) : undefined;
				return <QuestionBlock key={i} q={q} answer={answer} />;
			})}
			{questions.length === 0 && !result && <InvalidArg what="questions" />}
			{!answers && <ResultText result={result} maxLines={10} />}
		</>
	);
}

export const askRenderer: ToolRenderer = { Summary, Body };
