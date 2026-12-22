import { describe, expect, it } from "bun:test";
import { groupMcpAppsByServer, selectAuxPaneMcpApps } from "../src/client/ContextPanel";

describe("SEP-1865 aux_pane MCP App filtering", () => {
	it("excludes inline-only and non-aux_pane MCP App tools", () => {
		const apps = selectAuxPaneMcpApps([
			{
				serverName: "craft",
				toolName: "web_pixels_compare",
				ui: { resourceUri: "ui://craft/compare" },
			},
			{
				serverName: "craft",
				toolName: "web_snapshots_compare",
				ui: { resourceUri: "ui://craft/snap", entrypoints: [] },
			},
			{
				serverName: "craft",
				toolName: "open_file_viewer",
				ui: { resourceUri: "ui://craft/file", entrypoints: [{ type: "file", extensions: [".png"] }] },
			},
			{
				serverName: "craft",
				toolName: "diff_inspector",
				title: "Diff Inspector",
				ui: { resourceUri: "ui://craft/diff", entrypoints: [{ type: "aux_pane", title: "Visual Diff" }] },
			},
			{
				serverName: "craft",
				toolName: "state_tree",
				title: "State Tree",
				ui: { resourceUri: "ui://craft/tree", entrypoints: [{ type: "aux_pane" }] },
			},
			{
				serverName: "cad",
				toolName: "cad_viewer",
				ui: { resourceUri: "ui://cad/view", entrypoints: [{ type: "aux_pane", label: "3D Viewport" }] },
			},
		]);

		expect(apps.map(a => a.appKey)).toEqual(["cad/cad_viewer", "craft/state_tree", "craft/diff_inspector"]);
		expect(apps.map(a => a.label)).toEqual(["3D Viewport", "State Tree", "Visual Diff"]);

		const grouped = groupMcpAppsByServer(apps);
		expect(grouped.map(g => g.serverName)).toEqual(["cad", "craft"]);
		expect(grouped[1]!.apps.map(a => a.label)).toEqual(["State Tree", "Visual Diff"]);
	});
});
