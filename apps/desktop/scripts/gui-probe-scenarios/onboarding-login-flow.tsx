/**
 * First-run wizard → 连接模型 → OpenCode Go 登录: the inline login panel.
 *
 * This surface carried its own drifted copy of the login state machine
 * (progress events erased url/instructions/userCode, no device-code chip).
 * It now consumes the shared useProviderLogin hook — this scenario pins the
 * parity: pre-auth spinner (no blank panel), then back-to-back
 * auth+progress envelopes land the URL row, device-code chip and
 * instructions together in the same tick.
 */
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, sleep } from "../gui-probe-helpers";

type Listener = (event: never) => void;
const listeners = new Set<Listener>();
let loginCalls = 0;
let rejectLogin: ((error: Error) => void) | null = null;
let reachedProviderStep = false;
let preAuthSpinner = false;
let chipPresent = false;
let urlPresent = false;
let instructionsPresent = false;

function emit(kind: string, payload: unknown): void {
	for (const cb of listeners) cb({ kind, payload } as never);
}

const rpc = {
	request: async (method: string) => {
		switch (method) {
			case "providers.list":
				return {
					oauth: [
						{ id: "opencode-go", name: "OpenCode Go", available: true, loginKind: "oauth", loggedIn: false },
					],
					api: [],
				};
			case "providers.login":
				loginCalls++;
				return await new Promise<never>((_resolve, reject) => {
					rejectLogin = reject;
				});
			case "providers.loginCancel":
				rejectLogin?.(new Error("Login cancelled"));
				rejectLogin = null;
				return { ok: true };
			case "providers.loginInput":
				return { ok: true };
			case "providers.credentials":
				return [];
			case "settings.get":
				return {};
			case "models.listCustom":
				return { providers: {} };
			default:
				return null;
		}
	},
	addEventListener: (cb: Listener) => {
		listeners.add(cb);
		return () => {
			listeners.delete(cb);
		};
	},
} as never;

export default {
	"onboarding-login-flow": {
		capture: "viewport",
		async render(root) {
			loginCalls = 0;
			rejectLogin = null;
			listeners.clear();
			reachedProviderStep = false;
			preAuthSpinner = false;
			chipPresent = false;
			urlPresent = false;
			instructionsPresent = false;
			await mount(<OnboardingOverlay rpc={rpc} />, root);
			await sleep(600);

			await clickText(document.body, "button", "下一步");
			await sleep(700);
			reachedProviderStep = document.body.textContent?.includes("OpenCode Go") ?? false;

			const loginBtn = [...document.querySelectorAll<HTMLElement>("button")].find(b =>
				(b.textContent ?? "").trim().startsWith("登录"),
			);
			loginBtn?.click();
			await sleep(350);
			preAuthSpinner = document.querySelector(".gui-obo-login .gui-flow-spinner") !== null;

			emit("provider-auth", {
				providerId: "opencode-go",
				url: "https://opencode.ai/console/device?user_code=ABCD-EFGH",
				userCode: "ABCD-EFGH",
				instructions:
					"Open this URL, confirm the code ABCD-EFGH matches, and pick the workspace to sign in to.",
			});
			emit("provider-progress", {
				providerId: "opencode-go",
				message: "Waiting for OpenCode Console approval...",
			});
			await sleep(500);

			chipPresent = (document.querySelector(".gui-obo-login .gui-device-code")?.textContent ?? "").includes(
				"ABCD-EFGH",
			);
			urlPresent = document.querySelector(".gui-obo-login-url") !== null;
			instructionsPresent = (document.querySelector(".gui-obo-login")?.textContent ?? "").includes(
				"confirm the code ABCD-EFGH",
			);
		},
		measure() {
			return {
				reachedProviderStep,
				preAuthSpinner,
				loginCalls,
				chipPresent,
				urlPresent,
				instructionsPresent,
			};
		},
		expect: {
			reachedProviderStep: true,
			loginCalls: 1,
			// Panel is never blank: spinner from the click, then the auth
			// envelope lands URL + code chip + instructions together.
			preAuthSpinner: true,
			chipPresent: true,
			urlPresent: true,
			instructionsPresent: true,
		},
	},
} satisfies Record<string, GuiScenario>;
