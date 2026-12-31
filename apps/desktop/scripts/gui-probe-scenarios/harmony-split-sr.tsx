import { App } from "@musepi/client-core/src/app";
import { ImageLightbox } from "@musepi/client-core/src/components/image-lightbox";
import { PeerClient } from "@musepi/client-core/src/lib/client";
import { resetImageSrCacheForTest } from "@musepi/client-core/src/lib/image-sr";
/**
 * HarmonyOS 7 foldable/tablet split and phone image-preview enhance.
 *
 * The native ImageSRAnalyzer cannot run in this Chromium probe. The page
 * still has to show the enhance control only when `harmonyNative` reports
 * the capability, and a wide HarmonyOS rail window has to keep Chat beside
 * Files or Terminal with a draggable 1:2 / 2:1 divider.
 */
import { COLLAB_PROTO, CollabSocket, formatCollabLink } from "@musepi/collab-proto";
import type { AgentSnapshot, SessionHeader, SessionState, WorkspaceSessionInfo } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const LINK = formatCollabLink(
	"wss://relay.example.com",
	"roomprobe12345678",
	new Uint8Array(32).fill(5),
	new Uint8Array(16).fill(6),
);

const SESSIONS: WorkspaceSessionInfo[] = [
	{
		id: "s-active",
		title: "Foldable split",
		cwd: "/Users/dev/Projects/MusePi",
		messageCount: 4,
		working: false,
		paused: false,
		live: true,
		updatedAt: Date.now() - 30_000,
	},
];

const HEADER: SessionHeader = {
	type: "session",
	id: SESSIONS[0]!.id,
	timestamp: "2026-12-26T00:00:00Z",
	cwd: "/Users/dev/Projects/MusePi",
};

const STATE: SessionState = {
	isStreaming: false,
	queuedMessageCount: 0,
	cwd: "/Users/dev/Projects/MusePi",
	participants: [],
};

const PREVIEW =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='160'%3E%3Crect width='240' height='160' fill='%23c8643c'/%3E%3Ccircle cx='120' cy='80' r='36' fill='%23f4efe6'/%3E%3C/svg%3E";

const ENHANCED =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='960' height='640'%3E%3Crect width='960' height='640' fill='%23c8643c'/%3E%3Ccircle cx='480' cy='320' r='144' fill='%23f4efe6'/%3E%3C/svg%3E";

type HarmonyNative = {
	getChromeLayout: () => string;
	getWindowForm: () => string;
	getImageSrCapability: () => string;
	superResolveImage: (dataUrl: string) => Promise<string>;
	cancelImageSr: () => void;
	getPrefs: () => string;
	getColorMode: () => string;
	setThemeColor: (dark: boolean) => void;
	setBackDepth: (depth: number) => void;
};

function installHarmonyNative(layout: "rail" | "bottom", form: { width: string; fold: string }): void {
	const native: HarmonyNative = {
		getChromeLayout: () => layout,
		getWindowForm: () =>
			JSON.stringify({
				width: form.width,
				height: "md",
				fold: form.fold,
				rail: layout === "rail" ? 0 : 0,
				desktopMode: false,
				pointer: "coarse",
				hasHardwareKeyboard: false,
			}),
		getImageSrCapability: () => JSON.stringify({ available: true, api: 26, reason: "ok" }),
		superResolveImage: async () =>
			JSON.stringify({
				ok: true,
				dataUrl: ENHANCED,
				width: 960,
				height: 640,
				inputWidth: 240,
				inputHeight: 160,
			}),
		cancelImageSr: () => {},
		getPrefs: () => "{}",
		getColorMode: () => "dark",
		setThemeColor: () => {},
		setBackDepth: () => {},
	};
	(window as unknown as { harmonyNative?: HarmonyNative }).harmonyNative = native;
	resetImageSrCacheForTest();
}

