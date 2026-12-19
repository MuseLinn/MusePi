import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	type BootUiGateInput,
	bootUiBlockers,
	destinationSettled,
	firstScreenSurfaceReady,
	SURFACE_PAINT_FRAMES,
	splashSettledFor,
	UI_READY_FALLBACK_MS,
	useBootUiGate,
} from "../src/lib/boot-ui-ready";

const READY_FACTS = {
	booting: false,
	connected: true,
	registryLoaded: true,
	restorePending: false,
	destinationSettled: true,
	surfaceReady: true,
};

describe("bootUiBlockers", () => {
	it("reports no blocker only when every fact holds", () => {
		expect(bootUiBlockers(READY_FACTS)).toEqual([]);
	});

	it("names each missing fact exactly once", () => {
		expect(bootUiBlockers({ ...READY_FACTS, booting: true })).toEqual(["booting"]);
		expect(bootUiBlockers({ ...READY_FACTS, connected: false })).toEqual(["connect"]);
		expect(bootUiBlockers({ ...READY_FACTS, registryLoaded: false })).toEqual(["registry"]);
		expect(bootUiBlockers({ ...READY_FACTS, restorePending: true })).toEqual(["restore"]);
		expect(bootUiBlockers({ ...READY_FACTS, destinationSettled: false })).toEqual(["destination"]);
		expect(bootUiBlockers({ ...READY_FACTS, surfaceReady: false })).toEqual(["surface"]);
	});

	it("lists every blocker in a stable order when several facts are missing", () => {
		expect(
			bootUiBlockers({
				booting: true,
				connected: false,
				registryLoaded: false,
				restorePending: true,
				destinationSettled: false,
				surfaceReady: false,
			}),
		).toEqual(["booting", "connect", "registry", "restore", "destination", "surface"]);
	});
});

describe("destinationSettled", () => {
	const base = {
		registryLoaded: true,
		restorePending: false,
		destinationId: null as string | null,
		registeredIds: ["bot", "board"] as readonly string[],
		selectedLaneKind: "unknown" as "lane" | "coder" | "unknown" | null | undefined,
		laneRegistered: true,
	};

	it("waits for navigation metadata and the restore decision first", () => {
		expect(destinationSettled({ ...base, registryLoaded: false })).toBe(false);
		expect(destinationSettled({ ...base, restorePending: true })).toBe(false);
	});

	it("waits until the selected contributed destination is registered", () => {
		expect(destinationSettled({ ...base, destinationId: "bot" })).toBe(true);
		expect(destinationSettled({ ...base, destinationId: "board" })).toBe(true);
		expect(destinationSettled({ ...base, destinationId: "artifacts" })).toBe(false);
	});

	it("never reveals the workbench for a restored lane session while the lane is registered", () => {
		expect(destinationSettled({ ...base, selectedLaneKind: "lane" })).toBe(false);
		expect(destinationSettled({ ...base, selectedLaneKind: "lane", destinationId: "bot" })).toBe(true);
	});

	it("keeps the workbench when the lane destination is not registered at all", () => {
		expect(
			destinationSettled({ ...base, selectedLaneKind: "lane", laneRegistered: false, registeredIds: ["board"] }),
		).toBe(true);
	});

	it("never leaves a coder session sitting on the bot lane", () => {
		expect(destinationSettled({ ...base, selectedLaneKind: "coder", destinationId: "bot" })).toBe(false);
		expect(destinationSettled({ ...base, selectedLaneKind: "coder", destinationId: null })).toBe(true);
	});
});

