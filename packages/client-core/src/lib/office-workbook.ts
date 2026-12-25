import { t } from "@musepi/client-core";
import { unzipSync } from "fflate";
import * as XLSX from "xlsx";
import type { OfficeDraft } from "./office-documents";

const UNSAFE_WORKBOOK_PARTS = [
	"xl/charts/",
	"xl/drawings/",
	"xl/externalLinks/",
	"xl/pivot",
	"xl/threadedComments/",
	"xl/comments",
	"xl/vbaProject.bin",
];

/** Read an `.xlsx` package into an editable workbook draft. Kept separate from
 *  `office-documents.ts` so callers that only need Word/PPTX or draft types
 *  do not pull the ~424 KB `xlsx` bundle into plugins or cold boot. */
export function readWorkbookDraft(data: Uint8Array): OfficeDraft {
	const files = unzipSync(data);
	const readOnlyReason = Object.keys(files).some(name => UNSAFE_WORKBOOK_PARTS.some(part => name.startsWith(part)))
		? t("settings.officeWorkbookComplex")
		: undefined;
	const workbook = XLSX.read(data, { type: "array", cellFormula: true, cellText: true });
	if (workbook.SheetNames.length === 0) throw new Error("Empty workbook");
	const sheets = workbook.SheetNames.map(name => {
		const sheet = workbook.Sheets[name]!;
		const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
		if (range.e.r > 999) {
			return { name, rows: [], readOnly: true };
		}
		const rows: Array<Array<{ address: string; text: string; editable: boolean }>> = [];
		for (let row = range.s.r; row <= range.e.r; row++) {
			const cells: Array<{ address: string; text: string; editable: boolean }> = [];
			for (let column = range.s.c; column <= range.e.c; column++) {
				const address = XLSX.utils.encode_cell({ r: row, c: column });
				const cell = sheet[address] as XLSX.CellObject | undefined;
				cells.push({
					address,
					text: cell ? String(cell.w ?? cell.v ?? "") : "",
					editable: readOnlyReason === undefined && cell?.f === undefined,
				});
			}
			rows.push(cells);
		}
		return { name, rows, readOnly: false };
	});
	if (sheets.some(sheet => sheet.readOnly)) {
		return {
			kind: "workbook",
			format: "xlsx",
			sheets: sheets.map(sheet => ({ name: sheet.name, rows: sheet.rows })),
			readOnlyReason: t("settings.officeWorkbookLarge"),
		};
	}
	return {
		kind: "workbook",
		format: "xlsx",
		sheets: sheets.map(sheet => ({ name: sheet.name, rows: sheet.rows })),
		...(readOnlyReason ? { readOnlyReason } : {}),
	};
}

/** Write edited non-formula cells back into an `.xlsx` package. */
export function writeWorkbookDraft(data: Uint8Array, draft: Extract<OfficeDraft, { kind: "workbook" }>): Uint8Array {
	if (draft.readOnlyReason) throw new Error(draft.readOnlyReason);
	const workbook = XLSX.read(data, { type: "array", cellFormula: true, cellText: true });
	for (const editedSheet of draft.sheets) {
		const sheet = workbook.Sheets[editedSheet.name];
		if (!sheet) throw new Error("Workbook sheet no longer exists");
		for (const row of editedSheet.rows) {
			for (const edited of row) {
				const cell = sheet[edited.address] as XLSX.CellObject | undefined;
				const original = cell ? String(cell.w ?? cell.v ?? "") : "";
				if (original === edited.text) continue;
				if (!edited.editable || cell?.f !== undefined) throw new Error("This workbook cell is read-only");
				sheet[edited.address] = { t: "s", v: edited.text, w: edited.text };
			}
		}
	}
	return new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}
