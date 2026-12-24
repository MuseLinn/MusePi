import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ShellCommand } from "./ShellCommand.js";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
});

function renderShell(
	command: string,
	cwd?: string,
	onOpenFile?: (path: string, line?: number) => void,
): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(<ShellCommand command={command} cwd={cwd} onOpenFile={onOpenFile} />));
	return host;
}

describe("ShellCommand", () => {
	it("renders syntax spans and clickable path buttons resolved against cwd", async () => {
		const command = "rtk git diff --stat src/main.ts:12";
		const div = renderShell(command, "/repo");
		expect(div.textContent).toBe(command);
		expect(div.querySelector(".sh-tok-cmd")?.textContent).toBe("rtk");
		expect(div.querySelector(".sh-tok-flag")?.textContent).toBe("--stat");

		const pathBtn = div.querySelector<HTMLButtonElement>("button.sh-tok-path");
		expect(pathBtn?.dataset.openPath).toBe("/repo/src/main.ts");
		expect(pathBtn?.dataset.openLine).toBe("12");

		const seen: unknown[] = [];
		const onEvent = (ev: Event): void => {
			seen.push((ev as CustomEvent).detail);
		};
		window.addEventListener("musepi-open-file", onEvent);
		try {
			await act(async () => pathBtn?.click());
		} finally {
			window.removeEventListener("musepi-open-file", onEvent);
		}
		expect(seen).toEqual([{ path: "/repo/src/main.ts", line: 12 }]);
	});

	it("calls onOpenFile and stops click propagation on path buttons", async () => {
		const opened: Array<[string, number | undefined]> = [];
		let parentClicked = false;
		const div = document.createElement("div");
		document.body.appendChild(div);
		host = div;
		root = createRoot(div);
		act(() =>
			root?.render(
				<div
					onClick={() => {
						parentClicked = true;
					}}
				>
					<ShellCommand command="cat README.md" onOpenFile={(p, l) => opened.push([p, l])} />
				</div>,
			),
		);
		const btn = div.querySelector<HTMLButtonElement>("button.sh-tok-path");
		await act(async () => btn?.click());
		expect(opened).toEqual([["README.md", undefined]]);
		expect(parentClicked).toBe(false);
	});
});