describe("splashSettledFor", () => {
	const settled = { booting: false, mini: false, connected: true, revealed: true };

	it("never settles while booting", () => {
		expect(splashSettledFor({ ...settled, booting: true })).toBe(false);
	});

	it("keeps the splash until the gate is revealed", () => {
		expect(splashSettledFor({ ...settled, revealed: false })).toBe(false);
		expect(splashSettledFor(settled)).toBe(true);
	});

	it("dismisses to the connection/recovery gate when boot failed outright", () => {
		expect(splashSettledFor({ ...settled, connected: false, revealed: false })).toBe(true);
	});

	it("keeps mini windows on their own un-gated surface", () => {
		expect(splashSettledFor({ ...settled, mini: true, revealed: false })).toBe(true);
	});
});

/** A minimal shell DOM: the composer editor is the proof that the input card
 *  mounted; `.gui-chat-boot` is the boot placeholder that must be gone. */
function shellFixture(html: string): HTMLDivElement {
	const host = document.createElement("div");
	host.innerHTML = html;
	return host;
}

const CHAT_READY = `<div class="gui-chat-keeper"><div class="gui-chat-body">
	<div class="gui-composer-host"><div class="gui-composer-editor"></div></div>
</div></div>`;

describe("firstScreenSurfaceReady", () => {
	it("rejects the old boot shell: placeholder and no real composer", () => {
		expect(firstScreenSurfaceReady(shellFixture(`<div class="gui-chat-boot"></div>`), { destinationId: null })).toBe(
			false,
		);
		expect(
			firstScreenSurfaceReady(
				shellFixture(`<div class="gui-chat-body"><div class="gui-composer-host"></div></div>`),
				{ destinationId: null },
			),
		).toBe(false);
	});

	it("accepts the chat surface only once the composer editor is mounted", () => {
		expect(firstScreenSurfaceReady(shellFixture(CHAT_READY), { destinationId: null })).toBe(true);
	});

	it("ignores placeholders inside a hidden chat keeper", () => {
		const host = shellFixture(`
			<div class="gui-chat-keeper gui-chat-keeper--hidden"><div class="gui-chat-boot"></div></div>
			${CHAT_READY}
		`);
		expect(firstScreenSurfaceReady(host, { destinationId: null })).toBe(true);
	});

	it("accepts the welcome hero once its composer is mounted", () => {
		const host = shellFixture(`<div class="gui-welcome-card"><div class="gui-composer-host">
			<div class="gui-composer-editor"></div></div></div>`);
		expect(firstScreenSurfaceReady(host, { destinationId: null })).toBe(true);
	});

	it("waits for the bot panel's real content (tiles/rows/empty hint), not its loading copy", () => {
		const loading = shellFixture(`
			${CHAT_READY}
			<div data-panel="bot"><div class="gui-side-panel-empty"><div class="gui-side-panel-empty-desc">正在加载 bot…</div></div></div>
		`);
		expect(firstScreenSurfaceReady(loading, { destinationId: "bot", panelId: "bot" })).toBe(false);
		const ready = shellFixture(`
			${CHAT_READY}
			<div data-panel="bot"><div class="gui-bot-tile">小研 copy</div></div>
		`);
		expect(firstScreenSurfaceReady(ready, { destinationId: "bot", panelId: "bot" })).toBe(true);
		const failed = shellFixture(`
			${CHAT_READY}
			<div data-panel="bot"><div role="alert">加载失败</div></div>
		`);
		expect(firstScreenSurfaceReady(failed, { destinationId: "bot", panelId: "bot" })).toBe(true);
	});

	it("accepts the bot lane landing page together with a populated bot panel", () => {
		const host = shellFixture(`
			<div class="gui-bot-firstrun"><h2 class="gui-bot-firstrun-title">选一个 bot</h2></div>
			<div data-panel="bot"><div class="gui-bot-tile">小研 copy</div></div>
		`);
		expect(firstScreenSurfaceReady(host, { destinationId: "bot", panelId: "bot" })).toBe(true);
	});

	it("accepts a populated page destination only when the chat keeper is out of the way", () => {
		const page = shellFixture(
			`<div class="gui-page-card"><div class="gui-ws-header">看板</div></div><div class="gui-chat-keeper gui-chat-keeper--hidden"></div>`,
		);
		expect(firstScreenSurfaceReady(page, { destinationId: null })).toBe(true);
		const placeholderPage = shellFixture(
			`<div class="gui-page-card"><div class="gui-chat-boot"></div></div><div class="gui-chat-keeper gui-chat-keeper--hidden"></div>`,
		);
		expect(firstScreenSurfaceReady(placeholderPage, { destinationId: null })).toBe(false);
		// Chat keeper still visible (the page card is only a background wrapper).
		const chatStillVisible = shellFixture(
			`<div class="gui-page-card"><div>loaded</div></div><div class="gui-chat-keeper"><div class="gui-chat-boot"></div></div>`,
		);
		expect(firstScreenSurfaceReady(chatStillVisible, { destinationId: null })).toBe(false);
	});

	it("requires a non-bot destination's panel container to have content", () => {
		const emptyPanel = shellFixture(`${CHAT_READY}<div data-panel="board"></div>`);
		expect(firstScreenSurfaceReady(emptyPanel, { destinationId: "board", panelId: "board" })).toBe(false);
		const populated = shellFixture(
			`${CHAT_READY}<div data-panel="board"><div class="gui-pane-side"><button>新画板</button></div></div>`,
		);
		expect(firstScreenSurfaceReady(populated, { destinationId: "board", panelId: "board" })).toBe(true);
	});

	it("deliberately ignores inert so the probe can run while the shell sits under the splash", () => {
		const host = shellFixture(CHAT_READY);
		host.setAttribute("inert", "");
		expect(firstScreenSurfaceReady(host, { destinationId: null })).toBe(true);
	});
});