function patchCollab(): void {
	CollabSocket.prototype.send = () => {};
	PeerClient.prototype.connect = function connectForProbe(this: PeerClient) {
		(window as Window & { __probeClient?: PeerClient }).__probeClient = this;
		this.applyFrameForTest({ t: "workspace", sessions: SESSIONS });
	};
	const originalRpc = PeerClient.prototype.rpc;
	PeerClient.prototype.rpc = async function rpcForProbe(this: PeerClient, method: string, params?: unknown) {
		if (method === "git.status") return { branch: "main", staged: [], unstaged: [], untracked: [] };
		if (method === "workspace.tree") {
			return {
				rootPath: "/Users/dev/Projects/MusePi",
				truncated: false,
				entries: [
					{ name: "README.md", path: "README.md", isDir: false, size: 120, mtime: 1, depth: 0 },
					{ name: "src", path: "src", isDir: true, size: 0, mtime: 1, depth: 0 },
				],
			};
		}
		if (method === "terminal.list") return { terminals: [] };
		if (method === "notes.list") return { notes: [] };
		if (method === "mcp.servers.list") return { servers: [] };
		if (method === "board.list") return { boards: [] };
		try {
			return await originalRpc.call(this, method, params);
		} catch {
			return {};
		}
	} as PeerClient["rpc"];
}

interface ProbeCompatHost {
	register?: unknown;
	getForSlot?: (slot: string) => unknown[];
	get?: (slot: string, kind: string) => unknown;
	reset?: () => void;
}

function installCompatHost(): void {
	const host = globalThis as { MusePiCompatHost?: ProbeCompatHost };
	if (host.MusePiCompatHost?.register) return;
	host.MusePiCompatHost = {
		register() {},
		getForSlot() {
			return [];
		},
		get() {
			return undefined;
		},
		reset() {},
	};
}

async function bootSession(root: HTMLElement, ratio: number): Promise<void> {
	document.body.style.padding = "0";
	localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
	localStorage.setItem("musepi-mobile-inspector-split", String(ratio));
	installCompatHost();
	window.Capacitor = { isNativePlatform: () => true };
	window.location.hash = LINK;
	patchCollab();
	await mount(<App />, root);
	await sleep(40);
	const client = (window as Window & { __probeClient?: PeerClient }).__probeClient;
	if (!client) throw new Error("probe client did not start");
	client.selectWorkspaceSession(SESSIONS[0]!.id);
	client.applyFrameForTest({
		t: "welcome",
		proto: COLLAB_PROTO,
		header: HEADER,
		state: STATE,
		agents: [
			{
				id: "worker-1",
				displayName: "split-probe",
				kind: "sub",
				status: "running",
				hasSessionFile: false,
				createdAt: 1,
				lastActivity: 1,
			} satisfies AgentSnapshot,
		],
		entryCount: 0,
	});
	await sleep(80);
}

async function openInspector(tab: "files" | "terminal" | "preview"): Promise<void> {
	window.dispatchEvent(new CustomEvent("musepi:open-inspector", { detail: { tab } }));
	await sleep(80);
}

function splitMeasure(body: ParentNode) {
	const app = body.querySelector<HTMLElement>(".sh-app");
	const chat = body.querySelector<HTMLElement>("[data-mobile-split-detail], .ms-detail, .sh-transcript");
	const inspector = body.querySelector<HTMLElement>("[data-mobile-inspector]");
	const divider = body.querySelector<HTMLElement>("[data-inspector-split-divider]");
	const chatBox = chat?.getBoundingClientRect();
	const inspectorBox = inspector?.getBoundingClientRect();
	const composer = body.querySelector<HTMLElement>(".sh-composer");
	const composerBox = composer?.getBoundingClientRect();
	return {
		inspectorMode: inspector?.getAttribute("data-mobile-inspector") ?? "",
		inspectorTab: inspector?.getAttribute("data-inspector-tab") ?? "",
		divider: divider !== null,
		chatVisible: body.querySelector(".sh-transcript") !== null,
		composerVisible: body.querySelector(".sh-composer") !== null,
		composerInView: composerBox ? composerBox.bottom <= window.innerHeight + 1 && composerBox.height >= 36 : false,
		sidebar: body.querySelector("[data-mobile-split-sidebar]") !== null,
		railOpen: body.querySelector(".sh-rail") !== null,
		appClass: app?.className ?? "",
		chatWidth: chatBox ? Math.round(chatBox.width) : 0,
		inspectorWidth: inspectorBox ? Math.round(inspectorBox.width) : 0,
		sideBySide:
			chatBox && inspectorBox
				? inspectorBox.left >= chatBox.left + chatBox.width - 12 && Math.abs(inspectorBox.top - chatBox.top) < 80
				: false,
	};
}

