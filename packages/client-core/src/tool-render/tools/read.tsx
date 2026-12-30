/** `read` — file/URL/archive reads: path + selector summary, highlighted content, image thumbnails. */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { canOpenFileInPanel, isOpenableLocalPath, openFileInPanel } from "../../lib/open-file-panel.js";
import { Badge, Badges, DiffBlock, Kv, KvGrid, PathText, ResultImages, ResultText } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, homePath, isRecord, languageFromPath, num, resultTextOf, str } from "../util";

/** Fields of `ReadToolDetails` the web view surfaces (untrusted wire JSON). */
interface ReadDetails {
	resolvedPath: string | null;
	suffixTo: string | null;
	suffixFrom: string | null;
	elidedSpans: number | null;
	conflictCount: number | null;
	truncated: boolean;
}

function readDetails(details: Record<string, unknown> | null): ReadDetails {
	const suffix = details && isRecord(details.suffixResolution) ? details.suffixResolution : null;
	const summary = details && isRecord(details.summary) ? details.summary : null;
	return {
		resolvedPath: details ? str(details.resolvedPath) : null,
		suffixTo: suffix ? str(suffix.to) : null,
		suffixFrom: suffix ? str(suffix.from) : null,
		elidedSpans: summary ? num(summary.elidedSpans) : null,
		conflictCount: details ? num(details.conflictCount) : null,
		truncated: details ? isRecord(details.truncation) : false,
	};
}

/** A trailing `:chunk` that reads as a selector: line ranges, `raw`, `conflicts`. */
const SEL_CHUNK_RE = /^(raw|conflicts|\d+(?:[-+]\d*)?(?:,\d+(?:[-+]\d*)?)*)$/i;

/** Split a `path:sel` argument (handles compound `:50-100:raw` selectors). */
function splitPathSel(rawPath: string): { path: string; sel: string | null } {
	let path = rawPath;
	const chunks: string[] = [];
	for (let i = 0; i < 2; i++) {
		const idx = path.lastIndexOf(":");
		if (idx <= 0 || !SEL_CHUNK_RE.test(path.slice(idx + 1))) break;
		chunks.unshift(path.slice(idx + 1));
		path = path.slice(0, idx);
	}
	return { path, sel: chunks.length > 0 ? chunks.join(":") : null };
}

interface ReadArgs {
	path: string;
	sel: string | null;
	from: number | null;
	to: number | null;
}

function readArgs(args: Record<string, unknown>): ReadArgs {
	const rawPath = str(args.path) ?? str(args.file_path) ?? "";
	const split = splitPathSel(rawPath);
	const sel = str(args.sel) ?? split.sel;
	const offset = num(args.offset);
	const limit = num(args.limit);
	const from = offset !== null || limit !== null ? (offset ?? 1) : null;
	const to = from !== null && limit !== null ? from + limit - 1 : null;
	return { path: split.path || rawPath, sel, from, to };
}

function readOpenLine(from: number | null, sel: string | null): number | undefined {
	if (from !== null && Number.isInteger(from) && from > 0) return from;
	if (sel) {
		const m = /^(\d+)/.exec(sel);
		if (m) {
			const parsed = Number.parseInt(m[1]!, 10);
			if (Number.isInteger(parsed) && parsed > 0) return parsed;
		}
	}
	return undefined;
}

function HeadActions({ args, result, host }: ToolRenderProps): ReactNode {
	if (!host || !canOpenFileInPanel()) return null;
	const { path, sel, from } = readArgs(args);
	const d = readDetails(detailsRecord(result));
	const target = d.suffixTo ?? d.resolvedPath ?? path;
	if (!isOpenableLocalPath(target)) return null;
	const line = readOpenLine(from, sel);
	return (
		<button
			type="button"
			className="tv-head-action"
			onClick={() => void openFileInPanel(target, line !== undefined ? { line } : undefined)}
		>
			{t("tools.openFile")}
		</button>
	);
}

function Summary(props: ToolRenderProps): ReactNode {
	const { path, sel, from, to } = readArgs(props.args);
	return <PathText path={path || "…"} from={from} to={to} sel={sel} />;
}

function Body({ args, result, kind, host }: ToolRenderProps): ReactNode {
	const { path, sel, from } = readArgs(args);
	const d = readDetails(detailsRecord(result));
	const conflictBadge = d.conflictCount !== null && d.conflictCount > 0 && (
		<Badge tone="warn">{t("tools.conflictWithCount", { count: String(d.conflictCount) })}</Badge>
	);
	const elidedBadge = d.elidedSpans !== null && d.elidedSpans > 0 && (
		<Badge>{t("tools.elidedSpanWithCount", { count: String(d.elidedSpans) })}</Badge>
	);
	const truncatedBadge = d.truncated && <Badge tone="warn">{t("tools.truncated")}</Badge>;
	const resolved = d.suffixTo ?? d.resolvedPath;
	const line = readOpenLine(from, sel);
	const canOpenResolved = Boolean(host && canOpenFileInPanel() && isOpenableLocalPath(resolved));
	// read with a diff/patch intent (transcript ToolCard kind): the result
	// text is a diff body — render it with the aicss diff treatment.
	if (kind === "diff") {
		const text = resultTextOf(result);
		if (text) {
			return (
				<>
					<Badges items={[conflictBadge, elidedBadge, truncatedBadge]} />
					<DiffBlock diff={text} maxLines={40} />
				</>
			);
		}
	}
	return (
		<>
			{(resolved !== null || d.suffixFrom !== null) && (
				<KvGrid>
					{resolved !== null && (
						<Kv k={t("tools.resolved")}>
							<PathText
								path={resolved}
								onOpen={
									canOpenResolved
										? () => void openFileInPanel(resolved, line !== undefined ? { line } : undefined)
										: undefined
								}
							/>
						</Kv>
					)}
					{d.suffixFrom !== null && <Kv k={t("tools.correctedFrom")}>{homePath(d.suffixFrom)}</Kv>}
				</KvGrid>
			)}
			<Badges items={[conflictBadge, elidedBadge, truncatedBadge]} />
			<ResultImages result={result} />
			<ResultText result={result} maxLines={12} lang={languageFromPath(path)} variant="code" />
		</>
	);
}

export const readRenderer: ToolRenderer = { Summary, HeadActions, Body };
