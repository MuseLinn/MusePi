import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { writeSeasonalEnabled, writeSeasonalMode } from "@musepi/client-ui-primitives/client";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PrBoardPage } from "../src/plugins/pr-board/PrBoardPage";

afterEach(() => {
	document.body.innerHTML = "";
	localStorage.clear();
});

describe("PrBoardPage seasonal touches", () => {
	it("applies data-season and subtle seasonal pill when enabled, and omits them when disabled", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "workspace.list") return { workspaces: [] };
				if (method === "github.repoList") return { repos: [] };
				return {};
			},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		writeSeasonalEnabled(true);
		writeSeasonalMode("winter");
		await act(async () => {
			root.render(<PrBoardPage rpc={rpc} onBack={() => {}} />);
		});

		const shell = container.querySelector<HTMLElement>(".gui-prboard-shell");
		const body = container.querySelector<HTMLElement>(".gui-prboard-body");
		const pill = container.querySelector<HTMLElement>(".gui-prboard-season-pill");
		expect(shell?.dataset.season).toBe("winter");
		expect(body?.dataset.season).toBe("winter");
		expect(pill).not.toBeNull();

		await act(async () => {
			writeSeasonalEnabled(false);
		});
		expect(shell?.dataset.season).toBeUndefined();
		expect(body?.dataset.season).toBeUndefined();
		expect(container.querySelector(".gui-prboard-season-pill")).toBeNull();

		await act(async () => {
			root.unmount();
		});
	});
});
