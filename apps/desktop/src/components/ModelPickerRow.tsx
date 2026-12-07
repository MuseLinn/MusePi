import { t } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import type { RpcClient } from "@musepi/client-core";
import { dispatchSettingsChanged } from "@musepi/client-ui-settings-form";
import { GuiSelect, type SelectOption } from "@musepi/client-ui-primitives";
import type { SchemaItem } from "@musepi/client-ui-settings-form";

/**
 * 一个"用哪个模型"的设置行：空值跟随各自的默认链，也可以指名一个角色或
 * 具体模型。
 *
 * 为什么这不是 schema 渲染器的一个分支：它的选项是**运行期**才知道的
 * （角色表 + 已登录的 catalog），而 `settingsControl` 里的 `text` 分支只会
 * 给一个自由文本框——让用户手打 `provider/id` 就是在赌他记得拼写。
 *
 * 三条纪律，都是子代理那行先立的（第二次出现时才提取，不是第四次）：
 *
 * 1. **空值有名字。** `followLabel` 说明"不填"到底跟的是哪条链；一句"跟随默认"
 *    在三个不同的设置里表示三种不同的回退，所以由调用方给。
 * 2. **已存的值永远可选。** 手写的 pattern、已下线的 provider、被删掉的角色
 *    都不会让这一行显示成"没选"——那是在报一个用户没做过的错。
 * 3. **失败回滚。** 写失败就退回上一个值并把原因显示出来，不静默吞掉：一个
 *    看起来已保存其实没保存的设置，比一个报错的设置更糟。
 *
 * label 与描述读 daemon schema（`settings.schema`）而不是在这里再写一份——
 * TUI 面板与 GUI 面板必须说同一句话。
 */
export interface ModelPickerRowProps {
	rpc: RpcClient | null;
	/** 设置键，例如 `session.summary.model`。 */
	settingKey: string;
	/** `settings.schema` 里的 tab，用来取回这一行的 label 与描述。 */
	schemaTab: string;
	/** 空值的选项文案：说明"不填"跟的是哪条链。 */
	followLabel: string;
}

interface CatalogModel {
	id: string;
	provider?: string;
}

export function ModelPickerRow({ rpc, settingKey, schemaTab, followLabel }: ModelPickerRowProps): ReactNode {
	const [value, setValue] = useState("");
	const [roles, setRoles] = useState<string[]>([]);
	const [models, setModels] = useState<CatalogModel[]>([]);
	const [item, setItem] = useState<SchemaItem | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", { keys: [settingKey, "knownRoleIds"] })
			.then(res => {
				if (!alive) return;
				const stored = res?.[settingKey];
				setValue(typeof stored === "string" ? stored : "");
				const known = res?.knownRoleIds;
				setRoles(Array.isArray(known) ? known.filter((role): role is string => typeof role === "string") : []);
			})
			.catch(() => {});
		void rpc
			.request<CatalogModel[]>("models.listAvailable")
			.then(list => {
				if (alive) setModels(list ?? []);
			})
			.catch(() => {});
		void rpc
			.request<Record<string, SchemaItem[]>>("settings.schema", { tabs: [schemaTab] })
			.then(res => {
				const found = (res[schemaTab] ?? []).find(entry => entry.key === settingKey);
				if (alive && found) setItem(found);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, settingKey, schemaTab]);

	const commit = (next: string): void => {
		if (!rpc || next === value) return;
		const previous = value;
		setValue(next);
		void rpc
			.request("settings.set", { key: settingKey, value: next })
			.then(() => {
				dispatchSettingsChanged(settingKey);
				setError(null);
			})
			.catch(err => {
				setValue(previous);
				setError(err instanceof Error ? err.message : String(err));
			});
	};

	const label = item?.ui?.label;
	if (!item || !label) return null;

	const options: SelectOption<string>[] = [{ value: "", label: followLabel }];
	const seen = new Set([""]);
	const add = (ref: string): void => {
		if (seen.has(ref)) return;
		seen.add(ref);
		options.push({ value: ref, label: ref });
	};
	for (const role of roles) add(`@${role}`);
	for (const model of models) add(model.provider ? `${model.provider}/${model.id}` : model.id);
	// 已存但两张表都不再提供的选择保持可选，否则这一行会谎报用户没选过。
	add(value);

	return (
		<>
			<div className="gui-settings-row">
				<div className="min-w-0 flex-1">
					<div className="gui-settings-row-label">{t(label as never)}</div>
					{item.ui?.description && (
						<div className="text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
							{t(item.ui.description as never)}
						</div>
					)}
				</div>
				<GuiSelect
					className="gui-settings-select !w-auto max-w-[240px]"
					value={value}
					onChange={commit}
					ariaLabel={t(label as never)}
					options={options}
				/>
			</div>
			{error && <div className="px-1 pb-1 text-[12.5px] text-[var(--color-warning)]">{error}</div>}
		</>
	);
}
