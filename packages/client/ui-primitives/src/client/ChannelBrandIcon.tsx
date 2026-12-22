import type { ReactNode } from "react";

export interface ChannelBrandIconProps {
	kind: string;
	size?: "sm" | "md";
	className?: string;
}

/**
 * Official-style brand mark badges for IM channels (Feishu, Lark, WeChat,
 * Telegram, Discord, Huawei Today). Uses macOS/iOS squircle geometry with
 * crisp vector brand marks so every channel surface shares one visual language.
 */
export function ChannelBrandIcon({ kind, size = "md", className }: ChannelBrandIconProps): ReactNode {
	const boxClass = size === "sm" ? "h-7 w-7 rounded-[8px]" : "h-[34px] w-[34px] rounded-[10px]";
	const baseClass = `gui-channel-brand-ico gui-channel-brand-ico--${kind} ${boxClass} inline-flex shrink-0 items-center justify-center${className ? ` ${className}` : ""}`;

	switch (kind) {
		case "feishu":
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[20px] w-[20px]" fill="none">
						{/* Official Feishu 3-facet origami swift mark */}
						<path d="M5.2 4.2L14.6 10.6L9.4 13.8L3.4 9.5C2.9 9.1 3.1 8.2 3.7 8.1L5.2 4.2Z" fill="#00D6B9" />
						<path d="M5.2 4.2L20.8 11.7L12.6 15.8L9.4 13.8L14.6 10.6L5.2 4.2Z" fill="#3370FF" />
						<path d="M9.4 13.8L12.6 15.8L7.4 19.8C6.9 20.2 6.2 19.7 6.4 19.1L9.4 13.8Z" fill="#1456F0" />
					</svg>
				</span>
			);
		case "lark":
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[20px] w-[20px]" fill="none">
						{/* Official Lark origami swift mark */}
						<path d="M4.8 4.4L14.2 10.7L9.2 13.9L3.3 9.7C2.8 9.3 3 8.4 3.6 8.3L4.8 4.4Z" fill="#00D6B9" />
						<path d="M4.8 4.4L20.6 11.6L12.5 15.7L9.2 13.9L14.2 10.7L4.8 4.4Z" fill="#00B5E2" />
						<path d="M9.2 13.9L12.5 15.7L7.3 19.8C6.8 20.2 6.1 19.7 6.3 19.1L9.2 13.9Z" fill="#3370FF" />
					</svg>
				</span>
			);
		case "wechat":
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[20px] w-[20px]" fill="none">
						{/* Upper-left primary WeChat bubble */}
						<path
							d="M9.3 4C5.4 4 2.2 6.6 2.2 9.8C2.2 11.7 3.3 13.3 5 14.4L4.3 16.6L6.8 15.3C7.6 15.5 8.4 15.6 9.3 15.6C9.6 15.6 9.9 15.6 10.2 15.5C9.9 14.9 9.8 14.2 9.8 13.5C9.8 10.4 12.6 8 16.2 8C16.3 8 16.4 8 16.5 8C15.9 5.7 12.9 4 9.3 4Z"
							fill="#FFFFFF"
						/>
						<circle cx="6.8" cy="8.7" r="0.95" fill="#07C160" />
						<circle cx="11.6" cy="8.7" r="0.95" fill="#07C160" />
						{/* Lower-right overlapping WeChat bubble */}
						<path
							d="M16.2 9.3C13.1 9.3 10.6 11.4 10.6 14C10.6 16.6 13.1 18.7 16.2 18.7C16.9 18.7 17.6 18.6 18.2 18.4L20.3 19.5L19.7 17.6C21 16.7 21.8 15.4 21.8 14C21.8 11.4 19.3 9.3 16.2 9.3Z"
							fill="#FFFFFF"
						/>
						<circle cx="14.3" cy="13.2" r="0.8" fill="#07C160" />
						<circle cx="18.1" cy="13.2" r="0.8" fill="#07C160" />
					</svg>
				</span>
			);
		case "telegram":
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="none">
						{/* Official Telegram folded paper plane */}
						<path
							d="M20.4 4.8L3.7 11.3C2.9 11.6 2.9 12.7 3.7 13L7.9 14.3L17.4 8.3C17.8 8 18.2 8.5 17.8 8.8L10.1 15.8L9.8 19.8C10.3 19.8 10.5 19.6 10.8 19.3L12.9 17.3L17.2 20.5C18 20.9 18.6 20.7 18.8 19.8L21.6 6.2C21.9 5.1 21.2 4.5 20.4 4.8Z"
							fill="#FFFFFF"
						/>
						<path d="M9.8 19.8L10.1 15.8L17.8 8.8L7.9 14.3L9.8 19.8Z" fill="#D2EBF9" />
						<path d="M9.8 19.8L12.9 17.3L10.1 15.8L9.8 19.8Z" fill="#B5DDF5" />
					</svg>
				</span>
			);
		case "discord":
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="#FFFFFF">
						{/* Official Discord Clyde mark */}
						<path d="M19.27 5.33C17.94 4.71 16.5 4.26 15 4a.09.09 0 0 0-.07.03c-.18.33-.39.76-.53 1.09a16.09 16.09 0 0 0-4.8 0c-.14-.34-.35-.76-.54-1.09-.01-.02-.04-.03-.07-.03-1.5.26-2.93.71-4.27 1.33-.01 0-.02.01-.03.02-2.72 4.07-3.47 8.03-3.1 11.95 0 .02.01.04.03.05 1.8 1.32 3.53 2.12 5.24 2.65.03.01.06 0 .07-.02.4-.55.76-1.13 1.07-1.74.02-.04 0-.08-.04-.09-.57-.22-1.11-.48-1.64-.78-.04-.02-.04-.08-.01-.11.11-.08.22-.17.33-.25.02-.02.05-.02.07-.01 3.44 1.57 7.15 1.57 10.55 0 .02-.01.05-.01.07.01.11.09.22.17.33.26.04.03.04.09-.01.11-.52.31-1.07.56-1.64.78-.04.01-.05.06-.04.09.32.61.68 1.19 1.07 1.74.03.02.06.03.09.02 1.72-.53 3.45-1.33 5.25-2.65.02-.01.03-.03.03-.05.44-4.53-.73-8.46-3.1-11.95-.01-.01-.02-.02-.04-.02ZM8.52 14.91c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.84 2.12-1.89 2.12Zm6.97 0c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.83 2.12-1.89 2.12Z" />
					</svg>
				</span>
			);
		case "huawei-today":
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="#FFFFFF">
						{/* Official-style Huawei 8-petal fan emblem */}
						<path d="M11.6 15.8L9.6 5.2C9.5 4.4 10.4 3.9 11.1 4.4C11.5 4.8 11.8 5.5 11.8 6.4L11.8 15.8H11.6Z" />
						<path d="M12.4 15.8L14.4 5.2C14.5 4.4 13.6 3.9 12.9 4.4C12.5 4.8 12.2 5.5 12.2 6.4L12.2 15.8H12.4Z" />
						<path d="M10.9 16.1L6.1 7.4C5.7 6.7 6.3 5.9 7.1 6.2C7.8 6.4 8.4 7.1 8.8 8L11.2 15.9L10.9 16.1Z" />
						<path d="M13.1 16.1L17.9 7.4C18.3 6.7 17.7 5.9 16.9 6.2C16.2 6.4 15.6 7.1 15.2 8L12.8 15.9L13.1 16.1Z" />
						<path d="M10.2 16.6L3.8 11.1C3.2 10.6 3.6 9.6 4.4 9.7C5.2 9.8 6 10.3 6.7 11.1L10.5 16.3L10.2 16.6Z" />
						<path d="M13.8 16.6L20.2 11.1C20.8 10.6 20.4 9.6 19.6 9.7C18.8 9.8 18 10.3 17.3 11.1L13.5 16.3L13.8 16.6Z" />
						<path d="M9.7 17.4L3.2 15.6C2.5 15.4 2.6 14.3 3.4 14.2C4.2 14.1 5.2 14.3 6.1 14.8L9.9 17L9.7 17.4Z" />
						<path d="M14.3 17.4L20.8 15.6C21.5 15.4 21.4 14.3 20.6 14.2C19.8 14.1 18.8 14.3 17.9 14.8L14.1 17L14.3 17.4Z" />
					</svg>
				</span>
			);
		default:
			return (
				<span className={baseClass} aria-hidden="true">
					<svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="currentColor">
						<path d="M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9Zm0 14a5 5 0 1 1 5-5 5 5 0 0 1-5 5Z" />
					</svg>
				</span>
			);
	}
}
