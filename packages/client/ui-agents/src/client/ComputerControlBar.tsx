/**
 * 「谁在控制」这一行：状态 + 那个唯一能改变它的动作。
 *
 * 为什么只有**一个**动作按钮：四种状态里每一种都只有一个有意义的下一步
 * （agent 在动 → 接管；你接手 → 交还；等放行 → 让它继续；空闲 → 什么都不用做）。
 * 一次给三个按钮会让人在"停下"和"接管"之间权衡——而这两个回答的是不同问题：
 * 接管是"我来做"，停下是"别做了"。
 *
 * 「停下」始终在场，因为它是唯一一个在任何状态下都说得通的意愿：人都可能
 * 想让这件事别再继续。
 */
import { t } from "@musepi/client-core";
import {
	type ComputerControl,
	canTakeOver,
	controlAction,
	controlStateKey,
} from "@musepi/client-core/src/lib/computer-control";
import type { ReactNode } from "react";

interface ControlBarProps {
	control: ComputerControl;
	busy?: boolean;
	onTakeOver?(): void;
	onHandBack?(): void;
	onContinue?(): void;
	onStop?(): void;
}

export function ControlBar({
	control,
	busy = false,
	onTakeOver,
	onHandBack,
	onContinue,
	onStop,
}: ControlBarProps): ReactNode {
	const action = controlAction(control.state);
	// `waiting` 只在原因明确时才说话：一个不知道在等什么的"等你"没有用。
	const detail =
		control.state === "waiting" && control.waitingFor === "approval" ? t("tools.computerStateWaitingApproval") : null;

	return (
		<div className="cw-control" data-state={control.state}>
			<div className="cw-control-state">
				{/* The dot is the state's only colour. It pulses while the agent
				 * holds the machine, because that is the one state where the
				 * screen behind this bar is actually moving. */}
				<span className="cw-control-dot" aria-hidden="true" />
				<span className="cw-control-label">{t(controlStateKey(control.state))}</span>
				{control.app ? <span className="cw-control-app">{control.app}</span> : null}
			</div>
			<div className="cw-control-actions">
				{action === "takeover" && canTakeOver(control.state) && onTakeOver ? (
					<button
						type="button"
						className="cw-btn cw-btn--primary"
						data-computer-control-action="takeover"
						disabled={busy}
						onClick={onTakeOver}
					>
						{t("tools.computerTakeOver")}
					</button>
				) : action === "handback" && onHandBack ? (
					<button
						type="button"
						className="cw-btn cw-btn--primary"
						data-computer-control-action="handback"
						disabled={busy}
						onClick={onHandBack}
					>
						{t("tools.computerHandBack")}
					</button>
				) : action === "continue" && onContinue ? (
					<button
						type="button"
						className="cw-btn cw-btn--primary"
						data-computer-control-action="continue"
						disabled={busy}
						onClick={onContinue}
					>
						{t("tools.computerLetContinue")}
					</button>
				) : null}
				{onStop ? (
					<button
						type="button"
						className="cw-btn"
						data-computer-control-action="stop"
						disabled={busy}
						onClick={onStop}
					>
						{t("tools.computerStop")}
					</button>
				) : null}
			</div>
			{detail ? <p className="cw-control-detail">{detail}</p> : null}
		</div>
	);
}
