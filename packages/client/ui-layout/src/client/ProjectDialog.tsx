import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import type { ProjectHostSetup } from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
import { isElectron, pickDirectory, shellPlatform } from "@musepi/client-core/src/lib/electron";
import { pathBaseName } from "@musepi/client-core/src/lib/project-label";
import {
	createProject,
	directoriesEqual,
	setProjectPrimary,
	updateProject,
	type WorkspaceMutationResult,
} from "@musepi/client-core/src/lib/workspace-projects";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import { DirectoryListEditor } from "@musepi/client-ui-settings-form/src/client/DirectoryListEditor";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RemotePathPicker } from "./RemotePathPicker";

export interface ProjectDialogTarget {
	/** Present in edit mode; omitted for a project that is not registered yet. */
	id?: string;
	root: string;
	name: string;
	additionalDirs: readonly string[];
}

/**
 * Where the project runs, as the create form asks it.
 *
 * A project's directory is resolved *on the daemon*, so "where does this
 * project run" is a real question at creation time and not only at connect
 * time: a folder chosen here must exist on that machine. The answer mirrors the
 * instance model's two axes — this computer / a remote host, and the host system
 * / a container / WSL — because the two surfaces describe the same machinery.
 *
 * `location` is the user's intent and is kept apart from the host string for
 * the same reason the instance form keeps theirs apart: picking 远程主机 before
 * typing a host must not flip the chip back.
 */
export interface ProjectLocationChoice {
	location: "local" | "remote";
	environment: "system" | "container" | "wsl";
	/** `user@host` (system), a container name (container) or a distro name
	 *  (wsl) — the fact the chosen instance is matched on. */
	host: string;
	/** Remote-container transport: the ssh destination that reaches `host`
	 *  (the container), so same-named containers on different hosts stay
	 *  distinct. Set when a discovered container is claimed. */
	transportHost?: string;
}

/** One stored instance the location chips can point at. */
export interface ProjectHostEntry {
	id: string;
	label: string;
	kind: string;
	/** The fact matching keys on (ssh destination / container / distro). */
	host: string;
	sshPort?: number;
	remotePort?: number;
	keyPath?: string;
	proxyJump?: string;
}

/** The ssh fields the inline new-connection form collects — exactly the
 *  `ConnectionTarget` ssh write face, nothing invented. */
export interface ProjectSshTargetInput {
	label: string;
	sshHost: string;
	sshPort?: number;
	remotePort?: number;
	keyPath?: string;
	proxyJump?: string;
}

/** One container reported by remote discovery (read-only listing). */
export interface ProjectRemoteContainer {
	name: string;
	image: string;
	status?: string;
}

export type ProjectContainerListResult =
	| { ok: true; containers: readonly ProjectRemoteContainer[] }
	| { ok: false; reason?: string; error?: string };

export const DEFAULT_PROJECT_LOCATION: ProjectLocationChoice = {
	location: "local",
	environment: "system",
	host: "",
};

const MAX_NAME = 100;
const MAX_DIRECTORIES = 64;

function sameDirectories(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((dir, index) => directoriesEqual(dir, right[index] ?? ""));
}

/**
 * Create/edit a workspace project in one modal: name, primary root and the
 * additional source directories new sessions inherit.
 *
 * Create and edit share the body so the two entry points cannot drift. In edit
 * mode a primary swap is staged locally and committed with `workspace.setPrimary`
 * before the name/directory update, keeping the daemon's atomic swap semantics.
 */
