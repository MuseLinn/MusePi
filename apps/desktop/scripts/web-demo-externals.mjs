/**
 * Demo-shape plugins for the plugin compiler.
 *
 * The web demo mirrors the production shell, but it never paints a mermaid
 * diagram: the fixture transcript is canned, and the official-mermaid
 * fallback chain (mermaid + elkjs + cytoscape + katex, ~4.6 MiB source per
 * compiled plugin, three plugins) is dead weight for a marketing preview
 * that exists to show the shell. These plugins resolve the two heavy
 * entry points to inert stubs:
 *
 * - `beautiful-mermaid` (the sync renderer behind elkjs): the demo's
 *   transcript renders diagrams through the async path only; the sync
 *   helpers already tolerate an unavailable library ("not usable"
 *   fallback to the async renderer, which is itself stubbed below).
 * - `mermaid` (the official fallback renderer): resolves to a stub whose
 *   `render` throws — `renderMermaidAsyncHtml` catches nothing, but its
 *   callers fall back to the source `<pre>` on failure.
 *
 * Idempotent and safe to apply to production compiles: it is only wired
 * into the web-demo build. The production dist keeps the real renderers.
 */
export function demoExternalPlugins() {
	const stub = (body) => ({
		name: "musepi-demo-externals",
		setup(build) {
			build.onResolve({ filter: /^beautiful-mermaid$/ }, () => ({ path: "beautiful-mermaid", namespace: "demo-stub" }));
			build.onResolve({ filter: /^mermaid$/ }, () => ({ path: "mermaid", namespace: "demo-stub" }));
			build.onLoad({ filter: /.*/, namespace: "demo-stub" }, args => {
				if (args.path === "beautiful-mermaid") {
					return {
						loader: "js",
						contents: [
							"export function renderMermaidSVG() { throw new Error('beautiful-mermaid is stubbed in the web demo'); }",
							"export function renderMermaidASCII() { throw new Error('beautiful-mermaid is stubbed in the web demo'); }",
							"export default { renderMermaidSVG, renderMermaidASCII };",
						].join("\n"),
					};
				}
				return {
					loader: "js",
					contents: [
						"export async function render() { throw new Error('official mermaid is stubbed in the web demo'); }",
						"export function initialize() {}",
						"export default { initialize, render };",
					].join("\n"),
				};
			});
		},
	});
	return [stub()];
}
