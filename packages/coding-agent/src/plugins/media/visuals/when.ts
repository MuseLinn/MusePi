/**
 * When to reach for the `widget` tool — ONE text, two readers.
 *
 * The tool description alone was not enough: asked for a breakdown of lines
 * of code per package, an agent answered with a list and drew the chart only
 * when asked. Interface mockups are named on their own because listing them
 * only as data made a literal model read the rule as "charts only", while a
 * proposed UI change is where a page helps most. The limits matter as much as
 * the cases: a page for two numbers is worse than a sentence.
 *
 * Both the tool description (`visuals/prompt.md`) and the SYSTEM PROMPT
 * (`prompts/system/system-prompt.md`) render this constant. Keeping them on
 * one string is the point — two copies drift, and the one that drifts is the
 * one the model actually reads.
 */

export const WIDGET_RENDER_WHEN =
	"Use `widget` ONLY when the visual appearance or custom interaction itself IS the answer:" +
	" a proposed interface change or layout mockup shown as it would appear, before-and-after visual comparisons," +
	" custom-drawn SVG diagrams/illustrations/mascot graphics, interactive demos/simulators," +
	" or a tailored decision page that needs `awaitAnswer: true` to hold the turn for user input." +
	" For structured data — tables, metric comparisons, shares, trends, timelines, steps, or standard multi-choice decisions — use a ` ```ui ` block in your reply instead." +
	" Do not use it for a few numbers or a short list that reads fine as text, for code, or when the user asked for plain text." +
	" At most one page per answer." +
	" Keep the explanation in the response; never restate what the widget already shows.";