export function ProjectDialog({
	open,
	mode,
	target,
	rpc,
	onClose,
	onSaved,
	remoteHost,
	location: locationProp,
	onLocationChange,
	hosts = [],
	onCreate,
	onCreateSshTarget,
	onListRemoteContainers,
	onAdoptContainer,
	resolveTargetRpc,
	onOpenLocationGuide,
	hostSetups = [],
	onSaveHostSetups,
	platform: platformProp,
}: {
	open: boolean;
	mode: "create" | "edit";
	target: ProjectDialogTarget | null;
	rpc: RpcClient | null;
	onClose(): void;
	onSaved(result: WorkspaceMutationResult): void;
	/**
	 * The machine the daemon runs on, when it is not this one.
	 *
	 * `workspace.create` resolves `root` **on the daemon**, so the OS directory
	 * picker is only correct when the daemon is local. With a remote host the
	 * picker has to ask that machine (`fs.list`), otherwise the user selects a
	 * folder they can see here and the daemon fails on a path it never had.
	 */
	remoteHost?: string | null;
	/**
	 * Where this project runs, when the caller owns that choice.
	 *
	 * The shell owns it because switching the machine means switching the
	 * daemon, which is not this dialog's decision to make on its own; the dialog
	 * asks and reports. Absent, the form reads the machine from `remoteHost` and
	 * shows the axes as a statement rather than a control.
	 */
	location?: ProjectLocationChoice;
	onLocationChange?(next: ProjectLocationChoice): void;
	/** Instances the location chips can point at, newest first. */
	hosts?: readonly ProjectHostEntry[];
	/**
	 * Creates the project, when the caller owns which daemon receives it.
	 *
	 * `workspace.create` both registers the row and resolves `root` on the
	 * receiving daemon, so a project whose files live elsewhere has to be
	 * created there. The shell owns that decision (it is the one that can
	 * connect), so the dialog hands over the facts and takes the result.
	 * Absent, the dialog writes through its own `rpc`.
	 */
	onCreate?(input: {
		name: string;
		root: string;
		additionalDirs: readonly string[];
	}): Promise<WorkspaceMutationResult>;
	/** Host OS platform (`"win32" | "darwin" | "linux"`). Defaults to `shellPlatform()`. */
	platform?: string;
	/**
	 * Create and store an ssh instance from the inline form. The shell owns
	 * target storage (the same write the connection manager uses); the dialog
	 * collects fields and validation, then selects what comes back. Absent,
	 * the new-connection form is not offered.
	 */
	onCreateSshTarget?(input: ProjectSshTargetInput): Promise<ProjectHostEntry>;
	/**
	 * List containers on a remote ssh host (read-only discovery through the
	 * shell's managed ssh exec — never a renderer shell string). Absent, the
	 * remote-container cell says discovery is unavailable instead of empty.
	 */
	onListRemoteContainers?(transport: {
		destination: string;
		sshPort?: number;
		keyPath?: string;
		proxyJump?: string;
	}): Promise<ProjectContainerListResult>;
	/**
	 * Claim a discovered container as a stored docker instance reached over
	 * the chosen ssh host. Absent, selecting a container only records the
	 * container reference in the location choice.
	 */
	onAdoptContainer?(input: {
		destination: string;
		sshPort?: number;
		keyPath?: string;
		proxyJump?: string;
		container: string;
		image?: string;
		status?: string;
	}): Promise<ProjectHostEntry>;
	/**
	 * Resolve an open `RpcClient` for the chosen location target so the remote
	 * folder picker browses THAT machine instead of the currently active daemon.
	 */
	resolveTargetRpc?(location: ProjectLocationChoice): Promise<{ rpc: RpcClient; label: string } | null>;
	/** Launch the guided step-by-step location modal for the selected target host. */
	onOpenLocationGuide?(input: { name: string; location: ProjectLocationChoice; path?: string }): void;
	/** Per-host setup entries attached to this logical project (Phase 2). */
	hostSetups?: readonly ProjectHostSetup[];
	/** Called when saving a project with updated per-host setup entries. */
	onSaveHostSetups?(projectName: string, setups: ProjectHostSetup[]): void;
}): ReactNode {
	const [name, setName] = useState("");
	const [primary, setPrimary] = useState("");
	const [additional, setAdditional] = useState<string[]>([]);
	const [missing, setMissing] = useState<Set<string>>(new Set());
	const [draftSetups, setDraftSetups] = useState<ProjectHostSetup[]>([]);
	/** Which field the remote picker is filling: the primary root, or a source folder. */
	const [remotePick, setRemotePick] = useState<"primary" | "source" | null>(null);
	const [pickerRpc, setPickerRpc] = useState<RpcClient | null>(null);
	const [pickerHostLabel, setPickerHostLabel] = useState<string | undefined>(undefined);
	const [pickerConnecting, setPickerConnecting] = useState(false);
	// Inline new-ssh-connection form (create mode, remote cells).
	const [showSshForm, setShowSshForm] = useState(false);
	const [sshLabel, setSshLabel] = useState("");
	const [sshHostAddr, setSshHostAddr] = useState("");
	const [sshUser, setSshUser] = useState("");
	const [sshPortText, setSshPortText] = useState("");
	const [sshRemotePortText, setSshRemotePortText] = useState("");
	const [sshKeyPath, setSshKeyPath] = useState("");
	const [sshProxyJump, setSshProxyJump] = useState("");
	const [sshBusy, setSshBusy] = useState(false);
	const [sshError, setSshError] = useState<string | null>(null);
	// Remote-container discovery: the ssh host whose containers are listed.
	const [discoveryHost, setDiscoveryHost] = useState<ProjectHostEntry | null>(null);
	const [containers, setContainers] = useState<readonly ProjectRemoteContainer[] | null>(null);
	const [containersBusy, setContainersBusy] = useState(false);
	const [containersError, setContainersError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// A fast double click can fire twice before the disabled button re-renders;
	// the ref makes the first save authoritative.
	const savingRef = useRef(false);
	// The primary picker fills the name from the folder until the user types.
	const nameTouched = useRef(false);

	const targetKey = target
		? `${mode}:${target.id ?? ""}:${target.root}:${target.name}:${target.additionalDirs.join("\n")}`
		: "";

	useEffect(() => {
		if (!open || !target) return;
		setName(target.name);
		setPrimary(target.root);
		setAdditional([...target.additionalDirs]);
		setMissing(new Set());
		setBusy(false);
		setError(null);
		setShowSshForm(false);
		setSshError(null);
		setDiscoveryHost(null);
		setContainers(null);
		setContainersError(null);
		nameTouched.current = false;
		const key = target.name.trim().toLowerCase();
		setDraftSetups(key ? hostSetups.filter(row => row.projectKey === key).map(row => ({ ...row })) : []);
		if (mode !== "edit" || !rpc) return;
		let cancelled = false;
		void Promise.all(
			[target.root, ...target.additionalDirs].map(async directory => {
				const stat = await rpc.request<{ exists?: boolean }>("fs.stat", { path: directory }).catch(() => null);
				return stat?.exists === false ? directory : null;
			}),
		).then(rows => {
			if (!cancelled) setMissing(new Set(rows.filter((row): row is string => row !== null)));
		});
		return () => {
			cancelled = true;
		};
		// `targetKey` folds the target's mutable fields into one stable string.
	}, [open, mode, targetKey, rpc]);

	const initial = useMemo(
		() => ({
			root: target?.root ?? "",
			name: target?.name ?? "",
			additionalDirs: target?.additionalDirs ?? [],
		}),
		[targetKey],
	);

	const trimmedName = name.trim();
	const nameInvalid = trimmedName.length === 0 || trimmedName.length > MAX_NAME;
	/** The machine the entry will be created on: the caller's choice, else the
	 *  daemon the shell is already talking to. */
	const effectiveHost = locationProp
		? locationProp.location === "remote"
			? locationProp.host.trim() || null
			: null
		: (remoteHost ?? null);
	const locationIncomplete = locationProp?.location === "remote" && !effectiveHost;
	const isRemoteContainer = locationProp?.location === "remote" && locationProp.environment === "container";
	/** Stored instances the environment chip names: system → ssh rows,
	 *  container → docker rows, wsl → wsl rows (remote has none). */
	const environmentHosts = useMemo(() => {
		if (!locationProp) return [];
		const kind =
			locationProp.environment === "container" ? "docker" : locationProp.environment === "wsl" ? "wsl" : "ssh";
		if (locationProp.location === "remote" && kind === "wsl") return [];
		return hosts.filter(host => host.kind === kind);
	}, [hosts, locationProp]);
	const sshHosts = useMemo(() => hosts.filter(host => host.kind === "ssh"), [hosts]);
	/** No folder picked: the target daemon creates `<home>/Projects/<name>`
	 *  from the name alone, so the name must be one safe path segment. */
	const autoNameInvalid =
		mode === "create" &&
		primary.trim().length === 0 &&
		trimmedName.length > 0 &&
		(/[\\/]/.test(trimmedName) || trimmedName === "." || trimmedName.includes(".."));
	const plannedAutoPath = `~/Projects/${trimmedName}`;
	const blockedByMissing = [...missing].some(directory =>
		additional.some(existing => directoriesEqual(existing, directory)),
	);
	const dirty =
		trimmedName !== initial.name ||
		!directoriesEqual(primary, initial.root) ||
		!sameDirectories(additional, initial.additionalDirs);
	const canSave =
		rpc !== null &&
		!busy &&
		!nameInvalid &&
		!autoNameInvalid &&
		(primary.length > 0 || mode === "create") &&
		!locationIncomplete &&
		!blockedByMissing &&
		additional.length <= MAX_DIRECTORIES &&
		(mode === "create" || dirty);

	/** List one ssh host's containers through the shell's managed exec. A
	 *  missing bridge or a failed listing is said out loud here — an empty
	 *  cell would read as "this host has no containers". */
	const loadContainers = useCallback(
		async (entry: ProjectHostEntry): Promise<void> => {
			setDiscoveryHost(entry);
			setContainers(null);
			setContainersError(null);
			if (!onListRemoteContainers) {
				setContainersError(t("projectDialog.containersUnavailable"));
				return;
			}
			setContainersBusy(true);
			try {
				const result = await onListRemoteContainers({
					destination: entry.host,
					sshPort: entry.sshPort,
					keyPath: entry.keyPath,
					proxyJump: entry.proxyJump,
				});
				if (!result.ok) {
					const detail = result.error || result.reason;
					setContainersError(
						result.reason === "no-bridge" || !detail
							? t("projectDialog.containersUnavailable")
							: t("projectDialog.containersLoadFailed", { error: detail }),
					);
					return;
				}
				setContainers(result.containers);
			} catch (failure) {
				setContainersError(
					t("projectDialog.containersLoadFailed", {
						error: failure instanceof Error ? failure.message : String(failure),
					}),
				);
			} finally {
				setContainersBusy(false);
			}
		},
		[onListRemoteContainers],
	);

	/** Claim a discovered container: store it as a docker instance over the
	 *  chosen ssh host, then point the location choice at the container. */
	const adoptContainer = useCallback(
		async (container: ProjectRemoteContainer): Promise<void> => {
			if (!discoveryHost || !locationProp || !onLocationChange) return;
			setContainersBusy(true);
			setContainersError(null);
			try {
				let hostFact = container.name;
				if (onAdoptContainer) {
					const adopted = await onAdoptContainer({
						destination: discoveryHost.host,
						sshPort: discoveryHost.sshPort,
						keyPath: discoveryHost.keyPath,
						proxyJump: discoveryHost.proxyJump,
						container: container.name,
						image: container.image,
						status: container.status,
					});
					hostFact = adopted.host;
				}
				onLocationChange({ ...locationProp, host: hostFact, transportHost: discoveryHost.host });
			} catch (failure) {
				setContainersError(
					t("projectDialog.containersLoadFailed", {
						error: failure instanceof Error ? failure.message : String(failure),
					}),
				);
			} finally {
				setContainersBusy(false);
			}
		},
		[discoveryHost, locationProp, onLocationChange, onAdoptContainer],
	);

	/** The inline ssh form's submit: same host/port rules as the connection
	 *  manager's ssh kind (host required, ports 1–65535 when typed). Failure
	 *  stays in the form — the partially filled project (name, folders) is
	 *  dialog state and is never touched here. */
	const submitSshForm = useCallback(async (): Promise<void> => {
		if (!locationProp || !onLocationChange || !onCreateSshTarget || sshBusy) return;
		const hostAddr = sshHostAddr.trim();
		const user = sshUser.trim();
		if (!hostAddr) {
			setSshError(t("settings.connectionHostRequired"));
			return;
		}
		if (/\s/.test(hostAddr) || /\s/.test(user) || user.includes("@")) {
			setSshError(t("projectDialog.sshInvalidDestination"));
			return;
		}
		const parsePort = (text: string): number | undefined | null => {
			const trimmed = text.trim();
			if (!trimmed) return undefined;
			if (!/^\d+$/.test(trimmed)) return null;
			const value = Number(trimmed);
			return value >= 1 && value <= 65535 ? value : null;
		};
		const sshPort = parsePort(sshPortText);
		const remotePort = parsePort(sshRemotePortText);
		if (sshPort === null || remotePort === null) {
			setSshError(t("projectDialog.sshInvalidPort"));
			return;
		}
		const destination = user && !hostAddr.includes("@") ? `${user}@${hostAddr}` : hostAddr;
		setSshBusy(true);
		setSshError(null);
		try {
			const created = await onCreateSshTarget({
				label: sshLabel.trim() || destination,
				sshHost: destination,
				sshPort,
				remotePort,
				keyPath: sshKeyPath.trim() || undefined,
				proxyJump: sshProxyJump.trim() || undefined,
			});
			setShowSshForm(false);
			if (isRemoteContainer) {
				void loadContainers(created);
			} else {
				onLocationChange({ ...locationProp, location: "remote", host: created.host });
			}
		} catch (failure) {
			setSshError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setSshBusy(false);
		}
	}, [
		locationProp,
		onLocationChange,
		onCreateSshTarget,
		sshBusy,
		sshHostAddr,
		sshUser,
		sshPortText,
		sshRemotePortText,
		sshLabel,
		sshKeyPath,
		sshProxyJump,
		isRemoteContainer,
		loadContainers,
	]);

	const openRemotePicker = useCallback(
		async (field: "primary" | "source"): Promise<void> => {
			if (effectiveHost && resolveTargetRpc && locationProp) {
				setPickerConnecting(true);
				setError(null);
				try {
					const resolved = await resolveTargetRpc(locationProp);
					if (!resolved) {
						setError(t("locationGuide.connectFailed", { host: effectiveHost }));
						return;
					}
					setPickerRpc(resolved.rpc);
					setPickerHostLabel(resolved.label);
					setRemotePick(field);
				} catch (failure) {
					setError(
						t("locationGuide.connectFailedDetail", {
							host: effectiveHost,
							error: failure instanceof Error ? failure.message : String(failure),
						}),
					);
				} finally {
					setPickerConnecting(false);
				}
				return;
			}
			setPickerRpc(rpc);
			setPickerHostLabel(effectiveHost ?? undefined);
			setRemotePick(field);
		},
		[effectiveHost, resolveTargetRpc, locationProp, rpc],
	);

	const choosePrimary = async (): Promise<void> => {
		if (effectiveHost || !isElectron()) {
			await openRemotePicker("primary");
			return;
		}
		const picked = (await pickDirectory())?.trim();
		if (!picked) return;
		setError(null);
		setPrimary(picked);
		setAdditional(current => current.filter(directory => !directoriesEqual(directory, picked)));
		if (!nameTouched.current) setName(pathBaseName(picked));
	};

	const save = async (): Promise<void> => {
		if (!rpc || !canSave || savingRef.current) return;
		savingRef.current = true;
		setBusy(true);
		setError(null);
		try {
			if (mode === "create") {
				const result = onCreate
					? await onCreate({ name: trimmedName, root: primary, additionalDirs: additional })
					: await createProject(rpc, primary, trimmedName, additional);
				if (onSaveHostSetups) {
					const cleanSetups = draftSetups
						.filter(row => row.hostId.trim() && row.path.trim())
						.map(row => ({
							...row,
							projectKey: trimmedName.toLowerCase(),
							displayName: trimmedName,
							path: row.path.trim(),
							...(row.defaultEngine?.trim()
								? { defaultEngine: row.defaultEngine.trim() }
								: { defaultEngine: undefined }),
							...(row.defaultModel?.trim()
								? { defaultModel: row.defaultModel.trim() }
								: { defaultModel: undefined }),
							updatedAt: Date.now(),
						}));
					onSaveHostSetups(trimmedName, cleanSetups);
				}
				onSaved(result);
				onClose();
				return;
			}
			if (!target?.id) throw new Error(t("projectDialog.missingProjectId"));
			if (!directoriesEqual(primary, initial.root)) {
				await setProjectPrimary(rpc, target.id, primary);
			}
			const result = await updateProject(rpc, target.id, {
				...(trimmedName === initial.name ? {} : { name: trimmedName }),
				additionalDirs: additional,
			});
			if (onSaveHostSetups) {
				const cleanSetups = draftSetups
					.filter(row => row.hostId.trim() && row.path.trim())
					.map(row => ({
						...row,
						projectKey: trimmedName.toLowerCase(),
						displayName: trimmedName,
						path: row.path.trim(),
						...(row.defaultEngine?.trim()
							? { defaultEngine: row.defaultEngine.trim() }
							: { defaultEngine: undefined }),
						...(row.defaultModel?.trim()
							? { defaultModel: row.defaultModel.trim() }
							: { defaultModel: undefined }),
						updatedAt: Date.now(),
					}));
				onSaveHostSetups(trimmedName, cleanSetups);
			}
			onSaved(result);
			onClose();
		} catch (failure) {
			const detail = failure instanceof Error && failure.message ? `: ${failure.message}` : "";
			setError(`${t(mode === "create" ? "projectDialog.createFailed" : "projectDialog.saveFailed")}${detail}`);
		} finally {
			savingRef.current = false;
			setBusy(false);
		}
	};

	/** The inline ssh-connection form, shared by the system and container
	 *  remote cells. Shown under whichever cell asked for a host. */
	const sshForm = onCreateSshTarget ? (
		<div className="gui-new-project-field" data-project-ssh-form="">
			<div className="gui-new-project-label">{t("projectDialog.sshName")}</div>
			<input
				className="gui-input w-full"
				value={sshLabel}
				placeholder={sshHostAddr.trim() || undefined}
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-label=""
				aria-label={t("projectDialog.sshName")}
				onChange={event => setSshLabel(event.target.value)}
			/>
			<div className="gui-new-project-label">
				{t("projectDialog.sshHostAddress")} <span className="gui-new-project-req">*</span>
			</div>
			<input
				className="gui-input w-full font-mono"
				value={sshHostAddr}
				placeholder={t("settings.connectionSshHostPlaceholder")}
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-host=""
				aria-label={t("projectDialog.sshHostAddress")}
				onChange={event => setSshHostAddr(event.target.value)}
			/>
			<div className="gui-new-project-label">{t("projectDialog.sshUsername")}</div>
			<input
				className="gui-input w-full font-mono"
				value={sshUser}
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-user=""
				aria-label={t("projectDialog.sshUsername")}
				onChange={event => setSshUser(event.target.value)}
			/>
			<div className="gui-new-project-label">{t("projectDialog.sshPort")}</div>
			<input
				className="gui-input w-full font-mono"
				value={sshPortText}
				inputMode="numeric"
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-port=""
				aria-label={t("projectDialog.sshPort")}
				onChange={event => setSshPortText(event.target.value)}
			/>
			<div className="gui-new-project-label">{t("settings.connectionRemotePort")}</div>
			<input
				className="gui-input w-full font-mono"
				value={sshRemotePortText}
				inputMode="numeric"
				placeholder="8300"
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-remote-port=""
				aria-label={t("settings.connectionRemotePort")}
				onChange={event => setSshRemotePortText(event.target.value)}
			/>
			<div className="gui-new-project-label">{t("settings.sshKeyPath")}</div>
			<input
				className="gui-input w-full font-mono"
				value={sshKeyPath}
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-key=""
				aria-label={t("settings.sshKeyPath")}
				onChange={event => setSshKeyPath(event.target.value)}
			/>
			<div className="gui-new-project-label">{t("projectDialog.sshProxyJump")}</div>
			<input
				className="gui-input w-full font-mono"
				value={sshProxyJump}
				spellCheck={false}
				disabled={sshBusy}
				data-project-ssh-proxy=""
				aria-label={t("projectDialog.sshProxyJump")}
				onChange={event => setSshProxyJump(event.target.value)}
			/>
			{sshError ? (
				<p className="gui-project-dialog-error" role="alert" data-project-ssh-error="">
					{sshError}
				</p>
			) : null}
			<div className="gui-project-dialog-footer">
				<button
					type="button"
					className="gui-btn"
					disabled={sshBusy}
					onClick={() => {
						setShowSshForm(false);
						setSshError(null);
					}}
				>
					{t("settings.cancel")}
				</button>
				<button
					type="button"
					className="gui-btn gui-btn-primary"
					disabled={sshBusy}
					data-project-ssh-create=""
					onClick={() => void submitSshForm()}
				>
					{t("projectDialog.newSshConnection")}
				</button>
			</div>
		</div>
	) : null;

	return (
		<DialogFrame
			open={open}
			onClose={() => {
				if (!busy) onClose();
			}}
			label={t(mode === "create" ? "projectDialog.createTitle" : "projectDialog.editTitle")}
			className="gui-project-dialog"
		>
			<div className="gui-project-dialog-body">
				<div className="gui-new-project-field">
					<div className="gui-new-project-label">
						{t("settings.projectName")} <span className="gui-new-project-req">*</span>
					</div>
					<input
						className="gui-input w-full"
						value={name}
						placeholder={t("settings.projectNamePlaceholder")}
						autoFocus
						spellCheck={false}
						disabled={busy}
						onChange={event => {
							nameTouched.current = true;
							setName(event.target.value);
							setError(null);
						}}
						onKeyDown={event => {
							if (event.key === "Enter" && canSave) void save();
						}}
					/>
				</div>

				{mode === "create" && locationProp && onLocationChange && (
					<>
						{/* Where the project runs. The chip pair is the same model the
						 * instance form asks, because a project's directory is resolved on
						 * that machine: choosing 容器 here means the daemon inside that
						 * container resolves the path, and the folder picker below has to
						 * ask the same machine. */}
						<div className="gui-new-project-field">
							<div className="gui-new-project-label">{t("settings.instanceLocation")}</div>
							<div className="gui-conn-kinds" role="radiogroup" aria-label={t("settings.instanceLocation")}>
								{(["local", "remote"] as const).map(location => (
									<button
										key={location}
										type="button"
										role="radio"
										aria-checked={locationProp.location === location}
										disabled={busy}
										className="gui-conn-kind-btn"
										onClick={() =>
											onLocationChange({
												...locationProp,
												location,
												// WSL is a local Windows feature, so moving to a remote
												// host has nowhere to put it and falls back to the host.
												environment:
													location === "remote" && locationProp.environment === "wsl"
														? "system"
														: locationProp.environment,
											})
										}
									>
										<Icon name={location === "local" ? "computer" : "server"} className="h-3.5 w-3.5" />
										{location === "local"
											? t("settings.locationThisComputer")
											: t("settings.locationRemoteHost")}
									</button>
								))}
							</div>
						</div>
						<div className="gui-new-project-field">
							<div className="gui-new-project-label">{t("settings.instanceEnvironment")}</div>
							<div className="gui-conn-kinds" role="radiogroup" aria-label={t("settings.instanceEnvironment")}>
								{(() => {
									const resolvedPlatform = (platformProp ?? shellPlatform()).toLowerCase();
									const showWsl = !resolvedPlatform || resolvedPlatform === "win32";
									const environments = showWsl
										? (["system", "container", "wsl"] as const)
										: (["system", "container"] as const);
									return environments.map(environment => {
										const reachable = !(locationProp.location === "remote" && environment === "wsl");
										return (
											<button
												key={environment}
												type="button"
												role="radio"
												aria-checked={locationProp.environment === environment}
												disabled={busy || !reachable}
												title={reachable ? undefined : t("settings.environmentRemoteUnsupported")}
												className="gui-conn-kind-btn"
												onClick={() => reachable && onLocationChange({ ...locationProp, environment })}
											>
												<Icon
													name={
														environment === "wsl"
															? "terminal-box"
															: environment === "container"
																? "stack"
																: "computer"
													}
													className="h-3.5 w-3.5"
												/>
												{environment === "system"
													? t("settings.environmentSystem")
													: environment === "container"
														? t("settings.environmentContainer")
														: t("settings.connectionKindWsl")}
											</button>
										);
									});
								})()}
							</div>
							{isRemoteContainer ? (
								<>
									{/* Remote × container is two steps: pick the ssh host,
									 *  then one of its containers. The location host stays
									 *  unset until a container is claimed, so Create stays
									 *  blocked (locationIncomplete) until then. */}
									{sshHosts.length > 0 ? (
										<div className="gui-proj-hosts" role="list">
											{sshHosts.map(host => (
												<button
													key={host.id}
													type="button"
													role="listitem"
													aria-pressed={discoveryHost?.id === host.id}
													className="gui-proj-host"
													disabled={busy || containersBusy}
													onClick={() => void loadContainers(host)}
												>
													<Icon name="server" className="h-3.5 w-3.5" />
													{host.label}
													<span className="gui-proj-host-addr">{host.host}</span>
												</button>
											))}
										</div>
									) : (
										<p className="gui-project-dialog-hint">{t("projectDialog.pickSshHostFirst")}</p>
									)}
									{discoveryHost ? (
										containersBusy ? (
											<p className="gui-project-dialog-hint" data-project-containers-loading="">
												{t("projectDialog.containersOnHost", { host: discoveryHost.host })}…
											</p>
										) : containersError ? (
											<p className="gui-project-dialog-error" role="alert" data-project-containers-error="">
												{containersError}
											</p>
										) : containers && containers.length === 0 ? (
											<p className="gui-project-dialog-hint" data-project-containers-empty="">
												{t("projectDialog.containersEmpty")}
											</p>
										) : containers ? (
											<div className="gui-proj-hosts" role="list">
												{containers.map(container => (
													<button
														key={container.name}
														type="button"
														role="listitem"
														aria-pressed={
															locationProp.host === container.name &&
															locationProp.transportHost === discoveryHost.host
														}
														className="gui-proj-host"
														data-project-container={container.name}
														disabled={busy}
														onClick={() => void adoptContainer(container)}
													>
														<Icon name="stack" className="h-3.5 w-3.5" />
														{container.name}
														<span className="gui-proj-host-addr">
															{[container.image, container.status].filter(Boolean).join(" · ")}
														</span>
													</button>
												))}
											</div>
										) : null
									) : (
										<p className="gui-project-dialog-hint">{t("projectDialog.pickSshHostFirst")}</p>
									)}
									{onCreateSshTarget && !showSshForm && (
										<button
											type="button"
											className="gui-btn"
											data-project-new-ssh=""
											disabled={busy}
											onClick={() => setShowSshForm(true)}
										>
											{t("projectDialog.newSshConnection")}
										</button>
									)}
									{showSshForm && sshForm}
								</>
							) : (
								<>
									{environmentHosts.length > 0 && (
										<div className="gui-proj-hosts" role="list">
											{environmentHosts.map(host => (
												<button
													key={host.id}
													type="button"
													role="listitem"
													aria-pressed={locationProp.host === host.host}
													className="gui-proj-host"
													onClick={() => onLocationChange({ ...locationProp, host: host.host })}
												>
													<Icon name="server" className="h-3.5 w-3.5" />
													{host.label}
													<span className="gui-proj-host-addr">{host.host}</span>
												</button>
											))}
										</div>
									)}
									{locationProp.location === "remote" && (
										<>
											<div className="gui-new-project-label">
												{t("settings.connectionSshHost")} <span className="gui-new-project-req">*</span>
											</div>
											<input
												className="gui-input w-full font-mono"
												value={locationProp.host}
												placeholder={t("settings.connectionSshHostPlaceholder")}
												spellCheck={false}
												disabled={busy}
												aria-label={t("settings.connectionSshHost")}
												onChange={event => onLocationChange({ ...locationProp, host: event.target.value })}
											/>
											{onCreateSshTarget && !showSshForm && (
												<button
													type="button"
													className="gui-btn"
													data-project-new-ssh=""
													disabled={busy}
													onClick={() => setShowSshForm(true)}
												>
													{t("projectDialog.newSshConnection")}
												</button>
											)}
											{showSshForm && sshForm}
										</>
									)}
								</>
							)}
						</div>
					</>
				)}

				{mode === "create" && (
					<div className="gui-new-project-field">
						<div className="gui-project-dialog-heading">
							<span className="gui-new-project-label">{t("projectDialog.primaryDirectory")}</span>
							{effectiveHost && locationProp && onOpenLocationGuide && (
								<button
									type="button"
									className="gui-btn ml-auto"
									disabled={busy || pickerConnecting}
									data-project-open-location-guide=""
									onClick={() =>
										onOpenLocationGuide({
											name: trimmedName || pathBaseName(primary) || "",
											location: locationProp,
											...(primary.trim() ? { path: primary.trim() } : {}),
										})
									}
								>
									<Icon name="folder-open" className="h-3.5 w-3.5" />
									{t("projectDialog.openLocationGuide")}
								</button>
							)}
						</div>
						<button
							type="button"
							className="gui-new-project-path"
							data-filled={primary ? "true" : "false"}
							disabled={busy || pickerConnecting}
							onClick={() => void choosePrimary()}
						>
							{pickerConnecting ? (
								<Icon name="refresh" className="h-3.5 w-3.5 flex-none oc-icon-spin" />
							) : (
								<Icon name="folder" className="h-3.5 w-3.5 flex-none" />
							)}
							<span className="min-w-0 flex-1 truncate">{primary || t("projectDialog.choosePrimary")}</span>
							<Icon name="arrow-right-s" className="h-3 w-3 flex-none opacity-60" />
						</button>
						{!primary && trimmedName ? (
							autoNameInvalid ? (
								<p className="gui-project-dialog-error" role="alert" data-project-auto-invalid="">
									{t("projectDialog.autoCreateInvalidName")}
								</p>
							) : (
								<p className="gui-project-dialog-hint" data-project-auto-hint="">
									{t("projectDialog.autoCreateHint", { path: plannedAutoPath })}
								</p>
							)
						) : null}
					</div>
				)}

				<div className="gui-new-project-field">
					<div className="gui-project-dialog-heading">
						<span className="gui-new-project-label">{t("projectDialog.sourceFolders")}</span>
						{additional.length > 0 && <span className="gui-project-dialog-count">{additional.length}</span>}
					</div>
					<DirectoryListEditor
						primary={primary || undefined}
						directories={additional}
						missing={missing}
						disabled={busy}
						max={MAX_DIRECTORIES}
						emptyHint={primary ? t("projectDialog.sourceFoldersEmpty") : t("projectDialog.choosePrimaryFirst")}
						onChange={next => {
							setAdditional(next);
							setError(null);
						}}
						onPick={() => {
							if (effectiveHost || !isElectron()) {
								void openRemotePicker("source");
								return Promise.resolve(null);
							}
							return pickDirectory();
						}}
						onSetPrimary={
							mode === "edit"
								? directory => {
										setAdditional(current => [
											primary,
											...current.filter(existing => !directoriesEqual(existing, directory)),
										]);
										setPrimary(directory);
										setError(null);
									}
								: undefined
						}
					/>
					<p className="gui-project-dialog-hint">{t("projectDialog.inheritHint")}</p>
				</div>

				{onSaveHostSetups && hosts.length > 0 && (
					<div className="gui-new-project-field" data-project-host-setups="">
						<div className="gui-project-dialog-heading">
							<span className="gui-new-project-label">{t("projectDialog.hostSetups")}</span>
							<button
								type="button"
								className="gui-btn ml-auto"
								disabled={busy}
								data-project-host-setup-add=""
								onClick={() => {
									const unused = hosts.find(h => !draftSetups.some(s => s.hostId === h.id)) ?? hosts[0];
									if (!unused) return;
									setDraftSetups(prev => [
										...prev,
										{
											projectKey: (trimmedName || "project").toLowerCase(),
											displayName: trimmedName || "project",
											hostId: unused.id,
											path: "",
											updatedAt: Date.now(),
										},
									]);
								}}
							>
								<Icon name="add" className="h-3.5 w-3.5" />
								{t("projectDialog.hostSetupAdd")}
							</button>
						</div>
						{draftSetups.length > 0 && (
							<div className="gui-project-host-setup-list">
								{draftSetups.map((setup, idx) => (
									<div
										key={`${setup.hostId}-${idx}`}
										className="gui-project-host-setup-row"
										data-project-host-setup-row={setup.hostId}
									>
										<div className="gui-project-host-setup-head">
											<select
												className="gui-input min-w-0 flex-1"
												value={setup.hostId}
												disabled={busy}
												aria-label={t("projectDialog.hostSetups")}
												onChange={e =>
													setDraftSetups(prev =>
														prev.map((row, i) => (i === idx ? { ...row, hostId: e.target.value } : row)),
													)
												}
											>
												{hosts.map(h => (
													<option key={h.id} value={h.id}>
														{h.label}
													</option>
												))}
											</select>
											<button
												type="button"
												className="gui-btn"
												disabled={busy}
												onClick={() => setDraftSetups(prev => prev.filter((_, i) => i !== idx))}
											>
												{t("projectDialog.hostSetupRemove")}
											</button>
										</div>
										<input
											className="gui-input w-full font-mono"
											value={setup.path}
											placeholder={t("projectDialog.hostSetupPath")}
											spellCheck={false}
											disabled={busy}
											data-project-host-setup-path=""
											onChange={e =>
												setDraftSetups(prev =>
													prev.map((row, i) => (i === idx ? { ...row, path: e.target.value } : row)),
												)
											}
										/>
										<div className="gui-project-host-setup-defaults">
											<input
												className="gui-input w-full font-mono"
												value={setup.defaultEngine ?? ""}
												placeholder={t("projectDialog.hostSetupEngine")}
												spellCheck={false}
												disabled={busy}
												data-project-host-setup-engine=""
												onChange={e =>
													setDraftSetups(prev =>
														prev.map((row, i) =>
															i === idx ? { ...row, defaultEngine: e.target.value } : row,
														),
													)
												}
											/>
											<input
												className="gui-input w-full font-mono"
												value={setup.defaultModel ?? ""}
												placeholder={t("projectDialog.hostSetupModel")}
												spellCheck={false}
												disabled={busy}
												data-project-host-setup-model=""
												onChange={e =>
													setDraftSetups(prev =>
														prev.map((row, i) =>
															i === idx ? { ...row, defaultModel: e.target.value } : row,
														),
													)
												}
											/>
										</div>
									</div>
								))}
							</div>
						)}
						<p className="gui-project-dialog-hint">{t("projectDialog.hostSetupsHint")}</p>
					</div>
				)}

				<div className="gui-project-dialog-errors" aria-live="polite">
					{error ? (
						<p className="gui-project-dialog-error" role="alert">
							{error}
						</p>
					) : blockedByMissing ? (
						<p className="gui-project-dialog-error">{t("projectDialog.missingBlocksSave")}</p>
					) : locationIncomplete ? (
						<p className="gui-project-dialog-error">{t("settings.connectionHostRequired")}</p>
					) : null}
				</div>

				<div className="gui-project-dialog-footer">
					<button type="button" className="gui-btn" disabled={busy} onClick={onClose}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn-primary"
						disabled={!canSave}
						onClick={() => void save()}
					>
						{busy && <Icon name="refresh" className="h-3.5 w-3.5 oc-icon-spin" />}
						{busy ? t("settings.saving") : t(mode === "create" ? "projectDialog.create" : "projectDialog.save")}
					</button>
				</div>
			</div>
			<RemotePathPicker
				open={remotePick !== null}
				rpc={pickerRpc ?? rpc}
				hostLabel={pickerHostLabel ?? effectiveHost ?? undefined}
				onClose={() => setRemotePick(null)}
				onPick={path => {
					if (remotePick === "primary") {
						setPrimary(path);
						setAdditional(current => current.filter(directory => !directoriesEqual(directory, path)));
						if (!nameTouched.current) setName(pathBaseName(path));
					} else {
						setAdditional(current => [...current, path]);
					}
				}}
			/>
		</DialogFrame>
	);
}