export default {
	"foldable-files-1-2": {
		preset: "foldable",
		rootClasses: ["sh-has-tabbar"],
		async render(root) {
			installHarmonyNative("rail", { width: "lg", fold: "expanded" });
			await bootSession(root, 1 / 3);
			await openInspector("files");
		},
		async measure(body) {
			return splitMeasure(body);
		},
		expect: {
			inspectorMode: "split",
			inspectorTab: "files",
			divider: true,
			chatVisible: true,
			composerVisible: true,
			composerInView: true,
			sidebar: false,
			railOpen: false,
			sideBySide: true,
		},
	},
	"foldable-terminal-2-1": {
		preset: "foldable",
		rootClasses: ["sh-has-tabbar"],
		async render(root) {
			installHarmonyNative("rail", { width: "lg", fold: "expanded" });
			await bootSession(root, 2 / 3);
			await openInspector("terminal");
		},
		async measure(body) {
			return splitMeasure(body);
		},
		expect: {
			inspectorMode: "split",
			inspectorTab: "terminal",
			divider: true,
			chatVisible: true,
			composerInView: true,
			railOpen: false,
			sideBySide: true,
		},
	},
	"tablet-files-2-1": {
		preset: "tablet",
		rootClasses: ["sh-has-tabbar"],
		async render(root) {
			installHarmonyNative("rail", { width: "lg", fold: "unknown" });
			await bootSession(root, 2 / 3);
			await openInspector("files");
		},
		async measure(body) {
			return splitMeasure(body);
		},
		expect: {
			inspectorMode: "split",
			inspectorTab: "files",
			divider: true,
			chatVisible: true,
			composerInView: true,
			railOpen: false,
			sideBySide: true,
		},
	},
	"phone-image-sr": {
		preset: "phone",
		width: 412,
		height: 915,
		capture: "viewport",
		rootClasses: ["sh-has-tabbar"],
		async render(root) {
			document.body.style.padding = "0";
			installHarmonyNative("bottom", { width: "sm", fold: "folded" });
			await mount(
				<ImageLightbox
					items={[{ src: PREVIEW, alt: "preview" }]}
					index={0}
					onClose={() => {}}
					onIndexChange={() => {}}
				/>,
				root,
			);
			await sleep(80);
			document.querySelector<HTMLButtonElement>("[data-image-sr-enhance]")?.click();
			await sleep(80);
		},
		async measure(body) {
			const status = body.querySelector("[data-image-sr-status]");
			const img = body.querySelector<HTMLImageElement>(".tr-img-lb-img");
			return {
				enhance: body.querySelector("[data-image-sr-enhance]") !== null,
				status: status?.querySelector(".tr-img-lb-sr-meta")?.textContent ?? "",
				src: img?.getAttribute("src") ?? "",
				toggle: body.querySelector("[data-image-sr-toggle]") !== null,
				srBelowActions: (() => {
					const actions = body.querySelector<HTMLElement>(".tr-img-lb-actions");
					const chip = body.querySelector<HTMLElement>("[data-image-sr-status]");
					if (!actions || !chip) return false;
					return chip.getBoundingClientRect().top >= actions.getBoundingClientRect().bottom + 4;
				})(),
			};
		},
		expect: {
			enhance: true,
			toggle: true,
			status: "960×640",
			src: ENHANCED,
			srBelowActions: true,
		},
	},
} satisfies Record<string, GuiScenario>;
