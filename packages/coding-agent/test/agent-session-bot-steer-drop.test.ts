/**
 * Contract (W340 D6): a deliberate user stop drops queued BOT steers so
 * the stranded drain cannot auto-resume them into the next turn, leaving
 * a visible trace entry; bot follow-ups and real user steers stay queued
 * untouched. Internal (non-user) aborts do not drop.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Agent } from "@musepi/pi-agent-core";
import { createMockModel } from "@musepi/pi-ai/providers/mock";
import { getBundledModel } from "@musepi/pi-catalog/models";
import { ModelRegistry } from "@musepi/pi-coding-agent/config/model-registry";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { AgentSession } from "@musepi/pi-coding-agent/session/agent-session";
import { AuthStorage } from "@musepi/pi-coding-agent/session/auth-storage";
import { USER_INTERRUPT_LABEL } from "@musepi/pi-coding-agent/session/messages";
import { SessionManager } from "@musepi/pi-coding-agent/session/session-manager";
import { Snowflake, TempDir } from "@musepi/pi-utils";

let tempDir: TempDir;
let authStorages: AuthStorage[] = [];
let session: AgentSession | undefined;

beforeEach(async () => {
	tempDir = await TempDir.create("bot-steer-drop-");
	authStorages = [];
});

afterEach(async () => {
	try {
		await session?.dispose();
	} finally {
		session = undefined;
		for (const authStorage of authStorages.splice(0)) authStorage.close();
		await Bun.sleep(0);
		await tempDir?.remove();
	}
});

async function createParkedSession() {
	const started = Promise.withResolvers<void>();
	const model = getBundledModel("anthropic", "claude-sonnet-4-5")!;
	const mock = createMockModel({
		responses: [
			() => {
				started.resolve();
				return { content: ["working"], delayMs: 60_000 };
			},
			{ content: ["resumed"] },
		],
	});
	const agent = new Agent({
		getApiKey: () => "test-key",
		initialState: { model, systemPrompt: ["Test"], tools: [] },
		streamFn: mock.stream,
	});
	const sessionManager = SessionManager.inMemory();
	const settings = Settings.isolated({ "compaction.enabled": false });
	const authStorage = await AuthStorage.create(tempDir.join(`auth-${Snowflake.next()}.db`));
	authStorages.push(authStorage);
	authStorage.setRuntimeApiKey("anthropic", "test-key");
	const modelRegistry = new ModelRegistry(authStorage, tempDir.join("models.yml"));
	session = new AgentSession({ agent, sessionManager, settings, modelRegistry });
	return { session, sessionManager, streamStarted: started.promise };
}

function entryCustomTypes(sessionManager: SessionManager): string[] {
	return sessionManager.getEntries().flatMap(entry => (entry.type === "custom_message" ? [entry.customType] : []));
}

function userTexts(sessionManager: SessionManager): string {
	return sessionManager
		.getEntries()
		.flatMap(entry => {
			const record = entry as unknown as { type?: string; message?: { role?: string; content?: unknown } };
			return record.type === "message" && record.message?.role === "user"
				? [JSON.stringify(record.message.content ?? "")]
				: [];
		})
		.join(" ");
}

describe("bot steer drop on user stop (W340 D6)", () => {
	it("drops a queued bot steer with a trace; bot follow-up and user steer survive", async () => {
		const { session: s, sessionManager, streamStarted } = await createParkedSession();
		const turn = s.prompt("start the long task");
		await streamStarted;
		await s.sendUserMessage("[Hagen] redirect please", {
			deliverAs: "steer",
			displayContext: { kind: "bot-message", fromBotId: "hagen", fromName: "Hagen" } as never,
		});
		await s.sendUserMessage("[Hagen] queued work", {
			deliverAs: "followUp",
			displayContext: { kind: "bot-message", fromBotId: "hagen", fromName: "Hagen" } as never,
		});
		await s.sendUserMessage("my own steer", { deliverAs: "steer" });
		expect(s.getQueuedMessages().steering).toContain("[Hagen] redirect please");
		expect(s.getQueuedMessages().followUp).toContain("[Hagen] queued work");

		await s.abort({ reason: USER_INTERRUPT_LABEL });
		await turn.catch(() => {});
		await Bun.sleep(50);

		const queued = s.getQueuedMessages();
		expect(queued.steering).not.toContain("[Hagen] redirect please");
		expect(entryCustomTypes(sessionManager)).toContain("bot-steer-dropped");
		// The real user steer was NOT dropped by this path: the stranded
		// drain may have resumed it into a turn — either way its text is in
		// the transcript (consumed) or still queued, never vanished.
		const texts = userTexts(sessionManager);
		expect(queued.steering.includes("my own steer") || texts.includes("my own steer")).toBe(true);
		// Bot follow-up likewise survives (queued or resumed into transcript —
		// never dropped by the steer path).
		expect(queued.followUp.includes("[Hagen] queued work") || texts.includes("queued work")).toBe(true);
	});

	it("a non-user abort keeps the bot steer (no drop trace)", async () => {
		const { session: s, sessionManager, streamStarted } = await createParkedSession();
		const turn = s.prompt("start the long task");
		await streamStarted;
		await s.sendUserMessage("[Hagen] redirect please", {
			deliverAs: "steer",
			displayContext: { kind: "bot-message", fromBotId: "hagen", fromName: "Hagen" } as never,
		});
		await s.abort();
		await turn.catch(() => {});
		await Bun.sleep(50);
		expect(entryCustomTypes(sessionManager)).not.toContain("bot-steer-dropped");
		// The steer either resumed into a turn (transcript) or is still
		// queued — both mean the internal abort did not drop it.
		const queued = s.getQueuedMessages();
		const texts = userTexts(sessionManager);
		expect(queued.steering.includes("[Hagen] redirect please") || texts.includes("redirect please")).toBe(true);
	});
});
