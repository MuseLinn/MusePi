/**
 * The chat preset's persona plus its per-turn date line, owned by its own
 * plugin package.
 *
 * The preset declares this package as a composition row; mounting the row is
 * what registers the section. Unmounting the preset (mode switch, disable,
 * session disposal) removes it with the fiber — there is no static fallback in
 * `presets/resolve.ts`, so a disabled row cannot leave the persona behind.
 *
 * `presetOnly` in `package.json` keeps the package out of ambient extension
 * discovery: it is a preset contribution, not something every session should
 * load and then ignore.
 *
 * The date line follows dsh's `chat` preset (its `latest-reminder` row): one
 * `<date>,<weekday>,<location>,<platform>,<language>` line behind every
 * person message, so the model can state the date without a web request.
 * MusePi has no per-message reminder role on the wire, so the line rides a
 * hidden custom message injected on `before_agent_start` — the same batch as
 * the prompt it describes, attributed to the agent, never rendered.
 */
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import persona from "./persona.md" with { type: "text" };

/** Plugin identity in the Cordis runtime. */
export const name = "musepi-preset-chat";

/** No host services required; the contribution is registration-only. */
export const inject = ["systemPrompt"] as const;
export const provide = [] as const;

/** The section this package owns. Exported so callers/tests can see the owner. */
export const chatPersonaSections = [
	{
		name: "mode:chat:persona",
		order: 0,
		text: persona.replace(/\r?\n$/, ""),
	},
] as const;

/** Custom message type of the hidden per-turn date line. */
export const LATEST_REMINDER_MESSAGE_TYPE = "latest-reminder";

/** Friendly platform segment for the reminder line, from the host process. */
const PLATFORM_SEGMENT: Readonly<Record<string, string>> = {
	win32: "Windows",
	darwin: "macOS",
	linux: "Linux",
};

/**
 * Render `<date>,<weekday>,<location>,<platform>,<language>` for one instant
 * in the host locale. The location segment stays empty: the host has no
 * location for the person, and inventing one would put a false fact in front
 * of the model on every turn.
 */
export function renderLatestReminder(now: Date = new Date(), locale?: string): string {
	const resolvedLocale = locale ?? Intl.DateTimeFormat().resolvedOptions().locale;
	const dateParts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit" })
			.formatToParts(now)
			.map(part => [part.type, part.value]),
	);
	const date = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
	const weekday = new Intl.DateTimeFormat(resolvedLocale, { weekday: "long" }).format(now);
	let language = resolvedLocale;
	try {
		// The language's own name, not the region's: en → English, zh → 中文.
		const baseLanguage = new Intl.Locale(resolvedLocale).language;
		language = new Intl.DisplayNames(baseLanguage, { type: "language" }).of(baseLanguage) ?? resolvedLocale;
	} catch {
		// An unparseable locale keeps its raw tag as the language segment.
	}
	const platform = PLATFORM_SEGMENT[process.platform] ?? process.platform;
	return `${date},${weekday},,${platform},${language}`;
}

/** Cordis entry: register the persona section and the per-turn date line. */
export function apply(ctx: PluginAPI): void {
	for (const section of chatPersonaSections) ctx.systemPrompt.section(section);
	// Session-scoped registration must happen at session_start (the session
	// scope opens before it is dispatched); apply is instance setup.
	ctx.on("session_start", () => {
		ctx.session.on("before_agent_start", () => ({
			message: {
				customType: LATEST_REMINDER_MESSAGE_TYPE,
				content: `<system-reminder>\n${renderLatestReminder()}\n</system-reminder>`,
				display: false,
				attribution: "agent" as const,
			},
		}));
	});
}
