import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnTracePanel } from "../src/components/transcript/TurnTracePanel";
import type { TurnTrace } from "../src/components/transcript/turn-trace";

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());

const trace = (overrides: Partial<TurnTrace> = {}): TurnTrace => ({
	startedAt: 0,
	endedAt: 10_000,
	steps: [
		{
			id: "m1",
			kind: "model",
			label: "test/model",
			startedAt: 0,
			durationMs: 800,
			status: "ok",
			offsetPct: 0,
			widthPct: 8,
		},
		{
			id: "c1",
			kind: "tool",
			label: "bash",
			detail: "bun test",
			startedAt: 2_000,
			durationMs: 3_000,
			status: "error",
			offsetPct: 20,
			widthPct: 30,
		},
	],
	totals: {
		modelMs: 800,
		toolMs: 3_000,
		timedSteps: 2,
		untimedSteps: 0,
		failed: 1,
		input: 1_500,
		output: 300,
		cached: 0,
		cost: 0.03,
	},
	...overrides,
});

describe("TurnTracePanel", () => {
	it("draws one row per step, each with a magnitude bar", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html.match(/<li class="tr-trace-row[ "]/g)?.length).toBe(2);
		expect(html.match(/class="tr-trace-gauge-fill[ "]/g)?.length).toBe(2);
	});

	it("defaults to a real waterfall timeline positioned by offsetPct and widthPct", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).toContain('data-view="timeline"');
		expect(html).toContain("tr-trace-axis");
		expect(html).toContain("tr-trace-gauge--timeline");
		expect(html).toContain("inset-inline-start:20%");
		expect(html).toContain("width:30%");
		expect(html).toContain("+2.0s");
	});

	it("switches cleanly to duration ranking scaled to the longest step", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} defaultView="ranking" />);
		expect(html).toContain('data-view="ranking"');
		expect(html).toContain("tr-trace-list--ranked");
		expect(html).toContain("width:100%");
		expect(html).toMatch(/width:26\.6/);
		// The 3s tool leads the ranking ahead of the 800ms model step.
		expect(html.indexOf("bun test")).toBeLessThan(html.indexOf("test/model"));
	});

	it("renders a Segmented view switch between timeline and duration ranking", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).toContain("tr-trace-view-switch");
		expect(html).toMatch(/时间轴|Timeline/);
		expect(html).toMatch(/耗时排行|By duration/);
	});

	it("marks a failed step in words, not only in colour", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).toContain('data-status="error"');
		expect(html).toMatch(/失败|failed/);
		expect(html).toContain("tr-trace-gauge-fill--failed");
	});

	it("carries its own visible title, since the dialog shell has none", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).toContain("tr-trace-title-name");
		expect(html).toMatch(/本轮轨迹|This turn/);
	});

	it("leads with the turn total and its split, then tokens and cost", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).toContain("tr-trace-hero-total");
		expect(html).toContain("10.0s");
		expect(html).toContain("tr-trace-split-tools");
		expect(html).toContain("tr-trace-split-model");
		expect(html).toContain("1.5k");
		expect(html).toContain("$0.03");
	});

	it("shows the unattributed remainder only when it is large enough to matter", () => {
		// 10s span, 3s tools + 0.8s model: ~62% is neither, and a bar with a
		// silent gap would look broken rather than informative.
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).toContain("tr-trace-split-rest");
		expect(html).toMatch(/其余|Elsewhere/);

		// A turn that is almost entirely accounted for gets no third legend.
		const tight = trace({
			endedAt: 3_900,
			totals: { ...trace().totals, toolMs: 3_000, modelMs: 800 },
		});
		const tightHtml = renderToStaticMarkup(<TurnTracePanel trace={tight} />);
		expect(tightHtml).not.toContain("tr-trace-split-rest");
	});

	it("names the model once, then says Request while it stays the same", () => {
		const twoRounds = trace({
			steps: [
				{
					id: "m1",
					kind: "model",
					label: "group/a",
					startedAt: 0,
					durationMs: 900,
					status: "ok",
					offsetPct: 0,
					widthPct: 9,
				},
				{
					id: "m2",
					kind: "model",
					label: "group/a",
					startedAt: 1_000,
					durationMs: 800,
					status: "ok",
					offsetPct: 10,
					widthPct: 8,
				},
				{
					id: "m3",
					kind: "model",
					label: "group/b",
					startedAt: 2_000,
					durationMs: 700,
					status: "ok",
					offsetPct: 20,
					widthPct: 7,
				},
			],
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={twoRounds} />);
		expect(html).toContain(">a<");
		expect(html).toMatch(/>Request<|>请求</);
		// The switch to another model IS information, so it is named.
		expect(html).toContain(">b<");
	});

	it("groups a request with the work it set off", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html.match(/<li class="tr-trace-round[ "]/g)?.length).toBe(1);
		expect(html).toContain("tr-trace-tools");
		// The model row leads its round; the tool sits inside it.
		expect(html.indexOf("tr-trace-row--model")).toBeLessThan(
			html.indexOf("tr-trace-row--sub") === -1 ? Infinity : html.indexOf("tr-trace-row--sub"),
		);
	});

	it("lists delegated members under their task call, indented and without a bar", () => {
		const withSubs = trace({
			steps: [
				{
					id: "c1",
					kind: "tool",
					label: "task",
					startedAt: 0,
					durationMs: 5_000,
					status: "ok",
					offsetPct: 0,
					widthPct: 50,
					children: [
						{ id: "m1", label: "reviewer", detail: "审查改动", durationMs: 3_000, status: "ok", tokens: 12_000 },
						{ id: "m2", label: "researcher", durationMs: 2_000, status: "error" },
					],
				},
			],
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={withSubs} />);
		expect(html.match(/tr-trace-row--sub/g)?.length).toBe(2);
		expect(html).toContain("reviewer");
		expect(html).toContain("12k");
		// The failed member is marked in words as well as colour.
		expect(html).toMatch(/failed|失败/);
	});

	it("never shows a bare 0ms total for a turn whose steps were all untimed", () => {
		// "0ms" for the tools column reads as "the tools took no time"; the truth
		// is that nobody recorded it.
		const untimed = trace({
			steps: [
				{ id: "m1", kind: "model", label: "m", startedAt: 0, status: "ok", offsetPct: 0, widthPct: 0.6 },
				{ id: "c1", kind: "tool", label: "bash", startedAt: 0, status: "ok", offsetPct: 0, widthPct: 0.6 },
			],
			totals: { ...trace().totals, toolMs: 0, modelMs: 0, timedSteps: 0, untimedSteps: 2, failed: 0 },
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={untimed} />);
		expect(html).not.toContain(">0ms<");
		expect(html.match(/untimed|未记录/g)?.length).toBeGreaterThanOrEqual(2);
	});

	it("marks a partial total as a floor, not a sum", () => {
		// Two model rounds, one of them untimed: the model column can only be a
		// lower bound, and the "+" says so.
		const partial = trace({
			steps: [
				{
					id: "m1",
					kind: "model",
					label: "m",
					startedAt: 0,
					durationMs: 800,
					status: "ok",
					offsetPct: 0,
					widthPct: 8,
				},
				{ id: "m2", kind: "model", label: "m", startedAt: 900, status: "ok", offsetPct: 9, widthPct: 0.6 },
			],
			totals: { ...trace().totals, toolMs: 0, modelMs: 800, timedSteps: 1, untimedSteps: 1, failed: 0 },
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={partial} />);
		expect(html).toContain("800ms+");
	});

	it("leaves the timed column alone when only the other kind was untimed", () => {
		const mixed = trace({
			steps: [
				{
					id: "m1",
					kind: "model",
					label: "m",
					startedAt: 0,
					durationMs: 800,
					status: "ok",
					offsetPct: 0,
					widthPct: 8,
				},
				{ id: "c1", kind: "tool", label: "bash", startedAt: 0, status: "ok", offsetPct: 0, widthPct: 0.6 },
			],
			totals: { ...trace().totals, toolMs: 0, modelMs: 800, timedSteps: 1, untimedSteps: 1, failed: 0 },
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={mixed} />);
		expect(html).toContain(">800ms<");
		expect(html).toMatch(/>untimed<|>未记录</);
	});

	it("says a step is untimed instead of showing 0", () => {
		const untimed = trace({
			steps: [{ id: "c1", kind: "tool", label: "bash", startedAt: 0, status: "ok", offsetPct: 0, widthPct: 0.6 }],
			totals: { ...trace().totals, toolMs: 0, timedSteps: 0, untimedSteps: 1, failed: 0 },
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={untimed} />);
		expect(html).toMatch(/未记录|untimed/);
		expect(html).toContain("tr-trace-note");
	});

	it("omits the untimed note when everything was timed", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		// The failure note shares the class, so assert the untimed wording.
		expect(html).not.toMatch(/未记录耗时|Untimed steps/);
	});
});

describe("TurnTracePanel — a live turn", () => {
	// A trace opened while the agent is still working must not pass a moving
	// total off as the final one, and must show the running call.
	it("marks the total as in progress and shows the running step", () => {
		const live = trace({
			live: true,
			steps: [
				...trace().steps,
				{
					id: "c2",
					kind: "tool",
					label: "bash",
					detail: "bun test",
					startedAt: 8_000,
					durationMs: 60_000,
					status: "ok",
					running: true,
					offsetPct: 80,
					widthPct: 20,
				},
			],
			totals: { ...trace().totals, toolMs: 63_000, timedSteps: 3 },
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={live} />);
		expect(html).toContain("tr-trace-live");
		expect(html).toMatch(/进行中|in progress/);
		expect(html).toContain('data-running="true"');
		expect(html).toContain("bun test");
	});

	it("a settled turn carries no live marker", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html).not.toContain("tr-trace-live");
		expect(html).not.toContain('data-running="true"');
	});
});

describe("TurnTracePanel — W466 formal dialog body", () => {
	it("renders a header with visible title and an optional close button", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} onClose={() => {}} />);
		expect(html).toContain("tr-trace-head");
		expect(html).toContain("tr-trace-title-icon");
		expect(html).toContain("tr-trace-title-name");
		expect(html).toContain("tr-trace-close");
		expect(html).toMatch(/关闭|Close/);
		// Presentational-only hosts (no onClose) keep the header without a close.
		const bare = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(bare).not.toContain("tr-trace-close");
	});

	it("puts six labelled statistics cells above the scroller, with an error alarm only when non-zero", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html.match(/class="tr-trace-stat[ "]/g)?.length).toBe(6);
		expect(html).toContain('data-tone="danger"');
		expect(html).toContain("tr-trace-stat--danger");
		// The 800ms + 3s fixture: 1 model step, 1 tool call, 1 failed step.
		expect(html).toContain(">AI steps</span>");
		expect(html).toContain(">Tool calls</span>");
		expect(html).toContain(">Errors</span>");
		expect(html).toContain(">1</span>");
		// Clean fixture has no danger cell.
		const clean = trace({
			steps: trace().steps.map(step => (step.status === "error" ? { ...step, status: "ok" } : step)),
			totals: { ...trace().totals, failed: 0 },
		});
		const cleanHtml = renderToStaticMarkup(<TurnTracePanel trace={clean} />);
		expect(cleanHtml).not.toContain("tr-trace-stat--danger");
		expect(cleanHtml).not.toContain('data-tone="danger"');
	});

	it("has one bounded, focusable scroll region and a footer with no hard-clipped rounds", () => {
		const html = renderToStaticMarkup(<TurnTracePanel trace={trace()} />);
		expect(html.match(/class="tr-trace-scroll"/g)?.length).toBe(1);
		expect(html).toContain('role="region"');
		expect(html).toContain('tabindex="0"');
		expect(html).toContain('class="tr-trace-scroll-inner"');
		expect(html).toContain("tr-trace-list");
		expect(html).toContain("tr-trace-foot");
	});

	it("keeps failure and in-progress steps readable by word + icon, not colour alone", () => {
		const live = trace({
			steps: [
				...trace().steps,
				{
					id: "c2",
					kind: "tool",
					label: "bash",
					detail: "bun test",
					startedAt: 8_000,
					durationMs: 60_000,
					status: "ok",
					running: true,
					offsetPct: 80,
					widthPct: 20,
				},
			],
		});
		const html = renderToStaticMarkup(<TurnTracePanel trace={live} />);
		expect(html).toContain("tr-trace-failed");
		expect(html).toContain("tr-trace-running");
		expect(html).toMatch(/失败|failed/);
		expect(html).toMatch(/进行中|in progress/);
		// The failed row also gets a semantic data-status hook for the danger tint.
		expect(html).toContain('data-status="error"');
	});
});
