import { describe, expect, test } from "bun:test";
import type { HelperCardPayload } from "@musepi/pi-wire";
import {
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "../../task/types";
import { EventBus } from "../../utils/event-bus";
import { emitBotHelperSubagentTelemetry } from "./subagent-bridge";

function sampleCard(overrides: Partial<HelperCardPayload> = {}): HelperCardPayload {
	return {
		helperId: "helper-1",
		name: "Research API",
		task: "Inspect endpoint schema",
		status: "running",
		...overrides,
	};
}

describe("bots/helpers/subagent-bridge", () => {
	test("projects helper-started, helper-updated, and helper-completed onto L0 subagent channels", () => {
		const bus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		const progresses: SubagentProgressPayload[] = [];
		bus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, payload => lifecycles.push(payload as SubagentLifecyclePayload));
		bus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, payload => progresses.push(payload as SubagentProgressPayload));

		emitBotHelperSubagentTelemetry(bus, "sess-bot-1", "helper-started", sampleCard(), 1000);
		emitBotHelperSubagentTelemetry(
			bus,
			"sess-bot-1",
			"helper-updated",
			sampleCard({ progress: "Reading OpenAPI spec" }),
			2000,
		);
		emitBotHelperSubagentTelemetry(
			bus,
			"sess-bot-1",
			"helper-completed",
			sampleCard({ status: "completed", result: "Done" }),
			3000,
		);

		expect(lifecycles).toHaveLength(2);
		expect(lifecycles[0]).toMatchObject({
			id: "helper-1",
			agent: "bot-helper",
			status: "started",
			sessionId: "sess-bot-1",
			detached: true,
		});
		expect(lifecycles[1]).toMatchObject({
			id: "helper-1",
			status: "completed",
			sessionId: "sess-bot-1",
		});

		expect(progresses).toHaveLength(3);
		expect(progresses[1]?.progress.lastIntent).toBe("Reading OpenAPI spec");
		expect(progresses[1]?.progress.durationMs).toBe(1000);
		expect(progresses[2]?.progress.status).toBe("completed");
		expect(progresses[2]?.progress.durationMs).toBe(2000);
		expect(progresses[2]?.progress.requests).toBe(0);
		expect(progresses[2]?.progress.cost).toBe(0);
	});

	test("maps stopped and failed helper statuses to aborted and failed L0 lifecycle events", () => {
		const bus = new EventBus();
		const lifecycles: SubagentLifecyclePayload[] = [];
		bus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, payload => lifecycles.push(payload as SubagentLifecyclePayload));

		emitBotHelperSubagentTelemetry(bus, "sess-1", "helper-completed", sampleCard({ status: "stopped" }), 4000);
		emitBotHelperSubagentTelemetry(
			bus,
			"sess-1",
			"helper-completed",
			sampleCard({ helperId: "helper-2", status: "failed" }),
			5000,
		);

		expect(lifecycles.map(item => item.status)).toEqual(["aborted", "failed"]);
	});
});
