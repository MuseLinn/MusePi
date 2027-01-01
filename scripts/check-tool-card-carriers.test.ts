import { describe, expect, test } from "bun:test";
import {
	auditRatchet,
	collectCarrierViolations,
	countByFileAndRule,
	type FileRuleCounts,
} from "./check-tool-card-carriers";

describe("check-tool-card-carriers", () => {
	test("passes a clean built-in tool renderer using tv-* parts and dynamic CSS vars / aspectRatio", () => {
		const source = `
			import type { ReactNode } from "react";
			import { Badge, Kv, KvGrid, ResultText } from "../parts";
			import type { ToolRenderer, ToolRenderProps } from "../types";

			// Issue #123 and #abcd in comments must not trigger hardcoded-color.
			function Summary({ args }: ToolRenderProps): ReactNode {
				const issueRef = "#123";
				return (
					<>
						<span className="tv-mono">{String(args.target ?? issueRef)}</span>
						<Badge tone="ok">ok</Badge>
					</>
				);
			}

			function Body({ result }: ToolRenderProps): ReactNode {
				const aspectRatio = "16/9";
				return (
					<div className="tv-cells" style={{ ["--tv-cols" as string]: 2 }}>
						<div className="tr-img-placeholder" style={{ aspectRatio }} />
						<KvGrid>
							<Kv k="status">ready</Kv>
						</KvGrid>
						<ResultText result={result} />
					</div>
				);
			}

			export const sampleRenderer: ToolRenderer = { labelKey: "tools.sample", Summary, Body };
		`;
		const violations = collectCarrierViolations("packages/client-core/src/tool-render/tools/sample.tsx", source);
		expect(violations).toEqual([]);
	});

	test("passes an extension tool-view using .tv-* classes including .tv-out-pre without inline style", () => {
		const source = `
			import type { ReactNode } from "react";
			export function Summary(): ReactNode {
				return <span className="tv-mono">device</span>;
			}
			export function Body(): ReactNode {
				return (
					<div className="tv-list">
						<div className="tv-row">
							<span className="tv-row-key">state</span>
							<span className="tv-row-val">ready</span>
						</div>
						<div className="tv-out">
							<pre className="tv-out-pre">ok</pre>
						</div>
					</div>
				);
			}
			export default { label: "Sample", Summary, Body };
		`;
		const violations = collectCarrierViolations(
			"packages/coding-agent/src/plugins/capabilities/sample/ui/tool-view.tsx",
			source,
		);
		expect(violations).toEqual([]);
	});

	test("flags all 7 architecture and style carrier violations", () => {
		const source = `
			import * as fs from "node:fs";
			import { something } from "@musepi/pi-coding-agent";
			const BAD_HEX = "#ff00aa";

			export function Summary() {
				return <div className="custom-head">bad block in summary</div>;
			}

			export function Body({ result }: { result?: unknown }) {
				void fs;
				void something;
				return (
					<pre style={{ padding: "8px", color: "rgba(255, 0, 0, 0.5)" }}>
						{JSON.stringify(result)}
					</pre>
				);
			}
		`;
		const violations = collectCarrierViolations("packages/client-core/src/tool-render/tools/bad.tsx", source);
		const rules = violations.map(v => v.rule).sort();
		expect(rules).toEqual([
			"hardcoded-color",
			"hardcoded-color",
			"host-boundary-leak",
			"host-boundary-leak",
			"inline-style-chrome",
			"non-canonical-class",
			"raw-json-dump",
			"raw-pre-output",
			"summary-block-element",
		]);
	});

	test("flags raw <pre> with inline style in extension tool-view", () => {
		const source = `
			export function Summary() { return <span>ok</span>; }
			export function Body() {
				return <pre className="tv-out-pre" style={{ padding: 8 }}>raw</pre>;
			}
		`;
		const violations = collectCarrierViolations(
			"packages/coding-agent/src/plugins/capabilities/demo/ui/tool-view.tsx",
			source,
		);
		const rules = violations.map(v => v.rule).sort();
		expect(rules).toEqual(["inline-style-chrome", "raw-pre-output"]);
	});

	test("ratchet audit fails on growth, prevents cross-rule substitution, and reports debt shrink", () => {
		const baseline: FileRuleCounts = {
			"packages/client-core/src/tool-render/tools/a.tsx": {
				"raw-json-dump": 2,
			},
			"packages/client-core/src/tool-render/tools/b.tsx": {
				"raw-pre-output": 1,
			},
		};

		// Same counts: clean pass, zero shrink
		const same = auditRatchet(baseline, baseline);
		expect(same.growth).toEqual([]);
		expect(same.shrinkTotal).toBe(0);
		expect(same.staleEntries).toEqual([]);

		// Debt paid down: a.tsx 2 -> 1, b.tsx cleared completely
		const shrunk = auditRatchet(
			{
				"packages/client-core/src/tool-render/tools/a.tsx": {
					"raw-json-dump": 1,
				},
			},
			baseline,
		);
		expect(shrunk.growth).toEqual([]);
		expect(shrunk.shrinkTotal).toBe(2);
		expect(shrunk.staleEntries).toEqual([
			{ file: "packages/client-core/src/tool-render/tools/b.tsx", rule: "raw-pre-output", allowed: 1 },
		]);

		// Cross-rule substitution: removing 1 raw-json-dump while adding 1 inline-style-chrome MUST fail
		const substituted = auditRatchet(
			{
				"packages/client-core/src/tool-render/tools/a.tsx": {
					"raw-json-dump": 1,
					"inline-style-chrome": 1,
				},
			},
			baseline,
		);
		expect(substituted.growth).toEqual([
			{
				file: "packages/client-core/src/tool-render/tools/a.tsx",
				rule: "inline-style-chrome",
				count: 1,
				allowed: 0,
			},
		]);

		// Helper counts aggregation
		const counts = countByFileAndRule([
			{ file: "z.tsx", line: 1, rule: "raw-json-dump", detail: "a" },
			{ file: "a.tsx", line: 2, rule: "raw-pre-output", detail: "b" },
			{ file: "z.tsx", line: 3, rule: "raw-json-dump", detail: "c" },
		]);
		expect(counts).toEqual({
			"a.tsx": { "raw-pre-output": 1 },
			"z.tsx": { "raw-json-dump": 2 },
		});
	});
});
