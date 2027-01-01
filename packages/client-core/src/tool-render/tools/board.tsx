import type { Context } from "@deepseek-ai/cordis";
import type { ReactNode } from "react";
import { openBoardFromChat } from "../../components/transcript/canvas-jump.js";
import { t } from "../../i18n/index.js";
import { Output } from "../parts";
import type { ClientToolViewPlugin } from "../slots";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, isRecord, num, resultTextOf, str } from "../util";

/**
 * `board` tool renderer — desktop dashboard read/query/save/resource actions.
 *
 * Reads structured payloads from `result.details` first (falling back to
 * `args` while streaming and `resultTextOf(result)` for resource/text actions),
 * so the card never dumps raw `ToolResultMessage` JSON envelopes.
 */

interface BoardWidgetSummary {
	readonly id?: string;
	readonly type: string;
	readonly title: string;
	readonly width?: number;
	readonly height?: number;
}

interface BoardSummary {
	readonly id?: string;
	readonly title: string;
	readonly widgets: readonly BoardWidgetSummary[];
}

function parseWidget(raw: unknown): BoardWidgetSummary | null {
	if (!isRecord(raw)) return null;
	const type = str(raw.type) ?? "widget";
	const title = str(raw.title) ?? "";
	const id = str(raw.id) ?? undefined;
	const pos = isRecord(raw.pos) ? raw.pos : null;
	const width = pos ? (num(pos.w) ?? undefined) : undefined;
	const height = pos ? (num(pos.h) ?? undefined) : undefined;
	return { id, type, title, width, height };
}

function parseBoard(raw: unknown, fallbackId?: string): BoardSummary | null {
	if (!isRecord(raw)) return null;
	const id = str(raw.id) ?? str(raw.boardId) ?? fallbackId;
	const title = str(raw.title) ?? "";
	const rawWidgets = Array.isArray(raw.widgets) ? raw.widgets : [];
	const widgets = rawWidgets.map(parseWidget).filter((w): w is BoardWidgetSummary => w !== null);
	return { id, title, widgets };
}

function boardOf(args: unknown, result: ToolRenderProps["result"]): BoardSummary | null {
	const a = isRecord(args) ? args : null;
	const d = detailsRecord(result);
	const fallbackId = str(d?.id) ?? str(a?.id) ?? undefined;
	const fromDetails = parseBoard(d?.board, fallbackId);
	if (fromDetails) return fromDetails;
	const fromArgs = parseBoard(a?.board, fallbackId);
	if (fromArgs) return fromArgs;
	// Fallback when an older transcript only kept the text summary without `details.board`.
	const text = resultTextOf(result);
	const match = /^board\s+"([^"]+)"\s+\((\d+)\s+widgets?\)/i.exec(text.trim());
	if (match) {
		return { id: fallbackId, title: match[1] ?? "", widgets: [] };
	}
	if (fallbackId) return { id: fallbackId, title: "", widgets: [] };
	return null;
}

function boardsListOf(result: ToolRenderProps["result"]): BoardSummary[] {
	const d = detailsRecord(result);
	if (!Array.isArray(d?.boards)) return [];
	return d.boards.map(item => parseBoard(item)).filter((b): b is BoardSummary => b !== null);
}

function schemaTypesOf(result: ToolRenderProps["result"]): string[] {
	const d = detailsRecord(result);
	if (!isRecord(d?.types)) return [];
	return Object.keys(d.types);
}

const MAX_PREVIEW_WIDGETS = 6;

function BoardCard({ board, badge, running }: { board: BoardSummary; badge?: string; running?: boolean }): ReactNode {
	const count = board.widgets.length;
	const preview = board.widgets.slice(0, MAX_PREVIEW_WIDGETS);
	const overflow = count - preview.length;
	return (
		<div className="tv-board">
			<div className="tv-board-head">
				<span className="tv-board-title">{board.title || board.id || t("settings.board")}</span>
				{badge ? <span className="tv-board-tag">{badge}</span> : null}
			</div>
			{count > 0 ? (
				<div className="tv-board-meta">{`${count} ${t("settings.widgetsCount")}`}</div>
			) : running || !board.id ? null : (
				<div className="tv-board-meta">{board.id}</div>
			)}
			{preview.length > 0 ? (
				<div className="tv-board-widgets">
					{preview.map((w, idx) => (
						<div className="tv-board-widget" key={w.id ?? `${w.type}-${idx}`}>
							<span className="tv-board-widget-type">{w.type}</span>
							<span className="tv-board-widget-title">{w.title || w.id || w.type}</span>
							{w.width && w.height ? (
								<span className="tv-board-widget-dim">{`${Math.round(w.width)}×${Math.round(w.height)}`}</span>
							) : null}
						</div>
					))}
					{overflow > 0 ? <div className="tv-board-meta">{`+${overflow}`}</div> : null}
				</div>
			) : null}
			{board.id ? (
				<button type="button" className="tv-board-open" onClick={() => openBoardFromChat(board.id!, board.title)}>
					<span>▦</span>
					{t("settings.boardOpen")}
					<span className="tv-board-open-arrow">→</span>
				</button>
			) : null}
		</div>
	);
}

