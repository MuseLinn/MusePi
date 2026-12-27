import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SlotComponentHost } from "../src/lib/slot-host";

const SLOT = "conversation.composer.bar";

function makeRpc(tag: string, components: unknown[] = []) {
	let listCalls = 0;
	return {
		tag,
		get listCalls() {
			return listCalls;
		},
		rpc: {
			tag,
			request: async (method: string) => {
				if (method !== "extensions.list") return null;
				listCalls += 1;
				return { version: "1", components };
			},
			addEventListener: () => () => {},
		} as never,
	};
}

async function until(predicate: () => boolean, budgetMs = 4000): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < budgetMs) {
		if (predicate()) return;
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
	}
	throw new Error("condition not met within budget");
}

describe("SlotComponentHost registryRpc pinning", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

	afterEach(async () => {
		if (root) await act(async () => root?.unmount());
		root = null;
		container?.remove();
		container = null;
	});

	test("keeps the local plugin mounted and forwards the switched session rpc without reloading", async () => {
		const CONTRIBUTION = {
			slot: SLOT,
			extensionId: "/local/pinned-probe/index.ts",
			label: "pinned-probe",
			order: 0,
			code: `export default function Pinned({ rpc }) { return window.MusePiReact.createElement("div", { "data-rpc-tag": rpc?.tag ?? "none" }, rpc?.tag ?? "none"); }`,
		};
		const local = makeRpc("local", [CONTRIBUTION]);
		const wsl = makeRpc("wsl", []);

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await act(async () => {
			root?.render(
				createElement(SlotComponentHost, {
					rpc: local.rpc,
					registryRpc: local.rpc,
					slot: SLOT,
				}),
			);
		});
		await until(() => container?.querySelector("[data-rpc-tag='local']") !== null);
		const mountedNode = container.querySelector("[data-rpc-tag]");
		expect(mountedNode?.textContent).toBe("local");

		// Switch session rpc to WSL while keeping registryRpc pinned to local.
		await act(async () => {
			root?.render(
				createElement(SlotComponentHost, {
					rpc: wsl.rpc,
					registryRpc: local.rpc,
					slot: SLOT,
				}),
			);
		});
		await until(() => container?.querySelector("[data-rpc-tag='wsl']") !== null);
		// Same DOM node stayed mounted — zero unmount/reload — and WSL registry was never queried.
		expect(container.querySelector("[data-rpc-tag]")).toBe(mountedNode);
		expect(wsl.listCalls).toBe(0);
	});
});