describe("useBootUiGate", () => {
	let host: HTMLDivElement;
	let mount: HTMLDivElement;
	let root: Root;
	let fixture: HTMLDivElement;

	beforeEach(() => {
		fixture = document.createElement("div");
		document.body.appendChild(fixture);
		mount = document.createElement("div");
		document.body.appendChild(mount);
		root = createRoot(mount);
	});
	afterEach(async () => {
		await act(async () => root.unmount());
		mount.remove();
		fixture.remove();
	});

	function GateProbe({ input }: { input: Omit<BootUiGateInput, "root"> }) {
		const state = useBootUiGate({ ...input, root: () => fixture });
		return (
			<span
				data-gate={JSON.stringify({
					revealed: state.revealed,
					ready: state.ready,
					timedOut: state.timedOut,
					blockers: state.blockers,
					surfaceReady: state.surfaceReady,
				})}
			/>
		);
	}

	const gate = (): {
		revealed: boolean;
		ready: boolean;
		timedOut: boolean;
		blockers: string[];
		surfaceReady: boolean;
	} => JSON.parse(mount.querySelector("[data-gate]")?.getAttribute("data-gate") ?? "{}");

	const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

	async function settle(ms = 120): Promise<void> {
		await act(async () => {
			await wait(ms);
		});
	}

	const baseInput: Omit<BootUiGateInput, "root"> = {
		booting: false,
		connected: true,
		registryLoaded: true,
		restorePending: false,
		destinationSettled: true,
		destinationId: null,
	};

	it("keeps the splash while any fact is missing and reveals only after the surface painted", async () => {
		act(() => root.render(<GateProbe input={{ ...baseInput, booting: true, registryLoaded: false }} />));
		expect(gate().revealed).toBe(false);
		act(() => root.render(<GateProbe input={{ ...baseInput, registryLoaded: false }} />));
		await settle();
		expect(gate().revealed).toBe(false);
		expect(gate().blockers).toEqual(["registry", "surface"]);

		// Registry arrives but the first screen is still the boot placeholder.
		fixture.innerHTML = `<div class="gui-chat-boot"></div>`;
		act(() => root.render(<GateProbe input={baseInput} />));
		await settle();
		expect(gate().revealed).toBe(false);
		expect(gate().blockers).toEqual(["surface"]);

		// The real chat surface mounts: two painted frames later the gate opens.
		fixture.innerHTML = CHAT_READY;
		await settle();
		expect(gate().surfaceReady).toBe(true);
		expect(gate().revealed).toBe(true);
		expect(gate().ready).toBe(true);
		expect(gate().blockers).toEqual([]);
	});

	it("requires consecutive complete frames, not a one-frame flash", async () => {
		fixture.innerHTML = CHAT_READY;
		let calls = 0;
		let alwaysReady = false;
		act(() =>
			root.render(
				<GateProbe
					input={{
						...baseInput,
						// True on every other frame: one complete frame flips the
						// streak back to zero (SURFACE_PAINT_FRAMES = 2).
						probe: () => {
							calls += 1;
							return alwaysReady || calls % 2 === 1;
						},
					}}
				/>,
			),
		);
		await settle();
		expect(calls).toBeGreaterThan(2);
		expect(gate().revealed).toBe(false);
		alwaysReady = true;
		await settle();
		expect(gate().revealed).toBe(true);
	});

	it("opens the bounded fallback when the gate can never be satisfied", async () => {
		fixture.innerHTML = `<div class="gui-chat-boot"></div>`;
		act(() => root.render(<GateProbe input={{ ...baseInput, fallbackMs: 40 }} />));
		await settle(5);
		expect(gate().revealed).toBe(false);
		expect(gate().timedOut).toBe(false);
		await settle(130);
		expect(gate().timedOut).toBe(true);
		expect(gate().revealed).toBe(true);
		// The fallback opens the gate without claiming the UI was ready.
		expect(gate().ready).toBe(false);
		expect(gate().blockers).toEqual(["surface"]);
	});

	it("latches the reveal: later navigation or a transient probe miss cannot re-cover the app", async () => {
		fixture.innerHTML = CHAT_READY;
		act(() => root.render(<GateProbe input={baseInput} />));
		await settle();
		expect(gate().revealed).toBe(true);
		// A later destination whose placeholder briefly appears must not re-arm the splash.
		fixture.innerHTML = `<div class="gui-chat-boot"></div>`;
		act(() => root.render(<GateProbe input={{ ...baseInput, destinationId: "bot", panelId: "bot" }} />));
		await settle();
		expect(gate().revealed).toBe(true);
	});

	it("keeps the shell revealed across a transient disconnect after reveal", async () => {
		fixture.innerHTML = CHAT_READY;
		act(() => root.render(<GateProbe input={baseInput} />));
		await settle();
		expect(gate().revealed).toBe(true);

		act(() => root.render(<GateProbe input={{ ...baseInput, connected: false }} />));
		await settle(20);
		expect(gate().revealed).toBe(true);
		expect(gate().ready).toBe(false);
		expect(gate().blockers).toContain("connect");

		act(() => root.render(<GateProbe input={baseInput} />));
		await settle(20);
		expect(gate().revealed).toBe(true);
		expect(gate().ready).toBe(true);
	});

	it("resets for a new boot attempt and requires the facts again", async () => {
		fixture.innerHTML = CHAT_READY;
		act(() => root.render(<GateProbe input={baseInput} />));
		await settle();
		expect(gate().revealed).toBe(true);

		act(() => root.render(<GateProbe input={{ ...baseInput, booting: true }} />));
		await settle(10);
		expect(gate().revealed).toBe(false);

		act(() => root.render(<GateProbe input={{ ...baseInput, connected: false }} />));
		await settle();
		expect(gate().revealed).toBe(false);
		expect(gate().blockers).toContain("connect");

		act(() => root.render(<GateProbe input={baseInput} />));
		await settle();
		expect(gate().revealed).toBe(true);
	});

	it("exposes bounded defaults", () => {
		expect(UI_READY_FALLBACK_MS).toBeGreaterThan(15_000);
		expect(SURFACE_PAINT_FRAMES).toBe(2);
	});
});
