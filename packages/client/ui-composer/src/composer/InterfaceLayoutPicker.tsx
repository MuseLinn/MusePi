import { useLocale } from "@musepi/client-core";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import {
	INTERFACE_LAYOUT_CHANGED_EVENT,
	type InterfaceLayout,
	readInterfaceLayout,
	setInterfaceLayout,
} from "@musepi/client-core/src/lib/interface-layout";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { Briefcase, Hammer } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

interface LayoutOption {
	id: InterfaceLayout;
	icon: typeof Briefcase;
	titleZh: string;
	titleEn: string;
	descZh: string;
	descEn: string;
}

const OPTIONS: readonly LayoutOption[] = [
	{
		id: "knowledge",
		icon: Briefcase,
		titleZh: "知识工作",
		titleEn: "Knowledge Work",
		descZh: "适用于研究、写作和日常任务的简洁界面。",
		descEn: "A calmer interface focused on research, writing, and everyday tasks.",
	},
	{
		id: "engineering",
		icon: Hammer,
		titleZh: "软件工程",
		titleEn: "Software Engineering",
		descZh: "提供编程、开发工具和智能体管理的完整界面。",
		descEn: "The full interface with coding, dev tools, and agent management.",
	},
];

function LayoutChoiceCard({
	option,
	selected,
	compact,
	isZh,
	onSelect,
}: {
	option: LayoutOption;
	selected: boolean;
	compact: boolean;
	isZh: boolean;
	onSelect(): void;
}): ReactNode {
	const IconComp = option.icon;
	const ref = useRef<HTMLButtonElement | null>(null);
	usePointerLight(ref, { glowSize: 200, nearDistance: 130, restingOpacity: 0 });
	return (
		<button
			ref={ref}
			type="button"
			role="radio"
			aria-checked={selected}
			data-layout-choice={option.id}
			className={`gui-layout-card gui-edge-glow${selected ? " gui-layout-card--active" : ""}${compact ? " gui-layout-card--compact" : ""}`}
			onClick={() => {
				tapFeedback();
				onSelect();
			}}
		>
			<span className="gui-layout-card__icon" aria-hidden="true">
				<IconComp size={compact ? 16 : 18} strokeWidth={1.8} />
			</span>
			<span className="gui-layout-card__title">{isZh ? option.titleZh : option.titleEn}</span>
			<span className="gui-layout-card__desc">{isZh ? option.descZh : option.descEn}</span>
		</button>
	);
}

/**
 * Shared two-card interface layout picker (`知识工作` / `软件工程`), used in
 * both Settings → General and the interactive onboarding flow.
 */
export function InterfaceLayoutPicker({
	compact = false,
	onChange,
}: {
	compact?: boolean;
	onChange?(layout: InterfaceLayout): void;
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [layout, setLayout] = useState<InterfaceLayout>(readInterfaceLayout);

	useEffect(() => {
		const sync = (): void => setLayout(readInterfaceLayout());
		window.addEventListener(INTERFACE_LAYOUT_CHANGED_EVENT, sync);
		return () => window.removeEventListener(INTERFACE_LAYOUT_CHANGED_EVENT, sync);
	}, []);

	const pick = (next: InterfaceLayout): void => {
		setLayout(next);
		setInterfaceLayout(next);
		onChange?.(next);
	};

	return (
		<div
			className={`gui-layout-grid${compact ? " gui-layout-grid--compact" : ""}`}
			role="radiogroup"
			aria-label={isZh ? "界面布局" : "Interface layout"}
		>
			{OPTIONS.map(option => (
				<LayoutChoiceCard
					key={option.id}
					option={option}
					selected={layout === option.id}
					compact={compact}
					isZh={isZh}
					onSelect={() => pick(option.id)}
				/>
			))}
		</div>
	);
}
