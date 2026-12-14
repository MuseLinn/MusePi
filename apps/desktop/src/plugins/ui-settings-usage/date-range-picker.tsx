/**
 * Self-drawn calendar range picker for the usage page's custom span.
 *
 * Replaces the native `<input type="date">` pair (system chrome, off-theme)
 * with a glass floating calendar on the shared useFloatingMenu layer:
 * two months side by side, prev/next navigation, day cells as real
 * buttons (keyboard reachable), future dates disabled (today is the cap,
 * matching the old inputs' `max`), Escape/outside-click dismissal from
 * the floating layer itself.
 *
 * Value semantics are the page's day keys (`yyyy-mm-dd`, local): the first
 * click arms a pending start, the second completes the span (an earlier
 * second click swaps, so from <= to by construction — the page's
 * isValidCustomSpan gate stays the last line of defence and invalid spans
 * never reach the ledger request).
 */
import { t } from "@musepi/client-core";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

function keyOfLocal(date: Date): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

function parseKey(key: string): Date | null {
	if (!DAY_KEY.test(key)) return null;
	const [y, m, d] = key.split("-").map(Number);
	const date = new Date(y!, (m ?? 1) - 1, d ?? 1);
	return keyOfLocal(date) === key ? date : null;
}

function monthStart(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, delta: number): Date {
	return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

/** Monday-first weekday header labels from a known Monday (2024-01-01). */
function weekdayLabels(): string[] {
	const fmt = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
	return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i)));
}

export function UsageDateRangePicker({
	from,
	to,
	disabled = false,
	onChange,
}: {
	from: string;
	to: string;
	disabled?: boolean;
	onChange(from: string, to: string): void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [pendingFrom, setPendingFrom] = useState<string | null>(null);
	const today = useMemo(() => keyOfLocal(new Date()), []);
	const currentMonth = useMemo(() => monthStart(new Date()), []);
	// The visible pair opens on the span's start month (or this month),
	// shifted back one when that would strand a fully-future second month.
	const [viewMonth, setViewMonth] = useState<Date>(() => {
		const fromDate = parseKey(from);
		const anchor = fromDate ? monthStart(fromDate) : currentMonth;
		return anchor >= currentMonth ? addMonths(currentMonth, -1) : anchor;
	});
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen, { align: "left" });
	const weekdays = useMemo(weekdayLabels, []);
	const monthTitle = (m: Date): string =>
		new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(m);
	const dayLabel = (date: Date): string =>
		new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(
			date,
		);

	const start = pendingFrom ?? from;
	const end = pendingFrom ? (to >= pendingFrom ? to : pendingFrom) : to;
	const canNext = addMonths(viewMonth, 1) < currentMonth;

	const pickDay = (key: string): void => {
		if (key > today) return;
		if (!pendingFrom) {
			setPendingFrom(key);
			return;
		}
		const [f, tt] = pendingFrom <= key ? [pendingFrom, key] : [key, pendingFrom];
		onChange(f, tt);
		setPendingFrom(null);
		setOpen(false);
	};

	const renderMonth = (month: Date): ReactNode => {
		const year = month.getFullYear();
		const monthIdx = month.getMonth();
		const first = new Date(year, monthIdx, 1);
		const lead = (first.getDay() + 6) % 7; // Monday-first offset
		const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
		const cells: ReactNode[] = [];
		for (let i = 0; i < lead; i++)
			cells.push(<span key={`x${i}`} className="gui-usage-cal-blank" aria-hidden="true" />);
		for (let day = 1; day <= daysInMonth; day++) {
			const date = new Date(year, monthIdx, day);
			const key = keyOfLocal(date);
			const future = key > today;
			const inRange = DAY_KEY.test(start) && DAY_KEY.test(end) && key >= start && key <= end;
			const endpoint = key === start || key === end;
			const cls = [
				"gui-usage-cal-day",
				inRange ? "gui-usage-cal-day--in-range" : "",
				endpoint ? "gui-usage-cal-day--endpoint" : "",
				key === today ? "gui-usage-cal-day--today" : "",
			]
				.filter(Boolean)
				.join(" ");
			cells.push(
				<button
					key={key}
					type="button"
					className={cls}
					data-day-key={key}
					disabled={future}
					aria-label={dayLabel(date)}
					{...(endpoint ? { "aria-pressed": true } : {})}
					onClick={() => pickDay(key)}
				>
					{day}
				</button>,
			);
		}
		return (
			<div className="gui-usage-cal-month">
				<div className="gui-usage-cal-title">{monthTitle(month)}</div>
				<div className="gui-usage-cal-week" aria-hidden="true">
					{weekdays.map((w, i) => (
						<span key={i}>{w}</span>
					))}
				</div>
				<div className="gui-usage-cal-grid">{cells}</div>
			</div>
		);
	};

	return (
		<span className="gui-usage-cal-anchor" ref={anchorRef}>
			<button
				type="button"
				className="gui-usage-cal-trigger"
				disabled={disabled}
				aria-label={t("settings.usageRangeCustom")}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => {
					setPendingFrom(null);
					setOpen(v => !v);
				}}
			>
				{from || "—"}
			</button>
			<span aria-hidden="true">–</span>
			<button
				type="button"
				className="gui-usage-cal-trigger"
				disabled={disabled}
				aria-label={t("settings.usageRangeCustom")}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => {
					setPendingFrom(null);
					setOpen(v => !v);
				}}
			>
				{to || "—"}
			</button>
			{renderMenu(
				<div
					className="gui-usage-cal"
					role="dialog"
					aria-label={t("settings.usageRangeCustom")}
					onKeyDown={event => {
						if (event.key === "Escape") {
							setPendingFrom(null);
							setOpen(false);
						}
					}}
				>
					<div className="gui-usage-cal-nav">
						<button
							type="button"
							className="gui-usage-cal-navbtn"
							aria-label={t("settings.previousMonth")}
							onClick={() => setViewMonth(m => addMonths(m, -1))}
						>
							<ChevronLeft size={15} aria-hidden="true" />
						</button>
						<button
							type="button"
							className="gui-usage-cal-navbtn"
							disabled={!canNext}
							aria-label={t("settings.nextMonth")}
							onClick={() => setViewMonth(m => addMonths(m, 1))}
						>
							<ChevronRight size={15} aria-hidden="true" />
						</button>
					</div>
					<div className="gui-usage-cal-months">
						{renderMonth(viewMonth)}
						{renderMonth(addMonths(viewMonth, 1))}
					</div>
				</div>,
			)}
		</span>
	);
}
