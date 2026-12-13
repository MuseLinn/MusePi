import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { ArtifactsPanel } from "../src/plugins/panel-artifacts/panel";

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
});

const ARTIFACTS = [
	{ dir: "home", dirName: "home", title: "Home", entry: "index.html", kind: "page", renderer: "html" },
	{ dir: "card", dirName: "card", title: "Card", entry: "index.html", kind: "component", renderer: "html" },
	{ dir: "about", dirName: "about", title: "About", entry: "index.html", kind: "page", renderer: "html" },
];

function makeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "artifact.list") return { rootPath: "/w", truncated: false, artifacts: ARTIFACTS };
			return {};
		},
	} as unknown as RpcClient;
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

async function renderPanel(): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => {
		root.render(<ArtifactsPanel rpc={makeRpc()} cwd="/w" />);
	});
	await flush();
	return host;
}

describe("ArtifactsPanel design outputs", () => {
	it("offers a kind filter and narrows the gallery", async () => {
		setLocale("en-US");
		const host = await renderPanel();

		const chips = () => [...host.querySelectorAll<HTMLButtonElement>(".gui-art-filter")];
		expect(chips().map(chip => chip.textContent)).toEqual([t("tools.all"), "page2", "component1"]);

		expect(host.querySelectorAll(".gui-art-card")).toHaveLength(3);
		const componentChip = chips()[2]!;
		await act(async () => {
			componentChip.click();
		});
		await flush();

		const cards = [...host.querySelectorAll(".gui-art-card")];
		expect(cards).toHaveLength(1);
		expect(cards[0]?.textContent).toContain("Card");
		expect(componentChip.getAttribute("aria-selected")).toBe("true");
	});

	it("shows the empty chat section distinctly from the library", async () => {
		setLocale("en-US");
		const host = await renderPanel();
		// KiroCrew shape: 此会话暂无产物 is its own statement, above the
		// library — not one merged "no artifacts" page.
		expect(host.textContent).toContain(t("tools.artifactsSessionEmpty"));
		expect(host.textContent).toContain(t("tools.artifactsLibraryTitle"));
		// The library rows still render under the empty chat section.
		expect(host.querySelectorAll(".gui-art-card").length).toBe(3);
	});

	it("lists session files and opens the clicked one", async () => {
		setLocale("en-US");
		const opened: string[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		await act(async () => {
			root.render(
				<ArtifactsPanel
					rpc={makeRpc()}
					cwd="/w"
					sessionFiles={[
						{ path: "src/out.html", added: 10, removed: 2, hasDiff: true },
						{ path: "notes.md", added: 0, removed: 0, hasDiff: false },
					]}
					onOpenFile={path => opened.push(path)}
				/>,
			);
		});
		await flush();

		const rows = [...host.querySelectorAll<HTMLButtonElement>(".gui-art-session-row")];
		expect(rows.length).toBe(2);
		expect(rows[0]?.textContent).toContain("+10");
		expect(rows[0]?.textContent).toContain("out.html");
		await act(async () => {
			rows[0]?.click();
		});
		expect(opened).toEqual(["src/out.html"]);
	});

	it("searches the library by title and announces browse-all", async () => {
		setLocale("en-US");
		const libraryOpens: Array<string | undefined> = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		await act(async () => {
			root.render(<ArtifactsPanel rpc={makeRpc()} cwd="/w" onOpenLibrary={dir => libraryOpens.push(dir)} />);
		});
		await flush();

		const input = host.querySelector<HTMLInputElement>('input[type="search"]');
		expect(input === null).toBe(false);
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "About");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await flush();
		const cards = [...host.querySelectorAll(".gui-art-card")];
		expect(cards.length).toBe(1);
		expect(cards[0]?.textContent).toContain("About");

		const browseAll = [...host.querySelectorAll("button")].find(b =>
			b.textContent?.includes(t("tools.artifactsBrowseAll", { count: "3" })),
		);
		expect(browseAll === undefined).toBe(false);
		await act(async () => {
			browseAll?.click();
		});
		expect(libraryOpens).toEqual([undefined]);
	});

	it("keeps a single-kind scan free of filter chrome", async () => {
		setLocale("en-US");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		const single = {
			request: async () => ({
				rootPath: "/w",
				truncated: false,
				artifacts: [ARTIFACTS[0]],
			}),
		} as unknown as RpcClient;
		await act(async () => {
			root.render(<ArtifactsPanel rpc={single} cwd="/w" />);
		});
		await flush();
		expect(host.querySelector(".gui-art-filters") === null).toBe(true);
	});
});