export const boardRenderer: ToolRenderer = {
	Summary: ({ args, result }: ToolRenderProps): string => {
		const a = isRecord(args) ? args : null;
		const action = str(a?.action) ?? "";
		if (action === "list") {
			const boards = boardsListOf(result);
			return boards.length > 0 ? `${action} · ${boards.length}` : action;
		}
		if (action.startsWith("resource.")) {
			const resourcePath = str(a?.resourcePath) ?? str(a?.widgetId) ?? str(a?.id) ?? "";
			return [action, resourcePath].filter(part => part.length > 0).join(" · ");
		}
		const board = boardOf(args, result);
		const label = board?.title || board?.id || "";
		return [action, label].filter(part => part.length > 0).join(" · ");
	},
	Body: ({ args, result, running }: ToolRenderProps): ReactNode => {
		const a = isRecord(args) ? args : null;
		const action = str(a?.action) ?? "";
		const text = resultTextOf(result);

		if (result?.isError) {
			return (
				<div className="tv-board">
					<div className="tv-board-error">{text || action || t("settings.board")}</div>
				</div>
			);
		}

		if (action === "save" || action === "get") {
			const board = boardOf(args, result);
			if (board) {
				const badge = action === "save" ? t("settings.boardSaved") : undefined;
				return <BoardCard board={board} badge={badge} running={running} />;
			}
			if (text) return <Output text={text} variant="plain" maxLines={12} />;
			return null;
		}

		if (action === "list") {
			const boards = boardsListOf(result);
			if (boards.length > 0) {
				return (
					<div className="tv-board">
						{boards.map((b, idx) => (
							<div className="tv-board-list-row" key={b.id ?? String(idx)}>
								<span className="tv-board-title">{b.title || b.id || t("settings.board")}</span>
								<span className="tv-board-meta">
									{b.widgets.length > 0 ? `${b.widgets.length} ${t("settings.widgetsCount")}` : "0"}
								</span>
								{b.id ? (
									<button
										type="button"
										className="tv-board-open tv-board-open--compact"
										onClick={() => openBoardFromChat(b.id!, b.title)}
									>
										{t("settings.boardOpen")}
										<span className="tv-board-open-arrow">→</span>
									</button>
								) : null}
							</div>
						))}
					</div>
				);
			}
			if (text) {
				return (
					<div className="tv-board">
						<div className="tv-board-meta">{text}</div>
					</div>
				);
			}
			return null;
		}

		if (action === "schema") {
			const types = schemaTypesOf(result);
			if (types.length > 0) {
				return (
					<div className="tv-board">
						<div className="tv-board-pills">
							{types.map(kind => (
								<span className="tv-board-widget-type" key={kind}>
									{kind}
								</span>
							))}
						</div>
					</div>
				);
			}
			if (text) return <Output text={text} variant="plain" maxLines={14} />;
			return null;
		}

		// resource.list / resource.read / resource.write or any future action:
		// always render extracted text rather than raw ToolResultMessage JSON.
		if (text) {
			return <Output text={text} variant={action === "resource.read" ? "code" : "plain"} maxLines={16} />;
		}
		const resourcePath = str(a?.resourcePath) ?? str(a?.id) ?? "";
		return resourcePath ? (
			<div className="tv-board">
				<div className="tv-board-meta">{resourcePath}</div>
			</div>
		) : null;
	},
};

/** Browser Cordis plugin contributing the `board` tool view via `tool.call.toolview`. */
export const boardToolviewPlugin: ClientToolViewPlugin = {
	name: "toolview-board",
	inject: ["slots"],
	apply(ctx: Context): void {
		ctx.slots.inject("tool.call.toolview", function* () {
			yield ctx.slots.register({ name: "tool.call.toolview", key: "board" }, boardRenderer);
		});
	},
};
