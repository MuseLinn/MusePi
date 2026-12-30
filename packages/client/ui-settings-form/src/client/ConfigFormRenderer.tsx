import { Segmented, t, tLoose, type TranslationKey } from "@musepi/client-core";
import {
	type ExternalEnvironmentIssue,
	externalEnvironmentIssue,
	type ExternalExecutableProbeResult,
} from "@musepi/client-core/src/lib/external-agent-config";
import { Disclosure, GuiSelect, Icon, PresetCombobox } from "@musepi/client-ui-primitives";
import { Switch, TextListEditor } from "@musepi/client-ui-settings-form";
import type { ConfigFieldDesc } from "@musepi/pi-wire";
import { type ReactNode, useCallback, useId, useState } from "react";
import { PathFieldInput } from "./PathFieldInput";
import { SecretFieldInput } from "./SecretFieldInput";
import { NumberStepper } from "./shared";

/**
 * ConfigFormRenderer — dsh 式插件配置表单(dsh 插件管理页五段式契约的
 * GUI half)。输入是 `@musepi/pi-wire` 的 `ConfigFieldDesc[]`(daemon 从
 * 扩展 `config.ts` / `config.json` fail-soft 校验后下发),输出受控的
 * `onChange(key, value)`。取值一律经 `coerceConfigValue` 钳制,存储坏值
 * 不会原样透出(契约见 lib/plugin-config-values.ts)。
 *
 * 类型映射:boolean → 开关行;number → NumberStepper(min/max/step);
 * select → ≤4 项走 Segmented 滑块、更多走 GuiSelect 下拉;
 * path → PathFieldInput(占位文案 + 清空 + 系统选择 + 可选在线探测);
 * string → secret 走 SecretFieldInput、带 presets 走 PresetCombobox、其余带 placeholder;
 * list → 逐行值列表(不按逗号拼接)。
 * 与常用项共存的 `advanced` 字段默认折叠到 Disclosure 内;
 * 全部为 `advanced` 时展示自动探测提示。
 */
export function ConfigFormRenderer({
	fields,
	values,
	onChange,
	disabled = false,
	onProbeExecutable,
	validateEnvironment = false,
}: {
	fields: ConfigFieldDesc[];
	values: Record<string, unknown>;
	onChange(key: string, value: unknown): void;
	disabled?: boolean;
	onProbeExecutable?: (value: string, key?: string) => Promise<ExternalExecutableProbeResult>;
	validateEnvironment?: boolean;
}): ReactNode {
	const primaryFields = fields.filter(f => !f.advanced);
	const advancedFields = fields.filter(f => f.advanced);
	const allAdvanced = primaryFields.length === 0 && advancedFields.length > 0;
	const hasCustomAdvancedValue = advancedFields.some(f => {
		const cur = values[f.key];
		return cur !== undefined && cur !== f.default && !(cur === "" && f.default === undefined);
	});
	const renderRow = (desc: ConfigFieldDesc) => (
		<ConfigFieldRow
			key={desc.key}
			desc={desc}
			value={values[desc.key]}
			onChange={onChange}
			disabled={disabled}
			onProbeExecutable={onProbeExecutable}
			validateEnvironment={validateEnvironment}
		/>
	);
	return (
		<div className="gui-plugin-config">
			{allAdvanced && <div className="gui-plugin-config-autodetect">{t("tools.extConfigAutoDetectHint")}</div>}
			{primaryFields.length > 0 && primaryFields.map(renderRow)}
			{allAdvanced && advancedFields.map(renderRow)}
			{primaryFields.length > 0 && advancedFields.length > 0 && (
				<Disclosure
					className="gui-plugin-config-advanced"
					summaryClassName="gui-plugin-config-advanced-summary"
					defaultOpen={hasCustomAdvancedValue}
					summary={
						<>
							<Icon name="arrow-right-s" className="gui-disclosure-chevron h-3.5 w-3.5 shrink-0" />
							<span>{t("tools.extConfigAdvanced")}</span>
							<span className="gui-plugin-tab-count">{advancedFields.length}</span>
						</>
					}
				>
					<div className="gui-plugin-config gui-plugin-config-advanced-body">{advancedFields.map(renderRow)}</div>
				</Disclosure>
			)}
		</div>
	);
}

