import { describe, expect, it } from "bun:test";
import type { BatchedEvent } from "../../src/daemon/event-batcher";
import { EventService } from "../../src/daemon/services/event-service";

function makeService() {
	const emitted: BatchedEvent[] = [];
	const service = new EventService({
		emitEvent: (_conn, event) => {
			emitted.push(event);
		},
		catchupFrom: () => Promise.resolve({ ok: true }),
	});
	service.subscribe({ id: "c1" });
	return { service, emitted };
}

describe("EventService timestamp-only coalescing", () => {
	it("emits the first bots.activity immediately and collapses a burst into one trailing refresh", async () => {
		const { service, emitted } = makeService();
		service.broadcastBotsActivity();
		service.broadcastBotsActivity();
		service.broadcastBotsActivity();
		expect(emitted).toHaveLength(1);
		expect((emitted[0]?.payload as { type?: string }).type).toBe("bots.activity");
		await Bun.sleep(EventService.COALESCE_MS + 30);
		expect(emitted).toHaveLength(2);
		expect((emitted[1]?.payload as { type?: string }).type).toBe("bots.activity");
	});

	it("does not collapse distinct timestamp-only types into one another", () => {
		const { service, emitted } = makeService();
		service.broadcastBotsActivity();
		service.broadcastCronsChanged();
		service.broadcastModelsChanged();
		expect(emitted.map(event => (event.payload as { type?: string }).type)).toEqual([
			"bots.activity",
			"crons.changed",
			"models.changed",
		]);
	});

	it("leaves payloads that carry more than a timestamp uncoalesced", () => {
		const { service, emitted } = makeService();
		service.broadcastSessionReactionsChanged("s1", "e1", []);
		service.broadcastSessionReactionsChanged("s1", "e2", []);
		expect(emitted).toHaveLength(2);
	});
});
