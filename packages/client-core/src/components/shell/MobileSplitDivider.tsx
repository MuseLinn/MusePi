import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useRef } from "react";
import { t } from "../../i18n/index.js";
import {
	clampMobileSplitRatio,
	MOBILE_SPLIT_RATIO_DEFAULT,
	snapMobileSplitRatio,
	storeMobileSplitRatio,
} from "../../lib/mobile-split-ratio";

export function MobileSplitDivider({
	ratio,
	onRatioChange,
}: {
	ratio: number;
	onRatioChange(next: number): void;
}): ReactNode {
	const dragRef = useRef<{ startX: number; startRatio: number; width: number } | null>(null);

	const apply = useCallback(
		(next: number, snap: boolean, width: number): void => {
			const value = snap ? snapMobileSplitRatio(next, width) : clampMobileSplitRatio(next);
			onRatioChange(value);
			if (snap) storeMobileSplitRatio(value);
		},
		[onRatioChange],
	);

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
		const host = event.currentTarget.parentElement;
		if (!host) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		dragRef.current = {
			startX: event.clientX,
			startRatio: ratio,
			width: host.getBoundingClientRect().width,
		};
	};

	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
		const drag = dragRef.current;
		if (!drag || drag.width <= 0) return;
		const delta = (event.clientX - drag.startX) / drag.width;
		apply(drag.startRatio + delta, false, drag.width);
	};

	const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
		const drag = dragRef.current;
		dragRef.current = null;
		if (!drag) return;
		const delta = (event.clientX - drag.startX) / Math.max(1, drag.width);
		apply(drag.startRatio + delta, true, drag.width);
	};

	return (
		<div
			className="mi-split-divider"
			data-inspector-split-divider=""
			role="separator"
			aria-orientation="vertical"
			aria-label={t("shell.inspectorSplitDivider")}
			aria-valuemin={33}
			aria-valuemax={67}
			aria-valuenow={Math.round(ratio * 100)}
			tabIndex={0}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={endDrag}
			onPointerCancel={endDrag}
			onDoubleClick={() => {
				onRatioChange(MOBILE_SPLIT_RATIO_DEFAULT);
				storeMobileSplitRatio(MOBILE_SPLIT_RATIO_DEFAULT);
			}}
			onKeyDown={event => {
				const step = event.shiftKey ? 0.1 : 0.02;
				if (event.key === "ArrowLeft") {
					event.preventDefault();
					apply(ratio - step, true, 1000);
				} else if (event.key === "ArrowRight") {
					event.preventDefault();
					apply(ratio + step, true, 1000);
				} else if (event.key === "Home") {
					event.preventDefault();
					apply(1 / 3, true, 1000);
				} else if (event.key === "End") {
					event.preventDefault();
					apply(2 / 3, true, 1000);
				}
			}}
		/>
	);
}