function restartLabel(restart: ConfigFieldDesc["restart"]): string {
	if (!restart || restart === "none") return t("tools.extRestartNone");
	const key = `ext restart ${restart}` as TranslationKey;
	return t(key);
}

function environmentError(issue: ExternalEnvironmentIssue): string {
	if (issue === "invalid-json") return t("tools.extConfigEnvInvalidJson");
	if (issue === "not-object") return t("tools.extConfigEnvNotObject");
	return t("tools.extConfigEnvValues");
}

function ConfigFieldRow({
	desc,
	value,
	onChange,
	disabled,
	onProbeExecutable,
	validateEnvironment,
}: {
	desc: ConfigFieldDesc;
	value: unknown;
	onChange(key: string, value: unknown): void;
	disabled: boolean;
	onProbeExecutable?: (value: string, key?: string) => Promise<ExternalExecutableProbeResult>;
	validateEnvironment: boolean;
}): ReactNode {
	const inputId = useId();
	const [environmentValidation, setEnvironmentValidation] = useState<
		{ issue: ExternalEnvironmentIssue } | { valid: true } | null
	>(null);
	const stringValue = typeof value === "string" ? value : String(desc.default ?? "");
	const environmentInvalid = environmentValidation !== null && "issue" in environmentValidation;
	const environmentFeedbackId = `${inputId}-environment-feedback`;

	const validateEnvironmentValue = (): void => {
		if (!validateEnvironment || desc.key !== "env") return;
		const issue = externalEnvironmentIssue(stringValue);
		setEnvironmentValidation(issue ? { issue } : stringValue.trim() ? { valid: true } : null);
	};

	const probeField = useCallback(
		(next: string): Promise<ExternalExecutableProbeResult> => onProbeExecutable!(next, desc.key),
		[onProbeExecutable, desc.key],
	);

	const control = (() => {
		switch (desc.type) {
			case "boolean":
				return (
					<Switch
						checked={value === true}
						onChange={() => onChange(desc.key, value !== true)}
						ariaLabel={desc.key}
						disabled={disabled}
					/>
				);
			case "number": {
				const min = typeof desc.min === "number" ? desc.min : Number.MIN_SAFE_INTEGER;
				const max = typeof desc.max === "number" ? desc.max : Number.MAX_SAFE_INTEGER;
				const step = typeof desc.step === "number" ? desc.step : 1;
				const num = typeof value === "number" && !Number.isNaN(value) ? value : Number(desc.default);
				return (
					<NumberStepper
						label={desc.key}
						value={num}
						min={min}
						max={max}
						step={step}
						defaultValue={Number(desc.default)}
						onChange={next => onChange(desc.key, next)}
					/>
				);
			}
			case "select": {
				const options = desc.options ?? [];
				const current = typeof value === "string" && options.includes(value) ? value : String(desc.default);
				// optionLabels 声明(值 → i18n 键/原文)优先,缺省回退原始值;
				// 全部经 tLoose 解析,未注册的原文(如用户插件的中文文案)原样通过。
				const labelOf = (o: string): string => tLoose(desc.optionLabels?.[o] ?? o);
				if (options.length <= 4) {
					return (
						<Segmented
							value={current}
							options={options.map(o => ({ value: o, label: labelOf(o) }))}
							onChange={next => onChange(desc.key, next)}
							ariaLabel={desc.key}
						/>
					);
				}
				return (
					<GuiSelect
						value={current}
						options={options.map(o => ({ value: o, label: labelOf(o) }))}
						onChange={next => onChange(desc.key, next)}
						ariaLabel={desc.key}
						disabled={disabled}
					/>
				);
			}
			case "path":
				return (
					<PathFieldInput
						id={inputId}
						name={desc.key}
						value={stringValue}
						pathKind={desc.pathKind ?? "executable"}
						placeholder={desc.placeholder ? tLoose(desc.placeholder) : undefined}
						disabled={disabled}
						ariaLabel={tLoose(desc.label ?? desc.key)}
						onChange={next => onChange(desc.key, next)}
						onProbe={
							onProbeExecutable && (desc.pathKind ?? "executable") === "executable" ? probeField : undefined
						}
					/>
				);
			case "list": {
				const items = Array.isArray(value)
					? value.filter((item): item is string => typeof item === "string")
					: Array.isArray(desc.default)
						? desc.default.filter((item): item is string => typeof item === "string")
						: [];
				return (
					<TextListEditor
						values={items}
						onChange={next => onChange(desc.key, next)}
						placeholder={t("settings.valuePlaceholder")}
						emptyHint={t("settings.listEmpty")}
						addLabel={t("settings.addValue")}
						removeLabel={t("settings.removeValue")}
						ariaLabel={tLoose(desc.label ?? desc.key)}
						disabled={disabled}
					/>
				);
			}
			case "string": {
				const isSecret = desc.secret === true || /api[_-]?key|token|secret/i.test(desc.key);
				const placeholder = desc.placeholder ? tLoose(desc.placeholder) : undefined;
				if (isSecret) {
					return (
						<SecretFieldInput
							id={inputId}
							name={desc.key}
							value={stringValue}
							placeholder={placeholder}
							disabled={disabled}
							ariaLabel={tLoose(desc.label ?? desc.key)}
							onChange={next => onChange(desc.key, next)}
						/>
					);
				}
				if (desc.presets && desc.presets.length > 0) {
					return (
						<PresetCombobox
							value={stringValue}
							presets={desc.presets.map(p => ({
								value: p.value,
								label: tLoose(p.label),
								...(p.badge ? { badge: tLoose(p.badge) } : {}),
							}))}
							placeholder={placeholder}
							disabled={disabled}
							ariaLabel={tLoose(desc.label ?? desc.key)}
							onChange={next => onChange(desc.key, next)}
						/>
					);
				}
				return (
					<div className="gui-plugin-config-control">
						<input
							id={inputId}
							name={desc.key}
							type="text"
							className="gui-plugin-config-input"
							value={stringValue}
							placeholder={placeholder}
							aria-label={desc.key}
							aria-describedby={environmentValidation ? environmentFeedbackId : undefined}
							aria-invalid={environmentInvalid || undefined}
							disabled={disabled}
							onChange={event => {
								setEnvironmentValidation(null);
								onChange(desc.key, event.target.value);
							}}
							onBlur={validateEnvironmentValue}
						/>
						{environmentValidation && (
							<div
								id={environmentFeedbackId}
								className={`gui-plugin-config-feedback${environmentInvalid ? "--error" : "--success"}`}
								role={environmentInvalid ? "alert" : "status"}
							>
								{environmentInvalid
									? environmentError(environmentValidation.issue)
									: t("tools.extConfigEnvValid")}
							</div>
						)}
					</div>
				);
			}
		}
	})();

	return (
		<div
			className={`gui-settings-row${disabled ? " gui-settings-row--disabled" : ""}${desc.type === "list" ? " gui-settings-row--wide-control" : ""}`}
		>
			<div className="gui-plugin-config-field">
				{/* label 声明(i18n 键或原文)优先,缺省回退设置键;经 tLoose 解析。 */}
				<label className="gui-settings-row-label" htmlFor={desc.type === "list" ? undefined : inputId}>
					{tLoose(desc.label ?? desc.key)}
				</label>
				{desc.description && <div className="gui-settings-row-desc">{tLoose(desc.description)}</div>}
				{desc.restart && desc.restart !== "none" && (
					<div className="gui-plugin-config-restart">
						{t("tools.extRestartLabel")} · {restartLabel(desc.restart)}
					</div>
				)}
			</div>
			{control}
		</div>
	);
}
