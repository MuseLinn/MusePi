import { t } from "@musepi/client-core/src/i18n/index.js";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";

/** Swarm status chip: while a `task` tool is running, a
 * temporary chip sits above the input; clicking opens the frosted floating
 * member grid (avatars + progress) — the portaled menu is passed in. */
export function SwarmChip({
	open,
	onToggle,
	anchorRef,
	menu,
}: {
	open: boolean;
	onToggle(): void;
	anchorRef(el: HTMLElement | null): void;
	menu: ReactNode;
}): ReactNode {
	return (
		<>
			<button
				type="button"
				ref={anchorRef}
				className={`gui-swarm-chip${open ? " gui-swarm-chip--open" : ""}`}
				title={t("tools.swarmMembers")}
				aria-expanded={open}
				onClick={onToggle}
			>
				<span className="gui-swarm-chip-dot" aria-hidden="true" />
				<span className="gui-swarm-chip-label">{t("tools.swarmMembers")}</span>
			</button>
			{menu}
		</>
	);
}

/** Pending-queue toggle chip (TUI /queue parity) — opens the queue panel. */
export function QueueToggleChip({
	open,
	onToggle,
	anchorRef,
	count,
}: {
	open: boolean;
	onToggle(): void;
	anchorRef(el: HTMLElement | null): void;
	count: number;
}): ReactNode {
	return (
		<button
			type="button"
			ref={anchorRef}
			className={`gui-queue-chip${open ? " gui-queue-chip--open" : ""}`}
			aria-expanded={open}
			onClick={onToggle}
		>
			<Icon name="list-unordered" className="h-3 w-3" />
			<span>{t("general.queuedWithCount", { count: String(count) })}</span>
		</button>
	);
}
