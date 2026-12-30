/**
 * The fd and env-var name a confined child uses to reach its control channel.
 *
 * Copied from dsh's subprocess package: they are two literals, and a dependency for two
 * literals is worse than a duplicate with a pointer to its origin.
 */
export const SUBPROCESS_CONTROL_FD = 7;
export const SUBPROCESS_CONTROL_ENV = "DSH_SUBPROCESS_CONTROL" as const;
/**
 * Opt-in CRT descriptor forwarded by `windows-acl` runner for Bun native IPC
 * (`Bun.spawn({ ipc })`). On Windows, Bun carries its IPC pipe on fd 3 in
 * `STARTUPINFO.lpReserved2`; forwarding it lets the confined child keep direct
 * `serialization: "advanced"` IPC with the parent without a relay or stdio framing.
 */
export const SUBPROCESS_IPC_FD = 3;
export const SUBPROCESS_IPC_ENV = "MUSEPI_SUBPROCESS_IPC" as const;
