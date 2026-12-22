import type { OfficeDraft } from "@musepi/client-core/src/lib/office-documents";

export type WorkbookDraft = Extract<OfficeDraft, { kind: "workbook" }>;

/**
 * Minimal structural subset of Univer OSS `IWorkbookData` / `ICellData`.
 * Kept independent of `@univerjs/core` so this adapter stays testable and
 * decoupled from the UI preset; never depends on `@univerjs-pro/*`.
 */
export interface UniverCellData {
	/** Raw cell value (string or number). */
	v?: string | number | boolean | null;
	/** Optional formula string (starts with `=`). */
	f?: string | null;
	/** Cell value type: 1 = string, 2 = number, 3 = boolean. */
	t?: 1 | 2 | 3;
}

export type UniverCellMatrix = Record<number, Record<number, UniverCellData>>;

export interface UniverWorksheetSnapshot {
	id: string;
	name: string;
	rowCount: number;
	columnCount: number;
	cellData: UniverCellMatrix;
}

export interface UniverWorkbookSnapshot {
	id: string;
	name: string;
	sheetOrder: string[];
	sheets: Record<string, UniverWorksheetSnapshot>;
}

/** Convert an A1 cell address (e.g. `B3`, `AA12`) into zero-based coordinates. */
export function parseA1Address(address: string): { row: number; col: number } | null {
	const match = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(address.trim());
	if (!match) return null;
	const colLetters = match[1]!.toUpperCase();
	const rowNumber = Number.parseInt(match[2]!, 10);
	if (!Number.isFinite(rowNumber) || rowNumber < 1) return null;
	let col = 0;
	for (let i = 0; i < colLetters.length; i++) {
		col = col * 26 + (colLetters.charCodeAt(i) - 64);
	}
	return { row: rowNumber - 1, col: col - 1 };
}

/** Convert zero-based coordinates into an A1 cell address (e.g. `{ row: 2, col: 1 }` → `B3`). */
export function formatA1Address(row: number, col: number): string {
	let n = col + 1;
	let letters = "";
	while (n > 0) {
		const remainder = (n - 1) % 26;
		letters = String.fromCharCode(65 + remainder) + letters;
		n = Math.floor((n - 1) / 26);
	}
	return `${letters}${row + 1}`;
}

function sheetIdFor(name: string, index: number): string {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
	return slug ? `sheet-${index}-${slug}` : `sheet-${index}`;
}

/**
 * Convert a MusePi `WorkbookDraft` into an Apache-2.0 Univer `IWorkbookData`
 * snapshot so the real-time spreadsheet editor can mount directly from local
 * bytes without `@univerjs-pro/exchange`.
 */
export function workbookDraftToUniverData(
	draft: WorkbookDraft,
	options?: { id?: string; name?: string },
): UniverWorkbookSnapshot {
	const id = options?.id ?? "musepi-workbook";
	const name = options?.name ?? "Workbook";
	const sheetOrder: string[] = [];
	const sheets: Record<string, UniverWorksheetSnapshot> = {};

	draft.sheets.forEach((sheet, index) => {
		const sheetId = sheetIdFor(sheet.name, index);
		sheetOrder.push(sheetId);
		const cellData: UniverCellMatrix = {};
		let maxRow = 20;
		let maxCol = 10;

		for (const row of sheet.rows) {
			for (const cell of row) {
				const coords = parseA1Address(cell.address);
				if (!coords) continue;
				if (coords.row + 1 > maxRow) maxRow = coords.row + 1;
				if (coords.col + 1 > maxCol) maxCol = coords.col + 1;
				if (cell.text === "") continue;
				if (!cellData[coords.row]) cellData[coords.row] = {};
				const numeric = /^-?\d+(\.\d+)?$/.test(cell.text.trim()) ? Number(cell.text.trim()) : null;
				if (numeric !== null && Number.isFinite(numeric)) {
					cellData[coords.row]![coords.col] = { v: numeric, t: 2 };
				} else {
					cellData[coords.row]![coords.col] = { v: cell.text, t: 1 };
				}
			}
		}

		sheets[sheetId] = {
			id: sheetId,
			name: sheet.name,
			rowCount: Math.max(maxRow + 10, 50),
			columnCount: Math.max(maxCol + 5, 20),
			cellData,
		};
	});

	return { id, name, sheetOrder, sheets };
}

function cellDisplayText(cell: UniverCellData | undefined): string {
	if (!cell || cell.v === null || cell.v === undefined) return "";
	return String(cell.v);
}

/**
 * Project edits made inside Univer back onto MusePi's `WorkbookDraft`.
 * Read-only cells (e.g. existing Excel formulas) keep their original text so
 * `writeOfficeDraft` never throws on save.
 */
export function univerDataToWorkbookDraft(snapshot: UniverWorkbookSnapshot, previous: WorkbookDraft): WorkbookDraft {
	if (previous.readOnlyReason) return previous;
	const byName = new Map<string, UniverWorksheetSnapshot>();
	for (const sheet of Object.values(snapshot.sheets)) {
		byName.set(sheet.name, sheet);
	}

	return {
		...previous,
		sheets: previous.sheets.map(prevSheet => {
			const nextSheet = byName.get(prevSheet.name);
			if (!nextSheet) return prevSheet;
			return {
				...prevSheet,
				rows: prevSheet.rows.map(row =>
					row.map(cell => {
						if (!cell.editable) return cell;
						const coords = parseA1Address(cell.address);
						if (!coords) return cell;
						const updated = nextSheet.cellData[coords.row]?.[coords.col];
						const text = cellDisplayText(updated);
						return text === cell.text ? cell : { ...cell, text };
					}),
				),
			};
		}),
	};
}
