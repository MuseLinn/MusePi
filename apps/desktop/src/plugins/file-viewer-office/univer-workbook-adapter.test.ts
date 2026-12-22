import { describe, expect, test } from "bun:test";
import {
	formatA1Address,
	parseA1Address,
	univerDataToWorkbookDraft,
	type WorkbookDraft,
	workbookDraftToUniverData,
} from "./univer-workbook-adapter";

describe("univer workbook adapter", () => {
	test("round-trips A1 cell addresses", () => {
		expect(parseA1Address("A1")).toEqual({ row: 0, col: 0 });
		expect(parseA1Address("B3")).toEqual({ row: 2, col: 1 });
		expect(parseA1Address("AA12")).toEqual({ row: 11, col: 26 });
		expect(parseA1Address("$C$5")).toEqual({ row: 4, col: 2 });
		expect(parseA1Address("invalid")).toBeNull();

		expect(formatA1Address(0, 0)).toBe("A1");
		expect(formatA1Address(2, 1)).toBe("B3");
		expect(formatA1Address(11, 26)).toBe("AA12");
	});

	test("converts WorkbookDraft to Univer snapshot and projects edits back", () => {
		const draft: WorkbookDraft = {
			kind: "workbook",
			format: "xlsx",
			sheets: [
				{
					name: "Revenue",
					rows: [
						[
							{ address: "A1", text: "Item", editable: true },
							{ address: "B1", text: "Amount", editable: true },
						],
						[
							{ address: "A2", text: "Widget", editable: true },
							{ address: "B2", text: "42.5", editable: true },
						],
						[
							{ address: "A3", text: "Total", editable: true },
							{ address: "B3", text: "42.5", editable: false },
						],
					],
				},
			],
		};

		const snapshot = workbookDraftToUniverData(draft, { id: "wb-1", name: "Report" });
		const sheetId = snapshot.sheetOrder[0]!;
		const sheet = snapshot.sheets[sheetId]!;

		expect(snapshot.id).toBe("wb-1");
		expect(sheet.name).toBe("Revenue");
		expect(sheet.cellData[0]?.[0]).toEqual({ v: "Item", t: 1 });
		expect(sheet.cellData[1]?.[1]).toEqual({ v: 42.5, t: 2 });

		// Simulate editing an editable cell and attempting to edit a read-only formula cell.
		sheet.cellData[1]![1] = { v: 100, t: 2 };
		sheet.cellData[2]![1] = { v: 999, t: 2 };

		const projected = univerDataToWorkbookDraft(snapshot, draft);
		expect(projected.sheets[0]!.rows[1]![1]!.text).toBe("100");
		expect(projected.sheets[0]!.rows[2]![1]!.text).toBe("42.5");
	});

	test("leaves read-only workbooks untouched", () => {
		const draft: WorkbookDraft = {
			kind: "workbook",
			format: "xlsx",
			readOnlyReason: "Workbook contains unsupported parts",
			sheets: [
				{
					name: "Sheet1",
					rows: [[{ address: "A1", text: "Keep", editable: false }]],
				},
			],
		};
		const snapshot = workbookDraftToUniverData(draft);
		const sheetId = snapshot.sheetOrder[0]!;
		snapshot.sheets[sheetId]!.cellData[0]![0] = { v: "Changed", t: 1 };

		expect(univerDataToWorkbookDraft(snapshot, draft)).toBe(draft);
	});
});
